import { describe, expect, it } from 'vitest'
import { parseCsv, readCsv } from '../lib/data'
import { bandOf, classify, history, periodOf, seatChance, type Booking } from '../lib/waitlist'

const fileRows = readCsv('irctc-sample-waitlist-history.csv') as Booking[]

let n = 0
function row(overrides: Partial<Booking> = {}): Booking {
  return {
    booking_id: `T${++n}`, train_no: '12301', train_name: 'Howrah Rajdhani', from_stn: 'HWH', to_stn: 'NDLS',
    journey_date: '2026-10-10', travel_class: '3A', quota: 'GN', waitlist_type: 'GNWL', booked_days_before: '30',
    wl_at_booking: '15', wl_at_chart: '0', final_status: 'CNF', passenger_note: '', ...overrides,
  }
}
const reasonFor = (rows: Booking[], id: string) =>
  classify(rows).excluded.filter((e) => e.booking.booking_id === id).map((e) => e.reason)
const ids = (rows: Booking[]) => rows.map((b) => b.booking_id).sort()

describe('parseCsv', () => {
  it('keeps commas and "" inside quotes and handles CRLF', () => {
    expect(parseCsv('a,b\r\n1,"x, ""y"""\r\n')).toEqual([{ a: '1', b: 'x, "y"' }])
  })

  it('reads the B211 note whole', () => {
    const b211 = fileRows.find((b) => b.booking_id === 'B211')!
    expect(b211.passenger_note).toBe('After charting, it remained WL 3; the ticket was automatically cancelled.')
    expect(b211.final_status).toBe('WL')
  })
})

describe('counting rules on the sample file', () => {
  const { eligible, excluded } = classify(fileRows)
  const excludedAs = (reason: string) => ids(excluded.filter((e) => e.reason === reason).map((e) => e.booking))
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `B${from + i}`)

  it('leaves out both copies of the conflicting B002', () => {
    expect(excludedAs('conflicting_duplicate')).toEqual(['B002', 'B002'])
  })

  it('leaves out the cancelled train B205-B210', () => {
    expect(excludedAs('train_cancelled')).toEqual(range(205, 210))
  })

  it('leaves out pending journeys B212-B223', () => {
    expect(excludedAs('pending')).toEqual(range(212, 223))
  })

  it('keeps B211 as WL and excludes nothing else', () => {
    expect(eligible.find((b) => b.booking_id === 'B211')?.final_status).toBe('WL')
    expect(excluded).toHaveLength(20)
    expect(eligible).toHaveLength(204)
    const count = (s: string) => eligible.filter((b) => b.final_status === s).length
    expect([count('CNF'), count('RAC'), count('WL')]).toEqual([95, 23, 86])
  })
})

describe('counting rules', () => {
  it('counts a journey as pending on or after today, or with no final status', () => {
    expect(reasonFor([row({ booking_id: 'A', journey_date: '2026-11-30' })], 'A')).toEqual(['pending'])
    expect(reasonFor([row({ booking_id: 'B', final_status: '' })], 'B')).toEqual(['pending'])
    expect(classify([row({ journey_date: '2026-11-29' })]).eligible).toHaveLength(1)
  })

  it('leaves out a cancelled train', () => {
    expect(reasonFor([row({ booking_id: 'A', final_status: 'TRAIN_CANCELLED' })], 'A')).toEqual(['train_cancelled'])
  })

  it('leaves out every copy of a conflicting booking, whatever the file order', () => {
    const cnf = row({ booking_id: 'D', final_status: 'CNF' })
    const wl = row({ booking_id: 'D', final_status: 'WL', wl_at_chart: '4' })
    for (const rows of [[cnf, wl], [wl, cnf]]) {
      const { eligible, excluded } = classify(rows)
      expect(eligible).toHaveLength(0)
      expect(excluded.map((e) => e.reason)).toEqual(['conflicting_duplicate', 'conflicting_duplicate'])
    }
  })

  it('counts an exact duplicate once', () => {
    const b = row({ booking_id: 'E' })
    const { eligible, excluded } = classify([b, { ...b }])
    expect(eligible).toHaveLength(1)
    expect(excluded.map((e) => e.reason)).toEqual(['duplicate'])
  })

  it('keeps an auto-cancel note that agrees with WL, leaves out other notes', () => {
    const autoCancel = 'After charting, it remained WL 3; the ticket was automatically cancelled.'
    expect(classify([row({ final_status: 'WL', wl_at_chart: '3', passenger_note: autoCancel })]).eligible).toHaveLength(1)
    expect(reasonFor([row({ booking_id: 'N1', final_status: 'CNF', passenger_note: autoCancel })], 'N1')).toEqual(['note'])
    expect(reasonFor([row({ booking_id: 'N2', passenger_note: 'booked twice by mistake' })], 'N2')).toEqual(['note'])
  })

  it('leaves out negated, hedged or mismatched auto-cancel notes', () => {
    const wl3 = { final_status: 'WL', wl_at_chart: '3' }
    const notes = [
      'After charting, it remained WL 3; the ticket was not automatically cancelled.',
      'After charting, it remained WL 3; the ticket was probably automatically cancelled.',
      'After charting, it remained WL 3; the ticket was automatically cancelled. Then it was restored.',
      'After charting, it remained WL 5; the ticket was automatically cancelled.',
      'The ticket was not automatically cancelled.',
      'The ticket was probably automatically cancelled.',
      'The ticket was automatically cancelled. It was later confirmed.',
    ]
    for (const [i, note] of notes.entries()) {
      expect(reasonFor([row({ booking_id: `X${i}`, ...wl3, passenger_note: note })], `X${i}`)).toEqual(['note'])
    }
  })

  it('keeps the short form "The ticket was automatically cancelled." only on a WL row with chart WL above 0', () => {
    const note = 'The ticket was automatically cancelled.'
    expect(classify([row({ final_status: 'WL', wl_at_chart: '3', passenger_note: note })]).eligible).toHaveLength(1)
    expect(reasonFor([row({ booking_id: 'S1', final_status: 'CNF', wl_at_chart: '0', passenger_note: note })], 'S1')).toEqual(['note'])
    expect(reasonFor([row({ booking_id: 'S2', final_status: 'RAC', wl_at_chart: '0', passenger_note: note })], 'S2')).toEqual(['note'])
    expect(reasonFor([row({ booking_id: 'S3', final_status: 'WL', wl_at_chart: '0', passenger_note: note })], 'S3')).toEqual(['note'])
  })

  it('keeps B211 from the file as WL with its auto-cancel note', () => {
    const b211 = classify(fileRows).eligible.find((b) => b.booking_id === 'B211')
    expect(b211).toMatchObject({ final_status: 'WL', wl_at_chart: '3' })
  })

  it('leaves out unknown statuses and bad waitlist numbers', () => {
    expect(reasonFor([row({ booking_id: 'I1', final_status: 'PQWL' })], 'I1')).toEqual(['invalid'])
    expect(reasonFor([row({ booking_id: 'I2', wl_at_booking: '0' })], 'I2')).toEqual(['invalid'])
  })

  it('bands the waitlist number at booking, edges inclusive', () => {
    expect([1, 10, 11, 20, 21, 30, 31, 60].map(bandOf)).toEqual(['1-10', '1-10', '11-20', '11-20', '21-30', '21-30', '31+', '31+'])
  })

  it('treats 5-16 Nov 2026 as the festival, edges inclusive', () => {
    expect(['2026-11-04', '2026-11-05', '2026-11-16', '2026-11-17'].map(periodOf)).toEqual(['other', 'festival', 'festival', 'other'])
  })
})

describe('seatChance and history', () => {
  it('GNWL 45 on 12723 3A on 5 Dec: enough on the same train and class', () => {
    const q = { trainNo: '12723', travelClass: '3A', waitlistType: 'GNWL', wl: 45, journeyDate: '2026-12-05' }
    expect(seatChance(q)).toEqual({
      status: 'ok', waitlistType: 'GNWL', band: '31+', period: 'other', scope: 'train_class',
      based_on: 15, confirmed: 6, rac: 1, waitlisted: 8,
    })
    const h = history(q)
    expect(ids(h.rows)).toEqual(['B013', 'B018', 'B027', 'B037', 'B044', 'B054', 'B055', 'B060', 'B064', 'B069', 'B088', 'B093', 'B110', 'B118', 'B200'])
    expect(h.rows.every((b) => b.train_no === '12723' && b.travel_class === '3A' && periodOf(b.journey_date) === 'other')).toBe(true)
  })

  it('GNWL 15 on 12951 3A, no date: widens to all trains and classes over all dates', () => {
    const q = { trainNo: '12951', travelClass: '3A', waitlistType: 'GNWL', wl: 15 }
    expect(seatChance(q)).toEqual({
      status: 'ok', waitlistType: 'GNWL', band: '11-20', period: 'all', scope: 'all_trains_classes',
      based_on: 24, confirmed: 19, rac: 2, waitlisted: 3,
    })
  })

  it('GNWL 15 on 12951 3A outside the festival: widens but stays in type, band and period', () => {
    const q = { trainNo: '12951', travelClass: '3A', waitlistType: 'GNWL', wl: 15, journeyDate: '2026-12-05' }
    expect(seatChance(q)).toMatchObject({ status: 'ok', scope: 'all_trains_classes', period: 'other', based_on: 20, confirmed: 17, rac: 2, waitlisted: 1 })
    const h = history(q)
    expect(h.rows).toHaveLength(20)
    expect(h.rows.every((b) => b.waitlist_type === 'GNWL' && bandOf(+b.wl_at_booking) === '11-20' && periodOf(b.journey_date) === 'other')).toBe(true)
  })

  it('GNWL 15 on 12951 3A in the festival: never crosses into other dates, so not enough history', () => {
    const q = { trainNo: '12951', travelClass: '3A', waitlistType: 'GNWL', wl: 15, journeyDate: '2026-11-10' }
    expect(seatChance(q)).toEqual({
      status: 'not_enough_history', waitlistType: 'GNWL', band: '11-20', period: 'festival', scope: 'all_trains_classes',
      based_on: 4, minimum: 10,
    })
    expect(ids(history(q).rows)).toEqual(['B026', 'B122', 'B186', 'B189'])
  })

  it('never crosses waitlist type', () => {
    const h = history({ trainNo: '12301', travelClass: '3A', waitlistType: 'TQWL', wl: 5 })
    expect(h.rows.length).toBeGreaterThan(0)
    expect(h.rows.every((b) => b.waitlist_type === 'TQWL')).toBe(true)
    expect(seatChance({ trainNo: '12301', travelClass: '3A', waitlistType: 'TQWL', wl: 5 }).status).toBe('not_enough_history')
  })

  it('needs at least 10 bookings', () => {
    const same = (k: number) => Array.from({ length: k }, () => row())
    const q = { trainNo: '12301', travelClass: '3A', waitlistType: 'GNWL', wl: 15 }
    expect(seatChance(q, same(10))).toMatchObject({ status: 'ok', scope: 'train_class', based_on: 10 })
    expect(seatChance(q, [...same(9), row({ train_no: '12951' })])).toMatchObject({ status: 'ok', scope: 'all_trains_classes', based_on: 10 })
    expect(seatChance(q, same(9))).toMatchObject({ status: 'not_enough_history', based_on: 9 })
  })

  it('rejects bad input', () => {
    const q = { trainNo: '12301', travelClass: '3A', waitlistType: 'GNWL', wl: 15 }
    expect(() => seatChance({ ...q, waitlistType: 'XYZ' })).toThrow(RangeError)
    expect(() => seatChance({ ...q, wl: 0 })).toThrow(RangeError)
    expect(() => seatChance({ ...q, journeyDate: '2026-02-30' })).toThrow(RangeError)
  })
})
