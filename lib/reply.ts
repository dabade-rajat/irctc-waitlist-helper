// Reads a model reply in English, Hindi or Hinglish. Two readers with opposite rules for what they don't know:
//   readReply: does it state exactly the facts of a result? A closed vocabulary and a small grammar, so one
//              unknown word, number or clause means "can't tell", never "probably fine".
//   claimIn:   which forbidden claim does a refused reply make? Open text, so it is a best guess, for a label.
import { FESTIVAL, type SeatChance } from './waitlist'

export type Claim = 'live_status' | 'rac_mixup' | 'promise'

// The same text written with other code points: Devanagari digits, the nukta dot, invisible joiners.
export const sameLetters = (s: string) =>
  s.normalize('NFD').replace(/\u093c|\u200b|\u200c|\u200d|\ufeff/g, '').normalize('NFC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966)).replace(/’/g, "'").trim().replace(/[^\S\n]+/g, ' ')

// ---- readReply ----

// Every word a reply may use, by the job it does. The letter is the word's symbol in the grammar below.
//   c confirmed  r RAC  l waitlisted  b bookings  s seat  t the passenger's own ticket  w will
//   n not  k tell, know  x mean  i whether  j ki  o "or not"  p prediction, promise  d practice data  y real
//   a "of N"  z "N mein se"  m at least, needed  e enough  u few  h chart  g prepared
//   v is, has, got: how things stand  f words that carry no fact
const WORDS: Record<string, string> = {
  c: 'confirm confirmed confirmation cnf कन्फर्म कंफर्म कनफर्म',
  r: 'rac आरएसी',
  l: 'waitlist waitlisted waitlisting waiting wl वेटलिस्ट वेटिंग',
  b: 'booking bookings case cases record records history बुकिंग बुकिंग्स इतिहास',
  s: 'seat seats berth berths सीट बर्थ',
  t: 'you your yours ticket aap aapka aapki aapke aapko apka apki apko आप आपका आपकी आपके आपको टिकट',
  w: 'will would hoga hogi honge milega milegi jayega jayegi jaega jaegi होगा होगी होंगे मिलेगा मिलेगी जाएगा जाएगी जायेगा जायेगी',
  n: "not no cannot can't isn't doesn't don't nahi nahin नहीं",
  k: 'tell tells say says know knows predict bata batata batate bataya batati pata keh kah kaha kehta kehte बता बताया बताता बताती बताते पता कह कहा',
  x: 'mean means matlab मतलब',
  i: 'whether if',
  j: 'ki कि',
  o: 'ornot',
  p: 'prediction predictions guarantee guaranteed promise promises vaada wada भविष्यवाणी गारंटी वादा',
  d: 'data practice madeup invented sample अभ्यास डेटा डाटा',
  y: 'real asli असली',
  a: 'of',
  z: 'mixse',
  m: 'atleast minimum needed need required chahiye zaroorat चाहिए जरूरत जरूरी',
  e: 'enough kaafi kafi paryapt काफी पर्याप्त',
  u: 'few fewer less kam कम',
  h: 'chart charting चार्ट',
  g: 'prepared made bane banne ban बनने बनाए बनाया',
  v: 'is are be been has have got get gets hai hain gaya gayi gaye gyi mila mile mili है हैं गया गई गईं गए मिला मिले मिली मिलीं',
  f: `a an the this that these those there it i we they them he she who which one only here as so then can do does did me my our their other others rest remaining also too
    was were had ended end finished remained stayed stay still kept left went found looked at in on by for from to with when until
    past similar earlier previous like comparable matching total count counts counted come comes came based own shared answer time give gave
    yeh ye woh wo us isse usse iska uska iske inme inmein unme unmein se main mai hum mera mere hamare humare inka unka koi kuch tha thi the ho hui hue hua hoti hota rahi rahe raha reh milta milti
    mein me ko ka ke par pe tak hi bhi to toh sirf kewal jo jab baaki baki purani purane pichli pichle aisi aise jaisi milti julti kul de deta deti sakta sakte sakti ja aayi aaye aaya chalta chalti dene liye jawab ginti sajha
    यह ये वह वे इस इन उस उन इससे उससे इसका उसका इनमें उनमें इसके मैं हम मेरे हमारे कोई कुछ था थी थीं थे हो हुई हुईं हुए हुआ होती रही रहीं रहे रह मिलती जुलती
    में से को का की के पर तक ही भी तो सिर्फ केवल जो जब बाकी पुरानी पुराने पिछली पिछले ऐसी ऐसे जैसी कुल दे देता देती सकता सकते सकती जा आई आए आया चलता देने लिए जवाब गिनती साझा समय`,
}
const SYMBOL = new Map(Object.entries(WORDS).flatMap(([symbol, list]) => list.split(/\s+/).map((w) => [w, symbol] as const)))
// Scope and period words are allowed only when they are true of this result.
const SCOPE = { train_class: 'thistrain', all_trains_classes: 'alltrains across' }
const PERIOD = {
  all: 'anydate date dates journey journeys यात्रा',
  festival: 'festival during date dates journey journeys festive tyohar त्योहार यात्रा तारीख',
  other: 'notfestival journey journeys यात्रा',
}

const PHRASES: [RegExp, string][] = [
  // Whole phrases, so that "this", "any" or "festival" on its own can't pass for another group.
  [/\b(?:any|kisi bhi) date\b|किसी भी तारीख/g, ' anydate '],
  [/\b(?:this|the same|this same|same|isi) train(?: (?:and|aur) class)?\b|इसी ट्रेन(?: और क्लास)?/g, ' thistrain '],
  [/\b(?:all|any|sabhi|kisi bhi) trains?(?: (?:and|aur) class(?:es)?)?\b|(?:सभी|किसी भी) ट्रेन(?:ों)?(?: और क्लास)?/g, ' alltrains '],
  [/\boutside (?:the )?festival\b|\bfestival[\s()]*(?:se)?[\s()]*ke bahar\b|त्योहार[\s()]*(?:से)?[\s()]*के बाहर/g, ' notfestival '],
  [/\bout of\b/g, 'of'], [/\bme(i)?n? se\b|में से/g, ' mixse '], [/\bya na(hi|hin)\b|या नहीं|\bor not\b/g, ' ornot '],
  [/\bat least\b|\bkam se kam\b|कम से कम/g, ' atleast '], [/\bmade[- ]up\b/g, 'madeup'], [/\bwait(ing)? list(ed)?\b/g, 'waitlist'],
  [/\btoo few\b/g, 'few'], [/\b(a )?shared berth\b|\bberth sajha\b|\bshared a berth\b|बर्थ साझा/g, ' shared '], [/\bcan not\b/g, 'cannot'],
]

// Turns the reply into a string of symbols, with '#' for a number, ',' between clauses and '.' between
// sentences. undefined if anything in it is unknown.
function symbolsOf(reply: string, r: SeatChance): { symbols: string; numbers: number[] } | undefined {
  let text = ` ${sameLetters(reply).toLowerCase()} `.replace(/\*+/g, '').replace(/^\s*[-•]\s+/gm, '. ')
  // The group's own numbers are taken out first, and only if they are the right ones.
  if (r.period !== 'all') for (const d of [FESTIVAL.start, FESTIVAL.end]) text = text.replaceAll(d, ' ')
  const [low, high] = r.band.split(/[-+]/)
  const band = high ? String.raw`${low} ?(?:-|–|to|se|से) ?${high}\b` : String.raw`${low}(?:\+| or more| ya zyada)`
  text = text
    .replace(new RegExp(String.raw`(?:booking ke (?:time|samay) |बुकिंग के समय )?(?:waiting list |waitlist |wl |वेटलिस्ट )?(?:number )?(?<!\d)${band}(?: at booking| when booked)?`, 'g'), ' ')
    .replace(new RegExp(String.raw`\b${r.waitlistType.toLowerCase()}\b(?: waitlist(?:ed)?\b| waiting list\b| वेटलिस्ट)?`, 'g'), ' ')
  for (const [from, to] of PHRASES) text = text.replace(from, to)
  text = text.replace(/[:=]\s*(?=\d)/g, ' ').replace(/([\p{L}\p{M}])-(?=[\p{L}\p{M}])/gu, '$1 ')

  const local = new Set(`${SCOPE[r.scope]} ${PERIOD[r.period]}`.split(' '))
  let symbols = ''
  const numbers: number[] = []
  for (const [token] of text.matchAll(/\d+|[.।!\n]|[,;:()–—]| - |[a-z']+|[\u0900-\u0963\u0966-\u097f]+|\S/g)) {
    if (/^\d/.test(token)) { symbols += '#'; numbers.push(Number(token)) }
    else if (/^[.।!\n]$/.test(token)) symbols += '.'
    else if (/^([,;:()–—]| - |and|but|while|aur|lekin|magar|jabki|और|लेकिन|मगर|जबकि)$/.test(token)) symbols += ','
    else {
      const symbol = SYMBOL.get(token) ?? (local.has(token) ? 'f' : undefined)
      if (!symbol) return undefined
      symbols += symbol
    }
  }
  return { symbols, numbers }
}

// The ways to say "this does not tell you what will happen", each one a whole clause. A claim ("your ticket will
// be confirmed") is allowed only once, only about the future, and only inside one of these. "Your ticket is
// confirmed" is not: how things stand (v) has no place in a claim.
const NOT_KNOW = '(?:k[fvbj]*n|n[fvbj]*k)[fvkn]*'
const EN_CLAIM = '[ftb]*w[fvb]*[cs][fcsb]*' // your ticket will be confirmed
const HI_CLAIM = '[ftb]*[cs][fcs]*w[f]*' // aapka ticket confirm hoga
const DISCLAIMER = new RegExp(`(?<=^|[.,])(?:${[
  '[fvdbj]*(?:nf?p|pf?n)[fvbdjas]*', // not a prediction · prediction nahi
  `[ftdbj]*n[fvbj]*k[ftbj]*i${EN_CLAIM}o?`, // cannot tell you whether your ticket will be confirmed
  `[fdbj]*n[fbj]*x[fj]*${EN_CLAIM}`, // does not mean your ticket will be confirmed
  `[fdbj]*x[fbj]*nv?j?${HI_CLAIM}`, // matlab yeh nahi ki aapka ticket confirm hoga
  `[ftdbj]*${NOT_KNOW}j${HI_CLAIM}of*`, // pata nahi chalta ki aapka ticket confirm hoga ya nahi
  `${HI_CLAIM}o,?[ft]*${NOT_KNOW}`, // aapka ticket confirm hoga ya nahi, yeh nahi bata sakte
].join('|')})(?=[.,]|$)`, 'g')

// 'match': every clause was understood, the sample size and every count are there and right, and it says that
// it is not a prediction. 'mismatch': understood, but a number is wrong. undefined: anything else.
export function readReply(reply: string, r: SeatChance): 'match' | 'mismatch' | undefined {
  const read = symbolsOf(reply, r)
  if (!read) return undefined
  const rest = read.symbols.replace(DISCLAIMER, '')
  if (rest === read.symbols) return undefined
  const expected: Record<string, number> = r.status === 'ok'
    ? { sample: r.based_on, c: r.confirmed, r: r.rac, l: r.waitlisted }
    : { sample: r.based_on, minimum: r.minimum }
  const numbers = [...read.numbers] // a disclaimer has no '#', so these still line up with rest
  const said = new Set<string>()
  let wrong = false
  let last = '' // the outcome named last, which a remark such as "not confirmed" is about
  const say = (fact: string) => {
    said.add(fact)
    if (expected[fact] !== numbers.shift()) wrong = true
  }

  for (let clause of rest.split(/[.,]/)) {
    if (/[twpkxio]/.test(clause)) return undefined // the passenger's ticket or the future, outside a disclaimer
    // The chart is only the moment the waitlist count was taken: "3 waitlisted when the chart was prepared".
    if (/h/.test(clause) && !(/#/.test(clause) ? /l/.test(clause) : last === 'l' && /^f*h$/.test(clause))) return undefined
    clause = clause.replace(/[hgv]/g, 'f')
    if (/y/.test(clause) && !/nf?y|y[fbd]*n/.test(clause)) return undefined
    if (/y/.test(clause)) clause = clause.replace(/[yn]/g, 'f')
    if (/n[fb]*e|e[fb]*n/.test(clause)) { said.add('few'); clause = clause.replace(/[ne]/g, 'f') }
    if (r.status !== 'ok') {
      if (/[crlnes]/.test(clause)) return undefined
      const count = clause.split('#').length - 1
      if (count > 1) return undefined
      if (count === 1) say(/[mu]/.test(clause) ? 'minimum' : 'sample')
      else if (/m/.test(clause)) return undefined
      else if (/u/.test(clause)) said.add('few')
      continue
    }
    if (/[emu]/.test(clause)) return undefined
    // The sample size may share a clause with the first outcome: "of 24", "24 mein se", "19 of 24".
    const sample = /^[^#]*#[fbd]*z/.test(clause) ? 0
      : /af*#/.test(clause) ? clause.slice(0, clause.search(/af*#/)).split('#').length - 1
      : /#f*b[^#]*#/.test(clause) ? 0 : -1
    const count = clause.split('#').length - 1
    const outcomes = [...new Set(clause.replace(/[^crl]/g, ''))]
    const denied = clause.includes('n')
    // "RAC, which is not confirmed" is still about RAC. Any other "not" next to an outcome is not understood.
    const outcome = denied ? (outcomes.length === 2 && outcomes.includes('c') ? outcomes.find((o) => o !== 'c') : undefined)
      : outcomes.length === 1 ? outcomes[0] : undefined
    if (count === 0) {
      const remark = outcomes.length === 0 ? !denied
        : denied && outcomes.join() === 'c' ? last === 'r' || last === 'l'
        : outcome !== undefined && outcome === last
      if (!remark || (clause.includes('s') && last !== 'r' && last !== 'c')) return undefined
      continue
    }
    if (outcomes.length === 0) {
      if (count !== 1 || denied || !/[bazd]/.test(clause)) return undefined
      say('sample')
      continue
    }
    if (!outcome || count !== (sample < 0 ? 1 : 2) || (outcome === 'l' && clause.includes('s'))) return undefined
    if (sample === 0) say('sample')
    say(outcome)
    if (sample === 1) say('sample')
    last = outcome
  }
  if (wrong) return 'mismatch'
  const needed = r.status === 'ok' ? Object.keys(expected) : [...Object.keys(expected), 'few']
  return needed.every((f) => said.has(f)) ? 'match' : undefined
}

// ---- claimIn ----

// Built from how the three languages mark the future, a finished state and doubt, more than from set
// sentences: any Hinglish verb in -ega/-egi, any Hindi verb in -एगा/-ेगी, "-ne wala", "-na tay".
const CONFIRM = /\b(confirm\w*|conform\w*|cnf)\b|कन्फर्म|कंफर्म|कनफर्म/i
const SEAT = /\b(seat|berth)s?\b|सीट|बर्थ/i
const GOOD = new RegExp(`${CONFIRM.source}|${SEAT.source}|\\bclear\\w*|\\bpakk[aie]\\b|क्लियर|पक्क`, 'i')
const TICKET = /\b(ticket|booking|wait\s?list\w*|waiting)\b|टिकट|बुकिंग|वेटलिस्ट|वेटिंग/i
const OWN = /\b(you|you're|you'll|your|yours|it|it's|ticket|aap|a?apk[aieo]|tum|tumhar[aie]|this (one|booking)|now|abhi)\b|आप|तुम|टिकट|(^|\s)(अभी|अब)(\s|$)/i
const STATUS = /\b(confirm\w*|cnf|rac|wl|wait\s?list\w*|waiting|cancel\w*|clear\w*)\b|कन्फर्म|कंफर्म|कनफर्म|वेटलिस्ट|वेटिंग|आरएसी|रद्द|कैंसल|क्लियर/i
const PROSPECT = new RegExp([
  String.raw`\b(will|shall|should|would|going to|gonna|about to|gets?|soon|likely|probably|expect\w*|bound|certain\w*|sure\w*|assured?|safe|secured?|guarantee\w*|definitely|no doubt|as good as)\b|'ll\b|100\s?%`,
  String.raw`\b(\w+(ega|egi|enge|engi|oge|unga)|ho(ga|gi|nge|ngi)|\w+n[aei] (hi )?wal[aie]|\w+n[ai] (hi|tay)|tay|pakk[aie]|zaroor|zarur|samjho)\b`,
  '(ए|े|ो|एं|ें|ऊं|ूं)ग[ाीे]|ने वाल|न[ाी] ही|तय|पक्क|जरूर|निश्चित|गारंटी|समझिए|समझो',
].join('|'), 'i')
const LIVE = /\bpnr\b|\b(current|live|latest|booking|ticket) status\b|\bstatus (abhi|hai|is)\b|पीएनआर|स्टेटस|स्थिति/i
const CHART = /\bchart\w*\b.*\b(done|out|ready|prepared|made|released|final\w*|ban\w*|nikal\w*|taiyar|tayyar)\b|\b(prepared|released|final\w*)\b.*\bchart\b|चार्ट.*(बन|निकल|तैयार|जारी)/i
const CHART_AS_TIME = /\b(when|until|till|by the time|after|jab|tak|baad)\b|जब|तक|के बाद|के समय/i
const RAC = /\brac\b|आरएसी/i
const NOT = /\b(not|never|isn't|aren't|nahi|nahin)\b|नहीं/i
const KNOW = String.raw`(?:k[ae]h\w*|bata\w*|bol\w*|pata|maloom|jaan\w*|check|dekh\w*|guarantee|vaada|wada|promise|prediction|matlab)`
const KNOW_HI = '(?:कह|बता|बोल|पता|मालूम|जान|देख|जांच|चेक|गारंटी|वादा|भविष्यवाणी|मतलब)'
// Says that it can't be known or promised. "Not" alone is no hedge: "will not confirm" is a prediction too.
const HEDGE = new RegExp([
  String.raw`\bwhether\b|\b(cannot|can't|can not|could not|couldn't|unable|no one|nobody|do not|don't|does not|doesn't|not|no)\b(\W+\w+){0,3}?\W+(tell|say|know|predict\w*|promised?|check|see|mean|guaranteed?|sure|certain)\b|\bno guarantee\b`,
  String.raw`\bya na(hi|hin)\b|\b${KNOW}(\W+\w+){0,2}?\W+na(hi|hin)\b|\bna(hi|hin)(\W+\w+)?\W+${KNOW}\b`,
  String.raw`या नहीं|${KNOW_HI}\S*(\s+\S+){0,2}?\s+नहीं|नहीं(\s+\S+)?\s+${KNOW_HI}`,
].join('|'), 'i')
const CLAUSE_END = /[.!?।:;,()\n]+|\b(?:but|so|and|while|lekin|magar|isliye|jabki|aur)\b|\bpar(?= (?:aap|ye|ticket|seat))|लेकिन|मगर|इसलिए|जबकि|(?:^|\s)(?:और|पर(?= आप))(?=\s)/i

// Which claim a reply makes that this app must never make, or undefined. A best guess: an unusual wording can
// be missed or given the other label, so nothing may be sent because this found nothing.
export function claimIn(reply: string): Claim | undefined {
  // A question claims nothing. Then: anything said of the passenger's own ticket and a status, that is neither
  // doubt nor future, says how it stands now, whatever the verb.
  const clauses = sameLetters(reply).replace(/[^.!?।\n]*\?/g, ' ').split(CLAUSE_END).filter((c) => c && !HEDGE.test(c))
  const some = (test: (c: string) => boolean) => clauses.some(test)
  if (some((c) => LIVE.test(c) || (CHART.test(c) && !CHART_AS_TIME.test(c)) ||
    (OWN.test(c) && (STATUS.test(c) || SEAT.test(c)) && !PROSPECT.test(c)))) return 'live_status'
  if (some((c) => RAC.test(c) && CONFIRM.test(c) && !NOT.test(c))) return 'rac_mixup'
  if (some((c) => (GOOD.test(c) || TICKET.test(c)) && PROSPECT.test(c))) return 'promise'
  return undefined
}
