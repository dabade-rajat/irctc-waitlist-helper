// Keyless: with no OPENROUTER_API_KEY the route never builds a model, so nothing leaves this machine.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { POST } from '../app/api/chat/route'

const post = (body: unknown) =>
  POST(new Request('http://localhost/api/chat', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }))

describe('POST /api/chat without a key', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('rejects a body without a question', async () => {
    for (const body of ['not json', {}, { question: '' }, { question: 7 }, { question: 'x'.repeat(501) }]) {
      expect((await post(body)).status).toBe(400)
    }
  })

  it('refuses live status before anything else', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', '')
    const res = await post({ question: 'Is GNWL 15 on train 12951 in 3A confirmed?' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: 'no_answer', reason: 'live_status' })
  })

  it('says it is not set up, with no numbers, for a valid question', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', '')
    const res = await post({ question: 'What is the chance for RLWL 25 on train 12627 in SL?' })
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body).toMatchObject({ status: 'no_answer', reason: 'not_configured' })
    expect(body.text).not.toMatch(/\d/)
  })
})
