import Script from "next/script";

const GA_ID =
  process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ?? "G-EBRFDG46GW";

/**
 * Sends a GA4 `affiliate_click` event when a visitor clicks a Coupang Partners
 * or AliExpress affiliate link. The admin performance collector reads these
 * event counts per page (`scripts/lib/ga-post-metrics.mjs`).
 */
const AFFILIATE_CLICK_SCRIPT = `
(function () {
  function partnerOf(host) {
    host = String(host || "").toLowerCase();
    if (/(^|\\.)coupang\\.com$/.test(host)) return "coupang";
    if (/(^|\\.)aliexpress\\.(com|us)$/.test(host)) return "aliexpress";
    // #780 — Toss Shopping Sharelink short links (https://toss.im/_m/...).
    if (/(^|\\.)toss\\.im$/.test(host)) return "toss";
    return null;
  }
  document.addEventListener(
    "click",
    function (event) {
      try {
        var anchor = event.target && event.target.closest ? event.target.closest("a[href]") : null;
        if (!anchor) return;
        var url;
        try { url = new URL(anchor.href, window.location.origin); } catch (e) { return; }
        var partner = partnerOf(url.hostname);
        if (!partner) return;
        var path = window.location.pathname || "";
        var match = path.match(/^\\/(en|ko)\\/blog\\/([^\\/]+)/);
        if (typeof window.gtag !== "function") return;
        window.gtag("event", "affiliate_click", {
          link_url: url.href,
          link_domain: url.hostname,
          affiliate_partner: partner,
          page_path: path,
          article_slug: match ? match[2] : "",
          locale: match ? match[1] : "",
          link_text: (anchor.textContent || "").trim().slice(0, 80),
          banner_slot: anchor.getAttribute("data-banner-slot") || ""
        });
      } catch (e) { /* never block navigation */ }
    },
    true
  );
})();
`;

export function GoogleAnalytics() {
  if (!GA_ID) return null;

  return (
    <>
      <Script
        src={`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`}
        strategy="afterInteractive"
      />
      <Script id="google-analytics" strategy="afterInteractive">
        {`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', '${GA_ID}');
        `}
      </Script>
      <Script id="affiliate-click-tracking" strategy="afterInteractive">
        {AFFILIATE_CLICK_SCRIPT}
      </Script>
    </>
  );
}
