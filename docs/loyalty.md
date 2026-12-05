# Loyalty (points)

Status: slices 1 to 7 of a staged backport. Behind the `loyalty.enabled` flag
(default off). What exists today is the points ledger with manual adjustments,
earning rules, a generic earn-event source registry, a welcome bonus, and a
rewards catalog with redemption (hold, confirm, cancel), and the customer wallet
(balance, history, rewards, claim, cancel own hold) on Sites, tiers (a level
from lifetime earned points, with an optional earn multiplier), and points
expiry (tick-driven, with advance notice), referrals, and bonus-point
promotions. Marketing hooks are a later slice (see [Slices](#slices)).

## What it does

- One points program per organization, with a state (`paused` or `active`) and a
  display name for the currency (`points` or `stars`, a label only).
- One points balance per customer. Every change is a row in an append-only
  ledger; the balance is the running total, written in the same transaction.
- An operator finds a customer, adds or removes points with a reason code, and
  sees the customer's recent changes. This is the page at `/:orgSlug/loyalty`;
  the Customers page links to it while the flag is on.

- One earning rule per program (slice 2): points by amount spent, or a flat
  amount per visit, plus an optional one-time welcome bonus. Points from events
  arrive only when a vertical registers a source (see
  [Earning and sources](#earning-and-sources)).

## Data and residency

Balances belong to a customer, so they follow customer data
([tenant-data-residency.md](./tenant-data-residency.md)):

| Where         | What                                                                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Regional DB   | `loyalty_program` (one row), `loyalty_accounts`, `loyalty_ledger`, `loyalty_rewards`, `loyalty_redemptions`, `loyalty_tiers`, `loyalty_expiry_notices`, `loyalty_promotions` (`packages/tenant-db/src/schema.ts`, migrations `0029`, `0031` to `0035`) |
| Control plane | Only the `loyalty.enabled` flag. No balance, name or phone                                                                                                                                                                                             |
| Browser       | Reads and writes go straight to the regional tenant-api with a short-lived operator token. The App server never proxies them                                                                                                                           |

The ledger holds a customer id, a signed integer, the balance after, a reason
**code** (never free text), an idempotency key and the operator's control-plane
user id. Nothing in it names a person.

**Person erasure.** `loyalty_accounts`, `loyalty_ledger`, `loyalty_redemptions`
and `loyalty_expiry_notices` are keyed by `customer_id`. `erasePerson` deletes
all four inside its regional transaction (the same erasure marker lets the
append-only and never-delete triggers pass), and
`person-erasure-pii-columns.test.ts` fails if a new `customer_id` table is not
handled.

## Rules

- A balance never goes below zero (service check plus a table CHECK) and never
  above 10,000,000. One adjustment is at most 100,000 either way.
- Adjustments need the program to be `active`.
- Idempotency: the client sends a key per change. A repeat of the same key with
  the same customer, points and reason returns the first result (HTTP 200,
  `replayed: true`) and writes nothing. The same key with anything different is
  `409 idempotency_conflict`.
- The ledger is append-only: triggers abort `UPDATE` and `DELETE`. Person
  erasure is the one exception: it holds a marker row in
  `loyalty_erasure_window` inside its transaction, which lets the delete pass.
- A balance changes with one atomic `balance = balance + n` statement, so
  overlapping adjustments add up. Two requests with the same key race safely:
  the loser's transaction rolls back and re-reads the first result.
- `lifetime_earned` only grows (positive adjustments); removals never reduce it.

## Earning and sources

The program row holds the rule (`earn_method`, `earn_points`, `earn_per_minor`,
`currency`, `minimum_spend_minor`, `time_zone`) and `welcome_points`. All
amounts are integers; money is in minor units.

- **spend**: `earn_points` per `earn_per_minor` of qualifying spend, rounded
  down once per event, at least `minimum_spend_minor`. Needs a currency; an
  event in another currency never earns. One event earns at most 100,000.
- **visit**: `earn_points` per qualifying event, at most one per customer per
  local day in `time_zone`. A partial unique index on `(customer_id, earn_day)`
  makes that a fact of the database, not only of the service.
- **Welcome bonus**: `welcome_points` (0 is off), given once per customer
  (`welcome:<customerId>` idempotency key). It is paid together with the first
  event that earns, in the same transaction, or by an operator with
  `POST /members/:customerId/welcome` ("Give the welcome bonus" in the customer
  window). Neither pays twice.
- **Ledger types**: `adjustment`, `earn`, `welcome`, plus `redeem_hold` and
  `redeem_release` from slice 3 (migration `0032` widened the CHECK the same way
  `0031` did and recreated the triggers) and `expire` from slice 5 (migration
  `0033`, same rebuild), `referral` (`0034`) and `promotion` (`0035`). An earn
  row carries the source type and an opaque `source_ref` (ids only, never a
  name); the actor is `system`. Migration `0031` rebuilt the table to widen the
  type CHECK and recreated the append-only triggers (`loyalty-schema.test.ts`
  migrates slice 1 data through it).

### Source registry

The template keeps no purchases of its own, so by default nothing earns by
itself. A vertical registers one source per kind of finished event, once at
startup, like `registerOrderSource` does for Staff:

```ts
registerLoyaltyEarnSource({
	type: 'shop_order', // /^[a-z][a-z0-9_]{1,31}$/
	async read(db, sourceRef) {
		// Return the facts of one event, or null if it does not exist.
		return { customerId, occurredAt, amountMinor, currency, state }
	},
})
```

(`apps/tenant-api/src/services/loyalty-earn-sources.ts`.) `state` is `open`
(answer 409, nothing written), `completed` or `cancelled` (skipped). The
vertical then calls `earnFromSource(db, { source, sourceRef, now })` when an
event finishes; an operator can re-check one event with `POST /earn`.

- The source is **re-read** on every call. The request names only the source and
  reference; an amount or customer in the body is ignored.
- Idempotency key `earn:<source>:<ref>`. A repeat returns the first result
  (`replayed: true`) even if the source has changed since, so a late refund or
  cancellation never rewrites an award. Reversal on refund is not part of this
  slice.
- A skipped event writes nothing and says why (`program_inactive`,
  `no_customer`, `currency_mismatch`, `below_minimum`, `already_visited_today`,
  `cancelled`); `no_customer` also covers a customer erased after the event.
- **No clawback yet.** An earn is not reversed when its source event is later
  refunded or cancelled (a replay deliberately ignores later source changes). A
  vertical must not assume refunds are handled; a `reversal` ledger type is
  planned. Use a manual adjustment meanwhile.
- **Skips leave no trace and re-checks are retroactive.** A skipped event writes
  nothing, so an operator re-check after the rule changes can earn it later.
- A replayed earn reports the welcome bonus that the first call paid.
- A stored time zone the runtime does not know falls back to UTC for the visit
  day; an event with a non-finite time is skipped (`invalid_event`).
- Registering a source type twice throws unless `{ replace: true }` is passed.
- `POST /earn` and `/welcome` need `canUpdate` but have no per-organization rate
  limit of their own; an integration should call `earnFromSource` in process.
- An earn that would push the balance over 10,000,000 is refused with
  `409 balance_limit`, like an adjustment.
- Keep business-type words out of the core: `loyalty-vocabulary.test.ts` scans
  the loyalty service files and the operator route.

## Tiers

Up to four tiers per program, each with a name (1 to 40 characters, unique
ignoring case), a **threshold** in lifetime earned points (1 to 1,000,000,000,
unique) and an **earn multiplier** from 1x to 5x (stored as basis points, 10000
to 50000, so 1.5x is 15000). The operator edits the whole list on the page
("Tiers", `PUT /operator/loyalty/tiers` replaces it in one transaction; a
trigger caps the table at four rows).

- **A tier is computed, never stored.** A customer's tier is the highest tier
  whose threshold is at or below `loyalty_accounts.lifetime_earned`. That total
  only grows (spending, holds, releases and expiry never change it), so
  spending, holds and expiry never lower a tier, and there is no per-customer
  tier row to go stale or to erase. Only editing the tier list changes who
  qualifies (raising a threshold can drop a customer below it). Changing the
  list changes everyone's tier at once.
- **The multiplier applies to earn events only** (`earnFromSource`): the points
  of a spend or visit event are scaled by the tier the customer has reached
  _before_ the event, rounded down, never above the 100,000 per-event limit, and
  never below the base amount. It does not apply to the welcome bonus or manual
  adjustments. The tier list and the customer's lifetime total are read inside
  the transaction attempt, so a list saved or points earned meanwhile are seen.
  A replayed event keeps its first answer whatever the tiers are now.
- **Where it shows.** The operator page lists each customer's tier and the
  customer window shows the tier and how far the next one is. The wallet
  (`GET /loyalty/wallet`) carries `tier: {current, next}` (null when the program
  has no tiers) with the multiplier, the next tier's name and the points to go;
  Sites shows it under the balance.
- Deliberately not here: rolling windows, grace periods and downgrades. With a
  lifetime threshold nothing is ever lost, so there is nothing to warn about.

## Points expiry

One setting for the program: **months** (3 to 60) or off (the default). Earned
points older than that many calendar months expire, oldest first.

- **Lots, first in, first out.** `computeExpiry` (`@repo/common/loyalty`) is a
  pure function of the ledger. Every credit (earn, welcome, positive adjustment,
  a released hold) is a lot that expires `months` after it was credited; every
  debit (a hold, a negative adjustment, an earlier expiry) uses up the oldest
  lots first. The lots left, clamped to the balance, are what can still expire.
  A released hold counts as a fresh credit from the day it is released (the
  customer is not punished for a hold that was cancelled).
- **Switching on.** Turning expiry on from off stamps `expiry_enabled_at`;
  points earned before that moment count from it, so nothing expires at once and
  existing balances get a full period. Changing the length while on keeps the
  stamp. Turning it off clears it. Shortening the period while on also moves the
  stamp (to 30 days from now minus the new period, stepped forward where
  month-end clamping would land it early), so a shorter period never expires
  points within 30 days of the change, leaving time for the notices.
- **The tick.** `runLoyaltyTickForOrg` (`loyalty-expiry-service.ts`) runs from
  the regional tick, the same hourly cron fan-out and Node interval as the staff
  tick and birthday journeys, at most once an hour per organization. It does
  nothing unless `loyalty.enabled` is on (asked of the App and cached, like the
  wallet; unknown counts as off), the program is `active` and expiry is on. It
  never throws, so it cannot hold up the rest of the tick. Candidates are the
  accounts with a balance and a credit old enough to be due or within the notice
  window; each customer is processed in its own transaction.
- **Ledger-correct and replay-safe.** Inside the transaction (program, balance
  and ledger re-read on every attempt) the tick posts one negative `expire` row
  for everything due. The ledger stays append-only: expiry only adds rows. The
  idempotency key is `expire:<customerId>:<dueThrough>`, where `dueThrough` is
  the newest expiry date among the lapsed lots, so a re-run, a retry or two
  overlapping ticks never expire a period twice (and because the `expire` row
  uses up the oldest lots, a re-run finds nothing due anyway). It does not count
  in `lifetime_earned`. A balance is never taken below zero.
- **Advance notice.** After expiring what is due, the tick tells a customer
  whose points lapse within 30 days, and again within 7 days (the count is what
  lapses on the date shown, the earliest lot date), through the existing
  customer push (`sendCustomerPush`, kind `service`, path `/profile/rewards`).
  The text is a title and one line with a count and a date, in Arabic when the
  customer's most recently seen device is Arabic, English otherwise: no name,
  phone or customer id, and nothing is sent to the control plane (there is no
  cross-plane event). `loyalty_expiry_notices` claims each notice
  (`<stage>d:<expiresAt>`) before sending, so a replay never sends it twice; a
  notice that could not be delivered (no registered device, pushes switched off)
  is not claimed at all (a customer with no device is skipped before any write).
  Customers without the customer app get no notice, but the wallet always shows
  what expires and when.
- **Wallet.** `GET /loyalty/wallet` carries
  `expiry: {months, nextExpiryAt, nextExpiryPoints, expiringWithin30d}` (null
  when expiry is off), computed with the same function.
- **Large organizations.** A pass handles at most 500 customers and stores a
  cursor (`loyalty_program.expiry_cursor`), so the next tick continues after it,
  also after a restart. The hourly throttle starts only when a sweep finishes;
  saving the expiry setting starts a new sweep.
- **Known limits.** Notice dates use the program's time zone. A refund reversal
  does not exist yet, so a clawback is a manual adjustment that takes the oldest
  lots. A customer with no registered device is skipped before any write (no
  notice is claimed), and the newest device sets the notice language.

## Rewards and redemption

A reward is catalog data written by an operator: a name (1 to 80 characters), an
optional description, a cost in points (1 to 10,000,000) and a status, `active`
or `archived`. A reward is never deleted, only archived, so every redemption
keeps its reward row; at most 200 rewards exist per program. Editing a reward
does not change redemptions already made: each redemption stores the name and
the points it was made with.

Spending points is three steps, each one transaction:

| Step    | Redemption state | Balance                       | Ledger row                                     |
| ------- | ---------------- | ----------------------------- | ---------------------------------------------- |
| hold    | `held`           | drops by the cost, now        | `redeem_hold` (negative, `source_ref` = id)    |
| confirm | `confirmed`      | unchanged (the hold is final) | none (the hold row is the debit)               |
| cancel  | `cancelled`      | rises by the held points      | `redeem_release` (positive, `source_ref` = id) |

- **Holds reserve points.** The hold is the same atomic `balance = balance + n`
  statement as any change, so it cannot take the balance below zero and two
  overlapping redemptions cannot spend the same points (the loser gets
  `409 insufficient_balance` and its transaction, redemption row included, rolls
  back). Holding needs the program `active` and the reward `active`.
- **A hold is decided once.** `confirm` and `cancel` are one
  `UPDATE ... WHERE state = 'held'`; a cancel posts its release row in the same
  transaction, so points come back at most once. Repeating the same decision
  answers with the first result (`replayed: true`); the opposite decision on a
  decided redemption is `409 redemption_decided`. A trigger backs this up: a
  held row may only become `confirmed` or `cancelled`, every other column is
  frozen, and deletes pass only during person erasure.
- **Cancel always works.** It does not need the program to be `active`, and a
  release ignores the 10,000,000 balance limit (the balance may have grown while
  the points were held). A release is not counted in `lifetime_earned`; neither
  is a hold subtracted from it.
- **Idempotency.** The client sends a key per redemption; the same key with the
  same customer and reward returns the first redemption (HTTP 200,
  `replayed: true`, even if the reward was archived since), a different customer
  or reward is `409 idempotency_conflict`. The ledger keys `redeem:<id>:hold`
  and `redeem:<id>:release` make each posting happen once.
- **Approval.** A redemption records who started it, `operator` or `member`, and
  stays `held` until an operator confirms (the reward was handed over) or
  cancels it. An operator can redeem on the customer's behalf from the customer
  window; a customer can claim for themselves from the wallet (see
  [Customer wallet](#customer-wallet)), which calls the same `redeemReward` with
  `initiator: 'member'`. The page lists everything waiting for approval.
- **Database guards.** A redemption can only be inserted `held`; the one update
  that is allowed must set who decided and when; reward costs and redemption
  points must be stored as integers. A debit (hold) is never refused because the
  balance is above the 10,000,000 limit; only credits are.
- **Creating a reward** may carry a client-chosen `id`; a retry with the same id
  and fields returns the same reward (`200`), different fields are
  `409 idempotency_conflict`. Archived rewards count toward the 200 limit.
- **Screens.** The approval queue pages ("Show more") and reloads when a
  customer window changes a hold; the customer window always lists a customer's
  held redemptions, however old.
- **Holds per customer** are limited to 50 (`409 too_many_holds`), so the
  customer window can always list every one.
- **No timers.** A held redemption never expires on its own, because a timeout
  is not proof that the reward was not handed over. Operators decide them.
- Redemption rows hold ids, the reward name and points, never free text from a
  customer.

## Customer wallet

Slice 4 puts the points in the customer's hands. The signed-in customer reads
their own balance, history and the active rewards, claims a reward (a member
hold) and cancels their own hold, from **Sites** at `/profile/rewards`
("Rewards" in the account navigation). The browser calls tenant-api directly
with the customer's access token (kept in `localStorage`, like every Sites
customer call); Sites SSR and the App never see a balance. The customer app
(`apps/customer`) is not part of this slice (see [Slices](#slices)).

| Route (tenant-api)                     | Purpose                                                       |
| -------------------------------------- | ------------------------------------------------------------- |
| `GET /loyalty/wallet`                  | Program state and label, balance, lifetime earned, claims     |
| `GET /loyalty/history?page=`           | Own ledger, newest first, 20 per page                         |
| `GET /loyalty/rewards`                 | Active rewards only (id, name, description, cost)             |
| `POST /loyalty/redemptions`            | Claim `{rewardId, idempotencyKey}` (hold, `initiator` member) |
| `POST /loyalty/redemptions/:id/cancel` | Cancel a held claim the customer started                      |

- **Own account only.** No route takes a customer id: it comes from the verified
  access token. A redemption id that is not the caller's, or a hold staff placed
  for them (`initiator` operator, so the wallet cannot release points an
  operator is handing over against), answers `404 redemption_not_found` (checked
  inside the cancel transaction through `decideRedemption`'s `customerId`), the
  same as one that does not exist. Answers hold no name, phone or customer id,
  and are `private, no-store`. Ledger rows leave out the source reference.
- **The flag.** `loyalty.enabled` lives in the control plane and a customer
  token outlives any flag change, so every wallet route asks the App
  (`GET /resources/loyalty/context`, `INTERNAL_COMMAND_TOKEN`, answers only
  `{orgId, enabled}`) and caches the answer for a minute
  (`apps/tenant-api/src/lib/loyalty-flag.ts`). Off is `404 loyalty_unavailable`
  on every route. If the App cannot be reached, a value up to five minutes old
  is used; after that the routes answer `503` (fail closed). A flag turned off
  takes effect within a minute when the flag lookup succeeds; while the App is
  unreachable a cached enabled value is used for up to five minutes. Sites hides
  the Rewards link until `GET /loyalty/wallet` succeeds, because Sites cannot
  read the flag.
- **Idempotency.** The client sends a key per claim attempt; the server stores
  it as `member:<customerId>:<key>`, so two customers can never collide or probe
  each other's keys. The page keeps one key per reward until the server has
  given a definite answer, so a retry after a dropped connection is the same
  claim, not a second hold. Replays answer 200 with `replayed: true`.
- **Limits.** Per address (a generous pre-auth guard, since shop Wi-Fi shares
  one address): 600 reads and 120 writes a minute; per customer after the token
  is verified: 120 reads and 20 writes a minute (`429 rate_limited`). Per
  customer: at most 50 held claims (`409 too_many_holds`). Request bodies are
  validated with `loyaltyRedeemSchema` (ids and keys by pattern, no numbers from
  the client: the cost comes from the reward row). Page numbers are clamped.
- **Rules unchanged.** A claim needs the program `active` and the reward
  `active` and cannot take the balance below zero; a cancel works while the
  program is paused and only on a held claim (`409 redemption_decided`
  otherwise). The operator still confirms or cancels a held claim.

## Referrals

Slice 6 lets customers bring friends in. It is regional customer data like the
rest (migration `0034_loyalty_referrals`; ledger type `referral`).

- **Settings**: `loyalty_referral_settings` (a singleton): points for the
  customer who shares and for the friend, 0 to 100000 each. Both 0 is off.
  Referrals also need the program to be `active`. The operator edits them in the
  Referrals panel on the loyalty page (counts only; no customer is named there).
- **Share code**: each customer has one 8-character code
  (`loyalty_referral_codes`, an alphabet without `0 1 I L O`), made on first use
  by `GET /loyalty/referral`. Nothing is created while referrals are off.
- **Entering a code**: `POST /loyalty/referral/claim` `{code}`, by the signed-in
  friend, once. Refused (409) for your own code (`referral_self`), when you
  already have a referrer (`referral_already_claimed`,
  `uq_loyalty_referrals_referee` makes one referrer per customer a fact), and
  once you have an `earn` row (`referral_not_new`). An unknown code, and a
  referrer who already brought in 100 friends, both answer 404
  `referral_code_invalid`, so a probe cannot tell an unknown code from a full
  one (a valid code still succeeds, so the claim limits are what slow guessing).
  A trigger also holds the cap of 100 against racing claims. The same code
  entered again is the same claim (200). The customer id always comes from the
  token. Rate limits: per address (60 per hour) and per customer (10 per hour),
  on top of the usual customer limits.
- **Payment**: the claim pays nothing. When the friend first earns, the earn's
  own transaction calls `creditReferralInTx`: it re-reads the program, the
  settings and both balances, flips the row `pending` to `credited` with one
  conditional UPDATE, and posts one `referral` ledger row per side with the keys
  `referral:<id>:referrer` and `referral:<id>:referee`. A second event, a replay
  or a racing transaction pays nothing more. A side whose balance would pass the
  account limit is paid 0 (the limit is enforced by the posting itself, not an
  earlier read) and never blocks the earn or the other side; if neither side can
  be paid the row stays `pending` for a later earn. Referrals switched off at
  that moment leave the row `pending`; it pays on a later earn once they are on
  again. A manual adjustment or welcome bonus does not count as an earn.
  Referral points count toward `lifetime_earned` (so toward tiers), like the
  welcome bonus, but are not multiplied by a tier.
- **Known limits**: any first earn, however small, pays the bonus, and there is
  no hold period, so a customer with a second phone number could refer
  themselves. The per-referrer cap (100), the claim limits and phone OTP only
  slow that down; an operator-set minimum qualifying earn or a hold is the
  intended follow-up. The per-customer claim limit is in memory per isolate,
  like the other customer limits.
- **No leakage**: a customer's card (`GET /loyalty/referral`) holds their own
  code, the offer and counts of friends by state, never a name, phone or id of
  the other person. A friend learns only that they have a referrer.
- **Erasure**: a referral row is deleted with either customer, and the code with
  its owner. `person-erasure-pii-columns.test.ts` covers both tables.

Sites shows the card on `/profile/rewards`: the code, a copy-link button
(`/profile/rewards?ref=CODE`; a valid code in the link is kept in
`sessionStorage` for the tab so it survives signing in) and the form to enter a
friend's code.

## Promotions

Operator-managed, time-boxed bonus points applied when an earn event is recorded
(migration `0035_loyalty_promotions`, ledger type `promotion`, rebuilt the same
way as `0031` to `0034`). The table has no customer id and holds nothing about a
person, so person erasure leaves it alone. Up to 25 promotions per program
(`409 promotion_limit`).

- **Kinds.** `multiplier`: `value` is the total multiplier in basis points
  (above 10000 and at most 100000, so 20000 is 2x); the bonus is the extra over
  what the event earned, rounded down. `bonus`: `value` is a flat number of
  points (1 to 100,000), once per earn event. An optional `max_points` caps what
  one earn can get from the promotion.
- **Window.** Optional `starts_at` (inclusive) and `ends_at` (exclusive), both
  UTC instants in epoch milliseconds, judged against the **event's time**
  (`occurredAt` from the source), not the moment the earn is recorded. The App
  dialog reads and shows them in the operator's browser time zone. The program
  time zone is not involved, so there is no zone to fall back from. A paused
  (`enabled = 0`) promotion never applies.
- **Stacking rule.** Promotions never add up. Among those live at the event's
  time, the one with the **largest bonus wins**; the one created first wins a
  tie. The bonus is worked out from the points the event earned **after** the
  tier multiplier, so a promotion stacks on top of a tier, never inside it. It
  never applies to the welcome bonus, referral bonuses, expiry or manual
  adjustments, and an event that earned nothing (skipped) gets no bonus.
- **Its own ledger line.** The bonus is a separate `promotion` row next to the
  `earn` row, in the same transaction: `source = 'promotion'`, `source_ref` =
  the promotion id (ids only, never the name), idempotency key
  `promo:<earn key>` (`promo:earn:<source>:<ref>`), actor `system`. It counts in
  `lifetime_earned` (so toward tiers) like any credit. Earn results carry
  `promotion: {id, name, points} | null` and `balance` includes the bonus. The
  wallet history lists it as "Promotion bonus".
- **Re-read and idempotent.** `promotionBonusInTx` reads the promotion list
  inside every transaction attempt, so a promotion edited, paused or deleted
  while the source was being read is seen. A replay of an earn answers from the
  ledger (the first bonus, with the promotion's current name, or a null name if
  it was deleted since; clients show the type label, never a blank name) and
  writes nothing; the unique key makes a second bonus impossible. Editing or
  deleting a promotion never changes a past award.
- **Limits.** The bonus line is at most 100,000 points and is cut to the room
  left under the 10,000,000 balance limit; a full account gets a smaller (or no)
  bonus and the earn still stands. All arithmetic uses safe integers and
  `BigInt`; `computePromotionBonus` in `@repo/common/loyalty` is a pure function
  with its own tests.
- **Flag and access.** The routes below sit under `/operator/loyalty`, so they
  need the `loyalty: true` token claim that only the loyalty page loader signs
  after it checks `loyalty.enabled`; writes need `canUpdate`. With the flag off
  nobody can reach them, and the customer wallet routes answer 404.
- **Screen.** The Promotions panel on the loyalty page lists them with a Live,
  Scheduled, Ended or Off badge, and the dialog adds, edits and deletes (a
  second click confirms a delete). Field errors name the field and move focus,
  and the form is rewritten from what the server stored.
- **Audit.** `updated_by` and `updated_at` hold only the last editor. Editing a
  window back into the future makes the promotion live for new earns at once;
  past awards are never rewritten (their rows keep the promotion id). There is
  no per-edit history; the ledger rows are the record of what was paid.
- **Which offer wins.** A flat +50 next to a 2x does not add: whichever is
  larger for that event applies (on a 20-point earn the 2x gives 20, so +50
  wins; on a 100-point earn the 2x gives 100 and wins). The panel text says so.
- **Migration cost.** `0035` rebuilds `loyalty_ledger` like `0031` to `0034`
  did. No table references the ledger as a foreign-key parent
  (`loyalty-schema.test.ts` asserts it), so the copy is safe; it holds the write
  lock for the copy, which is proportional to the ledger's rows and runs once
  per tenant database when it is opened.
- Not here (kept out of the generic core): per-item or per-category scope,
  weekly recurring windows and per-place lists.

## Marketing hooks

Slice 7 lets a journey start from loyalty events and a broadcast narrow its
audience by loyalty standing. No migration: the trigger type is a TypeScript
enum over a text column, and the tick finds events by reading the loyalty tables
that already exist, so no earn, redeem or referral code path changed. Everything
here needs `loyalty.enabled` (asked of the App, fail closed) and the program
tables, and carries ids only across the journey boundary (no name, balance or
tier label). See [platform-marketing-email.md](./platform-marketing-email.md).

**Triggers** (`LOYALTY_JOURNEY_TRIGGERS` in `@repo/common/loyalty`, found by
`runLoyaltyJourneys` on the same regional tick as birthday journeys):

| Trigger                     | Fires for                                                          | Context                          |
| --------------------------- | ------------------------------------------------------------------ | -------------------------------- |
| `loyalty_welcome_paid`      | A `welcome` ledger row                                             | `ledgerId`                       |
| `loyalty_tier_reached`      | A customer whose lifetime earned crossed into a higher tier        | `tierId`                         |
| `loyalty_reward_redeemed`   | A redemption that was confirmed                                    | `redemptionId`, `rewardId`       |
| `loyalty_referral_credited` | A credited referral that paid the referrer; the referrer starts it | `referralId`                     |
| `loyalty_points_expiring`   | A customer's next lot nearing its date (30 or 7 days)              | `expiresAt` (ms), `stage` (30/7) |

- **Once**: each event starts a journey at most once, through the same claim
  table as birthdays (`marketing_trigger_emissions`, ref `<event>:<journey>`;
  expiring uses the expiry date as the event; tier uses the tier id, so a
  customer enters once per tier). A claim whose dispatch is refused or throws is
  released and retried a few times at most.
- **No replay**: a journey only hears events from its own publication on, never
  older than 7 days, so turning one on does not message history. Tier reached
  looks at accounts that earned since then and compares the standing before
  those earnings with now; one SQL statement picks only accounts that crossed a
  threshold since then and have not been started for it, so a pass converges at
  any size; a jump over several thresholds starts each tier crossed. Returned
  hold points (cancelled redemptions) do not count as earnings.
- **Latency**: the tick runs every few minutes (Node) or hourly (Workers
  fan-out), so a journey starts within a tick or two of the event, not at once;
  a backlog is started in batches of 50 per journey per pass, the rest on the
  next passes. Points expiring is slower: it rides the expiry sweep, which waits
  at least 55 minutes after a completed sweep.
- **Expiring** is raised by the expiry pass itself (`onExpiring`), so it covers
  customers without a push device, once per customer and expiry date; it fires
  at the first of the 30 and 7 day stages that sees the lot.
- Messages still check marketing consent per send, like any journey step.

**Audience filter** (broadcasts): `segmentationRules.loyalty`, saved with
`POST/PATCH /operator/marketing/campaigns` as `loyalty` (`null` removes it), a
strict object of `tierId`, `minBalance`, `maxBalance`, `minLifetimeEarned`
(`loyaltyAudienceSchema`). It only narrows the consent audience
(`loadBroadcastAudience`): a tier is the band from its threshold to the next
tier's, a customer with no account counts as zero. Saving a rule needs the flag
(`403 loyalty_off`) and an existing tier (`400 unknown_tier`); removing one
never does. A stored rule that cannot be read, or names a tier that was deleted,
matches nobody: a damaged rule never widens a send. Duplicated and re-sent
broadcasts keep the rule. The filter is applied per batch at send time, so
balances are as they are then.

## Access

- Flag: `loyalty.enabled` (`@repo/common/loyalty`), checked by the page loader.
  A disabled organization gets a 404. The Customers page mints the same
  `customers` token, so tenant-api also requires a `loyalty: true` claim that
  only the loyalty loader signs; a plain customers token gets 401 on every
  loyalty route.
- Page: needs `read:settings:any` (the same as Customers); changing the program
  or a balance needs `update:settings:any`.
- Token: the existing `customers` area token. tenant-api serves
  `/operator/loyalty/*` to that area only, and writes need the `canUpdate` claim
  (`operator.area-binding.test.ts` lists the routes that area reaches).

## API (tenant-api, `/operator/loyalty`)

| Route                                   | Needs     | Purpose                                       |
| --------------------------------------- | --------- | --------------------------------------------- |
| `GET /program`                          | token     | State and currency label                      |
| `PUT /program`                          | canUpdate | Save state, label, earning rule, welcome      |
| `GET /members?search=&page=`            | token     | Customers with balances and tier, 25/page     |
| `GET /members/:customerId`              | token     | One customer, balance and last 50 changes     |
| `GET /tiers`                            | token     | The tier list, lowest threshold first         |
| `PUT /tiers`                            | canUpdate | Replace the tier list (at most four)          |
| `GET /expiry`                           | token     | The expiry period in months, or null          |
| `PUT /expiry`                           | canUpdate | Set or clear it (`{months}`)                  |
| `GET /promotions`                       | token     | The promotions, newest first                  |
| `POST /promotions`                      | canUpdate | Add one (optional client `id`, idempotent)    |
| `PUT /promotions/:promotionId`          | canUpdate | Edit, pause or resume one                     |
| `DELETE /promotions/:promotionId`       | canUpdate | Delete one (past awards keep only its id)     |
| `GET /referrals`                        | token     | Referral points per side and totals           |
| `PUT /referrals`                        | canUpdate | Save them (`{referrerPoints, refereePoints}`) |
| `POST /members/:customerId/adjust`      | canUpdate | Add or remove points (idempotent)             |
| `POST /members/:customerId/welcome`     | canUpdate | Give the welcome bonus, once                  |
| `GET /earn/sources`                     | token     | Registered source types                       |
| `POST /earn`                            | canUpdate | Re-check one event `{source, sourceRef}`      |
| `GET /rewards`                          | token     | The catalog (active first, then archived)     |
| `POST /rewards`                         | canUpdate | Add a reward                                  |
| `PUT /rewards/:rewardId`                | canUpdate | Edit or archive a reward                      |
| `GET /redemptions?state=&page=`         | token     | Redemptions, newest first, 25 per page        |
| `POST /members/:customerId/redemptions` | canUpdate | Hold the points of a reward (idempotent)      |
| `POST /redemptions/:id/confirm`         | canUpdate | Confirm a held redemption                     |
| `POST /redemptions/:id/cancel`          | canUpdate | Cancel it and return the points               |

Search matches name or phone as a literal substring (`%` and `_` are escaped).
Nothing here uses `inArray` over data-sized input (bound-parameter guard).

## Slices

1. **Points ledger and manual adjustments** (done).
2. **Earning rules, a generic earn-event source registry and a welcome bonus**
   (done). Refund reversal and promotions come with the slices that need them.
3. Rewards catalog and redemption (hold, confirm, cancel) with operator approval
   (done). The member-initiated path arrives with the wallet.
4. Customer-facing wallet: tenant-api customer routes and the Sites Rewards page
   (done). The customer app (`apps/customer`, Expo) screen is a follow-up that
   calls the same routes.
5. Tiers (lifetime thresholds, earn multiplier) and points expiry (tick-driven,
   first in first out, advance notice) (done). Rolling-window tiers with grace
   and downgrades were not backported.
6. Referrals (share code, bonus for both sides on the friend's first earn, abuse
   guards) (done). The source project holds a referral until an order's refund
   window passes and can reverse it; this template has no orders, so the bonus
   is paid once at the first earn and refund reversal is not backported.
   Bonus-point promotions (a time-boxed multiplier or flat bonus applied at earn
   time, operator managed, largest bonus wins) are done; see
   [Promotions](#promotions). Scope by item, category or place, and weekly
   recurring windows were not backported.
7. Marketing hooks: five journey triggers and a loyalty audience filter for
   broadcasts (done, see [Marketing hooks](#marketing-hooks)). Audience filters
   for automations, a filter on points expiring, and an App editor control for
   the broadcast filter are not done.

Deliberately not backported: anything tied to orders, menus, kitchens or
coupons. This template has none of those, so a vertical registers its own source
through the registry instead of the core knowing about them.
