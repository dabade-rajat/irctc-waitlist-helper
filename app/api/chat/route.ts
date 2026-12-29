// The chat route. Takes JSON { question } and returns JSON with only checked text (see lib/chat.ts):
//   { status: 'answer', source, text } or { status: 'no_answer', reason, text }.
// The whole model response is buffered on the server; nothing is streamed before it is checked.
// The key is read here, on the server, and never sent to the browser.
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import { answerQuestion, type NoAnswerReason } from '../../../lib/chat'

const MAX_QUESTION = 500
const cache = new Map<string, string>() // per server instance; see docs/decisions.md

const STATUS: Partial<Record<NoAnswerReason, number>> = { data_unavailable: 503, not_configured: 503, rate_limited: 429, model_unavailable: 502 }

export async function POST(req: Request) {
  const body: unknown = await req.json().catch(() => null)
  const question = (body as { question?: unknown } | null)?.question
  if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION) {
    return Response.json({ error: `Send JSON { "question": "..." } with up to ${MAX_QUESTION} characters.` }, { status: 400 })
  }

  const result = await answerQuestion(question, {
    cache,
    model: () => {
      const apiKey = process.env.OPENROUTER_API_KEY
      return apiKey ? createOpenRouter({ apiKey })('openrouter/free') : undefined
    },
  })
  return Response.json(result, { status: result.status === 'no_answer' ? (STATUS[result.reason] ?? 200) : 200 })
}
