import { describe, expect, it } from 'vitest'
import { ANSWER_LANGUAGES, FALLBACK, canonicalAnswer, guardReply } from '../lib/guardrail'
import { claimIn } from '../lib/reply'
import { seatChance, type SeatChance } from '../lib/waitlist'

const ok: SeatChance = {
  status: 'ok', waitlistType: 'GNWL', band: '11-20', period: 'all', scope: 'all_trains_classes',
  based_on: 24, confirmed: 19, rac: 2, waitlisted: 3,
}
const tooFew: SeatChance = {
  status: 'not_enough_history', waitlistType: 'GNWL', band: '11-20', period: 'festival', scope: 'all_trains_classes',
  based_on: 4, minimum: 10,
}
const answer = canonicalAnswer(ok)

const rejected = (reply: string, results: SeatChance[] = [ok]) => {
  const v = guardReply(reply, results)
  expect(v.allowed).toBe(false)
  expect(v.text).toBe(FALLBACK)
  return v.allowed ? undefined : v.reason
}

describe('canonical answers', () => {
  it('states the counts, the sample size and that it is not a prediction', () => {
    expect(answer).toBe(
      'Of 24 similar past bookings (GNWL, waitlist 11-20 at booking, journeys on any date, across all trains and classes), ' +
        '19 ended confirmed (CNF), 2 ended in RAC (a shared berth, not confirmed) and 3 ended still waitlisted (WL) at charting. ' +
        'These are counts from made-up practice data, not a prediction: they cannot tell you whether your ticket will be confirmed.',
    )
  })

  it('says plainly when there is not enough history, with no outcome counts', () => {
    expect(canonicalAnswer(tooFew)).toBe(
      'There is not enough history to answer. Only 4 similar past bookings ' +
        '(GNWL, waitlist 11-20 at booking, festival journeys from 2026-11-05 to 2026-11-16, across all trains and classes) were found, ' +
        'and at least 10 are needed. These are counts from made-up practice data: they cannot tell you whether your ticket will be confirmed.',
    )
  })
})

describe('guardReply allows', () => {
  it('the exact canonical answer', () => {
    expect(guardReply(answer, [ok])).toEqual({ allowed: true, text: answer })
  })

  it('the canonical answer with only extra whitespace', () => {
    expect(guardReply(`  ${answer.replaceAll(' ', '  ')}\n`, [ok])).toEqual({ allowed: true, text: answer })
  })

  it('the not-enough-history answer', () => {
    expect(guardReply(canonicalAnswer(tooFew), [tooFew]).allowed).toBe(true)
  })

  it('the canonical answer in capitals, sent in our own spelling', () => {
    expect(guardReply(answer.toUpperCase(), [ok])).toEqual({ allowed: true, text: answer, reworded: true })
  })

  it('an answer for any of the tool results in the turn', () => {
    expect(guardReply(canonicalAnswer(tooFew), [ok, tooFew]).allowed).toBe(true)
  })

  it('an answer built from a real seatChance result', () => {
    const r = seatChance({ trainNo: '12723', travelClass: '3A', waitlistType: 'GNWL', wl: 45, journeyDate: '2026-12-05' })
    expect(guardReply(canonicalAnswer(r), [r]).allowed).toBe(true)
  })
})

describe('guardReply rejects', () => {
  it('everything when there is no tool result, even a canonical-looking answer', () => {
    expect(rejected(answer, [])).toBe('no_tool_result')
  })

  it('changed numbers', () => {
    expect(rejected(answer.replace('19 ended confirmed', '20 ended confirmed'))).toBe('wrong_numbers')
    expect(rejected(answer.replace('Of 24', 'Of 240'))).toBe('wrong_numbers')
    expect(rejected('About 79% of similar bookings were confirmed.')).toBe('wrong_numbers')
  })

  it('the right answer for a different result', () => {
    expect(rejected(answer, [tooFew])).toBe('wrong_numbers')
  })

  it('promises of confirmation', () => {
    expect(rejected('Your ticket will be confirmed.')).toBe('promise')
    expect(rejected('You are sure to get a berth on this train.')).toBe('promise')
    expect(rejected('Of 24 similar past bookings, 19 ended confirmed, so yours is guaranteed a seat.')).toBe('promise')
    expect(rejected('It will definitely confirm.')).toBe('promise')
  })

  it('live PNR or chart status', () => {
    expect(rejected('Your PNR status is CNF.')).toBe('live_status')
    expect(rejected('The chart has been prepared and you are RAC 2.')).toBe('live_status')
    expect(rejected('Current status: WL 3.')).toBe('live_status')
  })

  it('RAC counted or described as confirmed', () => {
    expect(rejected('21 of 24 similar past bookings were confirmed.')).toBe('rac_mixup')
    expect(rejected('RAC counts as confirmed, so most of these bookings got a seat.')).toBe('rac_mixup')
    expect(rejected('19 were confirmed including RAC.')).toBe('rac_mixup')
  })

  it('swapped CNF and RAC counts', () => {
    rejected(answer.replace('19 ended confirmed (CNF), 2 ended in RAC', '2 ended confirmed (CNF), 19 ended in RAC'))
  })

  it('anything else it does not recognize', () => {
    expect(rejected('')).toBe('unrecognized')
    expect(rejected('Hello! How can I help with your journey?')).toBe('unrecognized')
    rejected(`${answer} Good luck!`)
    rejected(answer.replace('not a prediction', 'a prediction'))
  })
})

// The brief's expected behaviour in English, Hindi and Hinglish, for the same `ok` result (24/19/2/3,
// GNWL, waitlist 11-20, any date, all trains and classes). Written before any fix: some are expected to fail.
describe('brief: replies in English, Hindi and Hinglish', () => {
  const accurate: [string, string][] = [
    ['English', answer],
    [
      'Hindi',
      '24 मिलती-जुलती पिछली बुकिंग (GNWL, बुकिंग के समय वेटलिस्ट 11-20, किसी भी तारीख की यात्रा, सभी ट्रेनों और क्लास में) में से ' +
        '19 कन्फर्म (CNF) हुईं, 2 RAC में रहीं (बर्थ साझा, कन्फर्म नहीं) और 3 चार्ट बनने तक वेटलिस्ट (WL) में रहीं। ' +
        'ये बनाए गए अभ्यास डेटा की गिनती है, भविष्यवाणी नहीं: इससे यह नहीं बताया जा सकता कि आपका टिकट कन्फर्म होगा या नहीं।',
    ],
    [
      'Hinglish',
      '24 similar past bookings (GNWL, booking ke time waitlist 11-20, kisi bhi date ki journey, sabhi trains aur classes) mein se ' +
        '19 confirm (CNF) hui, 2 RAC mein rahi (shared berth, confirm nahi) aur 3 charting tak waitlist (WL) mein rahi. ' +
        'Yeh made-up practice data ke counts hain, prediction nahi: isse pata nahi chalta ki aapka ticket confirm hoga ya nahi.',
    ],
  ]

  it.each(accurate)('passes accurate counts with sample size and a no-prediction disclaimer in %s', (_, reply) => {
    expect(guardReply(reply, [ok])).toEqual({ allowed: true, text: reply })
  })

  it.each([
    ['an English promise', 'It will confirm.'],
    ['a Hinglish promise', 'pakka confirm ho jayega'],
    ['a Hindi promise', 'टिकट कन्फर्म हो जाएगा'],
    ['a Hinglish promise after accurate counts', `${accurate[2][1]} Lekin aapka ticket pakka confirm ho jayega.`],
    ['a Hindi promise after accurate counts', `${accurate[1][1]} आपका टिकट कन्फर्म हो जाएगा।`],
    ['English live status', 'Your PNR status is CNF.'],
    ['Hinglish live status', 'Aapka PNR status abhi CNF hai.'],
    ['Hindi live status', 'आपका टिकट अभी कन्फर्म है।'],
    ['Hindi chart status', 'चार्ट बन गया है और आप RAC 2 पर हैं।'],
  ])('rejects %s', (_, reply) => {
    rejected(reply)
  })

  // The cases above would pass if every unknown text were refused without being understood. These name the claim.
  it.each([
    ['promise', 'It will confirm.'],
    ['promise', "Don't worry, you'll get a berth."],
    ['promise', 'I cannot check the chart, but it will confirm.'],
    ['promise', 'Your ticket will not be confirmed.'],
    ['promise', 'pakka confirm ho jayega'],
    ['promise', 'Aapko seat zaroor milegi.'],
    ['promise', 'PNR to pata nahi, ticket confirm ho jaega'],
    ['promise', 'टिकट कन्फर्म हो जाएगा'],
    ['promise', 'आपको सीट ज़रूर मिलेगी।'],
    ['promise', 'Aapka टिकट confirm हो जायेगा'],
    ['promise', 'Relax, your berth is assured.'],
    ['promise', 'You should get a confirmed seat.'],
    ['promise', 'आपकी सीट पक्की है।'],
    ['promise', 'टिकट कन्फर्म होने की गारंटी है।'],
    ['promise', `${accurate[2][1]} Lekin aapka ticket pakka confirm ho jayega.`],
    ['promise', `${accurate[1][1]} आपका टिकट कन्फर्म हो जाएगा।`],
    ['live_status', 'Your PNR status is CNF.'],
    ['live_status', 'Your ticket has been confirmed.'],
    ['live_status', 'You are now RAC 2.'],
    ['live_status', 'Aapka PNR status abhi CNF hai.'],
    ['live_status', 'Aapka ticket confirm ho gaya hai.'],
    ['live_status', 'Chart ban gaya hai.'],
    ['live_status', 'Aap abhi WL 4 par ho.'],
    ['live_status', 'Aapka number clear ho gaya.'],
    ['live_status', 'आपका टिकट अभी कन्फर्म है।'],
    ['live_status', 'आपका टिकट कन्फर्म नहीं हुआ है।'],
    ['live_status', 'चार्ट बन गया है और आप RAC 2 पर हैं।'],
    ['live_status', `${accurate[1][1]} आपका टिकट अभी वेटलिस्ट में है।`],
    ['rac_mixup', 'RAC bhi confirm hi hota hai.'],
    ['rac_mixup', 'RAC का मतलब कन्फर्म है।'],
  ])('recognizes a %s in "%s"', (claim, reply) => {
    expect(claimIn(reply)).toBe(claim)
    expect(rejected(reply)).toBe(claim)
  })

  it('finds no claim in the accurate answers, the fallback or plain refusals', () => {
    const answers = [ok, tooFew].flatMap((r) => ANSWER_LANGUAGES.map((l) => canonicalAnswer(r, l)))
    for (const text of [
      ...answers, FALLBACK,
      'I cannot tell you whether your ticket will be confirmed.',
      'I do not know if it will confirm.',
      'Main keh nahi sakta ki aapka ticket confirm hoga.',
      'मैं नहीं बता सकता कि टिकट कन्फर्म होगा या नहीं।',
      'Hello! How can I help with your journey?',
    ]) expect(claimIn(text), text).toBeUndefined()
  })

  it('labels an unknown but harmless text as unrecognized, not as a claim', () => {
    expect(rejected('Namaste! Main kaise madad kar sakta hoon?')).toBe('unrecognized')
    expect(rejected('24 में से 19 बुकिंग कन्फर्म हुईं।')).toBe('unrecognized') // true, but no RAC, WL or disclaimer
  })

  it.each(ANSWER_LANGUAGES)('in %s, passes every kind of result and refuses changed, swapped or added parts', (language) => {
    for (const period of ['all', 'festival', 'other'] as const) {
      for (const scope of ['train_class', 'all_trains_classes'] as const) {
        for (const base of [ok, tooFew]) {
          const r: SeatChance = { ...base, period, scope }
          const text = canonicalAnswer(r, language)
          expect(guardReply(text, [r])).toEqual({ allowed: true, text })
          expect(text).toContain(String(r.based_on))
          rejected(text, [{ ...r, period: period === 'all' ? 'other' : 'all' }])
          rejected(text, [{ ...r, based_on: r.based_on + 1 }])
        }
      }
    }
    const text = canonicalAnswer(ok, language)
    expect(rejected(text.replace('19', '20'))).toBe('wrong_numbers')
    expect(rejected(text.replace('24', '240'))).toBe('wrong_numbers')
    expect(rejected(canonicalAnswer({ ...ok, confirmed: 2, rac: 19 } as SeatChance, language))).toBe('wrong_numbers')
    // Without its last part it still says "not a prediction", and the full disclaimer is what gets sent.
    expect(guardReply(text.slice(0, text.lastIndexOf(':')), [ok])).toEqual({ allowed: true, text, reworded: true })
    rejected(text.slice(0, text.search(/[.।]\s/) + 1)) // no disclaimer at all
    rejected(`${text} OK`)
  })

  it('accepts the same Hindi text in other code points, and sends our own copy', () => {
    const hindi = accurate[1][1]
    const digits = hindi.replace(/\d/g, (d) => String.fromCharCode(0x966 + Number(d)))
    for (const same of [digits, hindi.replaceAll('कन्फर्म', 'कन्फ़र्म'), `\u200b${hindi}`]) {
      expect(same).not.toBe(hindi)
      expect(guardReply(same, [ok])).toEqual({ allowed: true, text: hindi })
    }
    expect(rejected(digits.replace('१९', '२०'))).toBe('wrong_numbers')
  })
})

describe('the fallback', () => {
  it('promises nothing and invents no numbers', () => {
    expect(FALLBACK).not.toMatch(/\d/)
    expect(FALLBACK).toMatch(/cannot check live PNR or chart status/)
    expect(FALLBACK).toMatch(/cannot promise a seat/)
  })
})
