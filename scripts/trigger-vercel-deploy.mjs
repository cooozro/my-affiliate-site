#!/usr/bin/env node
/**
 * Vercel deploy hook — LEGACY (#780 VPS 전환, 2026-12-27).
 *
 * 호스팅이 Vercel → Hetzner VPS(SSG + standalone)로 옮겨간 뒤에는 GitHub Actions가
 * main에 커밋만 하면 VPS의 `aipick-autodeploy.timer`(2분 폴링)가 변경을 감지해
 * 재빌드·재시작한다. 배포 훅 호출은 필요 없어 워크플로 스텝을 제거했다
 * (ops/vps/AUTOMATION_HOOKS.md).
 *
 * 이 스크립트는 롤백 대비로만 남긴다: VERCEL_DEPLOY_HOOK 이 비어 있으면 아무것도
 * 하지 않고 종료한다. Vercel을 다시 쓰지 않으면 GitHub Secrets의
 * VERCEL_DEPLOY_HOOK 도 삭제해도 된다.
 */
const hook = process.env.VERCEL_DEPLOY_HOOK?.trim();
if (!hook) {
  console.log("VERCEL_DEPLOY_HOOK not set — skip (VPS: aipick-autodeploy.timer가 main 커밋을 폴링)");
  process.exit(0);
}

const response = await fetch(hook, { method: "POST" });
const body = await response.text();
console.log(`Vercel deploy hook: HTTP ${response.status} ${body.slice(0, 120)}`);
if (!response.ok) {
  console.warn(`Vercel deploy hook failed (non-fatal): HTTP ${response.status}`);
  process.exit(0);
}
