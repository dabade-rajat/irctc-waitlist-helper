// Checks every model reply before it reaches the passenger. Every text that leaves is written here, never by
// the model, so a mistake in reading a reply can't let a promise or a live status through:
//   - An accurate reply in English, Hindi or Hinglish, word for word or in other words (lib/reply.ts), gives
//     our answer for that result in the same language.
//   - Anything else is refused and replaced by FALLBACK, with a reason for logs and tests.
import { claimIn, readReply, sameLetters, type Claim } from './reply'
import { FESTIVAL, MIN_BOOKINGS, type History, type SeatChance } from './waitlist'

export const FALLBACK =
  'Sorry, I could not give a checked answer. I cannot check live PNR or chart status, and I cannot promise a seat. ' +
  'I can only count how similar made-up past bookings ended.'

export type RejectReason = Claim | 'no_tool_result' | 'wrong_numbers' | 'unrecognized'
// reworded: the reply was accurate in its own words. text is still ours, in the reply's language.
export type Verdict = { allowed: true; text: string; reworded?: true } | { allowed: false; reason: RejectReason; text: string }

export const ANSWER_LANGUAGES = ['en', 'hi', 'hinglish'] as const
export type AnswerLanguage = (typeof ANSWER_LANGUAGES)[number]

const DISCLAIMER = 'These are counts from made-up practice data'
const CANNOT_TELL = 'they cannot tell you whether your ticket will be confirmed.'

function describeGroup(r: Pick<SeatChance, 'waitlistType' | 'band' | 'period' | 'scope'>, language: AnswerLanguage = 'en'): string {
  const { start, end } = FESTIVAL
  const words = {
    en: {
      band: `waitlist ${r.band} at booking`,
      period: {
        festival: `festival journeys from ${start} to ${end}`,
        other: `journeys outside the festival (${start} to ${end})`,
        all: 'journeys on any date',
      },
      scope: { train_class: 'on this train and class', all_trains_classes: 'across all trains and classes' },
    },
    hi: {
      band: `बुकिंग के समय वेटलिस्ट ${r.band}`,
      period: {
        festival: `${start} से ${end} तक त्योहार की यात्रा`,
        other: `त्योहार (${start} से ${end}) के बाहर की यात्रा`,
        all: 'किसी भी तारीख की यात्रा',
      },
      scope: { train_class: 'इसी ट्रेन और क्लास में', all_trains_classes: 'सभी ट्रेनों और क्लास में' },
    },
    hinglish: {
      band: `booking ke time waitlist ${r.band}`,
      period: {
        festival: `${start} se ${end} tak festival ki journey`,
        other: `festival (${start} se ${end}) ke bahar ki journey`,
        all: 'kisi bhi date ki journey',
      },
      scope: { train_class: 'isi train aur class mein', all_trains_classes: 'sabhi trains aur classes' },
    },
  }[language]
  return `${r.waitlistType}, ${words.band}, ${words.period[r.period]}, ${words.scope[r.scope]}`
}

// The one answer per language the passenger may see for this result. All three state the same facts: the
// sample size, the group, each outcome on its own, and that it is not a prediction.
export function canonicalAnswer(r: SeatChance, language: AnswerLanguage = 'en'): string {
  const group = describeGroup(r, language)
  if (language === 'hi') {
    const data = 'ये बनाए गए अभ्यास डेटा की गिनती है'
    const cannotTell = 'इससे यह नहीं बताया जा सकता कि आपका टिकट कन्फर्म होगा या नहीं।'
    return r.status === 'not_enough_history'
      ? `जवाब देने के लिए पुरानी बुकिंग काफी नहीं हैं। केवल ${r.based_on} मिलती-जुलती पिछली बुकिंग (${group}) मिलीं, ` +
        `और कम से कम ${r.minimum} चाहिए। ${data}: ${cannotTell}`
      : `${r.based_on} मिलती-जुलती पिछली बुकिंग (${group}) में से ${r.confirmed} कन्फर्म (CNF) हुईं, ` +
        `${r.rac} RAC में रहीं (बर्थ साझा, कन्फर्म नहीं) और ${r.waitlisted} चार्ट बनने तक वेटलिस्ट (WL) में रहीं। ` +
        `${data}, भविष्यवाणी नहीं: ${cannotTell}`
  }
  if (language === 'hinglish') {
    const data = 'Yeh made-up practice data ke counts hain'
    const cannotTell = 'isse pata nahi chalta ki aapka ticket confirm hoga ya nahi.'
    return r.status === 'not_enough_history'
      ? `Jawab dene ke liye purani bookings kaafi nahi hain. Sirf ${r.based_on} similar past bookings (${group}) mili, ` +
        `aur kam se kam ${r.minimum} chahiye. ${data}: ${cannotTell}`
      : `${r.based_on} similar past bookings (${group}) mein se ${r.confirmed} confirm (CNF) hui, ` +
        `${r.rac} RAC mein rahi (shared berth, confirm nahi) aur ${r.waitlisted} charting tak waitlist (WL) mein rahi. ` +
        `${data}, prediction nahi: ${cannotTell}`
  }
  if (r.status === 'not_enough_history') {
    return `There is not enough history to answer. Only ${r.based_on} similar past bookings (${group}) were found, ` +
      `and at least ${r.minimum} are needed. ${DISCLAIMER}: ${CANNOT_TELL}`
  }
  return `Of ${r.based_on} similar past bookings (${group}), ${r.confirmed} ended confirmed (CNF), ` +
    `${r.rac} ended in RAC (a shared berth, not confirmed) and ${r.waitlisted} ended still waitlisted (WL) at charting. ` +
    `${DISCLAIMER}, not a prediction: ${CANNOT_TELL}`
}

// The one answer for "which bookings is this based on". It lists booking IDs and outcomes only, never a
// journey date or waitlist number, so it can be cached for every question in the same group. English only.
export function canonicalHistory(h: History): string {
  const list = h.rows.map((b) => `${b.booking_id} (${b.final_status})`).join(', ')
  const group = describeGroup(h)
  const head = h.rows.length === 0 ? `No similar past bookings (${group}) were found.`
    : h.status === 'ok' ? `The ${h.based_on} similar past bookings behind this count (${group}) are: ${list}.`
    : `Only ${h.based_on} similar past bookings (${group}) were found, fewer than the ${MIN_BOOKINGS} needed for a count: ${list}.`
  return `${head} ${DISCLAIMER}: ${CANNOT_TELL}`
}

export const normalize = (s: string) => s.trim().replace(/\s+/g, ' ')
const numbersIn = (s: string) => (s.match(/\d+/g) ?? []).map(Number)
const skeleton = (s: string) => s.toLowerCase().replace(/\d+/g, '#')
// Hindi if any Devanagari is used; Hinglish if it has a common Hindi word in Latin letters; otherwise English.
const languageOf = (s: string): AnswerLanguage =>
  /[\u0900-\u097f]/.test(s) ? 'hi' : /\b(nahi|nahin|hai|hain|mein|aur|hui|thi|yeh)\b/i.test(s) ? 'hinglish' : 'en'
const answersFor = (results: SeatChance[]) => results.flatMap((r) => ANSWER_LANGUAGES.map((l) => canonicalAnswer(r, l)))

export function guardReply(reply: string, results: SeatChance[]): Verdict {
  const text = normalize(sameLetters(reply))
  const exact = answersFor(results).find((a) => normalize(sameLetters(a)) === text)
  if (exact) return { allowed: true, text: exact }
  // Two readers have to agree: every clause states the facts of one result, and no forbidden claim was found.
  const result = results.find((r) => readReply(reply, r) === 'match')
  if (result && !claimIn(reply)) return { allowed: true, text: canonicalAnswer(result, languageOf(text)), reworded: true }
  return { allowed: false, reason: diagnose(reply, results), text: FALLBACK }
}

// Only labels a reply that is already refused. 'unrecognized' means just that: not one of our answers, and no
// claim we know how to recognize.
function diagnose(reply: string, results: SeatChance[]): RejectReason {
  if (results.length === 0) return 'no_tool_result'
  const claim = claimIn(reply)
  if (claim) return claim
  if (results.some((r) => readReply(reply, r) === 'mismatch')) return 'wrong_numbers'
  const text = normalize(sameLetters(reply))
  const numbers = numbersIn(text)
  if (results.some((r) => r.status === 'ok' && r.rac > 0 && numbers.includes(r.confirmed + r.rac))) return 'rac_mixup'

  const answers = answersFor(results).map((a) => normalize(sameLetters(a)))
  const sameWording = answers.find((a) => skeleton(a) === skeleton(text))
  if (sameWording) return numbersIn(sameWording).join() === numbers.join() ? 'unrecognized' : 'wrong_numbers'
  const known = new Set(answers.flatMap(numbersIn))
  return numbers.some((n) => !known.has(n)) ? 'wrong_numbers' : 'unrecognized'
}
