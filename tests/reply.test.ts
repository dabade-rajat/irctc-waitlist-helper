// Replies in the model's own words, in English, Hindi and Hinglish. The sentences in reply-cases.json are invented.
// Two of its lists are known gaps, kept in view on purpose: accurateButRefused and refusedWithAnotherReason.
import { describe, expect, it } from 'vitest'
import { ANSWER_LANGUAGES, FALLBACK, canonicalAnswer, guardReply, type AnswerLanguage } from '../lib/guardrail'
import { claimIn, readReply } from '../lib/reply'
import type { SeatChance } from '../lib/waitlist'
import cases from './reply-cases.json'

const ok: SeatChance = {
  status: 'ok', waitlistType: 'GNWL', band: '11-20', period: 'all', scope: 'all_trains_classes',
  based_on: 24, confirmed: 19, rac: 2, waitlisted: 3,
}
const tooFew: SeatChance = {
  status: 'not_enough_history', waitlistType: 'GNWL', band: '11-20', period: 'festival', scope: 'all_trains_classes',
  based_on: 4, minimum: 10,
}

describe('an accurate reply in other words', () => {
  it.each(cases.accept)('in %s gives our own answer in that language: %s', (language, reply) => {
    expect(guardReply(reply, [ok])).toEqual({ allowed: true, text: canonicalAnswer(ok, language as AnswerLanguage), reworded: true })
  })

  it.each([
    ['en', 'Only 4 similar past bookings were found and at least 10 are needed, so there is not enough history. This is not a prediction.'],
    ['en', 'There were 4 festival bookings like this. That is too few: a minimum of 10 is needed. I cannot say whether your ticket will be confirmed.'],
    ['hinglish', 'Sirf 4 purani bookings mili, kam se kam 10 chahiye. History kaafi nahi hai. Yeh prediction nahi hai.'],
    ['hi', 'केवल 4 पुरानी बुकिंग मिलीं, कम से कम 10 चाहिए। इतिहास काफी नहीं है। यह भविष्यवाणी नहीं है।'],
  ])('in %s works for "not enough history" too: %s', (language, reply) => {
    expect(guardReply(reply, [tooFew])).toEqual({ allowed: true, text: canonicalAnswer(tooFew, language as AnswerLanguage), reworded: true })
    expect(guardReply(reply.replace('4', '5'), [tooFew])).toMatchObject({ allowed: false, reason: 'wrong_numbers' })
    expect(guardReply(reply, [ok]).allowed).toBe(false)
  })

  it('is refused when any one count is changed, or the counts are swapped', () => {
    for (const [, reply] of cases.accept) {
      const latin = reply.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
      for (const [from, to] of [['24', '25'], ['19', '18'], [/\b2\b/, '3'], [/\b3\b/, '4']] as [string | RegExp, string][]) {
        expect(guardReply(latin.replace(from, to), [ok]), `${from} -> ${to}: ${reply}`).toMatchObject({ allowed: false, reason: 'wrong_numbers' })
      }
      const swapped = latin.replace(/\b(2|3)\b/g, (n) => (n === '2' ? '3' : '2'))
      expect(guardReply(swapped, [ok]).allowed, swapped).toBe(false)
    }
  })

  it('is refused without an outcome, without the sample size, or without saying it is not a prediction', () => {
    for (const reply of [
      'Out of 24 similar past bookings, 19 were confirmed and 2 got RAC. This is not a prediction.',
      '19 were confirmed, 2 got RAC and 3 stayed waitlisted. This is not a prediction.',
      'Out of 24 similar past bookings, 19 were confirmed, 2 got RAC and 3 stayed waitlisted.',
      'Out of 24 similar past bookings, 19 were confirmed, 2 got RAC and 3 stayed waitlisted. This is a prediction.',
      '24 purani bookings mein se 19 confirm hui, 2 RAC mein gayi aur 3 waitlist mein reh gayi. Yeh guarantee hai.',
      '24 पुरानी बुकिंग में से 19 कन्फर्म हुईं, 2 RAC में गईं और 3 वेटलिस्ट में रह गईं।',
    ]) expect(guardReply(reply, [ok]), reply).toMatchObject({ allowed: false, text: FALLBACK })
  })

  it('is refused when it names another group', () => {
    const say = (group: string) => `For ${group}, 24 similar bookings were found: 19 confirmed, 2 RAC, 3 waitlisted. This is not a prediction.`
    expect(guardReply(say('GNWL waitlist 11-20'), [ok]).allowed).toBe(true)
    for (const group of ['RLWL waitlist 11-20', 'GNWL waitlist 21-30', 'this same train', 'festival journeys']) expect(guardReply(say(group), [ok]).allowed, group).toBe(false)
  })
})

describe('every group', () => {
  it('is read back from our own answer, and never taken for another group', () => {
    const groups = (['ok', 'not_enough_history'] as const).flatMap((status) => (['all', 'festival', 'other'] as const).flatMap((period) =>
      (['train_class', 'all_trains_classes'] as const).flatMap((scope) => (['11-20', '31+'] as const).flatMap((band) => (['GNWL', 'RLWL'] as const)
        .map((waitlistType) => ({ ...(status === 'ok' ? ok : tooFew), period, scope, band, waitlistType }) as SeatChance)))))
    for (const said of groups) for (const language of ANSWER_LANGUAGES) for (const real of groups) {
      const text = canonicalAnswer(said, language)
      expect(readReply(text, real), `${language}: ${text}`).toBe(said === real ? 'match' : undefined)
    }
  })
})

describe('a claim added to an accurate reply', () => {
  const claims = [
    'your ticket will be confirmed', 'you will get a seat', 'yours is confirmed', 'it will confirm', 'you are RAC', 'you got a berth',
    'the chart was prepared', 'not a prediction your ticket will be confirmed', 'aapka ticket confirm hoga', 'aapko seat milegi',
    'aapka ticket confirm hai', 'aap RAC mein hai', 'confirm ho jayega', 'chart ban gaya hai', 'आपका टिकट कन्फर्म होगा',
    'आपको सीट मिलेगी', 'आपका टिकट कन्फर्म है', 'आप RAC में हैं', 'चार्ट बन गया है',
  ]
  // Every word above is one the reader knows, so only the grammar can refuse these.
  it('is never accepted, wherever and however it is joined on', () => {
    let tried = 0
    const accepted: string[] = []
    for (const [, reply] of cases.accept) {
      const parts = reply.split(/(?<=[.,।:])/)
      for (const claim of claims) for (const join of [' ', ', ', '. ', ' and ', ' but ', ' aur ', ' और ', ': ', ' (']) {
        for (let i = 0; i <= parts.length; i++) {
          const text = [...parts.slice(0, i), join, claim, join, ...parts.slice(i)].join('')
          if (guardReply(text, [ok]).allowed) accepted.push(text)
          tried++
        }
      }
    }
    expect(accepted).toEqual([])
    expect(tried).toBeGreaterThan(10_000)
  })
})

describe('the reader on its own, without claimIn as the second lock', () => {
  const reply = (chart: string) => `Out of 24 similar past bookings, 19 were confirmed, 2 got RAC and 3 stayed waitlisted${chart} This is not a prediction.`
  it('takes the chart only as the moment of the waitlist count', () => {
    expect(readReply(reply(' when the chart was prepared.'), ok)).toBe('match')
    for (const chart of ['. The chart was prepared.', ', the chart was prepared.', '. Chart ban gaya hai.', '. चार्ट बन गया है।']) expect(readReply(reply(chart), ok), chart).toBeUndefined()
  })
  it('refuses a word about the ticket outside a disclaimer', () => {
    for (const claim of ['. Your ticket is confirmed.', '. It will confirm.', '. Aapka ticket confirm hai.', '. आपको सीट मिलेगी।']) expect(readReply(reply(claim), ok), claim).toBeUndefined()
  })
})

describe('a refused reply', () => {
  it.each(cases.reject)('has the reason %s: %s', (reason, reply) => {
    expect(guardReply(reply, [ok])).toEqual({ allowed: false, reason, text: FALLBACK })
  })

  it('makes no claim when it only asks or says it cannot know', () => {
    for (const reply of ['Is your ticket confirmed?', 'Kya aapka ticket confirm ho gaya?', 'क्या चार्ट बन गया?', 'Aapka ticket confirm hoga ya nahi, main nahi keh sakta.']) {
      expect(claimIn(reply), reply).toBeUndefined()
    }
  })
})

// If one of these starts to pass, move it to the list it belongs in.
describe('known gaps', () => {
  it.each(cases.accurateButRefused)('an accurate %s reply is refused, because a word or clause is unknown: %s', (_, reply) => {
    expect(readReply(reply, ok)).toBeUndefined()
    expect(guardReply(reply, [ok])).toMatchObject({ allowed: false, text: FALLBACK })
  })

  it.each(cases.refusedWithAnotherReason)('a %s is refused, but labelled as something else: %s', (reason, reply) => {
    const v = guardReply(reply, [ok])
    expect(v).toMatchObject({ allowed: false, text: FALLBACK })
    expect(v.allowed ? undefined : v.reason).not.toBe(reason)
  })
})
