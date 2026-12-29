# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A DZ0 practice starter: a Next.js (App Router) chat app where a free OpenRouter model answers waitlist questions by calling tools over a CSV of **224 invented booking rows** (`data/irctc-sample-waitlist-history.csv`). This is not IRCTC data and the app must never promise a seat. It reports how many similar bookings confirmed or got RAC, and how many rows that figure rests on.

Work arrives as tickets, one at a time. Much of the code is stubs with `TODO (<ticket>)` markers. Don't build ahead of the current ticket:
- **Define (ticket 1):** `lib/waitlist.ts` with `seatChance` and `history`, plus tests and `docs/counting-rules.md`. Some CSV rows must not be counted, on purpose.
- **Connect (ticket 2):** `app/api/chat/route.ts` and `lib/guardrail.ts`, plus `docs/decisions.md`.
- **Build (ticket 3):** `app/page.tsx` from the Figma design.
- **Last ticket:** deploy to Vercel and submit the live link.

## Commands

- `npm install`, then copy `.env.example` to `.env.local` and set `OPENROUTER_API_KEY`
- `npm run dev`: dev server on http://localhost:3000
- `npm test`: Vitest (`vitest run`). It picks up `tests/**/*.test.ts` and `lib/**/*.test.ts`
- Single test: `npx vitest run tests/example.test.ts`, or add `-t "<test name>"`
- `npm run build`: Next.js production build (this is also the type check; there is no lint script)

CI (`.github/workflows/ci.yml`) runs `npm ci`, `npm test` and `npm run build` on every PR, on Node 22, **without an API key**. Tests must not call the model.

Node support: 22.12+ on 22, any 24, or 26+. Versions 23 and 25 are not supported.

## Architecture

- **Data layer (`lib/data.ts`):** `parseCsv` handles quoted fields and CRLF. `lib/waitlist.ts` builds `seatChance`/`history` on top. Exclusion, grouping and widening rules live in `docs/counting-rules.md`; keep code, docs and `tests/waitlist.test.ts` in sync. CSV columns: `booking_id, train_no, train_name, from_stn, to_stn, journey_date, travel_class, quota, waitlist_type, booked_days_before, wl_at_booking, wl_at_chart, final_status, passenger_note`.
- **Chat route:** `app/api/chat/route.ts` is thin; the logic is `answerQuestion` in `lib/chat.ts`, fail closed at every step: `lib/extract.ts` reads the trip with a small accepted grammar (refuses rather than infers), one `loadSnapshot()` gives both the cache key hash and the counts, `generateText` with `stopWhen: isStepCount(5)` and `maxRetries: 0`, every tool call is compared with the question (any mismatch or tool error poisons the turn), and only canonical text from `lib/guardrail.ts` or fixed `NO_ANSWER` text is ever returned. Read `docs/decisions.md` before changing any of it.
- **Tests stay keyless:** model behaviour is mocked with `MockLanguageModelV4` from `ai/test`. Never call a real model in tests. Data-change tests use a fresh temp copy of the CSV via `snapshotOf`; never write to `data/`.
- **Build tracing:** keep CSV paths in `readFileSync(path.join(process.cwd(), 'data', '<literal>'))` form. A variable path makes Turbopack trace the whole project.
- **Key handling:** `OPENROUTER_API_KEY` is read only on the server.
- **UI:** `app/page.tsx` is a placeholder. `@ai-sdk/react` is installed for the client chat hook.

## Handing in

Submissions are a public PR/repo link or a ZIP without `node_modules`, `.next` or `.env.local`. Never commit `.env.local`.
