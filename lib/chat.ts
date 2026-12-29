// Answers one passenger question, fail closed. The trip and intent are read from the question first
// (lib/extract.ts); the model may only call the tools with exactly that trip. The whole reply is buffered and
// checked (lib/guardrail.ts) before anything is returned. Only these texts ever leave: a reply that is the
// canonical answer, the canonical answer itself, a cached canonical answer, or a fixed NO_ANSWER message.
import { APICallError, RetryError, generateText, isStepCount, tool, type LanguageModel } from 'ai'
import { z } from 'zod'
import { cacheKey } from './cache'
import { extractQuery, type ExtractFailure, type Intent } from './extract'
import { canonicalAnswer, canonicalHistory, guardReply, normalize, type Verdict } from './guardrail'
import { history, loadSnapshot, seatChance, type History, type Query, type SeatChance, type Snapshot } from './waitlist'

type TurnFailure = 'tool_mismatch' | 'tool_failed'
export type NoAnswerReason =
  ExtractFailure | TurnFailure | 'data_unavailable' | 'not_configured' | 'rate_limited' | 'model_unavailable' | 'no_tool_result'
export type ChatResult =
  // replaced: the fixed tool-result sentence was sent instead of the model's reply, because that was accurate
  // but in other words (sent in its language), was refused, or never came after the tool answered.
  | { status: 'answer'; intent: Intent; source: 'model' | 'canonical' | 'cache'; replaced?: 'reworded' | 'reply_refused' | 'model_error'; text: string }
  | { status: 'no_answer'; reason: NoAnswerReason; text: string }

const ASK_FORM = 'Please ask in this form: <waitlist type> <waitlist number> on train <train number> in <class>, optionally on <YYYY-MM-DD>.'
// Fixed texts with no numbers, so a no-answer can never carry invented or stale counts.
export const NO_ANSWER: Record<NoAnswerReason, string> = {
  live_status: 'I cannot check live PNR, chart or ticket status. I can only count how similar made-up past bookings ended.',
  ambiguous: `Your question mentions more than one trip, value or request, or a date that is not valid, so there is no answer right now. ${ASK_FORM}`,
  unclear: `I could not be sure what you meant, so there is no answer right now. ${ASK_FORM}`,
  unsupported: 'I can only count GNWL, RLWL and TQWL waitlists, with a waitlist number of one or more.',
  missing_details: `I need one train number, class, waitlist type and waitlist number. ${ASK_FORM}`,
  tool_mismatch: 'The lookup did not match your question exactly, so there is no answer right now. Please try again.',
  tool_failed: 'The lookup failed, so there is no answer right now. Please try again.',
  data_unavailable: 'The booking data could not be read, so there is no answer right now. Please try again later.',
  not_configured: 'The chat is not set up yet, so there is no answer right now.',
  rate_limited: 'The free model has reached its usage limit for now, so there is no answer right now. Please try again later.',
  model_unavailable: 'The model could not be reached, so there is no answer right now. Please try again later.',
  no_tool_result: 'No checked answer is available for this question, so there is no answer right now.',
}

const INSTRUCTIONS = [
  'You answer questions about a made-up practice dataset of past Indian railway waitlist bookings.',
  'Call one tool once, with the train number, class, waitlist type, waitlist number and journey date exactly as the passenger wrote them.',
  'Leave out journeyDate if the passenger gave no date.',
  'Use seatChance for how likely a waitlist is to clear, and history if they ask which bookings an answer is based on.',
  'Then reply with the "answer" field of the tool result, word for word, and nothing else.',
  'Never promise a seat, never state live PNR, chart or ticket status, and never call RAC confirmed.',
].join(' ')

const tripInput = z.object({
  trainNo: z.string().describe('Five-digit train number, as the passenger wrote it'),
  travelClass: z.string().describe('Class code such as 3A, 2A or SL'),
  waitlistType: z.string().describe('GNWL, RLWL or TQWL'),
  wl: z.number().int().describe('Waitlist number at booking'),
  journeyDate: z.string().optional().describe('YYYY-MM-DD; leave out if the passenger gave no date'),
})
type TripInput = z.infer<typeof tripInput>
const MISMATCH = { error: 'These arguments do not match the passenger question. There will be no answer for this turn.' }

function sameTrip(args: TripInput, q: Query): boolean {
  return args.trainNo.trim() === q.trainNo &&
    args.travelClass.trim().toUpperCase() === q.travelClass &&
    args.waitlistType.trim().toUpperCase() === q.waitlistType &&
    args.wl === q.wl &&
    (args.journeyDate?.trim() || undefined) === q.journeyDate
}

function isRateLimit(err: unknown): boolean {
  const e = RetryError.isInstance(err) ? err.lastError : err
  return APICallError.isInstance(e) && e.statusCode === 429
}

const noAnswer = (reason: NoAnswerReason): ChatResult => ({ status: 'no_answer', reason, text: NO_ANSWER[reason] })

export type ChatDeps = {
  model: () => LanguageModel | undefined
  cache: Map<string, string>
  snapshot?: () => Snapshot // tests point this at a fixture copy
}

export async function answerQuestion(question: string, { model, cache, snapshot = loadSnapshot }: ChatDeps): Promise<ChatResult> {
  const extracted = extractQuery(question)
  if (!extracted.ok) return noAnswer(extracted.reason)
  const { query: q, intent } = extracted
  // One snapshot for the whole question: the key's data hash and the counts come from the same bytes.
  // If the data can't be read or parsed, there is no answer, and nothing is cached or sent to the model.
  let data: Snapshot
  try {
    data = snapshot()
  } catch {
    return noAnswer('data_unavailable')
  }
  const key = cacheKey(q, intent, data.hash)
  const hit = cache.get(key)
  if (hit) return { status: 'answer', intent, source: 'cache', text: hit }

  const llm = model()
  if (!llm) return noAnswer('not_configured')

  // Any call for another trip, any invalid or failed tool call, poisons the whole turn: no answer, even if
  // another call matched.
  const turn: { chance?: SeatChance; history?: History; poisoned?: TurnFailure } = {}
  const poison = (why: TurnFailure) => { turn.poisoned ??= why }
  const tools = {
    seatChance: tool({
      description: 'Counts how similar past bookings ended: confirmed (CNF), RAC (shared berth) or still waitlisted (WL).',
      inputSchema: tripInput,
      execute: async (args) => {
        if (!sameTrip(args, q)) { poison('tool_mismatch'); return MISMATCH }
        const r = (turn.chance ??= seatChance(q, data.eligible))
        return { ...r, answer: canonicalAnswer(r) }
      },
    }),
    history: tool({
      description: 'Lists the past bookings behind the seatChance count for the same trip.',
      inputSchema: tripInput,
      execute: async (args) => {
        if (!sameTrip(args, q)) { poison('tool_mismatch'); return MISMATCH }
        const h = (turn.history ??= history(q, data.eligible))
        return { status: h.status, based_on: h.based_on, answer: canonicalHistory(h) }
      },
    }),
  }

  let reply = ''
  let failed: unknown
  try {
    // Only this question is sent, never earlier turns, so another trip can't leak in. No retries: each one
    // spends free-tier quota, and a failure after a clean tool result still gets the fixed sentence.
    const result = await generateText({
      model: llm, instructions: INSTRUCTIONS, prompt: question, tools,
      stopWhen: isStepCount(5), maxRetries: 0, abortSignal: AbortSignal.timeout(25_000),
      onStepEnd: (step) => {
        if (step.content.some((p) => p.type === 'tool-error') || step.toolCalls.some((c) => c.invalid)) poison('tool_failed')
      },
    })
    reply = result.text
  } catch (err) {
    failed = err
  }

  if (turn.poisoned) return noAnswer(turn.poisoned)
  const grounded = intent === 'history' ? turn.history : turn.chance
  if (!grounded) return noAnswer(failed === undefined ? 'no_tool_result' : isRateLimit(failed) ? 'rate_limited' : 'model_unavailable')

  const expected = intent === 'history' ? canonicalHistory(turn.history!) : canonicalAnswer(turn.chance!)
  // An accurate reply gets the answer in the language the model used (English, Hindi or Hinglish; history is
  // English only). The cache and the fixed sentence stay English, as the key says.
  const verdict: Verdict | undefined = failed !== undefined ? undefined
    : intent === 'chance' ? guardReply(reply, [turn.chance!])
    : normalize(reply) === expected ? { allowed: true, text: expected } : undefined
  cache.set(key, expected)
  if (verdict?.allowed && verdict.reworded) return { status: 'answer', intent, source: 'canonical', replaced: 'reworded', text: verdict.text }
  return verdict?.allowed
    ? { status: 'answer', intent, source: 'model', text: verdict.text }
    : { status: 'answer', intent, source: 'canonical', replaced: failed === undefined ? 'reply_refused' : 'model_error', text: expected }
}
