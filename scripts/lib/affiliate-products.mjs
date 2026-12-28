/**
 * Affiliate product links + official product images for AI Pick & Report.
 *
 * Why this exists
 * ---------------
 * The Cursor / LLM draft writers only write editorial text. They must never
 * invent retailer links or image URLs. This module queries the official
 * Coupang Partners Open API (KO pages) and the AliExpress affiliate product
 * query API (EN pages) and injects verified listings with official product
 * images, <a rel="sponsored nofollow noopener"> links and a top disclosure.
 *
 * Contract
 * --------
 * - Keys are read from env only (never logged, never written to files):
 *     COUPANG_ACCESS_KEY, COUPANG_SECRET_KEY, COUPANG_PARTNERS_LPTAG
 *     ALIEXPRESS_APP_KEY, ALIEXPRESS_APP_SECRET, ALIEXPRESS_TRACKING_ID
 * - Missing keys or API errors are non-fatal: the draft is left untouched and
 *   the result records why (status: "skipped_no_keys" / "no_relevant_products").
 * - Only products returned by the partner APIs are used. Links must be on the
 *   provider's approved host and images must be on the provider's official CDN.
 * - Enrichment is idempotent per edition: an edition that already contains
 *   affiliate links is skipped ("already_present"); an edition still missing
 *   them is retried on later runs.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import matter from "gray-matter";

// ── Provider configuration ──────────────────────────────────────────────────

export const AFFILIATE_ENV_NAMES = {
  coupang: ["COUPANG_ACCESS_KEY", "COUPANG_SECRET_KEY", "COUPANG_PARTNERS_LPTAG"],
  aliexpress: ["ALIEXPRESS_APP_KEY", "ALIEXPRESS_APP_SECRET", "ALIEXPRESS_TRACKING_ID"],
};

const COUPANG_API_HOST = "https://api-gateway.coupang.com";
const COUPANG_SEARCH_PATH = "/v2/providers/affiliate_open_api/apis/openapi/v1/products/search";
const ALIEXPRESS_API_URL = "https://api-sg.aliexpress.com/sync";
const ALIEXPRESS_METHOD = "aliexpress.affiliate.product.query";

const PROVIDER_LINK_HOSTS = {
  coupang: ["link.coupang.com", "partners.coupang.com"],
  aliexpress: ["s.click.aliexpress.com", "aliexpress.com", "aliexpress.us"],
};
const PROVIDER_IMAGE_HOSTS = {
  coupang: ["ads-partners.coupang.com"],
  aliexpress: ["ae-pic-a1.aliexpress-media.com", "alicdn.com", "aliexpress-media.com"],
};
const PROVIDER_LABELS = {
  coupang: { en: "Coupang Partners", ko: "쿠팡 파트너스" },
  aliexpress: { en: "AliExpress", ko: "알리익스프레스" },
};

/** Matches any approved affiliate link host used by aipick.shop. */
export const AFFILIATE_LINK_HOST_RE =
  /https?:\/\/(?:link\.coupang\.com|partners\.coupang\.com|s\.click\.aliexpress\.com)\//i;

// ── D1 B' approval contract (aipick) — mirrors selahim v2/affiliate_links.py ──
// Policy id D1_B_PRIME (2026-12-24 구주형 님 확정, #780 P0-1c):
//   · 글당 제휴 링크 1~2개 (3개 이상은 차단)
//   · 제휴 링크가 있으면 링크 위(상단)에 대가성 고지 1회
//   · 과장·판촉 문구 차단 (지금 구매·구매 링크·최저가·쿠폰·무료 배송·할인 코드·
//     buy now·shop now·discount code·coupon — APPROVAL_BPRIME_PROMO_RE 와 동일)
// 이번 P0-1c에서는 계약 정규식을 느슨하게 다듬지 않는다(오탐 정교화는 별도 P1-1).
export const AIPICK_D1_BPRIME_POLICY_ID = "D1_B_PRIME";
export const AIPICK_D1_BPRIME_MAX_AFFILIATE_LINKS = 2;
export const AIPICK_D1_BPRIME_PROMO_RE =
  /지금\s*구매|구매\s*링크|최저가|쿠폰|무료\s*배송|할인\s*코드|\b(?:buy now|shop now|discount code|coupon)\b/i;

/**
 * D1 B' / D2 계약의 **강제 대상**인가 — 아직 발행되지 않은 새 글(자동발행 대기
 * 초안)이 대상이다. 이미 공개된 레거시 글·noindex 보관 초안·자동 큐 밖 초안·
 * legacyDraft 는 경고(advisory)만 남긴다. `strictV2` 는 모든 슬러그에 강제한다
 * (`node scripts/check-integrity.mjs --strict-v2`).
 */
export function isAipickApprovalContractTarget(data, strictV2 = false) {
  if (strictV2 === true) return true;
  if (!data || data.draft !== true) return false;
  if (data.noindex === true) return false;
  if (data.automationBuffer === false) return false;
  if (data.legacyDraft === true) return false;
  return true;
}

/**
 * 본문에서 D1 B' 과장·판촉 문구 적중을 찾는다. URL·이미지 마크다운·HTML 태그는
 * 걷어낸 뒤 눈에 보이는 텍스트만 검사한다(계약 문구는 그대로 차단).
 */
export function findAipickPromoWordHits(text) {
  const plain = String(text ?? "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1 ")
    .replace(/https?:\/\/[^\s)"'<>]+/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const re = new RegExp(AIPICK_D1_BPRIME_PROMO_RE.source, "gi");
  const hits = [];
  for (const m of plain.matchAll(re)) {
    const token = m[0].trim();
    if (token && !hits.includes(token)) hits.push(token);
  }
  return hits;
}

// ── Brand aliases / topic query map ────────────────────────────────────────

/** Latin brand → Korean marketplace spellings (so KO keyword matching works). */
const BRAND_KO_ALIASES = {
  breville: ["브레빌"],
  sunbeam: ["선빔"],
  fitbit: ["핏빗"],
  ecovacs: ["에코백스"],
  levoit: ["르베아", "레보이트"],
  samsung: ["삼성", "삼성전자"],
  sony: ["소니"],
  lg: ["엘지"],
  apple: ["애플"],
  anker: ["앵커"],
  jbl: ["제이비엘"],
  bose: ["보스"],
  dyson: ["다이슨"],
  philips: ["필립스"],
  xiaomi: ["샤오미"],
  roborock: ["로보락"],
  dreame: ["드리미"],
  "ultimate ears": ["얼티밋이어"],
  marshall: ["마샬"],
  delonghi: ["드롱기"],
  nespresso: ["네스프레소"],
  tefal: ["테팔"],
  cosori: ["코소리"],
  ninja: ["닌자"],
  shark: ["샤크"],
  // Added 2026-12-25 (#780 model-deep-dive brand/model match guard): Korean
  // marketplace spellings for the brands of the active model-deep-dive posts.
  // Used both for KO model queries and for brand-identity matching.
  bosch: ["보쉬"],
  midea: ["마이디어"],
  duxtop: ["덕스탑"],
  keychron: ["키크론"],
  zojirushi: ["조지루시"],
  eufy: ["유피"],
  caldigit: ["칼디짓"],
  elgato: ["엘가토"],
  "bio bidet": ["바이오비데", "비오비데"],
  // Added 2026-12-25 (#780 webcams alternatives): brands of the verified
  // webcam alternative cards (EMEET S600 · EMEET C950 · AOC AC410). Without
  // these entries the alternatives exception cannot recognise the card's brand.
  emeet: ["이밋"],
  aoc: ["에이오씨"],
};

/** Category terms per topic (used for relevance context; KO + EN). */
/** Common model words → Korean marketplace spellings (relevance + KO queries). */
const WORD_KO_ALIASES = {
  barista: "바리스타",
  express: "익스프레스",
  impress: "임프레스",
  charge: "차지",
  inspire: "인스파이어",
  versa: "버사",
  classic: "클래식",
  fold: "폴드",
  flip: "플립",
  edge: "엣지",
  buds: "버즈",
};

/** Product-line English → Korean marketplace spellings (KO query variants). */
const LINE_KO_ALIASES = {
  galaxy: "갤럭시",
  playstation: "플레이스테이션",
  iphone: "아이폰",
  airpods: "에어팟",
  macbook: "맥북",
  ipad: "아이패드",
  pixel: "픽셀",
  surface: "서피스",
  switch: "스위치",
  xbox: "엑스박스",
};

/** Products that match keywords but are off-intent (e.g. locked student phones). */
const TOPIC_EXCLUDE_TERMS = {
  "budget-smartphones": ["공신폰", "공부폰", "학생폰", "인터넷불가"],
};

/**
 * Korean-language off-intent phrases per topic (matched as substrings against
 * the lowercased product name). Coupang Partners — the first KO provider —
 * returns Korean product names, so English-only blocked terms never catch a
 * Korean accessory listing. Kept in its own table so the EN air-fryers block
 * (PR #31) and this KO block can land as independent changes.
 *
 * air-fryers (live 2026-12-24 KO draft of the Ninja Foodi Dual Zone DZ401
 * deep-dive): the two Coupang listings attached to the article were an
 * "에어프라이어 종이 호일 듀얼존 8.1x5.5인치 Ninja Foodi DZ201 DZ401" paper
 * liner and a "Foodi DZ401 10QT 듀얼존 에어프라이어용 고무 범퍼가 있는 교체용
 * 그릴 팬" — both name Ninja + DZ401, so model mode accepted them.
 *
 * Main-unit words that must NEVER be blocked here: 에어프라이어, 듀얼존, 바스켓,
 * 오븐, 스텐, 대용량, 올스텐, 스테인리스, 로티세리, 전기, 무선. "매트블랙"
 * (matte black colour name) is stripped before the guard in
 * selectRelevantProducts so the bare "매트" accessory term stays usable.
 */
const TOPIC_BLOCKED_TERMS_KO = {
  "air-fryers": [
    // replacement parts and repair components
    "교체", "교체용", "교체품", "교체 부품", "부품", "예비품", "수리",
    "바스켓 교체", "그릴팬", "그릴 팬", "구이망", "석쇠", "스텐망", "거품망",
    "전원코드", "전원 코드", "어댑터", "스위치", "온도조절기", "퓨즈",
    // liners, paper, silicone and mats
    "종이호일", "종이 호일", "호일", "종이", "유산지", "베이킹페이퍼", "베이킹 페이퍼",
    "라이너", "실리콘", "매트",
    // add-on accessories and single-purpose tools
    "액세서리", "악세서리", "악세사리", "트레이", "거치대", "받침대", "범퍼",
    "바스켓 커버", "덮개", "먼지 커버", "케이스", "보관함", "보관 가방",
    "오일스프레이", "오일 스프레이", "분무기", "스프레이",
    "세척솔", "세척 솔", "브러시", "스펀지", "수세미", "세척제", "클리너", "탈취제",
    "자석", "스티커", "냄비받침", "장갑", "집게", "온도계", "탐침",
    "꼬치", "찜기", "스티머", "에그랙", "머핀", "케이크팬", "피자팬",
    "베이킹팬", "베이킹 팬", "건조대", "로티세리 포크",
    // KO accessory titles address the appliance ("에어프라이어용 고무 범퍼 …")
    "에어프라이어용",
    // other machine classes (commercial / vehicle units, not a home fryer)
    "업소용", "영업용", "산업용", "차량용",
    // NOTE: "트레이" and "액세서리" also appear in a few genuine main-unit
    // bundle titles ("에어프라이어 오븐 12L + 4종 악세사리 … 베이킹트레이",
    // 홈플래닛 FM1002). Those are over-blocked on purpose: the guard fails
    // closed, so that draft simply gets no listing this run instead of a wrong
    // accessory card.
  ],
  // Live evidence (2026-12-24 KO draft of 2026-dishwashers-model-deep-dive, the
  // Bosch 800 Series SHPM88Z75N — 24-inch built-in, 16 place settings): the two
  // Coupang cards were "마이디어 자동문열림 … 식기세척기 6인용, 화이트,
  // MDWMT0601W-AE-KR / -WINE-KR, 방문설치" — different brand, capacity and
  // class. [몰리 판정] (issue #780, 2026-12-25 09:50:51 KST) removed them: the
  // category fallback is only for same-size, same-class main units.
  //
  // Full-size words that must NEVER be blocked here: 빌트인, 12인용, 14인용,
  // 16인용, 24인치. Digit-leading place settings ("6인용", "4인용", "2인용")
  // are matched with a digit boundary in containsBlockedTerm so "16인용" /
  // "14인용" / "12인용" never trip the small-size guard.
  dishwashers: [
    // small / compact place-setting classes
    "1인용", "2인용", "3인용", "4인용", "5인용", "6인용",
    "1 인용", "2 인용", "3 인용", "4 인용", "5 인용", "6 인용",
    // countertop, no-install and mini classes (not a 24-inch built-in unit)
    "미니", "카운터탑", "카운터 탑", "무설치", "소형", "탁상",
    // other machine classes (commercial units)
    "업소용", "영업용", "산업용",
  ],
};

/**
 * Off-intent phrases per topic (lowercase; matched on word boundaries against
 * the product name). These share a category word with the topic but are not
 * the main appliance: accessories, spare parts, other machine classes, or
 * look-alikes.
 *
 * Verified against live AliExpress EN results (2026-12-24): e.g. a
 * "5800PSI High Pressure Washer Hose … For Karcher Bosch Lavor Nilfisk" was
 * attached to the Bosch dishwasher deep-dive because the model code "800"
 * matched inside "5800PSI" and "Bosch" matched its compatibility list.
 * "dishwasher safe" items (bowls, racks, towels) are the other big false hit.
 */
const TOPIC_BLOCKED_TERMS = {
  dishwashers: [
    // pressure-washer parts and generic "washers"
    "pressure washer", "high pressure", "high-pressure", "washer hose", "car wash",
    "car washing", "car washer", "karcher", "lavor", "nilfisk", "parkside",
    "foam cannon", "foam gun", "washer lance", "washer nozzle", "washer gun",
    "quick connect", "m22", "adapter", "connector", "nozzle", "hose", "pipe",
    // dishwasher parts, accessories and consumables
    "dishwasher safe", "cutlery basket", "basket", "gasket", "door seal", "seal",
    "valve", "pump", "motor", "board", "pcb", "replacement part", "spare part",
    "repair part", "replacement", "repair", "used", "accessory", "accessories",
    "detergent", "rinse aid", "descaler", "filter", "salt", "tablet",
    "rack", "holder", "organizer", "storage", "container", "basin", "sink",
    "vegetable", "fruit", "chopstick", "soap", "dinnerware", "plate", "bowl",
    "mug", "kettle", "mixer", "frother", "egg", "steamer", "flour", "taco",
    "bottle", "sterilizer", "towel", "brush", "sticker", "toy",
    "cup washer", "glass rinser",
    // other machine classes (restaurant hood machines, USB gadgets)
    "commercial", "industrial", "restaurant", "hotel", "catering", "hood type",
    "hood-type", "ultrasonic", "usb",
  ],
  television: [
    // remotes, stands, brackets, furniture
    "remote", "bracket", "mount", "wall mount", "stand legs", "legs base",
    "tabletop feet", "stand base", "tv stand", "tv cart", "easel", "cabinet",
    "entertainment center", "wall lamp",
    // boards, lights, cables, used parts
    "backlight", "led strip", "led backlight", "strip for", "main board",
    "mainboard", "motherboard", "power board", "logic board", "t-con", "tcon",
    "controller board", "control board", "replacement", "spare part", "repair",
    "tester", "used", "one connect", "cable", "cord", "ribbon",
    // covers, cases, gadgets and look-alikes
    "phone case", "case for", "case cover", "cover", "protector", "tempered glass",
    "screen protector", "sleeve", "dollhouse", "miniature", "toy", "blind box",
    "figure", "ornament", "cosplay", "costume", "sticker", "keychain", "mask",
    "smart glasses", "glasses", "projector", "tv stick", "tv box", "set top box",
    "set-top box", "carplay", "streamer", "chromecast", "fire tv stick", "dongle",
    "antenna", "adapter", "encoder", "kvm", "splitter", "capture card",
    "signage", "advertising", "whiteboard", "digital photo frame", "photo frame",
    "smart mirror", "mirror", "enclosure", "tv cover", "transparent",
    "switcher", "trolley", "photography", "studio",
    "headrest", "car roof", "flip-down", "suv", "vehicle", "for bus", "for rv",
    "nintendo", "switch oled", "for switch",
  ],
  // Live evidence (2026-12-25 publish-slot run 51684491605, 2773910f): the bare
  // EN query "washing machine" re-injected a third-party detergent drawer box
  // and a replacement drain-pump motor into the Samsung WF80H21BDW deep-dive
  // after PR #28 had removed the same mismatch.
  "washing-machines": [
    // pressure / car washers and "washer" look-alikes
    "pressure washer", "high pressure", "high-pressure", "car wash", "car washing",
    "car washer", "karcher", "lavor", "nilfisk", "parkside", "foam cannon", "foam gun",
    "washer lance",
    // spare parts and repair components
    "replacement", "spare part", "repair part", "repair", "parts", "used",
    "drain pump", "pump motor", "pump", "motor", "valve", "gasket", "door seal",
    "hose", "pipe", "nozzle", "filter", "pcb", "board", "bearing", "belt", "clutch",
    "shock absorber", "suspension", "damper", "leveling", "coupling", "switch",
    "sensor", "thermostat", "heater", "capacitor", "inlet", "outlet", "drain",
    // detergent drawer / dispenser and consumables
    "detergent drawer", "drawer box", "dispenser drawer", "dispenser tray", "drawer tray",
    "soap dispenser", "laundry soap", "liquid dispenser", "dispenser",
    "detergent", "softener", "bleach", "cleaner tablet", "cleaning tablet", "descaler",
    "lint catcher", "lint trap", "lint filter", "hair catcher", "tablet", "pod", "powder",
    "sheet",
    // covers, mats, storage helpers and other accessories
    "cover", "protective", "waterproof", "dust cover", "anti vibration", "anti-vibration",
    "vibration pad", "mat", "cushion", "rack", "holder", "basket", "organizer", "storage",
    "container", "box", "bag", "mesh", "laundry ball", "pet hair", "sticker", "toy",
    "trolley", "stand", "shelf",
    // other machine classes and mini gadgets (not a full-size household washer)
    "mini", "portable", "foldable", "folding", "collapsible", "bucket", "turbine",
    "ultrasonic", "usb", "manual", "hand crank", "pedal", "spin dryer", "spin-dryer",
    "shoe", "sneaker", "sock", "underwear", "dishwasher", "sterilizer", "ultraviolet",
    "commercial", "industrial", "laundromat",
    // Live evidence (2026-12-25 publish-slot commit ddbdd64e): PR #29 changed
    // the category query, but the model/category tiers still re-injected
    // fruit/vegetable WASHING MACHINES — "Fully Automatic Citrus Fruit Mango &
    // Vegetable Grading Washing Sorting Machine" and "Fully Automatic
    // Integrated Fruit and Vegetable Washing, Peeling, Drying Production Line
    // Machine". Food-processing "washing machines" are never a home laundry
    // appliance; the required-term guard below rejects them too (no laundry /
    // clothes / drum / washer wording).
    "fruit", "vegetable", "vegetables", "citrus", "mango", "peeling", "sorting",
    "grading", "production line", "meat", "dish", "food processing",
  ],
  // Live evidence (2026-12-25 publish-slot run 51684491605, 2773910f): the bare
  // EN query "refrigerator" re-injected a peptide/insulin vial box and a
  // Pokemon card refrigerator magnet into the Samsung RF29BB8600 deep-dive.
  refrigerators: [
    // medication / lab / skincare boxes
    "peptide", "insulin", "glp-1", "glp1", "ozempic", "vial", "vials", "syringe",
    "medicine", "medication", "drug", "vaccine", "lab", "laboratory",
    "skincare", "cosmetic", "beauty", "makeup", "serum", "cream",
    // magnets, toys, cards and stickers
    "magnet", "magnets", "pokemon", "ptcg", "card", "cards", "card props", "props",
    "blind box", "figure", "doll", "toy", "toys", "sticker", "keychain", "ornament", "gift",
    // Live evidence (2026-12-25 publish-slot commit ddbdd64e): a wall decal
    // ("Good Appetite Wall Decal … Kitchen Restaurant French Quotes … Vinyl
    // Wall Stickers Flower Art Mural") was injected into the RF29BB8600
    // deep-dive because it carried the word "french". Wall/decal listings and
    // fruit/vegetable look-alikes are never a refrigerator.
    "decal", "mural", "wall", "poster", "wall art", "wallpaper", "fruit", "vegetable",
    // organizers, containers, racks and covers
    "organizer", "storage", "container", "box", "basket", "bin", "bins", "rack", "shelf",
    "holder", "tray", "divider", "dispenser", "egg", "jar", "liner", "mat",
    "cover", "dust cover", "handle", "opener", "bag", "mesh",
    // deodorisers, monitors and spare parts
    "deodorizer", "deodorant", "odor", "odour", "baking soda", "charcoal", "freshener",
    "thermometer", "hygrometer", "gauge",
    "replacement", "spare part", "repair part", "repair", "parts", "used",
    "thermostat", "valve", "hinge", "motor", "board", "pcb", "refrigerant",
    "freon", "gasket", "door seal", "seal strip", "filter",
    // NOTE: "compressor" stays allowed — "Inverter Compressor" is a main-unit
    // feature line in genuine French-door refrigerator titles.
    // other machine classes and mini / peltier boxes
    "mini", "car fridge", "car refrigerator", "portable", "cooler", "wine cooler",
    "wine fridge", "beverage cooler", "cosmetic fridge", "skincare fridge", "camping",
    "travel", "commercial", "industrial", "display cabinet", "showcase", "ice cream",
    "chest freezer",
  ],
  // Live evidence (2026-12-24/25 drafts for the Ninja Foodi Dual Zone DZ401
  // deep-dive): the two EN listings attached to the post were accessories, not
  // the fryer — a "Replacement Grille Pan With Rubber Bumpers" and a "Glass
  // Air Fryer Liner With Tray Bowl". Both matched Ninja + DZ401, so model mode
  // needs the same off-intent guard as washing-machines / refrigerators.
  // "basket" / "air fryer" / "dual zone" / "crisper" stay allowed: they are
  // main-unit feature words ("Dual Basket Air Fryer", "Dual Zone").
  "air-fryers": [
    // spare parts and repair components
    "replacement", "spare part", "repair part", "repair", "parts", "used",
    "accessory", "accessories", "accessories kit", "accessory kit",
    "heating element", "fan motor", "motor replacement", "replacement motor",
    "pcb", "board", "thermostat", "thermistor", "fuse", "power cord", "adapter",
    "switch", "replacement knob", "replacement handle",
    // liners, paper, silicone and baking accessories
    "liner", "liners", "parchment", "baking paper", "paper", "foil",
    "silicone", "borosilicate", "tray bowl", "grille pan", "grill pan",
    "replacement pan", "crisper plate", "crisper tray", "drip pan", "drip tray",
    "baking pan", "cake pan", "pizza pan", "muffin cup", "steamer",
    "egg rack", "taco rack", "skewer", "skewers", "dehydrator rack",
    "air fryer rack", "rack for", "toast rack", "basket divider", "divider",
    // bumpers, covers, cleaning, oil sprayers and other small accessories
    "bumper", "bumpers", "rubber feet", "cover", "dust cover", "protective",
    "cleaner", "cleaning brush", "brush", "sponge", "descaler", "degreaser",
    "magnet", "cheat sheet", "sticker", "decal", "oil sprayer", "oil bottle",
    "sprayer", "dispenser", "tongs", "glove", "mitt", "apron",
    "thermometer", "probe", "filter", "charcoal filter", "organizer", "holder",
    "container", "storage", "box", "bag", "shelf", "stand",
    // other machine classes and gadgets (not a household air fryer)
    "commercial", "industrial", "usb",
    // NOTE: "dishwasher safe" is NOT blocked here — it is a common main-unit
    // feature line ("dishwasher-safe basket") and the 2026-12-25 mismatches are
    // already caught by "replacement" / "grille pan" / "bumper" / "liner".
  ],
  // Live evidence (2026-12-25 14:03 replenish draft for the DJI Osmo Action 5
  // Pro deep-dive, 2026-action-cameras-model-deep-dive/en.md): the two EN
  // AliExpress cards attached to the model deep-dive were not the camera — a
  // "Replacement Camera Back Lens For DJI Osmo Action 5 Pro Action Camera Lens
  // Module Repair Parts" ($42.30) and a "DJI Osmo Action Extreme Cold Battery
  // 1950mAh for DJI Osmo Action 3/4/6/5 Pro … Replacement Battery … Spare Parts
  // Accessories" ($44.55). Both named DJI + Osmo + 5 Pro, so the model guard
  // accepted them; action-cameras had no TOPIC_BLOCKED_TERMS entry at all.
  //
  // Review fix (2026-12-25 independent review of PR #44): the first revision
  // also blocked standalone words (battery, batteries, mount, mounts, case,
  // handle, grip, remote, mic, charging, charger, adapter, screw, used, parts,
  // accessory, accessories) and over-blocked genuine DJI combo/bundle titles:
  //   - "… Adventure Combo 4K Action Camera 12h Extended Battery Life With 3
  //     Batteries, 1.5m Extension Rod, Battery Case"
  //   - "… Adventure Combo 4K/120fps Camera Bundle with 3 Batteries"
  //   - "… Standard Combo with Quick Release Adapter Mount"
  //   - "… Vlogging Combo with DJI Mic 2"
  // Only specific accessory/part phrases remain below. The two leaked cards
  // still block via "replacement" + "back lens"/"camera lens"/"lens module"/
  // "repair parts" and "replacement" + "backup battery"/"spare parts".
  //
  // Main-unit words that must NEVER be blocked here: action camera, action cam,
  // osmo, action, combo, standard combo, adventure combo, 4k, waterproof,
  // oled, dual screen, battery, batteries, mount, case, mic, adapter.
  "action-cameras": [
    // spare parts and repair components
    "replacement", "replacement lens", "spare part", "spare parts", "repair part",
    "repair parts", "repair", "lens module", "back lens", "front lens", "camera lens",
    "lens protector", "lens cover", "lens cap", "lens guard", "lens filter", "lens ring",
    // batteries, chargers and power accessories (multi-word phrases only so a
    // genuine "3 Batteries" / "Battery Case" combo title stays selectable)
    "backup battery", "spare battery", "replacement battery", "battery charger", "charging case",
    "charging dock", "docking station",
    // mounts, straps, grips, tripods and selfie sticks ("Adapter Mount" passes)
    "bracket", "clamp", "chest mount", "helmet mount", "strap", "straps",
    "lanyard", "harness", "tripod", "monopod", "selfie stick", "gimbal",
    "floating grip",
    // cases, housings, cages, filters and screen protection
    "housing", "cage", "protector", "screen protector", "tempered glass",
    "protective film", "silicone cover", "dive case", "dive housing",
    "waterproof case", "filter", "nd filter", "cpl filter", "uv filter",
    // remotes, mics and small add-ons
    "remote control", "microphone",
    // bezel frames and carrying bags (live 2026-12-25 16:09 KST publish-slot
    // b10c0686 re-injection after PR #44: "For DJI Osmo Action 5 Pro Main LCD
    // Screen Bezel Frame" $19.39 and "For DJI Osmo Action 3/4/5 pro Storage Bag
    // Sports Camera Shoulder Protection Bag Portable Travel Prevention Handbag
    // Box" $20.30 — both slipped past the first table)
    "bezel", "bezel frame", "screen bezel",
    "storage bag", "carrying bag", "travel bag", "shoulder bag", "protection bag",
    "protective bag", "handbag", "camera bag", "carrying case", "travel case",
  ],
};

/**
 * Universal off-intent guard — parts, compatible/replacement filters and
 * collectible goods that are never a main appliance in ANY topic (#780,
 * 2026-12-25 meta-solo-apartment-essentials-scenario-guide draft):
 * - "Alien Stage Campus AU Acrylic Stand Set Fan Gift Collection" ($3.68) was
 *   attached to the cross-category guide because the collectible title carries
 *   the lane word "fan";
 * - "For For Hisense Air Purifier Filter Compatible KJ400F" ($33.26) was a
 *   compatible filter, not the air purifier body.
 * Applied on top of (never instead of) each topic's own list via
 * topicBlockedTerms(), so genuine main units of every topic stay eligible.
 * Phrase-level only: "filter" alone is a main-unit HEPA feature word ("Air
 * Purifier with HEPA Filter") and "compatible" alone appears in smart features
 * ("compatible with Alexa"), so only part/goods phrases are listed.
 */
const UNIVERSAL_OFF_INTENT_TERMS = [
  // collectible goods and gifts (not appliances)
  "acrylic stand", "acrylic figure", "gift collection", "fan gift",
  "keychain", "blind box", "photocard", "trading card",
  // compatible / replacement filters and consumable parts
  "compatible filter", "filter compatible", "replacement filter", "filter replacement",
  "compatible replacement", "replacement part", "spare part", "repair part", "repair kit",
  // AliExpress duplicated compatible prefix ("For For <brand> …")
  "for for ",
];

/**
 * Compatible-accessory prefix guard: AliExpress accessory and spare-part
 * listings for a device almost always open with "For <brand model> …" ("For
 * DJI Osmo Action 5 Pro Main LCD Screen Bezel Frame", "For Samsung Galaxy S25
 * Ultra Case"). A main unit or an official bundle names the brand first ("DJI
 * Osmo Action 5 Pro Standard Combo", "Ninja Foodi Dual Zone DZ401 Air Fryer"),
 * so a title that starts with "For " is a compatible part, never the body.
 *
 * Live evidence (2026-12-25 16:09 KST publish-slot b10c0686): both cards that
 * were re-injected into 2026-action-cameras-model-deep-dive/en.md opened with
 * "For DJI Osmo Action …". Enforced on EVERY model deep-dive (strict identity
 * mode) and, in category mode, on the topics listed here.
 */
const TOPIC_COMPATIBLE_PREFIX_GUARD = new Set(["action-cameras"]);

/** True when a listing title opens with the compatible-part pattern "For <…>". */
export function isCompatibleAccessoryTitle(productName) {
  return /^\s*for\s+/i.test(String(productName ?? ""));
}

/**
 * Appliance-identity terms: when a topic lists terms for a locale, an EN/ KO
 * listing must contain at least one of them in its title, on top of the
 * blocked-term guard. EN-only evidence (2026-12-25 publish-slot ddbdd64e):
 * - refrigerators: the query word "french" let a "French Quotes" wall decal
 *   through, so the title must say refrigerator / fridge itself.
 * - washing-machines: the fruit/vegetable "Washing Sorting Machine" shared
 *   "washing", so a household washer word must be present (laundry, clothes,
 *   drum, front load, top load, washer, washing machine).
 * KO (Coupang) is left without required terms — its live feed already returns
 * Korean appliance names and the brief only asks for the EN root defence.
 */
const TOPIC_REQUIRED_TERMS = {
  refrigerators: { en: ["refrigerator", "fridge"] },
  "washing-machines": {
    en: ["laundry", "clothes", "drum", "front load", "top load", "washer", "washing machine"],
  },
};

/** Appliances a topic's listings must name, for a locale (empty = no requirement). */
export function topicRequiredTerms(topicId, locale) {
  const id = String(topicId ?? "");
  return TOPIC_REQUIRED_TERMS[id]?.[String(locale ?? "")] ?? [];
}

const TOPIC_CATEGORY_TERMS = {
  television: { ko: ["TV", "텔레비전", "스마트TV"], en: ["tv", "television", "oled", "qled"] },
  refrigerators: { ko: ["냉장고"], en: ["refrigerator", "fridge"] },
  "washing-machines": { ko: ["세탁기"], en: ["washing machine", "drum washing machine"] },
  bidets: { ko: ["비데"], en: ["bidet"] },
  "water-purifiers": { ko: ["정수기"], en: ["water purifier", "purifier"] },
  dishwashers: { ko: ["식기세척기"], en: ["dishwasher"] },
  "flagship-smartphones": { ko: ["스마트폰", "갤럭시", "휴대폰"], en: ["smartphone", "galaxy", "iphone", "5g"] },
  "coffee-machines": { ko: ["커피머신", "커피메이커", "에스프레소", "커피"], en: ["coffee machine", "espresso", "coffee maker", "coffee"] },
  "electric-blankets": { ko: ["전기담요", "전기요", "전기매트", "온열", "담요"], en: ["electric blanket", "heated blanket", "heated throw", "electric throw"] },
  "fitness-trackers": { ko: ["스마트워치", "피트니스", "트래커", "워치"], en: ["fitness tracker", "smartwatch", "activity tracker", "watch"] },
  humidifiers: { ko: ["가습기"], en: ["humidifier"] },
  "gaming-consoles": { ko: ["플레이스테이션", "콘솔", "ps5"], en: ["playstation", "ps5", "console"] },
  "budget-smartphones": { ko: ["스마트폰", "갤럭시", "휴대폰"], en: ["galaxy", "smartphone", "5g"] },
  "air-purifiers": { ko: ["공기청정기"], en: ["air purifier"] },
  "electric-fans": { ko: ["선풍기", "팬"], en: ["fan", "air circulator"] },
  "power-banks": { ko: ["보조배터리", "배터리"], en: ["power bank", "battery"] },
  "bluetooth-speakers": { ko: ["블루투스 스피커", "스피커"], en: ["bluetooth speaker", "speaker"] },
  "budget-monitors": { ko: ["모니터"], en: ["monitor"] },
  // air-fryers: add the main-unit phrases (basket + oven styles) so model mode
  // accepts real fryers and not only titles that happen to say "air fryer".
  "air-fryers": { ko: ["에어프라이어"], en: ["air fryer", "air fryer oven", "dual basket air fryer"] },
  "robot-vacuums": { ko: ["로봇청소기", "청소기"], en: ["robot vacuum", "vacuum"] },
  "wireless-earbuds": { ko: ["이어폰", "이어버드"], en: ["earbuds", "earphones"] },
  // action-cameras: category phrases only — never add model words (osmo,
  // action, 5) here, they are model-identity tokens for buildModelDeepDiveIdentity.
  "action-cameras": { ko: ["액션캠", "액션 카메라"], en: ["action camera", "action cam"] },
};

/** Exclude + off-intent phrases (EN + KO) for a topic, used by the relevance guard. */
export function topicBlockedTerms(topicId) {
  const id = String(topicId ?? "");
  return [
    ...UNIVERSAL_OFF_INTENT_TERMS,
    ...(TOPIC_EXCLUDE_TERMS[id] ?? []),
    ...(TOPIC_BLOCKED_TERMS[id] ?? []),
    ...(TOPIC_BLOCKED_TERMS_KO[id] ?? []),
  ];
}

const TOPIC_SEARCH_QUERIES = {
  "coffee-machines": { ko: "에스프레소 커피머신", en: "espresso coffee machine" },
  "electric-blankets": { ko: "전기담요", en: "electric heated blanket" },
  "fitness-trackers": { ko: "피트니스 스마트워치", en: "fitness tracker smartwatch" },
  humidifiers: { ko: "가습기", en: "humidifier" },
  "gaming-consoles": { ko: "플레이스테이션 5 프로", en: "PlayStation 5 Pro console" },
  "budget-smartphones": { ko: "삼성 갤럭시 스마트폰", en: "Samsung Galaxy smartphone unlocked" },
  "air-purifiers": { ko: "공기청정기", en: "HEPA air purifier" },
  "electric-fans": { ko: "선풍기", en: "tower fan" },
  "power-banks": { ko: "보조배터리", en: "power bank" },
  "bluetooth-speakers": { ko: "블루투스 스피커", en: "portable bluetooth speaker" },
  "budget-monitors": { ko: "컴퓨터 모니터", en: "computer monitor" },
  // EN category query reworked after the 2026-12-25 draft review: the bare
  // "air fryer" query is dominated by liners and replacement parts (the two
  // accessories injected into the DZ401 deep-dive said "Air Fryer" too).
  // "air fryer oven" describes full main appliances only; not live-probed in
  // this change — if AliExpress returns no main unit, EN stays link-free and
  // the publish gate defers the draft. TOPIC_BLOCKED_TERMS is the second guard.
  "air-fryers": { ko: "에어프라이어", en: "air fryer oven" },
  "robot-vacuums": { ko: "로봇청소기", en: "robot vacuum" },
  "wireless-earbuds": { ko: "무선 이어폰", en: "wireless earbuds" },
  "noise-cancelling-headphones": { ko: "노이즈캔슬링 헤드폰", en: "noise cancelling headphones" },
  dehumidifiers: { ko: "제습기", en: "dehumidifier" },
  "space-heaters": { ko: "스페이스 히터", en: "space heater" },
  "rice-cookers": { ko: "전기밥솥", en: "electric rice cooker" },
  "induction-cooktops": { ko: "인덕션", en: "induction cooktop" },
  // EN category queries reworked after the 2026-12-25 publish-slot incident
  // (run 51684491605): the bare "washing machine" / "refrigerator" queries
  // returned a detergent drawer part, a drain-pump motor, a peptide vial box
  // and a Pokemon magnet. These phrases describe full main appliances only
  // (accessories rarely say "fully automatic" or "french door"). They were not
  // re-probed against the live API in this change; if AliExpress returns no
  // main unit, the EN edition stays link-free and the publish gate defers it.
  // TOPIC_BLOCKED_TERMS stays as the second line of defence.
  "washing-machines": { ko: "세탁기", en: "fully automatic washing machine" },
  "cordless-vacuums": { ko: "무선청소기", en: "cordless stick vacuum" },
  laptops: { ko: "노트북", en: "laptop" },
  webcams: { ko: "웹캠", en: "webcam" },
  "mechanical-keyboards": { ko: "기계식 키보드", en: "mechanical keyboard" },
  "portable-ssd": { ko: "포터블 SSD", en: "portable SSD" },
  "usb-c-hubs": { ko: "USB-C 허브", en: "USB-C hub" },
  "tablet-budget": { ko: "태블릿", en: "budget tablet" },
  "smart-home-cameras": { ko: "홈캠", en: "indoor security camera" },
  // EN category query reworked after the 2026-12-25 14:03 replenish draft of
  // 2026-action-cameras-model-deep-dive: the bare "action camera" query (and
  // the exact-model query) returned a replacement back lens and a spare battery
  // for the DJI Osmo Action 5 Pro. "4K action camera" describes full camera
  // bodies better; not live-probed in this change — if AliExpress returns no
  // main unit, EN stays link-free and the publish gate defers the draft.
  // TOPIC_BLOCKED_TERMS is the first line of defence.
  "action-cameras": { ko: "액션캠", en: "4K action camera" },
  "clothes-dryers": { ko: "의류건조기", en: "clothes dryer" },
  "portable-ac": { ko: "이동식 에어컨", en: "portable air conditioner" },
  "window-ac": { ko: "창문형 에어컨", en: "window air conditioner" },
  "air-fryer": { ko: "에어프라이어", en: "air fryer" },
  // EN category queries measured against live AliExpress search (2026-12-24):
  // bare "smart TV" / "dishwasher" return accessories and unrelated items,
  // while these return real TV sets and real built-in dishwashers.
  television: { ko: "스마트 TV", en: "Smart TV 55 inch 4K" },
  refrigerators: { ko: "냉장고", en: "french door refrigerator" },
  bidets: { ko: "비데", en: "bidet toilet seat" },
  "water-purifiers": { ko: "정수기", en: "water purifier" },
  dishwashers: { ko: "식기세척기", en: "built-in dishwasher" },
  "flagship-smartphones": { ko: "삼성 갤럭시 스마트폰", en: "5G smartphone" },
};

/** Meta / cross-category posts: scan title+description+tags for these lanes. */
const META_CATEGORY_LANES = [
  { keys: ["monitor", "모니터", "desk pixels"], ko: "컴퓨터 모니터", en: "computer monitor" },
  { keys: ["fan", "fans", "선풍기", "airflow"], ko: "선풍기", en: "tower fan" },
  { keys: ["purifier", "purifiers", "공기청정기", "filtration"], ko: "공기청정기", en: "HEPA air purifier" },
  { keys: ["power bank", "power banks", "보조배터리", "pocket watts", "banks"], ko: "보조배터리", en: "power bank" },
  { keys: ["speaker", "speakers", "스피커", "audio"], ko: "블루투스 스피커", en: "portable bluetooth speaker" },
  { keys: ["earbud", "earbuds", "이어폰", "earphones"], ko: "무선 이어폰", en: "wireless earbuds" },
  { keys: ["air fryer", "air fryers", "에어프라이어", "quick meal"], ko: "에어프라이어", en: "air fryer" },
  { keys: ["robot vac", "robot vacs", "robot vacuum", "로봇청소기"], ko: "로봇청소기", en: "robot vacuum" },
  { keys: ["humidifier", "humidifiers", "가습기"], ko: "가습기", en: "humidifier" },
  { keys: ["heater", "heaters", "히터", "heating"], ko: "스페이스 히터", en: "space heater" },
];

/**
 * Meta / cross-category topics never get lane-keyword affiliate enrichment
 * (#780, 2026-12-25 몰리 지시 — `meta-solo-apartment-essentials-scenario-
 * benchmark` 원천 차단).
 *
 * A meta topic (`topicId: meta-…`) is a multi-category guide: there is no
 * single main unit or model to match, and META_CATEGORY_LANES builds its
 * queries from generic keywords in the title/description/tags ("fans",
 * "purifiers", "earbuds", "air fryers", "robot vacs", "heating"). Those lane
 * queries attached mismatched appliances and parts to the 2026-12-25 draft:
 *   - EN: "Alien Stage … Acrylic Stand Set Fan Gift Collection", "For For
 *     Hisense Air Purifier Filter Compatible KJ400F"
 *   - KO: "BOSMOO 가정용 리모컨 스탠드 선풍기", "라빌리 MLA023C 펫 공기청정기"
 *
 * Blocked/required terms cannot fix this at the root: a required-term list
 * across six lanes is OR-ed, so a collectible with "fan" in its title would
 * still pass, and a wrong brand / wrong form factor (BOSMOO stand fan vs the
 * article's Vornado 660; 라빌리 pet purifier vs Levoit Core 300) is made of
 * ordinary main-unit words that no blocked list may contain. So the topic is
 * skipped before any partner API call: the draft stays link-free.
 *
 * Policy correction (2026-12-28, selahim_platform#780 issuecomment-8146482089
 * 몰리 정정): 소개·메타 페이지는 제휴 링크 없이 허용한다. `auditAffiliateMonetization`
 * 은 meta 스킵 대상(isMetaTopicAffiliateSkip)의 0-link를 draft/publish 어느
 * 단계에서도 막지 않는다(경고도 남기지 않는다). 링크가 이미 들어 있는 meta 글은
 * 종전대로 D1 B' 검사(상한 2개·상단 고지·rel="sponsored")를 받는다.
 *
 * A scenario-guide post with no registered single-category topic (no
 * TOPIC_SEARCH_QUERIES / TOPIC_CATEGORY_TERMS entry) has no main-unit anchor
 * either — e.g. archived cross-category angles — and is skipped the same way.
 * Single-category scenario guides (topicId `air-purifiers`, `electric-fans`, …)
 * are NOT skipped: they keep their topic query and guards.
 */
export function isMetaTopicAffiliateSkip(data) {
  const topicId = String(data?.topicId ?? "").trim().toLowerCase();
  if (topicId.startsWith("meta-")) return true;
  const profile = String(data?.contentProfile ?? "").trim().toLowerCase();
  if (profile === "scenario-guide" && !TOPIC_SEARCH_QUERIES[topicId] && !TOPIC_CATEGORY_TERMS[topicId]) {
    return true;
  }
  return false;
}

// ── Small utilities ─────────────────────────────────────────────────────────

/** Meaningful 2-letter product words kept alongside digit-bearing model codes. */
const SHORT_LATIN_TOKENS = new Set(["tv"]);

const STOPWORDS = new Set([
  "and", "the", "for", "with", "from", "that", "this", "into", "over", "under",
  "best", "top", "guide", "review", "reviews", "model", "deep", "dive", "dives",
  "comparison", "compare", "cross", "category", "head", "home", "tech", "winter",
  "summer", "spring", "fall", "product", "products", "photo", "photos", "official",
  "image", "images", "price", "prices", "edition", "updated", "check", "checked",
  "new", "vs", "pro", "plus", "the", "a", "an", "of", "in", "on", "to", "by",
  "2024", "2025", "2026", "2027", "how", "what", "why", "is", "are", "was",
  "classic", "mini", "max", "smart", "plus", "ultra", "lite", "gen", "series",
  "set", "kit", "pack", "air", "new", "liter", "cm", "mm", "inch",
  "가이드", "리뷰", "비교", "추천", "최고", "최신", "정리", "안내", "모델", "제품",
]);

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when `phrase` occurs in the (already lowercased) haystack as whole
 * words: "800" must not match "5800PSI", "tv" must not match "cctv" or
 * "outfit". Non-Latin text (Korean) keeps plain substring matching.
 */
function containsPhrase(haystackLower, phrase) {
  const needle = String(phrase ?? "").trim().toLowerCase();
  if (!needle) return false;
  if (!/^[a-z0-9]+(?:[^a-z0-9]+[a-z0-9]+)*$/.test(needle)) {
    return haystackLower.includes(needle);
  }
  const pattern = needle
    .split(/[^a-z0-9]+/)
    .map(escapeRegExp)
    .join("[^a-z0-9]+");
  return new RegExp(`(^|[^a-z0-9])${pattern}([^a-z0-9]|$)`).test(haystackLower);
}

/**
 * Off-intent guard match. Korean terms that start with a digit ("6인용",
 * "2인용") keep substring matching but must not match inside a larger number:
 * "16인용" contains "6인용", "14인용" contains "4인용", "12인용" contains
 * "2인용". A match preceded by another digit is skipped so full-size
 * designations stay allowed.
 */
function containsBlockedTerm(haystackLower, phrase) {
  const needle = String(phrase ?? "").trim().toLowerCase();
  if (!/^\d/.test(needle) || !/[\uac00-\ud7a3]/.test(needle)) {
    return containsPhrase(haystackLower, needle);
  }
  let idx = haystackLower.indexOf(needle);
  while (idx >= 0) {
    if (!/[0-9]/.test(haystackLower[idx - 1] ?? "")) return true;
    idx = haystackLower.indexOf(needle, idx + 1);
  }
  return false;
}

export function tokenize(text) {
  const raw = String(text ?? "").toLowerCase();
  const out = new Set();
  for (const m of raw.matchAll(/[a-z0-9]+/g)) {
    const tok = m[0];
    // Keep short tokens when they carry digits (model numbers: 6, 5, a17, 5g)
    // or are meaningful product words such as "tv".
    if (tok.length < 3 && !/\d/.test(tok) && !SHORT_LATIN_TOKENS.has(tok)) continue;
    if (STOPWORDS.has(tok)) continue;
    out.add(tok);
  }
  for (const m of raw.matchAll(/[\uac00-\ud7a3]{2,}/g)) {
    const tok = m[0];
    if (STOPWORDS.has(tok)) continue;
    out.add(tok);
  }
  return [...out];
}

/**
 * Attribute-safe URL for affiliate hrefs. Unlike escapeHtml it keeps `&` as
 * is: the guardian content-policy repair turns every `&amp;` back into `&`
 * unconditionally, which used to rewrite freshly injected drafts right after
 * the Gemini pre-review and made them "Gemini review stale".
 */
function escapeAttrUrl(value) {
  return String(value ?? "")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAlt(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/[\[\]]/g, "")
    .trim();
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function hostAllowed(url, hosts) {
  const host = hostOf(url);
  if (!host) return false;
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

export function isAffiliateLinkAllowed(url, provider) {
  if (provider && PROVIDER_LINK_HOSTS[provider]) {
    return hostAllowed(url, PROVIDER_LINK_HOSTS[provider]);
  }
  return Object.values(PROVIDER_LINK_HOSTS).some((hosts) => hostAllowed(url, hosts));
}

function isOfficialImageUrlAllowed(url, provider) {
  if (provider && PROVIDER_IMAGE_HOSTS[provider]) {
    return hostAllowed(url, PROVIDER_IMAGE_HOSTS[provider]);
  }
  return Object.values(PROVIDER_IMAGE_HOSTS).some((hosts) => hostAllowed(url, hosts));
}

export function affiliateKeyStatus(env = process.env) {
  const coupang = AFFILIATE_ENV_NAMES.coupang.every((k) => Boolean(String(env?.[k] ?? "").trim()));
  const aliexpress = AFFILIATE_ENV_NAMES.aliexpress.every((k) =>
    Boolean(String(env?.[k] ?? "").trim()),
  );
  return { coupang, aliexpress, any: coupang || aliexpress };
}

export function countAffiliateLinks(text) {
  const matches = String(text ?? "").match(new RegExp(AFFILIATE_LINK_HOST_RE.source, "gi"));
  return matches ? matches.length : 0;
}

export function extractAffiliateLinks(text) {
  const out = [];
  const src = String(text ?? "");
  const re = /(?:href=["']|\]\()?(https?:\/\/(?:link\.coupang\.com|partners\.coupang\.com|s\.click\.aliexpress\.com)\/[^\s)"'<>]+)/gi;
  for (const m of src.matchAll(re)) {
    const url = m[1].replace(/[.,;]+$/, "");
    const provider = hostOf(url).includes("coupang") ? "coupang" : "aliexpress";
    out.push({ url, provider });
  }
  return out;
}

// ── Coupang Partners Open API ───────────────────────────────────────────────

function coupangSignedDate(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    String(now.getUTCFullYear()).slice(-2) +
    p(now.getUTCMonth() + 1) +
    p(now.getUTCDate()) +
    "T" +
    p(now.getUTCHours()) +
    p(now.getUTCMinutes()) +
    p(now.getUTCSeconds()) +
    "Z"
  );
}

function withCoupangLptag(url, lptag) {
  const raw = String(url ?? "").trim();
  const tag = String(lptag ?? "").trim();
  if (!raw || !tag || /[?&]lptag=/i.test(raw)) return raw;
  const sep = raw.includes("?") ? "&" : "?";
  return `${raw}${sep}lptag=${encodeURIComponent(tag)}`;
}

/**
 * Search Coupang Partners products. Returns { ok, wantsKeys, products, error }.
 * Never throws on missing keys or network errors.
 */
export async function searchCoupang(keyword, options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const limit = Math.max(1, Math.min(Number(options.limit ?? 5) || 5, 10));
  const access = String(env.COUPANG_ACCESS_KEY ?? "").trim();
  const secret = String(env.COUPANG_SECRET_KEY ?? "").trim();
  const lptag = String(env.COUPANG_PARTNERS_LPTAG ?? "").trim();
  if (!access || !secret) {
    return { ok: false, wantsKeys: true, products: [], error: "coupang_keys_missing" };
  }
  const query = `keyword=${encodeURIComponent(String(keyword ?? "").trim())}&limit=${limit}`;
  const signedDate = coupangSignedDate(options.now ?? new Date());
  const message = `${signedDate}GET${COUPANG_SEARCH_PATH}${query}`;
  const signature = crypto.createHmac("sha256", secret).update(message).digest("hex");
  const headers = {
    Authorization: `CEA algorithm=HmacSHA256, access-key=${access}, signed-date=${signedDate}, signature=${signature}`,
    "Content-Type": "application/json;charset=UTF-8",
  };
  try {
    const res = await fetchImpl(`${COUPANG_API_HOST}${COUPANG_SEARCH_PATH}?${query}`, { headers });
    if (!res.ok) {
      return { ok: false, wantsKeys: false, products: [], error: `coupang_http_${res.status}` };
    }
    const data = await res.json();
    if (!data || (data.rCode != null && String(data.rCode) !== "0" && String(data.rCode) !== "")) {
      return {
        ok: false,
        wantsKeys: false,
        products: [],
        error: `coupang_rcode:${data?.rCode ?? "unknown"}`,
      };
    }
    const rows = data?.data?.productData ?? [];
    const products = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || typeof row !== "object") continue;
      const name = String(row.productName ?? "").trim();
      const url = withCoupangLptag(String(row.productUrl ?? "").trim(), lptag);
      const image = String(row.productImage ?? "").trim();
      if (!name || !url || !isAffiliateLinkAllowed(url, "coupang")) continue;
      if (!image || !isOfficialImageUrlAllowed(image, "coupang")) continue;
      products.push({
        provider: "coupang",
        id: String(row.productId ?? "").trim(),
        name,
        url,
        image,
        price: Number(row.productPrice) || null,
        currency: "KRW",
        isRocket: Boolean(row.isRocket),
        isFreeShipping: Boolean(row.isFreeShipping),
        categoryName: String(row.categoryName ?? "").trim(),
      });
    }
    return { ok: true, wantsKeys: false, products };
  } catch (error) {
    return {
      ok: false,
      wantsKeys: false,
      products: [],
      error: `coupang_error:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// ── AliExpress affiliate (TOP) API ──────────────────────────────────────────

function aliTimestamp(now = new Date()) {
  const gmt8 = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${gmt8.getUTCFullYear()}-${p(gmt8.getUTCMonth() + 1)}-${p(gmt8.getUTCDate())} ` +
    `${p(gmt8.getUTCHours())}:${p(gmt8.getUTCMinutes())}:${p(gmt8.getUTCSeconds())}`
  );
}

export function aliTopSign(params, appSecret) {
  const parts = Object.keys(params)
    .filter((k) => k !== "sign" && params[k] !== "" && params[k] != null)
    .sort()
    .map((k) => `${k}${params[k]}`)
    .join("");
  return crypto
    .createHash("md5")
    .update(`${appSecret}${parts}${appSecret}`)
    .digest("hex")
    .toUpperCase();
}

/**
 * Search AliExpress affiliate products. Returns { ok, wantsKeys, products, error }.
 */
export async function searchAliexpress(keyword, options = {}) {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const limit = Math.max(1, Math.min(Number(options.limit ?? 5) || 5, 50));
  const appKey = String(env.ALIEXPRESS_APP_KEY ?? "").trim();
  const appSecret = String(env.ALIEXPRESS_APP_SECRET ?? "").trim();
  const trackingId = String(env.ALIEXPRESS_TRACKING_ID ?? "").trim();
  if (!appKey || !appSecret || !trackingId) {
    return { ok: false, wantsKeys: true, products: [], error: "aliexpress_keys_missing" };
  }
  const params = {
    method: ALIEXPRESS_METHOD,
    app_key: appKey,
    timestamp: aliTimestamp(options.now ?? new Date()),
    sign_method: "md5",
    format: "json",
    v: "2.0",
    simplify: "true",
    keywords: String(keyword ?? "").trim(),
    page_no: "1",
    page_size: String(limit),
    tracking_id: trackingId,
    target_currency: "USD",
    target_language: "EN",
  };
  params.sign = aliTopSign(params, appSecret);
  const query = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  try {
    const res = await fetchImpl(`${ALIEXPRESS_API_URL}?${query}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return { ok: false, wantsKeys: false, products: [], error: `aliexpress_http_${res.status}` };
    }
    const data = await res.json();
    if (data?.error_response) {
      const err = data.error_response;
      return {
        ok: false,
        wantsKeys: false,
        products: [],
        error: `aliexpress_error:${err.code ?? err.msg ?? "unknown"}`,
      };
    }
    const root = data?.aliexpress_affiliate_product_query_response ?? data?.resp_result ?? data;
    const resp = root?.resp_result && typeof root.resp_result === "object" ? root.resp_result : root;
    if (resp?.resp_code != null && String(resp.resp_code) !== "200") {
      // AliExpress answers 405 / "The result is empty" for a keyword with no
      // matching products. That is an empty search (the caller moves on to the
      // next query), not an API failure that ends as `api_error`.
      if (String(resp.resp_code) === "405" || /the result is empty/i.test(String(resp.resp_msg ?? ""))) {
        return { ok: true, wantsKeys: false, products: [] };
      }
      return {
        ok: false,
        wantsKeys: false,
        products: [],
        error: `aliexpress_resp_code:${resp.resp_code}`,
      };
    }
    let productsRaw = resp?.result?.products ?? [];
    if (productsRaw && !Array.isArray(productsRaw) && Array.isArray(productsRaw.product)) {
      productsRaw = productsRaw.product;
    }
    if (productsRaw && !Array.isArray(productsRaw) && productsRaw.product) {
      productsRaw = productsRaw.product;
    }
    const products = [];
    for (const row of Array.isArray(productsRaw) ? productsRaw : []) {
      if (!row || typeof row !== "object") continue;
      const name = String(row.product_title ?? "").trim();
      const url = String(row.promotion_link ?? "").trim();
      const image = String(row.product_main_image_url ?? "").trim();
      if (!name || !url || !isAffiliateLinkAllowed(url, "aliexpress")) continue;
      if (!image || !isOfficialImageUrlAllowed(image, "aliexpress")) continue;
      products.push({
        provider: "aliexpress",
        id: String(row.product_id ?? "").trim(),
        name,
        url,
        image,
        price: row.target_sale_price != null ? String(row.target_sale_price) : null,
        currency: String(row.target_sale_price_currency ?? "USD").toUpperCase(),
        originalPrice: row.target_original_price != null ? String(row.target_original_price) : null,
        discount: row.discount != null ? String(row.discount) : "",
        commissionRate: row.commission_rate != null ? String(row.commission_rate) : "",
      });
    }
    return { ok: true, wantsKeys: false, products };
  } catch (error) {
    return {
      ok: false,
      wantsKeys: false,
      products: [],
      error: `aliexpress_error:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

// ── Query building + relevance ──────────────────────────────────────────────

export function brandAliases(brand) {
  const key = String(brand ?? "").trim().toLowerCase();
  if (!key) return [];
  if (BRAND_KO_ALIASES[key]) return BRAND_KO_ALIASES[key];
  const hit = Object.keys(BRAND_KO_ALIASES).find((k) => key.includes(k));
  return hit ? BRAND_KO_ALIASES[hit] : [];
}

// ── Model deep-dive brand/model match guard (fail-closed, #780) ──────────────
//
// [몰리 판정] (issue #780, 2026-12-25 11:47 KST): a model deep-dive article is
// about ONE product. An affiliate card for another brand — or for a different
// model of the same brand (e.g. a single-basket Ninja next to the Dual Zone
// DZ401) — must never be presented as that product. The guard is fail-closed:
// when the target brand/model cannot be confirmed from the post metadata
// (contentProfile, modelPickBrand, modelPickName) no listing is injected.
//
// The existing required-term / blocked-term guards and the D1 B' cap are not
// relaxed in any way; this layer runs in addition to them.

export const MODEL_DEEP_DIVE_PROFILE = "model-deep-dive";

/** True when the post is a single-product model deep-dive (metadata based). */
export function isModelDeepDivePost(data) {
  if (!data || typeof data !== "object") return false;
  if (String(data.contentProfile ?? "").trim().toLowerCase() === MODEL_DEEP_DIVE_PROFILE) return true;
  return Boolean(String(data.modelPickBrand ?? "").trim() && String(data.modelPickName ?? "").trim());
}

/** Brand tokens allowed to identify the target brand (brand + KO aliases + tokens). */
export function brandMatchTokens(brand, excludedTokens = []) {
  const raw = String(brand ?? "").trim();
  if (!raw) return [];
  const excluded = new Set(excludedTokens.map((t) => String(t).toLowerCase()));
  const out = [raw.toLowerCase(), ...brandAliases(raw).map((a) => String(a).toLowerCase())];
  for (const tok of tokenize(raw)) {
    // Generic 3-letter words and category words ("bidet" in Bio Bidet) never
    // count as a standalone brand identity.
    if (tok.length >= 4 && !excluded.has(tok)) out.push(tok);
  }
  return [...new Set(out.filter(Boolean))];
}

/**
 * Model code tokens: digit-bearing tokens of the model name. A distinctive
 * code of 4+ chars ("SHPM88Z75N", "WF80H21BDW") is preferred; otherwise
 * 2+ char codes ("737", "T9"); a single digit ("5 Pro", "Charge 6") is used
 * only when nothing longer exists.
 */
export function extractModelCodeTokens(modelName) {
  const tokens = tokenize(modelName).filter(
    (t) => /\d/.test(t) && !/^(5g|4g|lte|wifi|wi-fi)$/i.test(t),
  );
  // Prefer distinctive alphanumeric codes (SHPM88Z75N, WF80H21BDW): when one
  // exists, a weak series number ("800") is not enough on its own.
  const distinctive = tokens.filter((t) => String(t).length >= 4);
  if (distinctive.length > 0) return [...new Set(distinctive)];
  const multiChar = tokens.filter((t) => String(t).length >= 2);
  return [...new Set(multiChar.length > 0 ? multiChar : tokens)];
}

/**
 * Target brand/model identity for a model-deep-dive post, per locale.
 * Returns null for non-deep-dive posts. `complete` is false when the post is a
 * model deep-dive but lacks modelPickBrand / modelPickName (callers must fail
 * closed).
 */
export function buildModelDeepDiveIdentity(data, locale) {
  if (!isModelDeepDivePost(data)) return null;
  const brand = String(data?.modelPickBrand ?? "").trim();
  const modelName = String(data?.modelPickName ?? "").trim();
  const modelPickId = String(data?.modelPickId ?? "").trim();
  const topicId = String(data?.topicId ?? "").trim();
  if (!brand || !modelName) {
    return {
      complete: false,
      brand,
      modelName,
      modelPickId,
      brandTokens: [],
      modelTokens: [],
      modelTokenGroups: [],
      requireFullModelTokens: false,
      codeTokens: [],
      categoryTerms: [],
    };
  }
  const topicTerms = TOPIC_CATEGORY_TERMS[topicId]?.[locale] ?? [];
  const topicQuery = TOPIC_SEARCH_QUERIES[topicId]?.[locale] ?? "";
  const categoryTerms = [...new Set([...topicTerms, ...(topicQuery ? [topicQuery] : [])])];
  const categoryTokens = categoryTerms.flatMap((term) => String(term).toLowerCase().split(/\s+/));
  const brandTokens = brandMatchTokens(brand, categoryTokens);
  const brandLower = brandTokens.map((t) => String(t).toLowerCase());
  // Model words are kept per-word (word + Korean marketplace alias) so a
  // single-number model can require EVERY model word, not just the digit.
  // e.g. "Charge 6" → [["charge", "차지"], ["6"]].
  const modelTokenGroups = tokenize(modelName)
    .filter((t) => !brandLower.some((b) => b.includes(t)) && !categoryTokens.includes(t))
    .map((t) => [t, ...(WORD_KO_ALIASES[t] ? [WORD_KO_ALIASES[t]] : [])])
    .map((group) => [
      ...new Set(
        group
          .map((t) => String(t).toLowerCase())
          .filter((low) => !brandLower.includes(low) && !categoryTokens.includes(low)),
      ),
    ])
    .filter((group) => group.length > 0);
  const modelTokens = [...new Set(modelTokenGroups.flat())];
  const codeTokens = extractModelCodeTokens(modelName);
  // Single-number models ("Charge 6", "PlayStation 5 Pro"): a lone digit is not
  // an identity of its own. Brand + the digit alone used to pass, so a sibling
  // from the same brand ("Fitbit Charge 5", "Fitbit Inspire 3", or any listing
  // that merely mentions "6") could slip through. Require every model word
  // group (EN word or its KO alias) in addition to the digit (#780 gap ②).
  const requireFullModelTokens =
    codeTokens.length > 0 &&
    codeTokens.every((t) => /^\d$/.test(String(t))) &&
    modelTokenGroups.length > 0;
  return {
    complete: true,
    brand,
    modelName,
    modelPickId,
    brandTokens,
    modelTokens,
    modelTokenGroups,
    requireFullModelTokens,
    codeTokens,
    categoryTerms,
  };
}

/** Other known brand tokens that must never appear on a target-model card. */
function competingBrandTokens(targetBrandTokens) {
  const target = targetBrandTokens.map((t) => String(t).toLowerCase());
  const out = [];
  for (const [key, aliases] of Object.entries(BRAND_KO_ALIASES)) {
    for (const tok of [key, ...aliases]) {
      const low = String(tok).toLowerCase();
      if (!low) continue;
      if (target.includes(low)) continue;
      if (target.some((b) => b.includes(low) || low.includes(b))) continue;
      out.push(low);
    }
  }
  return [...new Set(out)];
}

/** Korean colour names (매트블랙) are not the accessory term 매트. */
function normalizeModelGuardName(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/매트\s*(?=블랙|화이트|그레이|실버|핑크|베이지|그린|네이비|브라운|골드)/g, "");
}

/**
 * Model-code match with an optional regional suffix (DZ401KR = DZ401). Only
 * codes of 4+ chars may take a 2-letter region suffix, so "800" can never
 * swallow another digit run ("5800PSI" stays rejected).
 */
function containsModelCode(haystackLower, code) {
  const needle = String(code ?? "").trim().toLowerCase();
  if (!needle) return false;
  if (containsPhrase(haystackLower, needle)) return true;
  if (needle.length < 4) return false;
  const pattern = `${escapeRegExp(needle)}(?:kr|us|uk|eu|jp|au|ca)`;
  return new RegExp(`(^|[^a-z0-9])${pattern}([^a-z0-9]|$)`).test(haystackLower);
}

/**
 * True when every model word group has at least one alias in the (already
 * normalised) listing name. "Charge 6" needs both a charge/차지 word and the
 * digit 6; "Fitbit Charge 5" and "Fitbit Inspire 3" fail.
 */
function allModelTokenGroupsPresent(nameNorm, groups) {
  if (!Array.isArray(groups) || groups.length === 0) return false;
  return groups.every((group) => group.some((t) => containsPhrase(nameNorm, t)));
}

/**
 * True when a product listing name confirms the target brand AND model of a
 * model deep-dive. A competing known brand in the title always fails.
 */
export function productMatchesModelIdentity(productName, identity) {
  if (!identity || identity.complete !== true) return false;
  const brandTokens = identity.brandTokens ?? [];
  if (brandTokens.length === 0) return false;
  // Compatible-part titles ("For DJI Osmo Action 5 Pro …") are accessories for
  // the target model, never the body itself — fail closed even when brand and
  // model code both match.
  if (isCompatibleAccessoryTitle(productName)) return false;
  const nameNorm = normalizeModelGuardName(productName);
  if (competingBrandTokens(brandTokens).some((t) => containsPhrase(nameNorm, t))) return false;
  if (!brandTokens.some((t) => containsPhrase(nameNorm, t))) return false;
  const codeTokens = identity.codeTokens ?? [];
  if (codeTokens.length > 0) {
    if (!codeTokens.some((t) => containsModelCode(nameNorm, t))) return false;
    // Single-number model (e.g. Fitbit Charge 6): the brand and the digit are
    // not enough — every model word group must also be present (#780 gap ②).
    if (identity.requireFullModelTokens === true) {
      return allModelTokenGroupsPresent(nameNorm, identity.modelTokenGroups ?? []);
    }
    return true;
  }
  const modelTokens = identity.modelTokens ?? [];
  if (modelTokens.length === 0) return false;
  return modelTokens.some((t) => containsPhrase(nameNorm, t));
}

// Topics where the EN model query gains a brand+model-code phrase (#780
// ruling: washing-machines / refrigerators EN had zero brand/model-matching
// listings). This only adds a narrower query; required terms, blocked terms
// and the brand/model match guard stay in force. Not live-probed — if the
// partner API returns nothing the edition stays link-free (fail-closed).
const MODEL_CODE_QUERY_TOPICS = new Set(["washing-machines", "refrigerators"]);

export function buildAffiliateQueries(data, locale) {
  const model =
    data?.modelPickBrand && data?.modelPickName
      ? { brand: String(data.modelPickBrand).trim(), name: String(data.modelPickName).trim() }
      : null;
  const primary = [];
  const fallback = [];
  const topicId = String(data?.topicId ?? "").trim();
  const topicQuery = TOPIC_SEARCH_QUERIES[topicId]?.[locale];

  if (model) {
    const modelQuery = `${model.brand} ${model.name}`.trim();
    if (locale === "ko") {
      const simplified = model.name
        .replace(/\b(5g|4g|lte|wi-fi|wifi)\b/gi, "")
        .replace(/\s+/g, " ")
        .trim();
      let koreanName = simplified;
      for (const [en, ko] of Object.entries(LINE_KO_ALIASES)) {
        koreanName = koreanName.replace(new RegExp(`\\b${en}\\b`, "gi"), ko);
      }
      for (const [en, ko] of Object.entries(WORD_KO_ALIASES)) {
        koreanName = koreanName.replace(new RegExp(`\\b${en}\\b`, "gi"), ko);
      }
      // Korean marketplace spelling first (e.g. 갤럭시 A17, 플레이스테이션 5 Pro).
      if (koreanName && koreanName.toLowerCase() !== model.name.toLowerCase()) {
        primary.push(koreanName);
      }
      primary.push(modelQuery);
      for (const alias of brandAliases(model.brand)) {
        primary.push(`${alias} ${model.name}`.trim());
        primary.push(`${alias} ${simplified}`.trim());
      }
      if (simplified && simplified !== model.name) primary.push(simplified);
    } else {
      primary.push(modelQuery);
      if (topicQuery) {
        // EN: brand + category phrase finds the manufacturer's own listings.
        primary.push(`${model.brand} ${topicQuery}`.trim());
      }
      if (MODEL_CODE_QUERY_TOPICS.has(topicId)) {
        // Brand + distinctive model code ("Samsung WF80H21BDW",
        // "Samsung RF29BB8600"): a brand/model-matching listing title pattern.
        for (const code of extractModelCodeTokens(model.name)) {
          if (String(code).length >= 2) primary.push(`${model.brand} ${String(code).toUpperCase()}`.trim());
        }
      }
    }
    if (model.name && model.name.toLowerCase() !== modelQuery.toLowerCase()) {
      primary.push(model.name);
    }
  }

  if (topicQuery) {
    (model ? fallback : primary).push(topicQuery);
  }

  // Meta / cross-category posts: detect lanes from title/description/tags.
  const text = [data?.title, data?.description, ...(Array.isArray(data?.tags) ? data.tags : [])]
    .join(" ")
    .toLowerCase();
  const metaQueries = [];
  for (const lane of META_CATEGORY_LANES) {
    if (lane.keys.some((k) => text.includes(k))) metaQueries.push(lane[locale]);
  }
  if (metaQueries.length > 0) {
    if (model) fallback.push(...metaQueries);
    else primary.push(...metaQueries);
  }

  // Last resort: title words (skip when model is provided).
  if (!model && primary.length === 0) {
    const titleTokens = tokenize(data?.title ?? "").slice(0, 4);
    if (titleTokens.length >= 2) primary.push(titleTokens.join(" "));
  }

  const dedupe = (arr) => [...new Set(arr.map((s) => String(s ?? "").trim()).filter(Boolean))];
  return { primary: dedupe(primary), fallback: dedupe(fallback) };
}

/**
 * Rank partner-API rows against the query tokens. Only rows whose product
 * name shares a meaningful token with the query (or its brand aliases) pass.
 */
export function selectRelevantProducts(products, query, options = {}) {
  const aliasTokens = (options.aliasTokens ?? []).flatMap((a) => tokenize(a));
  const queryTokens = [...new Set([...tokenize(query), ...aliasTokens])];
  if (queryTokens.length === 0) return [];

  const normList = (arr) =>
    [...new Set((arr ?? []).map((s) => String(s ?? "").trim().toLowerCase()).filter(Boolean))];
  const modelMode = Boolean(options.modelMode);
  // Strict model deep-dive guard (#780): brand + model identity must be
  // confirmed. Enabled by collectProductsForLocale for model-deep-dive posts.
  const requireBrandMatch = Boolean(options.requireBrandMatch) && modelMode;
  const blockedTerms = normList(options.blockedTerms ?? []);
  const requiredTerms = normList(options.requiredTerms ?? []);
  const brandTokens = modelMode
    ? normList([...(options.brandTokens ?? []), ...aliasTokens])
    : [];
  const modelTokens = modelMode ? normList(options.modelTokens ?? []) : [];
  const modelTokenGroups = modelMode
    ? (options.modelTokenGroups ?? []).map((group) => normList(group)).filter((group) => group.length > 0)
    : [];
  const requireFullModelTokens = Boolean(options.requireFullModelTokens) && modelMode;
  const rejectCompatiblePrefix = Boolean(options.rejectCompatiblePrefix);
  const categoryTerms = modelMode ? normList(options.categoryTerms ?? []) : [];
  const codeTokens = modelMode ? normList(options.codeTokens ?? []) : [];
  const countedTokens = new Set([
    ...brandTokens,
    ...modelTokens,
    ...categoryTerms.flatMap((c) => c.split(/\s+/)),
  ]);

  const scored = [];
  products.forEach((product, index) => {
    const nameNorm = String(product.name ?? "").toLowerCase();
    // Korean colour names such as "매트블랙 / 매트 블랙" (matte black — e.g.
    // "필립스 3000 시리즈 에어프라이어 7.2L 매트블랙 NA342/00") describe a
    // main unit, not an air-fryer mat: drop that colour's "매트" before the
    // Korean off-intent guard so the bare "매트" accessory term stays safe.
    const guardNorm = nameNorm.replace(/매트\s*(?=블랙|화이트|그레이|실버|핑크|베이지|그린|네이비|브라운|골드)/g, "");
    // Off-intent guard: accessories, spare parts and look-alike products are
    // dropped before any token matching, however strong the token overlap is.
    if (blockedTerms.some((term) => containsBlockedTerm(guardNorm, term))) return;
    // Compatible-part prefix guard: a title that opens with "For <brand model>"
    // is an accessory for the device, not the device itself.
    if (rejectCompatiblePrefix && isCompatibleAccessoryTitle(product.name)) return;
    // Appliance-identity guard: when the topic requires appliance words in the
    // title (refrigerators → refrigerator/fridge, washing-machines → a home
    // laundry word), listings that do not name the appliance are dropped even
    // if they share a query token ("french", "washing").
    if (requiredTerms.length > 0 && !requiredTerms.some((term) => containsPhrase(guardNorm, term))) return;
    const qHits = queryTokens.filter((tok) => containsPhrase(nameNorm, tok) && !countedTokens.has(tok));

    if (modelMode) {
      const brandHit = brandTokens.some((t) => containsPhrase(nameNorm, t));
      const modelHits = modelTokens.filter((t) => containsPhrase(nameNorm, t));
      const categoryHits = categoryTerms.filter((t) => containsPhrase(nameNorm, t));
      let accept;
      if (requireBrandMatch) {
        // Model deep-dive fail-closed identity guard: the target brand must be
        // on the listing, no competing brand may be there, and the target
        // model code (or a model-line token when the name has no code) must
        // match too. A single-basket sibling or another brand never passes.
        if (!brandHit) return;
        if (competingBrandTokens(brandTokens).some((t) => containsPhrase(nameNorm, t))) return;
        if (codeTokens.length > 0) {
          const codeHit = codeTokens.some((t) => containsModelCode(nameNorm, t));
          if (!codeHit) return;
          // Single-number model (Fitbit Charge 6): the digit alone never
          // passes — every model word group (charge/차지 + 6) must match too
          // (#780 gap ②).
          accept = requireFullModelTokens
            ? allModelTokenGroupsPresent(nameNorm, modelTokenGroups)
            : true;
        } else {
          accept = modelTokens.length > 0 && modelHits.length > 0;
        }
      } else if (codeTokens.length > 0) {
        // Model has a distinctive code (A17, Charge 6, 300S, PS5): it must appear
        // together with brand or category context (blocks random "...6..." items).
        const codeHit = codeTokens.some((t) => containsPhrase(nameNorm, t));
        accept = codeHit && (brandHit || categoryHits.length > 0);
      } else {
        // Model deep-dive: a product needs brand/model/category context.
        // Brand-only hits (e.g. another Fitbit model) need a model or category hit;
        // generic word matches alone ("classic", "300S") are rejected.
        accept =
          (brandHit && (modelHits.length > 0 || categoryHits.length > 0)) ||
          (modelHits.length > 0 && categoryHits.length > 0);
      }
      if (!accept) return;
      const score =
        (brandHit ? 6 : 0) + modelHits.length * 4 + categoryHits.length * 3 + qHits.length;
      scored.push({ product, score, index });
      return;
    }

    // Category / meta query: require at least one meaningful query-token hit.
    if (qHits.length === 0) return;
    scored.push({ product, score: qHits.length, index });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((s) => s.product);
}

function formatPrice(product, locale) {
  if (product.provider === "coupang") {
    const n = Number(product.price);
    if (!Number.isFinite(n) || n <= 0) return "";
    return `${new Intl.NumberFormat("ko-KR").format(n)}원`;
  }
  const price = String(product.price ?? "").trim();
  if (!price) return "";
  return product.currency === "USD" ? `$${price}` : `${price} ${product.currency}`;
}

function kstDateParts(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  const y = kst.getUTCFullYear();
  const m = kst.getUTCMonth() + 1;
  const d = kst.getUTCDate();
  const monthEn = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ][m - 1];
  return { iso: `${y}-${p(m)}-${p(d)}`, en: `${d} ${monthEn} ${y}`, ko: `${y}년 ${m}월 ${d}일` };
}

function buildDisclosure(locale, providers, dates) {
  const uniq = [...new Set(providers)];
  if (locale === "ko") {
    const names = uniq.map((p) => PROVIDER_LABELS[p]?.ko ?? p).join("·");
    return `> **제휴 고지:** 이 글에는 ${names} 제휴(어필리에이트) 링크가 포함되어 있으며, 링크를 통해 구매하시면 추가 비용 없이 AI Pick & Report가 일정액의 수수료를 받을 수 있습니다. 아래 제품 정보와 공식 상품 이미지는 ${dates.ko} 제휴 API에서 조회한 판매 목록이며 가격·재고는 수시로 바뀝니다. 제품 선정은 수수료율이 아니라 공개 스펙과 표시 가격을 기준으로 했습니다.`;
  }
  const names = uniq.map((p) => PROVIDER_LABELS[p]?.en ?? p).join(" and ");
  return `> **Affiliate disclosure:** This article includes ${names} affiliate links. If you buy through them, AI Pick & Report may earn a commission at no extra cost to you. The product listings and official product images below were retrieved from the partner APIs on ${dates.en}; prices and availability change often. Product selection follows published specs and listed prices — not commission rates.`;
}

function buildProductSection(locale, products, data, dates) {
  const providerNames = [...new Set(products.map((p) => PROVIDER_LABELS[p.provider]?.[locale] ?? p.provider))];
  const modelName = data?.modelPickName ? String(data.modelPickName).trim() : "";
  const brand = data?.modelPickBrand ? String(data.modelPickBrand).trim() : "";
  const headingModel = modelName ? `${brand} ${modelName}`.trim() : "";

  const lines = [];
  if (locale === "ko") {
    lines.push(headingModel ? `## 구매 정보: ${headingModel}` : "## 추천 제품 구매 정보");
    lines.push("");
    lines.push(
      `아래 목록은 ${dates.ko} ${providerNames.join("·")} 제휴 API에서 실제로 조회된 판매 상품입니다. 가격·재고·할인율은 수시로 바뀌니 구매 전 판매 페이지에서 확인하세요.`,
    );
    lines.push("");
  } else {
    lines.push(headingModel ? `## Where to buy: ${headingModel}` : "## Where to buy: products in this guide");
    lines.push("");
    lines.push(
      `These listings were returned by the ${providerNames.join(" / ")} affiliate APIs on ${dates.en}. Prices, stock and discounts change often — confirm on the retailer page before buying.`,
    );
    lines.push("");
  }

  products.forEach((product, idx) => {
    const price = formatPrice(product, locale);
    const providerLabel = PROVIDER_LABELS[product.provider]?.[locale] ?? product.provider;
    const title = locale === "ko"
      ? `${product.name}${price ? ` — ${price}` : ""}`
      : `${product.name}${price ? ` — ${price}` : ""}`;
    lines.push(`### ${String(idx + 1)}. ${title}`);
    lines.push("");
    const altSuffix = locale === "ko"
      ? `(${providerLabel} API 공식 상품 이미지)`
      : `— official ${PROVIDER_LABELS[product.provider]?.en ?? product.provider} listing image`;
    let alt = escapeAlt(`${product.name} ${altSuffix}`);
    if (locale === "en" && /[\uac00-\ud7a3\u4e00-\u9fff]/.test(alt)) {
      alt = escapeAlt(`Official product listing ${product.id || ""} — ${PROVIDER_LABELS[product.provider]?.en ?? product.provider} affiliate image`);
    }
    lines.push(`![${alt}](${product.image})`);
    lines.push("");
    const linkLabel = locale === "ko"
      ? (product.provider === "coupang" ? "쿠팡에서 현재 가격 보기 →" : "알리익스프레스에서 현재 가격 보기 →")
      : (product.provider === "coupang" ? "Check the current price on Coupang →" : "Check the current price on AliExpress →");
    lines.push(
      `<p><a href="${escapeAttrUrl(product.url)}" target="_blank" rel="sponsored nofollow noopener"><strong>${linkLabel}</strong></a></p>`,
    );
    lines.push("");
  });

  return lines.join("\n").trim();
}

function replaceOrPrependDisclosure(body, disclosure) {
  const lines = body.split("\n");
  const disclosureRe = /^>\s*\*\*(?:Affiliate disclosure|제휴 고지)\s*:?\*\*/i;
  for (let i = 0; i < Math.min(lines.length, 30); i += 1) {
    if (disclosureRe.test(lines[i].trim())) {
      lines[i] = disclosure;
      return lines.join("\n");
    }
  }
  // Insert before the first ## heading (after any leading blockquote/intro).
  const h2Index = lines.findIndex((l) => /^##\s+/.test(l));
  if (h2Index >= 0) {
    const before = lines.slice(0, h2Index).join("\n").trim();
    const after = lines.slice(h2Index).join("\n");
    return `${before ? `${before}\n\n` : ""}${disclosure}\n\n${after}`;
  }
  return `${disclosure}\n\n${body}`;
}

function insertSectionBeforeFaq(body, section) {
  const lines = body.split("\n");
  const isFaq = (l) => /^##\s+(FAQ|자주 묻는 질문)\s*$/i.test(l.trim());
  const isRelated = (l) => /^##\s+(Related guides|관련 가이드)\s*$/i.test(l.trim());
  let idx = lines.findIndex(isFaq);
  if (idx < 0) idx = lines.findIndex(isRelated);
  if (idx >= 0) {
    const before = lines.slice(0, idx).join("\n").replace(/\s+$/, "");
    const after = lines.slice(idx).join("\n");
    return `${before}\n\n${section}\n\n${after}`;
  }
  return `${body.replace(/\s+$/, "")}\n\n${section}`;
}

function readLocale(rootDir, slug, locale) {
  const file = path.join(rootDir, "content", "posts", slug, `${locale}.md`);
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, "utf8");
  const parsed = matter(raw);
  return { file, data: parsed.data, content: parsed.content.trim() };
}

function writeLocale(entry, data, content) {
  fs.writeFileSync(entry.file, matter.stringify(content, data), "utf8");
}

// ── Enrichment ──────────────────────────────────────────────────────────────

async function searchForProvider(provider, keyword, options) {
  if (provider === "coupang") return searchCoupang(keyword, options);
  return searchAliexpress(keyword, options);
}

async function collectProductsForLocale(locale, data, options) {
  const env = options.env ?? process.env;
  const status = affiliateKeyStatus(env);
  const providerOrder = locale === "ko" ? ["coupang", "aliexpress"] : ["aliexpress"];
  // D1 B' upper bound: never inject more than 2 affiliate listings per edition
  // (was 3 for non-model profiles, which produced a 3-link post on 2026-12-24).
  const maxProducts = AIPICK_D1_BPRIME_MAX_AFFILIATE_LINKS;
  const { primary, fallback } = buildAffiliateQueries(data, locale);
  const collected = [];
  const seenUrls = new Set();
  const seenIds = new Set();
  const errors = [];
  let usedFallback = false;
  let anyCallSucceeded = false;

  // Meta / cross-category topics: no lane-keyword enrichment at all (#780).
  // Runs before any partner API call so no META_CATEGORY_LANES query is sent.
  if (isMetaTopicAffiliateSkip(data)) {
    return { products: [], reason: "skipped_meta_topic", errors, usedFallback };
  }

  // Model deep-dive brand/model match guard (#780): fail closed when the
  // target identity is missing, and enforce identity on EVERY tier below
  // (including the category-query fallback — no cross-brand fallback).
  const modelDeepDive = isModelDeepDivePost(data);
  const modelIdentity = modelDeepDive ? buildModelDeepDiveIdentity(data, locale) : null;
  if (modelDeepDive && (!modelIdentity || modelIdentity.complete !== true)) {
    return { products: [], reason: "model_identity_missing", errors, usedFallback };
  }
  const strictModel = Boolean(modelDeepDive && modelIdentity?.complete === true);

  // Try one provider at a time (KO: Coupang then AliExpress; EN: AliExpress).
  // Within a provider: model/brand queries first, then category fallback only
  // when the primary tier found nothing relevant — prevents category noise
  // like a rival brand sneaking in when an exact model listing already exists.
  const tiers = [primary, fallback];
  for (const provider of providerOrder) {
    if (!status[provider]) continue;
    let providerFound = false;
    for (let ti = 0; ti < tiers.length && collected.length < maxProducts; ti += 1) {
      const tier = tiers[ti];
      if (ti > 0 && providerFound) break;
      if (ti > 0 && tier.length > 0) usedFallback = true;
      for (const query of tier) {
        if (collected.length >= maxProducts) break;
        const res = await searchForProvider(provider, query, {
          env,
          fetchImpl: options.fetchImpl,
          limit: 10,
          now: options.now,
        });
        if (!res.ok) {
          if (!res.wantsKeys) errors.push(`${provider}:${res.error}`);
          continue;
        }
        anyCallSucceeded = true;
        const hasModel = Boolean(data?.modelPickBrand && data?.modelPickName);
        // A model deep-dive is strict on every tier: the category fallback only
        // widens the search query, never the brand/model identity.
        const modelMode = strictModel || (hasModel && ti === 0);
        const brandTokens = strictModel
          ? modelIdentity.brandTokens
          : hasModel
            ? [data.modelPickBrand, ...brandAliases(data.modelPickBrand)].flatMap((b) => [b, ...tokenize(b)])
            : [];
        const topicTerms = TOPIC_CATEGORY_TERMS[String(data?.topicId ?? "")]?.[locale] ?? [];
        const blockedTerms = topicBlockedTerms(data?.topicId);
        const requiredTerms = topicRequiredTerms(data?.topicId, locale);
        const categoryTerms = strictModel
          ? modelIdentity.categoryTerms
          : modelMode
            ? [...topicTerms, ...(TOPIC_SEARCH_QUERIES[String(data?.topicId ?? "")]?.[locale] ? [TOPIC_SEARCH_QUERIES[String(data?.topicId ?? "")][locale]] : [])]
            : [];
        const categoryTokens = categoryTerms.flatMap((term) => term.toLowerCase().split(/\s+/));
        const modelTokens = strictModel
          ? modelIdentity.modelTokens
          : modelMode
            ? [
                ...new Set(
                  tokenize(data.modelPickName)
                    .filter(
                      (t) =>
                        !brandTokens.some((b) => b.toLowerCase().includes(t)) &&
                        !categoryTokens.includes(t),
                    )
                    .flatMap((t) => [t, ...(WORD_KO_ALIASES[t] ? [WORD_KO_ALIASES[t]] : [])]),
                ),
              ]
            : [];
        const codeTokens = strictModel
          ? modelIdentity.codeTokens
          : modelMode
            ? modelTokens.filter((t) => /\d/.test(t) && !/^(5g|4g|lte|wifi|wi-fi)$/.test(t))
            : [];
        const aliasTokens = provider === "coupang" ? brandAliases(data?.modelPickBrand ?? "") : [];
        const ranked = selectRelevantProducts(res.products, query, {
          aliasTokens,
          modelMode,
          brandTokens,
          modelTokens,
          modelTokenGroups: strictModel ? modelIdentity.modelTokenGroups : [],
          requireFullModelTokens: strictModel && modelIdentity.requireFullModelTokens === true,
          codeTokens,
          categoryTerms,
          blockedTerms,
          requiredTerms,
          requireBrandMatch: strictModel,
          rejectCompatiblePrefix:
            strictModel || TOPIC_COMPATIBLE_PREFIX_GUARD.has(String(data?.topicId ?? "").trim()),
        });
        const perQueryCap =
          (locale === "en" && modelMode) || (!hasModel && primary.length > 1) ? 1 : maxProducts;
        let takenThisQuery = 0;
        for (const product of ranked) {
          if (collected.length >= maxProducts || takenThisQuery >= perQueryCap) break;
          const idKey = `${product.provider}:${product.id}`;
          if (seenUrls.has(product.url) || (product.id && seenIds.has(idKey))) continue;
          seenUrls.add(product.url);
          if (product.id) seenIds.add(idKey);
          collected.push(product);
          takenThisQuery += 1;
          providerFound = true;
        }
      }
    }
    if (collected.length > 0) break; // first provider that yields wins for this locale
  }

  if (!status.coupang && !status.aliexpress) {
    return { products: [], reason: "skipped_no_keys", errors, usedFallback };
  }
  if (!anyCallSucceeded) {
    return { products: [], reason: "api_error", errors, usedFallback };
  }
  if (collected.length === 0) {
    return { products: [], reason: "no_relevant_products", errors, usedFallback };
  }
  return { products: collected, reason: "ok", errors, usedFallback };
}

/**
 * Enrich one draft/post with official affiliate product links + images.
 *
 * @param {string} slug
 * @param {{ rootDir?: string, env?: NodeJS.ProcessEnv, fetchImpl?: Function, now?: Date, force?: boolean }} [options]
 * @returns {Promise<{status: string, slug: string, locales?: object, errors?: string[]}>}
 */
export async function enrichPostWithAffiliateProducts(slug, options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const en = readLocale(rootDir, slug, "en");
  const ko = readLocale(rootDir, slug, "ko");
  if (!en || !ko) {
    return { status: "missing_files", slug, message: "en.md / ko.md not found" };
  }

  // Only skip when BOTH editions already carry links. A draft can end up with
  // links in one edition only (e.g. KO got Coupang listings while the EN
  // AliExpress search came back empty); the missing edition must stay
  // eligible for a retry on later runs.
  const enLinks = countAffiliateLinks(en.content);
  const koLinks = countAffiliateLinks(ko.content);
  if (enLinks > 0 && koLinks > 0 && !options.force) {
    return { status: "already_present", slug, links: enLinks + koLinks };
  }

  // Meta / cross-category topics: skip lane-keyword enrichment at the source
  // (#780). Checked after already_present so a linked meta post is untouched,
  // and regardless of `force` — the guard is a policy, not a retry flag.
  if (isMetaTopicAffiliateSkip(en.data ?? {})) {
    return {
      status: "skipped_meta_topic",
      slug,
      message: "meta/cross-category topic — affiliate lane enrichment skipped (#780)",
    };
  }

  const status = affiliateKeyStatus(options.env ?? process.env);
  if (!status.any) {
    return { status: "skipped_no_keys", slug };
  }

  const meta = en.data ?? {};
  const dates = kstDateParts(options.now ?? new Date());
  const results = {};
  const errors = [];

  for (const [locale, entry] of [["en", en], ["ko", ko]]) {
    if (!options.force && countAffiliateLinks(entry.content) > 0) {
      results[locale] = { status: "already_present", count: countAffiliateLinks(entry.content) };
      continue;
    }
    const picked = await collectProductsForLocale(locale, meta, options);
    errors.push(...picked.errors);
    if (picked.products.length === 0) {
      results[locale] = { status: picked.reason, count: 0 };
      continue;
    }

    const section = buildProductSection(locale, picked.products, meta, dates);
    const disclosure = buildDisclosure(
      locale,
      picked.products.map((p) => p.provider),
      dates,
    );
    let body = insertSectionBeforeFaq(entry.content, section);
    body = replaceOrPrependDisclosure(body, disclosure);
    const data = { ...entry.data, updatedAt: new Date().toISOString() };
    writeLocale(entry, data, body);
    results[locale] = {
      status: "enriched",
      count: picked.products.length,
      providers: [...new Set(picked.products.map((p) => p.provider))],
      usedFallback: picked.usedFallback,
      productIds: picked.products.map((p) => `${p.provider}:${p.id}`),
    };
  }

  const enrichedAny = Object.values(results).some((r) => r.status === "enriched");
  return {
    status: enrichedAny ? "enriched" : results.en?.status ?? "no_relevant_products",
    slug,
    locales: results,
    errors: [...new Set(errors)],
  };
}

/**
 * Replace a stock cover (Pexels/Pixabay/Unsplash) with the first official
 * partner product image already present in the post body. Used for live
 * posts that were published before affiliate enrichment existed.
 */
export async function refreshCoverFromAffiliateProduct(slug, options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const en = readLocale(rootDir, slug, "en");
  const ko = readLocale(rootDir, slug, "ko");
  if (!en || !ko) return { status: "missing_files", slug };

  const provider = String(en.data?.coverImageProvider ?? "").toLowerCase();
  if (
    !options.force &&
    (provider === "coupang-partners" || provider === "aliexpress-affiliate" || provider === "press-kit")
  ) {
    return { status: "already_official", slug, provider };
  }

  const bodyImageRe = /!\[([^\]]+)\]\((https?:\/\/(?:ads-partners\.coupang\.com|ae-pic-a1\.aliexpress-media\.com|alicdn\.com|aliexpress-media\.com)\/[^)\s]+)\)/;
  const koMatch = ko.content.match(bodyImageRe);
  const enMatch = en.content.match(bodyImageRe);
  if (!koMatch && !enMatch) return { status: "no_affiliate_image", slug };

  const { fetchAffiliateBodyCover } = await import("./cover-image.mjs");
  const brand = String(en.data?.modelPickBrand ?? "").trim();
  const name = String(en.data?.modelPickName ?? "").trim();
  const latinModel = [brand, name].filter(Boolean).join(" ").trim();
  const brandNeedles = [brand, ...brandAliases(brand)]
    .map((b) => String(b ?? "").trim().toLowerCase())
    .filter(Boolean);
  const koAltRaw = koMatch ? koMatch[1].trim() : "";
  const enAltRaw = enMatch ? enMatch[1].trim() : "";

  // Prefer the Korean Coupang listing when it names the focus brand/model
  // (e.g. exact Breville machine / Fitbit Charge 6); otherwise use the EN
  // AliExpress listing (e.g. an actual Sunbeam heated throw).
  const koMentionsBrand = brandNeedles.some((b) => koAltRaw.toLowerCase().includes(b));
  const enMentionsBrand = brandNeedles.some((b) => enAltRaw.toLowerCase().includes(b));
  let chosen = koMatch;
  if (koMatch && enMatch) {
    if (!koMentionsBrand && enMentionsBrand) chosen = enMatch;
  } else if (!koMatch) {
    chosen = enMatch;
  }
  const chosenUrl = chosen[2];
  const fromAli = /aliexpress-media|alicdn/.test(chosenUrl);

  const modelPick = brand && name ? { primary: { brand, name, id: en.data?.modelPickId } } : undefined;
  const ctx = {
    title: en.data?.title,
    tags: en.data?.tags,
    imageSearchKeywords: en.data?.imageSearchKeywords,
    topicId: en.data?.topicId,
    contentProfile: en.data?.contentProfile,
    modelPick,
  };
  const meta = await fetchAffiliateBodyCover(slug, ctx, {
    rootDir,
    affiliateImageUrl: chosenUrl,
  });
  if (!meta?.coverImage) return { status: "download_failed", slug };

  const koLabel = fromAli ? "알리익스프레스" : "쿠팡 파트너스";
  const enLabel = fromAli ? "AliExpress" : "Coupang Partners";
  const koProduct = koAltRaw.replace(/\s*\([^)]*공식 상품 이미지\)\s*$/, "").trim();
  const enProduct = enAltRaw
    .replace(/\s*[—(-]?\s*official\s+[^)]*(listing image|product image)\)?\s*$/i, "")
    .trim();
  const koTopicWord = TOPIC_SEARCH_QUERIES[String(en.data?.topicId ?? "")]?.ko ?? "";
  const enTopicWords = TOPIC_SEARCH_QUERIES[String(en.data?.topicId ?? "")]?.en ?? "";

  let enAlt;
  let koAlt;
  if (fromAli) {
    enAlt = `${enProduct || latinModel} — official ${enLabel} listing image`;
    koAlt = `${koTopicWord ? `${koTopicWord} ` : ""}${koLabel} 공식 상품 이미지: ${enProduct || latinModel}`;
  } else {
    enAlt = `${latinModel || "Product"}${enTopicWords ? ` ${enTopicWords}` : ""} official ${enLabel} product photo`;
    koAlt = `${koProduct || latinModel} — ${koLabel} 공식 상품 이미지`;
  }
  // Include the Latin focus model for the model-deep-dive cover gate.
  if (latinModel && /[a-z]/i.test(latinModel) && !koAlt.toLowerCase().includes(latinModel.toLowerCase())) {
    koAlt = `${koAlt} (${latinModel})`;
  }
  enAlt = enAlt.replace(/\s+/g, " ").slice(0, 190).trim();
  koAlt = koAlt.replace(/\s+/g, " ").slice(0, 190).trim();

  const now = new Date().toISOString();
  for (const [entry, alt, altKo] of [
    [en, enAlt, koAlt],
    [ko, koAlt, koAlt],
  ]) {
    const data = {
      ...entry.data,
      coverImage: meta.coverImage,
      coverImageAlt: alt,
      coverImageAltKo: altKo,
      coverImageCredit: meta.coverImageCredit,
      coverImageProvider: meta.coverImageProvider,
      coverImageAssetId: meta.coverImageAssetId,
      coverImageSourceUrl: meta.coverImageSourceUrl,
      updatedAt: now,
    };
    writeLocale(entry, data, entry.content);
  }
  return {
    status: "refreshed",
    slug,
    coverImage: meta.coverImage,
    provider: meta.coverImageProvider,
    coverImageAlt: enAlt,
    coverImageAltKo: koAlt,
  };
}

// ── Model deep-dive affiliate card audit (fail-closed) ──────────────────────

/** Split a markdown body into H2 sections (the intro becomes heading ""). */
function splitH2Sections(body) {
  const sections = [];
  let current = { heading: "", lines: [] };
  for (const line of String(body ?? "").split("\n")) {
    if (/^##\s+/.test(line)) {
      sections.push(current);
      current = { heading: line.replace(/^##\s+/, "").trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);
  return sections.map((s) => ({ heading: s.heading, text: s.lines.join("\n") }));
}

/**
 * True only for an H2 heading that marks the section as an alternatives block
 * ("대안", "대체 제품", "다른 선택", "Alternatives"). A generic "구매 정보" /
 * "Where to buy" heading is never an alternatives section.
 */
export function isExplicitAlternativesHeading(heading) {
  const h = String(heading ?? "").trim();
  if (!h) return false;
  return (
    /(?:^|[^a-z])alternatives?(?:[^a-z]|$)/i.test(h) ||
    /대안|대체\s*(?:제품|모델|기기|선택|매물)|다른\s*(?:선택|제품|모델)/.test(h)
  );
}

/** Affiliate link occurrence (href, markdown or bare URL) inside a section. */
const AFFILIATE_LINK_OCCURRENCE_RE =
  /https?:\/\/(?:link\.coupang\.com|partners\.coupang\.com|s\.click\.aliexpress\.com)\/[^\s)"'<>]*/gi;

/** Markdown image inside a card: ![alt](url). */
const CARD_IMAGE_RE = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;

/** Card name from a markdown heading: "1. Name — price" → "Name". */
function cleanCardHeadingName(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/^\d+\.\s+/, "")
    .replace(/\s+—\s+[^—]*$/, "")
    .trim();
}

/** Card name from an affiliate image alt: drops the provider suffix. */
function cleanCardAltName(alt) {
  return String(alt ?? "")
    .trim()
    .replace(/\s*—\s*official\s+.*$/i, "")
    .replace(/\s*\([^)]*(?:공식\s*(?:상품\s*)?이미지|official\s+(?:product\s+)?image|official\s+image\s+via)[^)]*\)\s*$/i, "")
    .replace(/\s+official\s+image\s+via\s+.*$/i, "")
    .trim();
}

/** True for the generic fallback alt that carries no product identity. */
function isGenericCardAlt(alt) {
  const raw = String(alt ?? "").trim();
  return /^official\s+product\s+listing\b/i.test(raw) || /^공식\s*(?:상품\s*)?이미지/.test(raw);
}

/**
 * One entry per affiliate link occurrence in a section, carrying the product
 * card name that owns that link.
 *
 * Card evidence is read from the lines between the previous affiliate link
 * and this one: a card heading (#### / ###), the affiliate image alt, or the
 * legacy bold product line ("**Name** — price"). A new heading starts a new
 * card and drops the previous card's evidence; an affiliate image alt outranks
 * the heading (the alt is the listing's own product name, so a prose ###
 * subheading above a legacy card is no longer mistaken for the card name).
 *
 * A link with no card evidence of its own gets `name: null` — the caller fails
 * closed (#780 gap ①: a bare affiliate link mixed into a section that already
 * has a valid card heading used to escape inspection entirely).
 */
function extractAffiliateLinkCards(sectionText) {
  const lines = String(sectionText ?? "").split("\n");
  const cards = [];
  let evidence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    // The H2 section heading itself is not card evidence.
    if (i === 0 && /^##\s+/.test(trimmed)) continue;
    if (/^####\s+/.test(trimmed)) {
      const name = cleanCardHeadingName(trimmed.replace(/^####\s+/, ""));
      evidence = name ? { name, source: "heading4", rank: 3 } : null;
    } else if (/^###\s+/.test(trimmed)) {
      const name = cleanCardHeadingName(trimmed.replace(/^###\s+/, ""));
      evidence = name ? { name, source: "heading3", rank: 2 } : null;
    }
    for (const m of trimmed.matchAll(CARD_IMAGE_RE)) {
      if (!/coupang|aliexpress/i.test(m[2])) continue;
      const alt = cleanCardAltName(m[1]);
      if (alt && !isGenericCardAlt(alt) && (!evidence || evidence.rank < 4)) {
        evidence = { name: alt, source: "alt", rank: 4 };
      }
    }
    // Legacy bold-card format: "**Product name** — 123,000원 …". Label-style
    // bolds such as "**Strengths:** …" have no dash and never match.
    const bold = trimmed.match(/^\*\*([^*\n]+)\*\*\s*[—–-]\s*/);
    if (bold) {
      const name = String(bold[1]).trim().replace(/[:：]$/, "");
      if (name && !evidence) evidence = { name, source: "bold", rank: 1 };
    }
    const linkCount = [...line.matchAll(AFFILIATE_LINK_OCCURRENCE_RE)].length;
    for (let k = 0; k < linkCount; k += 1) {
      cards.push(evidence ?? { name: null, source: null, rank: 0 });
      evidence = null;
    }
  }
  return cards;
}

/** Known brands detected in a product name ({ key, tokens }). */
function knownBrandsInName(name) {
  const norm = normalizeModelGuardName(name);
  const found = [];
  for (const [key, aliases] of Object.entries(BRAND_KO_ALIASES)) {
    const tokens = [key, ...aliases];
    if (tokens.some((t) => containsPhrase(norm, t))) found.push({ key, tokens });
  }
  return found;
}

/**
 * The alternatives exception requires the visible section text to name the
 * card's brand; when the brand cannot be determined or is not named there it
 * fails closed (false).
 */
function alternativesSectionNamesCardBrand(sectionText, cardName) {
  // Prose only: the card's own heading/image/alt text (which contains the
  // product name being checked) must not count as the article naming the brand.
  const prose = String(sectionText ?? "")
    .split("\n")
    .filter((line) => !/^#{3,6}\s/.test(line.trim()))
    .join("\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1 ");
  const sectionNorm = normalizeModelGuardName(prose);
  const brands = knownBrandsInName(cardName);
  if (brands.length === 0) return false;
  return brands.every(({ tokens }) => tokens.some((t) => containsPhrase(sectionNorm, t)));
}

/**
 * Check every affiliate card of a model deep-dive against the target
 * brand/model identity. Cards in an explicit alternatives section pass only
 * when that section's visible text names the card's brand.
 *
 * Every affiliate link is its own audit unit: a link with no card heading /
 * alt / bold product name above it fails closed instead of being skipped.
 * `###` subheadings that carry no affiliate link (prose subheadings, legacy
 * `####`/bold cards) are not affiliate cards and are no longer treated as
 * card names.
 */
export function auditModelDeepDiveAffiliateCards(body, identity) {
  const issues = [];
  for (const section of splitH2Sections(body)) {
    if (!AFFILIATE_LINK_HOST_RE.test(section.text)) continue;
    const isAlt = isExplicitAlternativesHeading(section.heading);
    const cards = extractAffiliateLinkCards(section.text);
    if (cards.length === 0) {
      issues.push(
        `model-deep-dive affiliate link in "${section.heading || "(intro)"}" could not be matched to a product card — fail-closed`,
      );
      continue;
    }
    for (const card of cards) {
      if (!card.name) {
        issues.push(
          `model-deep-dive affiliate link in "${section.heading || "(intro)"}" has no product card heading — fail-closed`,
        );
        continue;
      }
      const cardName = card.name;
      const short = cardName.length > 90 ? `${cardName.slice(0, 87)}...` : cardName;
      // Compatible-part cards ("For DJI Osmo Action 5 Pro …") are accessories,
      // never the target body — fail closed in any section, alternatives too.
      if (isCompatibleAccessoryTitle(cardName)) {
        issues.push(
          `model-deep-dive compatible-part listing (title starts with "For ") — "${short}"`,
        );
        continue;
      }
      if (productMatchesModelIdentity(cardName, identity)) continue;
      if (isAlt && alternativesSectionNamesCardBrand(section.text, cardName)) continue;
      const altNote = isAlt
        ? " — alternatives section does not name this product's brand"
        : "";
      issues.push(
        `model-deep-dive brand/model mismatch (target ${identity.brand} ${identity.modelName}) — "${short}"${altNote}`,
      );
    }
  }
  return issues;
}

/**
 * Gate: a monetizable post must carry at least one official affiliate link per
 * locale when partner keys are configured, plus a top disclosure and
 * rel="sponsored" on every affiliate <a>.
 *
 * Meta / cross-category pages (`isMetaTopicAffiliateSkip`) are the exception
 * (2026-12-28 몰리 정정, selahim_platform#780 issuecomment-8146482089):
 * 소개·메타 페이지는 제휴 링크 없이 허용 — enrichment is skipped for them by
 * policy, so 0 links is the expected state and neither error nor warning.
 * A meta page that already carries links still gets every check below.
 *
 * Phase behaviour (non-meta):
 *  - publish: zero links = error (when keys exist); missing disclosure/bad rel = error.
 *  - draft:   zero links = warning only (the pipeline enriches AFTER the writer
 *             finishes, so the writer's own draft gate must not block on it).
 */
export function auditAffiliateMonetization(rootDir, slug, phase = "publish", options = {}) {
  const env = options.env ?? process.env;
  const strictV2 = options.strictV2 === true;
  const errors = [];
  const warnings = [];
  const advisories = [];
  const keyStatus = affiliateKeyStatus(env);
  const koDisclosureRe = /제휴 고지|(쿠팡\s*파트너스|알리익스프레스)[\s\S]{0,300}(수수료|제휴)/i;
  const enDisclosureRe = /affiliate disclosure|(coupang partners|aliexpress)[\s\S]{0,300}(commission|affiliate)/i;
  // D1 B' findings: blocking error for contract targets (new drafts headed to
  // publish / strictV2); non-blocking advisory for already-published legacy posts.
  const pushBPrime = (target, message) => {
    if (target) errors.push(message);
    else advisories.push(`${message} (legacy advisory — D1 B')`);
  };
  // Model deep-dive brand/model match guard: blocking for contract targets
  // (new/publish-target drafts, strictV2); legacy published posts stay advisory.
  const pushModelGuard = (target, message) => {
    if (target) errors.push(message);
    else advisories.push(`${message} (legacy advisory — model brand/model guard)`);
  };

  for (const locale of ["en", "ko"]) {
    const entry = readLocale(rootDir, slug, locale);
    if (!entry) continue;
    const body = entry.content;
    const links = extractAffiliateLinks(body);
    const label = `${slug}/${locale}.md`;
    const target = isAipickApprovalContractTarget(entry.data, strictV2);

    // D1 B' — 과장·판촉 문구는 본문 전체에서 차단(계약 정규식 그대로).
    const promoHits = findAipickPromoWordHits(body);
    if (promoHits.length > 0) {
      pushBPrime(
        target,
        `${label}: D1 B' promotional wording blocked — ${promoHits.map((h) => `'${h}'`).join(", ")}`,
      );
    }

    if (links.length === 0) {
      // 2026-12-28 몰리 정정 (selahim_platform#780 issuecomment-8146482089):
      // 소개·메타 페이지는 제휴 링크 없이 허용한다. meta 주제는 enrichment 가
      // 의도적으로 skip(isMetaTopicAffiliateSkip)되어 링크 0개가 정상 상태다.
      if (isMetaTopicAffiliateSkip(entry.data ?? {})) continue;
      const message = `${label}: no Coupang Partners / AliExpress affiliate link`;
      if (phase === "publish" && keyStatus.any) {
        errors.push(`${message} — enrichment keys are configured but no partner listing was injected`);
      } else if (phase === "draft") {
        // Draft-phase writers finish before enrichment runs; keep this advisory.
        warnings.push(message);
      }
      continue;
    }

    // D1 B' — 글당 제휴 링크 상한 2개.
    if (links.length > AIPICK_D1_BPRIME_MAX_AFFILIATE_LINKS) {
      pushBPrime(
        target,
        `${label}: ${links.length} affiliate links exceed the D1 B' cap of ${AIPICK_D1_BPRIME_MAX_AFFILIATE_LINKS} per article`,
      );
    }

    const top = body.slice(0, 3000);
    const disclosureRe = locale === "ko" ? koDisclosureRe : enDisclosureRe;
    const hasTopDisclosure = disclosureRe.test(top);
    if (!hasTopDisclosure) {
      errors.push(`${label}: affiliate links present but a top affiliate disclosure is missing`);
    } else {
      // D1 B' — 대가성 고지는 첫 제휴 링크보다 위(상단)에 있어야 한다.
      const firstLinkAt = body.search(AFFILIATE_LINK_HOST_RE);
      if (firstLinkAt > 0 && !disclosureRe.test(body.slice(0, firstLinkAt))) {
        pushBPrime(
          target,
          `${label}: affiliate disclosure must appear above the first affiliate link (D1 B')`,
        );
      }
    }

    const anchorRe = /<a\b[^>]*href=["'](https?:\/\/(?:link\.coupang\.com|partners\.coupang\.com|s\.click\.aliexpress\.com)\/[^"']+)["'][^>]*>/gi;
    for (const m of body.matchAll(anchorRe)) {
      const tag = m[0];
      if (!/\brel=["'][^"']*\bsponsored\b/i.test(tag)) {
        errors.push(`${label}: affiliate link missing rel="sponsored nofollow noopener" (${m[1].slice(0, 60)})`);
      }
    }

    // Every product card image should be an official partner CDN host.
    for (const m of body.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) {
      const url = m[2];
      const host = hostOf(url);
      if (
        (host.includes("coupang") || host.includes("aliexpress")) &&
        !isOfficialImageUrlAllowed(url)
      ) {
        errors.push(`${label}: non-official affiliate image host (${host})`);
      }
    }

    // Model deep-dive brand/model match guard (#780): existing affiliate cards
    // must belong to the target brand/model, or sit in an explicit alternatives
    // section that names that brand. Ambiguous context fails closed.
    if (isModelDeepDivePost(entry.data)) {
      const identity = buildModelDeepDiveIdentity(entry.data, locale);
      if (!identity || identity.complete !== true) {
        pushModelGuard(
          target,
          `${label}: model-deep-dive brand/model metadata missing — affiliate listings cannot be verified (fail-closed)`,
        );
      } else {
        for (const issue of auditModelDeepDiveAffiliateCards(body, identity)) {
          pushModelGuard(target, `${label}: ${issue}`);
        }
      }
    }
  }

  return { errors, warnings, advisories };
}
