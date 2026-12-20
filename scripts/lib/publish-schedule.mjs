/**
 * Publish schedule helpers (KST) — aipick.shop automation.
 *
 * Rules (owner-approved 2026-12-20 11:16 KST):
 * - Every day (Sunday off removed).
 * - Up to 4 new posts per KST day, plus up to 1 legacy draft per day while any
 *   unpublished `legacyDraft: true` draft remains → max 5/day, auto back to 4/day
 *   once the legacy drafts are gone.
 * - Random gap of 52–180 minutes between publishes (minimum 52 min).
 */

export const MAX_PUBLISH_PER_DAY = 4;
export const MAX_LEGACY_PUBLISH_PER_DAY = 1;
/** Ready drafts waiting to go live — filled during the DeepSeek discount window. */
export const TARGET_DRAFT_COUNT = 6;

export const MIN_PUBLISH_GAP_MINUTES = 52;
export const MAX_PUBLISH_GAP_MINUTES = 180;
/** @deprecated Use MIN_PUBLISH_GAP_MINUTES — kept for older importers. */
export const MIN_PUBLISH_GAP_HOURS = MIN_PUBLISH_GAP_MINUTES / 60;
/** @deprecated Use MAX_PUBLISH_GAP_MINUTES — kept for older importers. */
export const MAX_PUBLISH_GAP_HOURS = MAX_PUBLISH_GAP_MINUTES / 60;

/**
 * DeepSeek off-peak (50%) in KST — not a UTC clock window.
 * Weekend (Sat–Sun): all day.
 * Weekday peak (full price): 10:00–13:00 and 15:00–19:00.
 * Weekday off-peak: 00:00–10:00, 13:00–15:00, 19:00–24:00.
 * Continuous cheap block: Friday 19:00 → Monday 10:00.
 */
export const DEEPSEEK_DISCOUNT_TZ = "Asia/Seoul";
/** First publish anchor each KST day (06:00) plus a 52–180 min random offset. */
export const KST_DAY_START_HOUR = 6;

function kstDateString(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** KST wall-clock date/time → UTC Date (KST is fixed UTC+9). */
function kstWallClockToUtc(year, month, day, hour = 0, minute = 0) {
  return new Date(Date.UTC(year, month - 1, day, hour - 9, minute, 0, 0));
}

function parseKstDateString(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  return { year, month, day };
}

function roundHours(ms) {
  return Math.round((ms / 3_600_000) * 100) / 100;
}

/** Daily limit: 4 new + 1 legacy draft while legacy drafts remain. */
export function dailyPublishLimit({ legacyRemaining = false } = {}) {
  return MAX_PUBLISH_PER_DAY + (legacyRemaining ? MAX_LEGACY_PUBLISH_PER_DAY : 0);
}

/**
 * Effective cap for TODAY: the +1 legacy slot only counts when a legacy draft
 * is actually queued (automationBuffer !== false) or already went live today.
 */
export function resolveEffectiveDailyCap({
  legacyRemaining = false,
  legacyInQueue = false,
  legacyToday = 0,
} = {}) {
  const extra =
    legacyRemaining && (legacyInQueue || legacyToday > 0)
      ? MAX_LEGACY_PUBLISH_PER_DAY
      : 0;
  return MAX_PUBLISH_PER_DAY + extra;
}

/** Cap stored on state by publish-draft/run (falls back to 4/day). */
export function getDailyPublishCap(state) {
  const stored = Number(state?.dailyPublishCap);
  if (Number.isFinite(stored) && stored >= 1) return stored;
  return MAX_PUBLISH_PER_DAY;
}

export function randomPublishGapMs() {
  const min = MIN_PUBLISH_GAP_MINUTES * 60 * 1000;
  const max = MAX_PUBLISH_GAP_MINUTES * 60 * 1000;
  return min + Math.floor(Math.random() * (max - min + 1));
}

/** Random 52–180 minutes in whole-minute steps from the 06:00 KST anchor. */
export function randomFirstSlotOffsetMs() {
  const minMinutes = MIN_PUBLISH_GAP_MINUTES;
  const maxMinutes = MAX_PUBLISH_GAP_MINUTES;
  const minutes =
    minMinutes + Math.floor(Math.random() * (maxMinutes - minMinutes + 1));
  return minutes * 60 * 1000;
}

export function kstDayAnchorUtc(dateString, hour = KST_DAY_START_HOUR) {
  const { year, month, day } = parseKstDateString(dateString);
  return kstWallClockToUtc(year, month, day, hour, 0);
}

function kstClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: DEEPSEEK_DISCOUNT_TZ,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value ?? "";
  const weekday = get("weekday");
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  return {
    weekday,
    minutes: hour * 60 + minute,
    isWeekend: weekday === "Sat" || weekday === "Sun",
  };
}

/**
 * True during DeepSeek 50% off-peak in Asia/Seoul.
 * Exclusive peak end so 13:00 and 19:00 are off-peak.
 */
export function isDeepseekDiscountKst(date = new Date()) {
  const { minutes, isWeekend } = kstClock(date);
  if (isWeekend) return true;
  const inMorningPeak = minutes >= 10 * 60 && minutes < 13 * 60;
  const inAfternoonPeak = minutes >= 15 * 60 && minutes < 19 * 60;
  return !inMorningPeak && !inAfternoonPeak;
}

/** @deprecated Use isDeepseekDiscountKst. Same KST calendar; ignores UTC env hours. */
export function isDeepseekDiscountUtc(date = new Date()) {
  return isDeepseekDiscountKst(date);
}

/** 매일 발행 — 일요일 휴무 제거 (2026-12-20). Kept for callers that still ask. */
export function isAipickPublishCalendarDay(_date = new Date()) {
  return true;
}

function nextPublishDayAnchor(from = new Date(), includeToday = false) {
  const todayKst = kstDateString(from);
  const { year, month, day } = parseKstDateString(todayKst);
  const start = includeToday ? 0 : 1;
  for (let offset = start; offset <= 8; offset += 1) {
    const probe = kstWallClockToUtc(year, month, day + offset, 12, 0);
    if (isAipickPublishCalendarDay(probe)) {
      return kstWallClockToUtc(year, month, day + offset, KST_DAY_START_HOUR, 0);
    }
  }
  return kstWallClockToUtc(year, month, day + 2, KST_DAY_START_HOUR, 0);
}

export function scheduleNextDayFirstPublish(state, from = new Date()) {
  if (state.nextPublishAt) {
    const next = new Date(state.nextPublishAt);
    if (next.getTime() > from.getTime() && isAipickPublishCalendarDay(next)) {
      return;
    }
  }
  const offsetMs = randomFirstSlotOffsetMs();
  const tomorrowAnchor = nextPublishDayAnchor(from, false);

  state.scheduledGapHours = roundHours(offsetMs);
  state.nextPublishAt = new Date(tomorrowAnchor.getTime() + offsetMs).toISOString();
}

export function scheduleFirstPublishOfDay(state, from = new Date()) {
  if (!isAipickPublishCalendarDay(from)) {
    scheduleNextDayFirstPublish(state, from);
    return;
  }
  const todayKstEarly = kstDateString(from);
  if (state.nextPublishAt) {
    const next = new Date(state.nextPublishAt);
    if (!Number.isNaN(next.getTime()) && kstDateString(next) === todayKstEarly) {
      return;
    }
  }
  const offsetMs = randomFirstSlotOffsetMs();
  const todayKst = kstDateString(from);
  const anchor = kstDayAnchorUtc(todayKst, KST_DAY_START_HOUR);
  const target = anchor.getTime() + offsetMs;

  state.scheduledGapHours = roundHours(offsetMs);

  if (target <= from.getTime()) {
    // Morning window already passed — publish on the next cron check, not tomorrow.
    state.scheduledGapHours = 0;
    state.nextPublishAt = from.toISOString();
    return;
  }

  state.nextPublishAt = new Date(target).toISOString();
}

export function scheduleNextPublishAfterSuccess(state, options = {}) {
  const cap = options.dailyCap ?? getDailyPublishCap(state);
  if ((state.publishCountToday ?? 0) >= cap) {
    scheduleNextDayFirstPublish(state);
    return;
  }

  const gapMs = randomPublishGapMs();
  state.scheduledGapHours = roundHours(gapMs);
  state.nextPublishAt = new Date(Date.now() + gapMs).toISOString();
}

/** Fix stale slots that still point to today after the daily cap is reached. */
export function reconcilePublishSchedule(state, from = new Date()) {
  let changed = false;
  const cap = getDailyPublishCap(state);

  if ((state.publishCountToday ?? 0) >= cap && state.nextPublishAt) {
    const nextKstDate = kstDateString(new Date(state.nextPublishAt));
    const todayKst = kstDateString(from);
    if (nextKstDate === todayKst) {
      scheduleNextDayFirstPublish(state, from);
      changed = true;
    }
  }

  if (
    (state.publishCountToday ?? 0) < cap &&
    state.nextPublishAt
  ) {
    const nextKst = kstDateString(new Date(state.nextPublishAt));
    const todayKst = kstDateString(from);
    // Pull a future slot back when today still has publish capacity left.
    if (nextKst > todayKst) {
      scheduleFirstPublishOfDay(state, from);
      changed = true;
    }
  }

  return changed;
}

/**
 * If today's FIRST slot window passed but nothing published yet, publish on next cron.
 * Later slots of a multi-post day are left alone — their gap is already scheduled.
 */
export function reconcileOverduePublishSlot(state, from = new Date()) {
  const cap = getDailyPublishCap(state);
  if ((state.publishCountToday ?? 0) >= cap) return false;
  if ((state.publishCountToday ?? 0) > 0) return false;

  const todayKst = kstDateString(from);
  if (state.publishDateKst !== todayKst) return false;
  if (!state.nextPublishAt) return false;

  const now = from.getTime();
  const nextMs = new Date(state.nextPublishAt).getTime();
  if (nextMs <= now) return false;

  const anchor = kstDayAnchorUtc(todayKst, KST_DAY_START_HOUR);
  const staleAfterMs = anchor.getTime() + MAX_PUBLISH_GAP_MINUTES * 60 * 1000;

  if (now >= staleAfterMs) {
    state.scheduledGapHours = 0;
    state.nextPublishAt = from.toISOString();
    return true;
  }

  return false;
}

/** Repair catch-up slots saved without a real ≥52min gap after the last publish. */
export function reconcileStaleCatchUpSlot(state, from = new Date()) {
  const cap = getDailyPublishCap(state);
  if ((state.publishCountToday ?? 0) >= cap) return false;
  if (!state.lastPublishAt || !state.nextPublishAt) return false;

  const now = from.getTime();
  const lastMs = new Date(state.lastPublishAt).getTime();
  const nextMs = new Date(state.nextPublishAt).getTime();
  const minGapMs = MIN_PUBLISH_GAP_MINUTES * 60 * 1000;

  // Slot already due — never push it forward; publish should run on this cron.
  if (nextMs <= now) return false;

  if (nextMs - lastMs >= minGapMs) return false;

  const storedGapMs =
    typeof state.scheduledGapHours === "number" &&
    state.scheduledGapHours >= MIN_PUBLISH_GAP_HOURS
      ? state.scheduledGapHours * 3_600_000
      : null;
  const gapMs = storedGapMs ?? randomPublishGapMs();
  state.scheduledGapHours = roundHours(gapMs);
  const candidate = lastMs + gapMs;
  state.nextPublishAt = new Date(
    candidate > now ? candidate : now,
  ).toISOString();
  return true;
}

export function ensureNextPublishAt(state) {
  reconcilePublishSchedule(state);
  reconcileOverduePublishSlot(state);
  reconcileStaleCatchUpSlot(state);
  reconcilePublishSlotWithGap(state);

  if (state.nextPublishAt) return;

  if (state.lastPublishAt) {
    if ((state.publishCountToday ?? 0) >= getDailyPublishCap(state)) {
      scheduleNextDayFirstPublish(state);
      return;
    }

    const gapMs = randomPublishGapMs();
    const candidate = new Date(
      new Date(state.lastPublishAt).getTime() + gapMs,
    );
    state.nextPublishAt = (
      candidate.getTime() > Date.now() ? candidate : new Date()
    ).toISOString();
    state.scheduledGapHours = roundHours(gapMs);
    return;
  }

  scheduleFirstPublishOfDay(state);
}

export function formatKst(isoString) {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(isoString));
}

/** Earliest time allowed for the next publish (slot AND min gap after last publish). */
export function minGapPublishAt(state) {
  if (!state.lastPublishAt || !((state.publishCountToday ?? 0) > 0)) return null;
  return new Date(
    new Date(state.lastPublishAt).getTime() +
      MIN_PUBLISH_GAP_MINUTES * 60 * 1000,
  );
}

export function getPublishReadyAt(state, from = new Date()) {
  const candidates = [from.getTime()];
  if (state.nextPublishAt) {
    candidates.push(new Date(state.nextPublishAt).getTime());
  }
  const gapAt = minGapPublishAt(state);
  if (gapAt) candidates.push(gapAt.getTime());
  return new Date(Math.max(...candidates));
}

/** Keep nextPublishAt aligned with the 52min gap — never push an already-due slot. */
export function reconcilePublishSlotWithGap(state, from = new Date()) {
  if (!state.nextPublishAt) return false;

  const now = from.getTime();
  const nextMs = new Date(state.nextPublishAt).getTime();
  if (nextMs <= now) return false;

  const gapAt = minGapPublishAt(state);
  if (!gapAt || nextMs >= gapAt.getTime()) return false;

  state.nextPublishAt = gapAt.toISOString();
  state.scheduledGapHours = Math.max(
    state.scheduledGapHours ?? MIN_PUBLISH_GAP_HOURS,
    MIN_PUBLISH_GAP_HOURS,
  );
  return true;
}
