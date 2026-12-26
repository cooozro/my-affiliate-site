# 좌·우 세로 어필리에이트 배너 — 링크 풀 (`#780`)

글 페이지 좌·우 여백(1440px 이상)에 **글 핵심 키워드·독자 유입 검색어**와 맞는 제휴 상품을
보여주는 배너의 데이터 원천입니다. 본문의 기존 제휴 링크는 그대로 유지합니다.

## 구성

| 파일 | 역할 |
| --- | --- |
| `scripts/lib/affiliate-banner-pool.mjs` | 순수 함수 — 카드 추출·키워드 매칭·수동 풀 정규화·고지 문구 (Node/브라우저 공용) |
| `scripts/automation/build-banner-pool.mjs` | 링크 풀 생성기 (`npm run affiliate:banner-pool`) |
| `public/data/affiliate-banner-pool.json` | 생성 결과(정적 서빙 + 빌드 시 서버 읽기). 커밋 대상 |
| `data/affiliate/banner-manual.json` | **수동 링크 풀**(토스쉐어링크 shortUrl 등). 커밋 대상 |
| `lib/affiliate-banners.ts` | 글(태그·topicId·제목) → 배너 상품 4개 선택 (서버/빌드) |
| `components/side-affiliate-banners.tsx` | 배너 렌더 + 유입 검색어(`?q=`·referrer `?q=`) 재선택 + 노출 이벤트 |

## 자동 풀 (쿠팡 파트너스 · 알리익스프레스)

발행 글(`draft:false`, `noindex` 아님) 본문에 이미 들어 있는 공식 제휴 카드에서 뽑습니다.
새 API 호출·키는 필요 없습니다.

- 인식 링크: `link.coupang.com`, `partners.coupang.com`, `s.click.aliexpress.com`,
  `toss.im/_m/…`, `sharelink.toss.im/…`
- 상품명: 가까운 `###` 제목 → 이미지 alt → 굵은 문장 순. 가격은 제목·인근 줄의 `₩/원/$`.
- 이미지: 공식 CDN(`ads-partners.coupang.com`, `ae-pic-a1.aliexpress-media.com`, `alicdn.com` 등)만 보존.
- 키워드: 원 글의 `tags` · `topicId` · 제목 토큰.
- 같은 로케일·provider·URL 은 하나로 합치고 키워드를 누적합니다.

재생성:

```bash
npm run affiliate:banner-pool        # 갱신
npm run affiliate:banner-pool:check  # 최신인지 검증(다르면 exit 1)
```

## 수동 풀 — 토스쉐어링크(`data/affiliate/banner-manual.json`)

토스쉐어링크 Open API 는 **Access Key/Secret Key + 출발지 IP 등록 + `publisherId`** 가
필요해서(문서: `sharelink-docs.toss.im/developers/open-api`) 키가 생기기 전까지는
쉐어링크 웹/토스 앱에서 **직접 발급한 `shortUrl`**(`https://toss.im/_m/…`)을 아래 형식으로
넣으면 배너 풀에 합쳐집니다. 키·토큰 값은 저장소에 절대 넣지 않습니다.

```json
{
  "schema": "aipick.banner_manual/1",
  "entries": [
    {
      "provider": "toss",
      "locale": "ko",
      "name": "토스쇼핑 베스트 상품",
      "url": "https://toss.im/_m/XXXXXXXX",
      "image": null,
      "priceText": null,
      "keywords": ["액션캠", "여행 카메라", "action camera"]
    }
  ]
}
```

- `keywords` 가 비면 그 항목은 무시됩니다(무관 노출 방지, fail-closed).
- `url` 은 반드시 **쉐어링크 발급 API/화면에서 받은 추적 링크**여야 합니다. 일반 상품
  주소(`productUrl`)는 수익이 집계되지 않습니다.
- 토스쉐어링크 항목이 배너에 들어가면 공식 대가성 문구
  ("이 콘텐츠는 토스쇼핑 쉐어링크 활동의 일환으로, 링크를 통한 구매가 발생하면 일정 수수료를 지급받습니다.")
  가 배너 하단에 자동으로 함께 표시됩니다.
- 상품 조회 API 는 토스쇼핑이 인증한 크리에이터만 사용할 수 있습니다. 인증 전에는
  `SHOPPING_HOME` 등 지면 링크 또는 직접 발급 링크 + 키워드 수동 등록으로 운용합니다.
- 링크 발급은 같은 대상이면 같은 링크가 돌아오므로 **매번 호출하지 말고 발급 링크를 저장해
  재사용**합니다.

## 동작 규칙

- **모바일 비차단**: 배너는 `min-[1440px]` 이상에서만 보입니다(`hidden min-[1440px]:block`).
  글 컬럼(`max-w-5xl`) 바깥 여백에 놓이므로 본문을 가리지 않습니다.
- **키워드 연관**: 글 태그·topicId·제목 키워드로 고르고, 독자가 이 사이트 검색창
  (`?q=`)을 거쳐 들어왔거나 글 URL 에 `?q=`·`?keyword=`·`?utm_term=` 이 있으면 그
  검색어로 풀에서 다시 고릅니다. 일치 점수 0인 상품은 표시하지 않습니다.
- **본문 링크 유지**: 본문 마크다운·제휴 링크는 일절 변경하지 않습니다. 본문에 이미 있는
  링크는 배너 1순위에서 제외하고(중복 방지), 다른 후보가 없을 때만 다시 씁니다.
- **링크 표기**: 모든 배너 링크는 `target="_blank" rel="sponsored nofollow noopener"`,
  하단에 대가성 고지.
- **노출·클릭 검증**: 배너가 화면에 들어오면 GA4 `affiliate_impression`
  (`banner_slot`, `affiliate_partner`, `product_id`, `product_name`, `article_slug`, `locale`),
  클릭은 기존 전역 `affiliate_click`(coupang·aliexpress·toss host, `banner_slot` 포함).
