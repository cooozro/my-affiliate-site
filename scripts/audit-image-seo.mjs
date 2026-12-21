#!/usr/bin/env node
/**
 * Image SEO audit CLI — filename hygiene + alt text quality for every post.
 *
 * Usage:
 *   node scripts/audit-image-seo.mjs            # human report, exit 1 on errors
 *   node scripts/audit-image-seo.mjs --json     # print JSON report
 *   node scripts/audit-image-seo.mjs --slug <slug>
 *   node scripts/audit-image-seo.mjs --out data/automation/image-seo-audit.json
 *   node scripts/audit-image-seo.mjs --no-body  # cover checks only
 */

import fs from "fs";
import path from "path";
import {
  auditImageSeoCorpus,
  auditImageSeoForPost,
  listPostSlugs,
  IMAGE_SEO_EXEMPT_SLUGS,
} from "./lib/image-seo-gate.mjs";

function parseArgs(argv) {
  const args = { json: false, slug: null, out: null, body: true };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--no-body") args.body = false;
    else if (a === "--slug") args.slug = argv[++i] ?? null;
    else if (a === "--out") args.out = argv[++i] ?? null;
  }
  return args;
}

function main() {
  const root = process.cwd();
  const args = parseArgs(process.argv.slice(2));
  const includeBody = args.body;

  let report;
  if (args.slug) {
    const result = auditImageSeoForPost(root, args.slug, { includeBody });
    report = {
      ok: result.errors.length === 0,
      errors: result.errors,
      warnings: result.warnings,
      results: [result],
      stats: {
        posts: result.exempt ? 0 : 1,
        locales: result.stats.locales,
        bodyImages: result.stats.bodyImages,
        localBodyImages: result.stats.localBodyImages,
      },
      generatedAt: new Date().toISOString(),
      exemptSlugs: [...IMAGE_SEO_EXEMPT_SLUGS],
    };
  } else {
    const corpus = auditImageSeoCorpus(root, { includeBody });
    report = {
      ok: corpus.ok,
      errors: corpus.errors,
      warnings: corpus.results.flatMap((r) => r.warnings),
      results: corpus.results,
      stats: {
        ...corpus.stats,
        totalSlugDirs: listPostSlugs(root).length,
      },
      generatedAt: new Date().toISOString(),
      exemptSlugs: [...IMAGE_SEO_EXEMPT_SLUGS],
    };
  }

  if (args.out) {
    const outPath = path.resolve(root, args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Image SEO audit — posts ${report.stats.posts}, locales ${report.stats.locales}, ` +
        `body images ${report.stats.bodyImages} (local ${report.stats.localBodyImages})`,
    );
    console.log(
      `errors: ${report.errors.length}, warnings: ${report.warnings.length}` +
        (report.exemptSlugs?.length ? ` (exempt: ${report.exemptSlugs.join(", ")})` : ""),
    );
    for (const e of report.errors.slice(0, 200)) console.log(`  ERROR: ${e}`);
    if (report.errors.length > 200) {
      console.log(`  … and ${report.errors.length - 200} more error(s)`);
    }
    for (const w of report.warnings.slice(0, 50)) console.log(`  WARN:  ${w}`);
    if (report.warnings.length > 50) {
      console.log(`  … and ${report.warnings.length - 50} more warning(s)`);
    }
  }

  if (!report.ok) process.exit(1);
}

main();
