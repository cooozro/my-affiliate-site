"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { BannerProduct } from "@/lib/affiliate-banners";
import {
  PROVIDER_LABELS,
  bannerDisclosureText,
  compactBannerProduct,
  pickBannerProducts,
} from "@/scripts/lib/affiliate-banner-pool.mjs";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

type SideAffiliateBannersProps = {
  locale: string;
  slug: string;
  products: BannerProduct[];
};

type PoolDoc = { entries: Record<string, unknown>[] };

let clientPoolPromise: Promise<PoolDoc | null> | null = null;
const CLIENT_POOL_URL = "/data/affiliate-banner-pool.json";

function loadClientPool(): Promise<PoolDoc | null> {
  if (!clientPoolPromise) {
    clientPoolPromise = fetch(CLIENT_POOL_URL, { cache: "force-cache" })
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
  }
  return clientPoolPromise;
}

/**
 * 독자가 검색해 들어온 키워드 — 이 사이트 홈 검색창은 `?q=` 를 URL 에 남기고
 * (HomePostList pushQueryToUrl), 그 링크를 눌러 글에 들어오면 referrer 의 `?q=` 가 남는다.
 * 글 URL 자체에 붙은 `?q=`·`?keyword=`·`?utm_term=` 도 받는다.
 */
function visitorSearchTerms(): string[] {
  const keys = ["q", "query", "keyword", "kw", "utm_term"];
  const out: string[] = [];
  const collect = (search: string) => {
    try {
      const params = new URLSearchParams(search);
      for (const key of keys) {
        const value = params.get(key)?.trim();
        if (value) out.push(value);
      }
    } catch {
      /* ignore malformed query */
    }
  };
  collect(window.location.search);
  if (document.referrer) {
    try {
      collect(new URL(document.referrer).search);
    } catch {
      /* invalid referrer */
    }
  }
  return [...new Set(out)].slice(0, 3);
}

function providerLabel(provider: BannerProduct["provider"], locale: string): string {
  const labels = PROVIDER_LABELS[provider as keyof typeof PROVIDER_LABELS];
  if (!labels) return provider;
  return locale === "en" ? labels.en : labels.ko;
}

function providerCta(provider: BannerProduct["provider"], locale: string): string {
  if (locale === "en") {
    return provider === "aliexpress" ? "View on AliExpress" : provider === "toss" ? "View on Toss" : "View on Coupang";
  }
  return provider === "aliexpress" ? "알리에서 보기" : provider === "toss" ? "토스에서 보기" : "쿠팡에서 보기";
}

function BannerCard({
  item,
  slot,
  locale,
}: {
  item: BannerProduct;
  slot: "left" | "right";
  locale: string;
}) {
  return (
    <a
      href={item.url}
      target="_blank"
      rel="sponsored nofollow noopener"
      data-banner-slot={slot}
      data-banner-provider={item.provider}
      className="block rounded-xl border border-border/60 bg-card p-2 shadow-sm transition-colors hover:border-border hover:bg-muted/40"
    >
      {item.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={item.image}
          alt={item.name}
          width={156}
          height={104}
          loading="lazy"
          decoding="async"
          className="h-[104px] w-full rounded-lg bg-muted object-cover"
        />
      ) : null}
      <p className="mt-2 line-clamp-2 text-[12px] font-medium leading-snug text-foreground">
        {item.name}
      </p>
      <div className="mt-1 flex items-center justify-between gap-1">
        <span className="text-[11px] font-semibold text-foreground">
          {item.priceText ?? providerLabel(item.provider, locale)}
        </span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {providerLabel(item.provider, locale)}
        </span>
      </div>
      <p className="mt-1.5 text-[11px] font-medium text-foreground/80">
        {providerCta(item.provider, locale)} →
      </p>
    </a>
  );
}

/**
 * #780 좌·우 세로 어필리에이트 배너.
 *
 * - 1440px 이상에서만 보인다(`hidden min-[1440px]:block`). 모바일·태블릿에서는 DOM 에서
 *   숨겨져 본문을 가리지 않는다. 글 컬럼(max-w-5xl) 바깥 여백에 absolute 로 붙고,
 *   안쪽은 sticky 라서 스크롤 중에도 여백에 머문다(본문 위에 겹치지 않음).
 * - 상품은 (1) 글 핵심 키워드로 빌드 때 고른 것(props.products) → (2) 독자 유입 검색어
 *   (`?q=`·referrer `?q=` 등)가 있으면 풀에서 다시 고른다.
 * - 링크는 rel="sponsored nofollow noopener", 아래에 대가성 고지(토스쉐어링크는 공식 문구).
 * - 노출·클릭 검증: IntersectionObserver → GA4 `affiliate_impression`, 클릭은
 *   GoogleAnalytics 의 전역 `affiliate_click`(coupang/aliexpress/toss host) 이 잡는다.
 */
export function SideAffiliateBanners({ locale, slug, products }: SideAffiliateBannersProps) {
  const [override, setOverride] = useState<{ key: string; items: BannerProduct[] } | null>(null);
  const leftRef = useRef<HTMLElement>(null);
  const rightRef = useRef<HTMLElement>(null);
  const trackedRef = useRef<Set<string>>(new Set());
  const productsKey = products.map((p) => p.id).join(",");
  // 다른 글로 이동해 props 가 바뀌면 이전 검색어 override 는 쓰지 않는다.
  const items = override && override.key === productsKey ? override.items : products;

  // 독자 유입 검색어가 있으면 그 키워드의 상품으로 교체한다.
  useEffect(() => {
    const terms = visitorSearchTerms();
    if (terms.length === 0) return;
    let cancelled = false;
    (async () => {
      const pool = await loadClientPool();
      if (!pool || cancelled) return;
      const exclude = products.map((p) => p.url);
      const picked = pickBannerProducts(
        pool,
        { locale, keywords: terms, limit: 4, excludeUrls: exclude },
      ) as Record<string, unknown>[];
      if (!picked || picked.length === 0) return;
      const compact = picked.map((e) => compactBannerProduct(e) as BannerProduct);
      if (!cancelled) setOverride({ key: productsKey, items: compact });
    })();
    return () => {
      cancelled = true;
    };
  }, [locale, products, productsKey]);

  const { left, right } = useMemo(() => {
    const half = Math.ceil(items.length / 2);
    return { left: items.slice(0, half), right: items.slice(half) };
  }, [items]);

  // 노출(impression) 이벤트 — 배너가 화면에 들어온 순간 상품마다 1회.
  useEffect(() => {
    if (typeof window === "undefined" || typeof IntersectionObserver === "undefined") return;
    const nodes: { el: HTMLElement | null; slot: "left" | "right"; list: BannerProduct[] }[] = [
      { el: leftRef.current, slot: "left", list: left },
      { el: rightRef.current, slot: "right", list: right },
    ];
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const target = nodes.find((n) => n.el === entry.target);
          if (!target) continue;
          for (const product of target.list) {
            const key = `${target.slot}:${product.id}`;
            if (trackedRef.current.has(key)) continue;
            trackedRef.current.add(key);
            if (typeof window.gtag === "function") {
              window.gtag("event", "affiliate_impression", {
                banner_slot: target.slot,
                affiliate_partner: product.provider,
                product_id: product.id,
                product_name: product.name,
                article_slug: slug,
                locale,
              });
            }
          }
        }
      },
      { threshold: 0.25 },
    );
    for (const node of nodes) {
      if (node.el) observer.observe(node.el);
    }
    return () => observer.disconnect();
  }, [left, right, locale, slug]);

  if (items.length === 0) return null;

  const label = locale === "en" ? "Related products" : "관련 상품";
  const disclosure = bannerDisclosureText(
    locale,
    [...new Set(items.map((i) => i.provider))],
  );

  const railClass =
    "hidden min-[1440px]:block absolute top-0 w-[172px] h-full [z-index:1]";

  return (
    <>
      {left.length > 0 ? (
        <aside
          ref={leftRef}
          aria-label={label}
          data-banner-rail="left"
          className={`${railClass} -left-[188px]`}
        >
          <div className="sticky top-24 flex flex-col gap-2.5">
            <p className="font-sans text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {label}
            </p>
            {left.map((item) => (
              <BannerCard key={item.id} item={item} slot="left" locale={locale} />
            ))}
            <p className="text-[10px] leading-snug text-muted-foreground">{disclosure}</p>
          </div>
        </aside>
      ) : null}
      {right.length > 0 ? (
        <aside
          ref={rightRef}
          aria-label={label}
          data-banner-rail="right"
          className={`${railClass} -right-[188px]`}
        >
          <div className="sticky top-24 flex flex-col gap-2.5">
            <p className="font-sans text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {label}
            </p>
            {right.map((item) => (
              <BannerCard key={item.id} item={item} slot="right" locale={locale} />
            ))}
            <p className="text-[10px] leading-snug text-muted-foreground">{disclosure}</p>
          </div>
        </aside>
      ) : null}
    </>
  );
}
