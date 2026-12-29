# Counting rules

How `seatChance` and `history` in `lib/waitlist.ts` decide which bookings count and how they are grouped. The data is the 224 invented rows in `data/irctc-sample-waitlist-history.csv`. "Today" is 30 November 2026.

## What the outcomes mean

| `final_status` | Counted as | Why |
|---|---|---|
| `CNF` | `confirmed` | The passenger got a berth of their own. This is the only outcome we call confirmed. |
| `RAC` | `rac`, kept separate | The passenger could board but shared a berth. Calling that confirmed would overstate the chance of a seat. |
| `WL` | `waitlisted` | Still on the waitlist when the chart was made, so no seat. A waitlisted e-ticket is then cancelled automatically. |

`confirmed`, `rac` and `waitlisted` are **counts of past bookings**, not probabilities. They always add up to `based_on`, the number of bookings the answer rests on. Nothing here promises a seat.

## Which rows are left out

Every rule is checked against the row's own values. No booking IDs are hard-coded.

| Rule | Reason | In this file |
|---|---|---|
| **Pending:** no `final_status`, or a journey date on or after today | The chart hasn't been made, so there is no outcome yet. Counting it would guess. | B212–B223 (3–14 Dec 2026, status blank): 12 rows |
| **Cancelled train:** `final_status` is `TRAIN_CANCELLED` | The train didn't run, so the waitlist never had a chance to clear or fail. It says nothing about the waitlist. | B205–B210 (12301, 3A, 14 Nov 2026): 6 rows |
| **Conflicting duplicate:** the same `booking_id` appears more than once with different values | One booking can't have two outcomes, and file order says nothing about which copy is right. All copies are left out rather than picking one. | B002 twice (CNF with chart WL 0, and WL with chart WL 4): 2 rows |
| **Exact duplicate:** the same `booking_id` with identical values | It's one booking written twice, so it's counted once. | none |
| **Note:** a `passenger_note` we can't confirm agrees with the outcome | A note can mean the row is wrong (for example, booked by mistake). We can't read every note, so we leave the row out rather than trust it. | none |
| **Invalid:** a status other than `CNF`, `RAC` or `WL`, or a waitlist number that isn't a whole number from 1 | We can't place it in a group or an outcome. | none |

Only two note forms are understood, and only word for word (surrounding spaces aside):

- *"After charting, it remained WL N; the ticket was automatically cancelled."* where N equals `wl_at_chart`
- *"The ticket was automatically cancelled."*

Either way, the row must be `WL` with `wl_at_chart` above 0. That is the normal WL outcome, not a reason to leave the row out. Any other wording leaves the row out: a negation ("was not automatically cancelled"), a hedge ("probably"), extra text, a WL number that differs from `wl_at_chart`, or a contradictory status (CNF, RAC, or WL with chart WL 0).

**Limitation:** this matching is deliberately narrow. A note that only contains the words "automatically cancelled" can mean the opposite, so substring matching would not fail closed. The cost is that a harmless note in other words, with different punctuation or capitals, or in another language, leaves its row out even when it agrees with the outcome. Add a new form here, with a test, only when it appears in the data.

**B211 is kept as WL.** Its note is *"After charting, it remained WL 3; the ticket was automatically cancelled."* This agrees with `wl_at_chart` 3 and `final_status` WL.

Result: 224 rows − 20 left out = **204 counted** (95 CNF, 23 RAC, 86 WL).

## How bookings are grouped

A question is answered only from bookings that match it on all three of these:

- **Waitlist type:** GNWL, RLWL and TQWL clear in different ways (general, remote location, Tatkal), so they are never mixed.
- **Waitlist number at booking, banded:** 1–10, 11–20, 21–30, 31+. The edges are inclusive: 10 is in 1–10 and 11 is in 11–20. Exact numbers would leave too few bookings per group.
- **Journey period:** festival (journey dates 5–16 Nov 2026, inclusive) or other. Festival demand changes how waitlists clear, so the periods are never mixed. If the question gives no journey date, we can't tell which side it falls on, so all dates are used (`period: "all"`).

## The 10-booking minimum and widening

1. Use bookings on the **requested train and class** that match the group (`scope: "train_class"`).
2. If that gives fewer than 10, widen to **all trains and classes**, still in the same type, band and period (`scope: "all_trains_classes"`). The festival line and the waitlist type are never crossed.
3. If that still gives fewer than 10, the answer is `status: "not_enough_history"`, with `based_on` set to the number found. Fewer than 10 bookings is too few to give a fair count.

`history` returns the exact rows behind each answer, including the few found when there is not enough history.

## Examples from this file

| Question | Scope | Result |
|---|---|---|
| GNWL 45, 12723, 3A, journey 5 Dec 2026 | train_class, other, 31+ | 6 confirmed, 1 RAC, 8 waitlisted, based on 15 |
| GNWL 15, 12951, 3A, no date | all_trains_classes, all, 11–20 | 19 confirmed, 2 RAC, 3 waitlisted, based on 24 (only 2 on 12951 3A) |
| GNWL 15, 12951, 3A, journey 5 Dec 2026 | all_trains_classes, other, 11–20 | 17 confirmed, 2 RAC, 1 waitlisted, based on 20 |
| GNWL 15, 12951, 3A, journey 10 Nov 2026 | all_trains_classes, festival, 11–20 | not enough history, 4 found (B026, B122, B186, B189) |

## Limits

- The festival window is set only for 2026, so a journey in November 2027 would count as "other". Add more years' dates when the data covers them.
- Grouping doesn't consider quota, how early the ticket was booked, or the route. In this file, quota follows waitlist type (TQWL is always TQ).
