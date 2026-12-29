// The waitlist tools. seatChance counts how similar past bookings ended; history returns those bookings.
// Every rule here is explained, with its reason, in docs/counting-rules.md.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parseCsv } from './data'

export const TODAY = '2026-11-30' // the exercise's fixed "today"
// ponytail: one festival window, for 2026 only. Add other years' dates when the data covers them.
export const FESTIVAL = { start: '2026-11-05', end: '2026-11-16' } // journey dates, inclusive
export const MIN_BOOKINGS = 10
export const WAITLIST_TYPES = ['GNWL', 'RLWL', 'TQWL'] as const

export type WaitlistType = (typeof WAITLIST_TYPES)[number]
export type Band = '1-10' | '11-20' | '21-30' | '31+'
export type Period = 'festival' | 'other' | 'all'
// train_class: only the requested train and class. all_trains_classes: any train or class, same type, band and period.
export type Scope = 'train_class' | 'all_trains_classes'
export type ExclusionReason = 'pending' | 'train_cancelled' | 'conflicting_duplicate' | 'duplicate' | 'note' | 'invalid'

// One CSV row, exactly as in the file.
export type Booking = Record<
  | 'booking_id' | 'train_no' | 'train_name' | 'from_stn' | 'to_stn' | 'journey_date' | 'travel_class' | 'quota'
  | 'waitlist_type' | 'booked_days_before' | 'wl_at_booking' | 'wl_at_chart' | 'final_status' | 'passenger_note',
  string
>

export type Query = { trainNo: string; travelClass: string; waitlistType: string; wl: number; journeyDate?: string }

type Match = { waitlistType: WaitlistType; band: Band; period: Period; scope: Scope; based_on: number }

// Counts of past bookings, not a probability. confirmed + rac + waitlisted = based_on.
//   confirmed:  ended CNF, a berth of their own.
//   rac:        ended RAC, could board but shared a berth.
//   waitlisted: still WL when the chart was made, so no seat (an e-ticket is then cancelled automatically).
export type SeatChance =
  | (Match & { status: 'ok'; confirmed: number; rac: number; waitlisted: number })
  | (Match & { status: 'not_enough_history'; minimum: number })

export type History = Match & { status: SeatChance['status']; rows: Booking[] }

const OUTCOMES = new Set(['CNF', 'RAC', 'WL'])

export function bandOf(wl: number): Band {
  return wl <= 10 ? '1-10' : wl <= 20 ? '11-20' : wl <= 30 ? '21-30' : '31+'
}

export function periodOf(journeyDate: string): 'festival' | 'other' {
  return journeyDate >= FESTIVAL.start && journeyDate <= FESTIVAL.end ? 'festival' : 'other'
}

// The only note forms we accept, word for word, and only when they agree with the row: still WL at chart,
// so the ticket was cancelled automatically. Fails closed: any other wording (a negation, a hedge,
// extra text) leaves the row out.
const AUTO_CANCEL_NOTE = /^After charting, it remained WL (\d+); the ticket was automatically cancelled\.$/
const AUTO_CANCEL_SHORT = 'The ticket was automatically cancelled.'

function noteExplainsOutcome(b: Booking): boolean {
  if (b.final_status !== 'WL' || !(Number(b.wl_at_chart) > 0)) return false
  const note = b.passenger_note.trim()
  if (note === AUTO_CANCEL_SHORT) return true
  return AUTO_CANCEL_NOTE.exec(note)?.[1] === b.wl_at_chart
}

function reasonToExclude(b: Booking, today: string): ExclusionReason | null {
  if (b.final_status === 'TRAIN_CANCELLED') return 'train_cancelled'
  if (b.final_status === '' || b.journey_date >= today) return 'pending'
  if (!OUTCOMES.has(b.final_status) || !/^[1-9]\d*$/.test(b.wl_at_booking)) return 'invalid'
  if (b.passenger_note.trim() !== '' && !noteExplainsOutcome(b)) return 'note'
  return null
}

// Splits rows into the ones we count and the ones we leave out, with the reason.
export function classify(rows: Booking[], today = TODAY) {
  const byId = new Map<string, Booking[]>()
  for (const b of rows) byId.set(b.booking_id, [...(byId.get(b.booking_id) ?? []), b])

  const eligible: Booking[] = []
  const excluded: { booking: Booking; reason: ExclusionReason }[] = []
  for (const group of byId.values()) {
    const same = group.every((b) => JSON.stringify(b) === JSON.stringify(group[0]))
    // Copies that disagree are all left out: file order says nothing about which one is true.
    if (!same) { for (const b of group) excluded.push({ booking: b, reason: 'conflicting_duplicate' }); continue }
    for (const b of group.slice(1)) excluded.push({ booking: b, reason: 'duplicate' })
    const reason = reasonToExclude(group[0], today)
    if (reason) excluded.push({ booking: group[0], reason })
    else eligible.push(group[0])
  }
  return { eligible, excluded }
}

// The eligible rows and the hash of the exact bytes they came from. One snapshot serves a whole question,
// so the cache key (hash) and the counts (eligible) always describe the same file contents.
export type Snapshot = { hash: string; eligible: Booking[] }

let last: Snapshot | undefined
// Builds a snapshot from CSV bytes, re-parsing only when they differ from the last ones seen.
export function snapshotOf(bytes: Buffer): Snapshot {
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  if (last?.hash !== hash) last = { hash, eligible: classify(parseCsv(bytes.toString('utf8')) as Booking[]).eligible }
  return last
}

// Reads the data file on every call (a few kB), so an edit takes effect in a running process. The path is
// a literal so the build can trace exactly this file into the server bundle; tests use snapshotOf instead.
export function loadSnapshot(): Snapshot {
  return snapshotOf(readFileSync(path.join(process.cwd(), 'data', 'irctc-sample-waitlist-history.csv')))
}
const eligibleFromFile = () => loadSnapshot().eligible

function lookup(q: Query, rows: Booking[]): Match & { rows: Booking[] } {
  const waitlistType = q.waitlistType.trim().toUpperCase()
  const travelClass = q.travelClass.trim().toUpperCase()
  const trainNo = q.trainNo.trim()
  if (!(WAITLIST_TYPES as readonly string[]).includes(waitlistType)) throw new RangeError(`Unknown waitlist type: ${q.waitlistType}`)
  if (!Number.isInteger(q.wl) || q.wl < 1) throw new RangeError(`Waitlist number must be a whole number from 1: ${q.wl}`)
  if (q.journeyDate !== undefined && !isIsoDate(q.journeyDate)) throw new RangeError(`Journey date must be YYYY-MM-DD: ${q.journeyDate}`)

  const band = bandOf(q.wl)
  // No journey date: we can't tell festival from not, so use all dates.
  const period: Period = q.journeyDate ? periodOf(q.journeyDate) : 'all'
  const similar = rows.filter(
    (b) =>
      b.waitlist_type === waitlistType &&
      bandOf(Number(b.wl_at_booking)) === band &&
      (period === 'all' || periodOf(b.journey_date) === period),
  )
  const sameTrain = similar.filter((b) => b.train_no === trainNo && b.travel_class === travelClass)
  const pick = sameTrain.length >= MIN_BOOKINGS
    ? { scope: 'train_class' as const, rows: sameTrain }
    : { scope: 'all_trains_classes' as const, rows: similar }
  return { waitlistType: waitlistType as WaitlistType, band, period, based_on: pick.rows.length, ...pick }
}

function isIsoDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s)
}

export function seatChance(q: Query, rows: Booking[] = eligibleFromFile()): SeatChance {
  const { rows: found, ...match } = lookup(q, rows)
  if (found.length < MIN_BOOKINGS) return { ...match, status: 'not_enough_history', minimum: MIN_BOOKINGS }
  const count = (s: string) => found.filter((b) => b.final_status === s).length
  return { ...match, status: 'ok', confirmed: count('CNF'), rac: count('RAC'), waitlisted: count('WL') }
}

// The bookings behind seatChance for the same query. When there is not enough history,
// these are the few bookings that were found, so the answer can say why.
export function history(q: Query, rows: Booking[] = eligibleFromFile()): History {
  const found = lookup(q, rows)
  return { ...found, status: found.rows.length >= MIN_BOOKINGS ? 'ok' : 'not_enough_history' }
}
