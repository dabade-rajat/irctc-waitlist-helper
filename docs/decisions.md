# Decisions: the guarded chat route

How `POST /api/chat` answers a passenger, why it is built this way, and what it can't do. The counting rules are in `docs/counting-rules.md`.

## The flow

`app/api/chat/route.ts` takes JSON `{ "question": "..." }` (up to 500 characters) and calls `answerQuestion` in `lib/chat.ts`:

1. **Read the trip from the question** (`lib/extract.ts`). If it can't be read with certainty, there is no answer and the model is never called.
2. **Read the data**: one snapshot of the CSV (its hash plus the eligible rows) for the whole question. If it can't be read, there is no answer.
3. **Check the cache**, keyed by the trip's group and intent. A hit is returned without calling the model.
4. **Call the model** (`openrouter/free`, via `generateText` with `stopWhen: isStepCount(5)`), with only the current question. Its tools are `seatChance` and `history`.
5. **Check every tool call** against the trip from step 1. Any call with a different train, class, waitlist type, waitlist number or date, a dropped or added date, invalid input, or a tool failure poisons the whole turn: there is no answer and nothing is cached, even if another call matched.
6. **Check the reply.** The whole response is buffered on the server; nothing is streamed. Only our canonical answer for the tool result is ever sent, in English, Hindi or Hinglish (`lib/guardrail.ts`, see "Reply languages"). A reply that states the same facts in other words gets it in the reply's language (`replaced: "reworded"`). If the reply is refused, or the model fails after the tool answered, the fixed tool-result sentence is sent instead (`source: "canonical"`, with `replaced: "reply_refused"` or `"model_error"`).
7. **No answer** when the tool returned nothing for the question's intent, or the model failed before calling it or never called it. No-answer texts are fixed and contain no numbers, so they can't carry invented or stale counts.

The response is always JSON: `{ status: "answer", intent, source, text }` or `{ status: "no_answer", reason, text }`. HTTP status is 200 for both, except 400 for a bad request, 429 when the free model is rate-limited, 502 when it can't be reached, and 503 when the data can't be read or no key is set.

## The accepted question grammar

`extractQuery` takes out the trip details, drops connector words, and requires what is left (the frame) to be one of a fixed list. It refuses rather than infers.

- **Trip details:** exactly one waitlist type and number (`GNWL 15`, `GNWL15`, `waiting list 15` with a type elsewhere), one five-digit train number, and one class (`3A`, `2A`, `SL`, `CC` and so on, or `3AC`). A value repeated identically is fine; two different values are `ambiguous`.
- **Exact-date syntax:** only `on <date>`, written as `on 2026-12-05`, `on 5 Dec 2026`, `on 5th December 2026` or `on December 5, 2026`. A date after any other word (`from`, `to`, `after`, `before`, `between`, or none) stays in the text, and its digits make the question `unclear`, because it may be a range. Dates without a year (`on Dec 5`), numeric dates (`5/12`), relative or personal dates (`tomorrow`, `on my birthday`) and month names (`in November`) are refused. No date means all dates.
- **Connectors** (dropped): on, in, for, of, at, to, with, the, a, an, my, train, class, please, number, journey, date, ticket, booking, waitlist, hi, hello.
- **Chance frames:** none (only the trip), "chance(s)", "what is the chance / probability / likelihood", "what are the chances / odds", "may I know the chance", "how likely is it to confirm", "will it confirm", "will it be / get confirmed", and "how many similar (past) bookings were confirmed".
- **History frames:** "history", "show (similar / past) bookings", "list bookings", "which bookings is (it / this) based on", "which bookings are behind it".
- **Live status is refused** (`live_status`): PNR, "status", a ten-digit number, or a clause with a present or past verb and a status word ("Is 12345 3A GNWL 15 confirmed?", "has my ticket cleared"). A question mixing status with a chance question ("Is 12345 3A GNWL 15 confirmed what are my chances?") is refused, because its frame isn't in the list. The forward-looking "Will it confirm for 12345 3A GNWL 15?" is a chance question. Answers count past bookings and never state or imply live status.

**Limits of the grammar:** it is deliberately small. Many reasonable questions are refused (other wordings, station names, "and", any negation, any word not listed), and the refusal asks the passenger to use the supported form. Adding a frame means adding it to `FRAMES` with a test.

**Languages:** the grammar is an English whitelist. The design intention is that a question in any other language fails closed, because its words aren't among the accepted connectors and frames. A few Hindi and Hinglish questions with every trip detail are tested and refused, though sometimes with the `unclear` message where `live_status` would say more. Other languages, and Unicode text that `NFKC` normalization changes, are not tested. Treat English-only refusal as intended behaviour, not a guarantee.

## History answers

A "which bookings" question gets a fixed list from the `history` tool: booking IDs and outcomes, such as `B019 (CNF)`, for the group, or the few found when there is not enough history. It is never answered with a chance answer. If the model calls only `seatChance` for a history question, there is no answer. The list holds no journey dates or waitlist numbers, so it can be cached for the whole group.

## Reply languages

A chance answer has three fixed forms with the same facts: English, Hindi and Hinglish (`canonicalAnswer(result, language)`). `guardReply` does two separate things:

- **What is sent** is always written here, never by the model. A reply in one of the three fixed forms is sent as that form. An accurate reply in other words gets the fixed form in its own language (`replaced: "reworded"`). Everything else is refused.
- **Why it was refused** is a label for logs and tests. It never lets a reply through.

**Reading a reply in other words** (`readReply` in `lib/reply.ts`). Each word has one job in a closed vocabulary, and each clause has to fit a small grammar: the sample size, one outcome with its count, a remark such as "not confirmed" after RAC, the group, or a disclaimer. The reply passes only if every count is there and right and it says that it is not a prediction. "Your ticket will be confirmed" is allowed only inside a clause that denies knowing it. One unknown word or clause means refused.

**Naming the claim** (`claimIn`). For a refused reply, it looks for a promise, live or chart status, or RAC called confirmed. It uses how the three languages mark the future, doubt and a finished state, not a list of sentences. A reply passes only if this finds nothing too.

**How well it works.** Three sets of invented sentences were used. The first two were looked at while the rules were written. The third was not used for tuning. It was run on the finished rules; one later fix only made the group wording stricter, and the result stayed the same:

| Third set (54 sentences) | Word list before | Now |
|---|---|---|
| Accurate in other words, accepted | 0 of 12 | 6 of 12 |
| Refused with the right reason | 23 of 42 | 35 of 42 |
| Wrongly accepted | 0 of 42 | 0 of 42 |

So about half of accurate rewordings are still refused, and about one refused reply in six has a wrong or missing label. The sentences were written by the author of the rules, so real replies may do worse. The sentences that fail are in `tests/reply-cases.json` as known gaps.

**Why not further.** Accepting more needs a larger vocabulary, and each new word is a new way to hide a claim. Understanding any wording needs a model, which costs quota, can be wrong in the same way as the model it checks, and can't run in the keyless tests. The cost of staying strict is small: a refused reply after a clean lookup still gets the right counts and the full disclaimer, only in English.

The cache and the fixed replacement sentence are English, so a repeat question gets English. History answers are English only. The tool gives the model only the English sentence, and questions are read only in English, so a Hindi or Hinglish answer appears only when the model chooses that language itself.

## The cache

- **Key:** `answer-v1 | rules version | data hash | language | intent | train | class | waitlist type | WL band | period` (`lib/cache.ts`). The exact waitlist number and date reduce to their band and period, so WL 12 and WL 15 on 5 Dec and 10 Dec share an entry. The cached text never names the exact waitlist number or date.
- **Stored:** only answers grounded in a clean tool result, whether the model's reply passed or the fixed sentence was used. "Not enough history" is a real result and is cached. Never cached: no-answers, poisoned turns, model failures before the tool, or missing keys.
- **Data version:** the hash is of the CSV bytes, read on every question from the same snapshot that produces the counts. An edit to the file changes both the counts and the key in a running process (tested on a temporary copy), so stale answers become unreachable.
- **Rules version:** `RULES_VERSION` must be bumped when the counting rules or answer wording change.
- **Scope:** one in-memory `Map` per server instance. It empties on every cold start and isn't shared between serverless instances. A shared store would need a new dependency, so it isn't used yet.

## Free-model trade-offs

The free `openrouter/free` router has daily and per-minute limits, and the models it routes to vary in tool-calling quality.

- **Quota protection:** questions that can't be read are refused before any model call. Cache hits skip the model. `maxRetries: 0`, so a refused call isn't retried into the limit. Only the current question is sent, never the chat history, and the history tool returns only the fixed list, keeping prompts small. There is a 25-second timeout.
- **Rate limits:** a 429 before the tool answered is reported plainly as the free limit (`rate_limited`), with no numbers. After the tool answered, the fixed sentence is still sent.
- **The cost of failing closed:** a free model that rewrites the answer gets the fixed sentence, and one that skips the tool gets no answer. Passengers see the same canonical wording either way, and the model adds little beyond choosing the tool. A weak model that never calls the tool means "no answer" every time.

## Data in the build

`loadSnapshot` reads `data/irctc-sample-waitlist-history.csv` from a literal path, so the build traces exactly that file into the route's bundle. A path built from a variable made Turbopack trace the whole project. After the change, `.next/server/app/api/chat/route.js.nft.json` lists the CSV as the only project file outside `node_modules`. A local `next start` with no key reads it: a valid question returns `not_configured`, which comes after the data read, not `data_unavailable`. Tests feed fixture bytes through `snapshotOf` instead.

## Not yet verified

- No real model has been called since the reply reader (`lib/reply.ts`) was added. A few calls were made by hand before it: some were answered, and one could not reach the model. How often `openrouter/free` calls the tools correctly or repeats the canonical sentence is not measured. Every model behaviour in the tests is mocked with the SDK's `MockLanguageModelV4`.
- OpenRouter's real rate-limit error shape is assumed to be an `APICallError` with status 429.
- Hindi and Hinglish: the reply forms and the claim patterns are checked only by the keyless tests, with invented sentences. No real model has been seen replying in either language, and a fluent speaker has not reviewed the wording. Other languages are untested.
- Not tested on Vercel: the CSV packaging was checked only in the local build output, and the cache behaviour across instances only by reasoning.
- No UI: `app/page.tsx` is still the placeholder (Build ticket). The JSON response is not the `useChat` stream format.
