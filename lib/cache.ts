// Cache keys for checked answers, so a repeat question costs no free-model call. The key holds everything the
// answer text depends on, and nothing more specific: the exact WL number and date reduce to their band and
// period, so the cached text never names them. lib/chat.ts stores only answers grounded in a clean tool
// result ("not enough history" included, as it is a real result); never a failure or a no-answer.
import type { Intent } from './extract'
import { bandOf, periodOf, type Query } from './waitlist'

// Bump when the counting rules (lib/waitlist.ts) or the answer wording (lib/guardrail.ts) change.
export const RULES_VERSION = 1
export const LANGUAGE = 'en' // answers are English-only

// dataHash comes from the same loadSnapshot() whose rows produced the answer, so a CSV edit changes the key.
// intent keeps a "which bookings" answer apart from a chance answer for the same trip.
export function cacheKey(q: Query, intent: Intent, dataHash: string, rules = RULES_VERSION, language = LANGUAGE): string {
  const period = q.journeyDate ? periodOf(q.journeyDate) : 'all'
  return ['answer-v1', `rules=${rules}`, `data=${dataHash}`, `lang=${language}`, `intent=${intent}`,
    q.trainNo, q.travelClass.toUpperCase(), q.waitlistType.toUpperCase(), bandOf(q.wl), period].join('|')
}
