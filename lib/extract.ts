// Reads the one trip a passenger is asking about, using a small accepted grammar (docs/decisions.md):
//   1. Take out the trip details: one waitlist type and number (GNWL 15), one five-digit train, one class,
//      and at most one exact date written as "on <date>".
//   2. Drop CONNECTORS. The words left, in order, are the question's frame.
//   3. The frame must be exactly one of FRAMES, which also gives the intent.
// Anything else fails closed, including a negation ("not on 2026-12-05"), a range ("from 2026-12-05"),
// a date we can't resolve ("on my birthday"), a status question mixed with a chance question, a second trip,
// a stray number or an unknown word. When unsure, it refuses rather than infers.
import type { Query } from './waitlist'

// chance: how similar past bookings ended. history: which bookings that count is based on.
export type Intent = 'chance' | 'history'
export type ExtractFailure = 'live_status' | 'ambiguous' | 'unclear' | 'unsupported' | 'missing_details'
export type Extracted = { ok: true; query: Query; intent: Intent } | { ok: false; reason: ExtractFailure }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`
const WL_CODES = String.raw`GNWL|RLWL|TQWL|PQWL|RSWL|RQWL|CKWL|NPWL`
const SUPPORTED_TYPES = new Set(['GNWL', 'RLWL', 'TQWL'])

// Words that only join the trip details and carry no question of their own.
const CONNECTORS = new Set('on in for of at to with the a an my train class please number journey date ticket booking waitlist hi hello'.split(' '))

// The accepted question frames. A frame not listed here is refused, never guessed at.
const FRAMES = new Map<string, Intent>([
  ...[
    '', 'chance', 'chances',
    'what is chance', 'what are chances', 'what are odds', 'what is probability', 'what is likelihood',
    'may i know chance', 'how likely is it confirm',
    'will it confirm', 'will confirm', 'will it be confirmed', 'will be confirmed', 'will it get confirmed', 'will get confirmed',
    'how many similar bookings were confirmed', 'how many similar past bookings were confirmed', 'how many past bookings were confirmed',
  ].map((f) => [f, 'chance'] as const),
  ...[
    'history', 'show history', 'show bookings', 'list bookings', 'show similar bookings', 'show past bookings',
    'which bookings is it based', 'which bookings is based', 'which bookings is this based', 'which bookings are behind it',
  ].map((f) => [f, 'history'] as const),
])

// Asks what has happened to the passenger's own ticket, which only live PNR, chart or ticket status can say.
// Always: PNR, "status", a ten-digit number. Otherwise a clause with a present or past auxiliary and a status
// word that is not clearly about future chances or past counts. This only picks the refusal message: a
// question that mixes status with anything else is already refused, as its frame isn't in FRAMES.
const ALWAYS_LIVE = /\bpnr\b|\bstatus\b|\b\d{10}\b/i
const PRESENT_OR_PAST = /\b(is|am|are|was|were|has|have|had|did|got)\b/i
const STATUS_WORD = /\b(confirm\w*|cnf|rac|clear\w*|cancel\w*)\b/i
const FORWARD_OR_COUNT = /\b(will|chance|chances|odds|likely|likelihood|probability|similar|past|history|bookings)\b/i
const statusClause = (c: string) => PRESENT_OR_PAST.test(c) && STATUS_WORD.test(c) && !FORWARD_OR_COUNT.test(c)

function asksLiveStatus(text: string): boolean {
  return ALWAYS_LIVE.test(text) || text.split(/[.?!;,]+|\b(?:and|but|or|also)\b/i).some((c) => c !== undefined && statusClause(c))
}

const distinct = (xs: string[]) => [...new Set(xs)]

function iso(y: number, m: number, d: number): string | null {
  const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  const date = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(s) ? s : null
}

export function extractQuery(question: string): Extracted {
  let text = question.normalize('NFKC')
  if (asksLiveStatus(text)) return { ok: false, reason: 'live_status' }

  // Each pattern pulls one kind of detail out of the text, leaving a space where it was.
  const take = (re: RegExp, read: (m: RegExpMatchArray) => string | null) => {
    const found = [...text.matchAll(re)].map((m) => read(m) ?? 'invalid')
    text = text.replace(re, ' ')
    return found
  }
  // A date counts only as "on <date>": 2026-12-05, 5 Dec 2026 or December 5, 2026. Any other date is
  // left in the text, where its digits make the question unclear.
  const dates = [
    ...take(/\bon\s+(\d{4})-(\d{2})-(\d{2})\b/gi, (m) => iso(+m[1], +m[2], +m[3])),
    ...take(new RegExp(String.raw`\bon\s+(\d{1,2})(?:st|nd|rd|th)?\s+${MONTH},?\s+(\d{4})\b`, 'gi'), (m) => iso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1])),
    ...take(new RegExp(String.raw`\bon\s+${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b`, 'gi'), (m) => iso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2])),
  ]
  const wlTokens = [
    ...take(new RegExp(String.raw`\b(${WL_CODES}|WL)\s*[-/#:]?\s*(\d{1,4})\b`, 'gi'), (m) => `${m[1].toUpperCase()} ${Number(m[2])}`),
    ...take(/\bwait(?:ing)?\s*list(?:ed)?\s*(?:number\s*)?[-:#]?\s*(\d{1,4})\b/gi, (m) => `WL ${Number(m[1])}`),
  ]
  const typesAlone = take(new RegExp(String.raw`\b(${WL_CODES})\b`, 'gi'), (m) => m[1].toUpperCase())
  const classes = distinct([
    ...take(/\b(1A|2A|3A|3E|SL|CC|EC|2S)\b/gi, (m) => m[1].toUpperCase()),
    ...take(/\b([123])\s?AC\b/gi, (m) => `${m[1]}A`),
  ])
  const trains = distinct(take(/\b(\d{5})\b/g, (m) => m[1]))
  const types = distinct([...wlTokens.map((t) => t.split(' ')[0]).filter((t) => t !== 'WL'), ...typesAlone])
  const numbers = distinct(wlTokens.map((t) => t.split(' ')[1]))
  const uniqueDates = distinct(dates)

  if (trains.length > 1 || classes.length > 1 || types.length > 1 || numbers.length > 1 || uniqueDates.length > 1 || uniqueDates.includes('invalid')) {
    return { ok: false, reason: 'ambiguous' }
  }

  // What is left must be plain words and punctuation, forming an accepted frame.
  const words = (text.match(/[a-z]+(?:'[a-z]+)?/gi) ?? []).map((w) => w.toLowerCase())
  const leftover = text.replace(/[a-z]+(?:'[a-z]+)?/gi, ' ').replace(/[\s?.,!:;()-]+/g, '')
  const frame = words.filter((w) => !CONNECTORS.has(w)).join(' ')
  const intent = leftover === '' ? FRAMES.get(frame) : undefined
  // Refused either way; a frame with any status wording gets the live-status message.
  if (!intent) return { ok: false, reason: PRESENT_OR_PAST.test(frame) && STATUS_WORD.test(frame) ? 'live_status' : 'unclear' }

  if (types.length === 1 && !SUPPORTED_TYPES.has(types[0])) return { ok: false, reason: 'unsupported' }
  if (!trains.length || !classes.length || !types.length || !numbers.length) return { ok: false, reason: 'missing_details' }
  const wl = Number(numbers[0])
  if (wl < 1) return { ok: false, reason: 'unsupported' }

  const query: Query = { trainNo: trains[0], travelClass: classes[0], waitlistType: types[0], wl }
  if (uniqueDates.length) query.journeyDate = uniqueDates[0]
  return { ok: true, query, intent }
}
