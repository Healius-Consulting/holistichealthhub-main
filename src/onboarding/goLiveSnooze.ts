/** The Go-Live Checklist prompt's "Remind me in 3 days", kept per staff member in this browser. */

const PROMPT_SNOOZED_KEY = 'hhh_go_live_checklist_snoozed';
export const GO_LIVE_SNOOZE_DAYS = 3;

/** "Remind me in 3 days": until when each staff member on this computer has put the prompt off. */
function readSnoozes(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(PROMPT_SNOOZED_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed as Record<string, number> : {};
  } catch {
    return {};
  }
}

export function goLiveSnoozedFor(uid: string, now = Date.now()) {
  const until = readSnoozes()[uid];
  return typeof until === 'number' && until > now;
}

export function snoozeGoLiveChecklist(uid: string, now = Date.now()) {
  try {
    // Expired snoozes are dropped as new ones are written.
    const kept = Object.fromEntries(Object.entries(readSnoozes()).filter(([, until]) => typeof until === 'number' && until > now));
    kept[uid] = now + GO_LIVE_SNOOZE_DAYS * 24 * 60 * 60 * 1000;
    globalThis.localStorage?.setItem(PROMPT_SNOOZED_KEY, JSON.stringify(kept));
  } catch {
    // Storage blocked: it falls back to "next time", which is harmless.
  }
}
