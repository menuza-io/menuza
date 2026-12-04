# Loyalty (points)

Status: slices 1 to 4 of a staged backport. Behind the `loyalty.enabled` flag
(default off). What exists today is the points ledger with manual adjustments,
earning rules, a generic earn-event source registry, a welcome bonus, and a
rewards catalog with redemption (hold, confirm, cancel), and the customer wallet
(balance, history, rewards, claim, cancel own hold) on Sites. Tiers, expiry,
referrals and promotions are later slices (see [Slices](#slices)).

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

| Where         | What                                                                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Regional DB   | `loyalty_program` (one row), `loyalty_accounts`, `loyalty_ledger`, `loyalty_rewards`, `loyalty_redemptions` (`packages/tenant-db/src/schema.ts`, migrations `0029`, `0031`, `0032`) |
| Control plane | Only the `loyalty.enabled` flag. No balance, name or phone                                                                                                                          |
| Browser       | Reads and writes go straight to the regional tenant-api with a short-lived operator token. The App server never proxies them                                                        |

The ledger holds a customer id, a signed integer, the balance after, a reason
**code** (never free text), an idempotency key and the operator's control-plane
user id. Nothing in it names a person.

**Person erasure.** `loyalty_accounts`, `loyalty_ledger` and
`loyalty_redemptions` are keyed by `customer_id`. `erasePerson` deletes all
three inside its regional transaction (the same erasure marker lets the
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
  `0031` did and recreated the triggers). An earn row carries the source type
  and an opaque `source_ref` (ids only, never a name); the actor is `system`.
  Migration `0031` rebuilt the table to widen the type CHECK and recreated the
  append-only triggers (`loyalty-schema.test.ts` migrates slice 1 data through
  it).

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

| Route                                   | Needs     | Purpose                                   |
| --------------------------------------- | --------- | ----------------------------------------- |
| `GET /program`                          | token     | State and currency label                  |
| `PUT /program`                          | canUpdate | Save state, label, earning rule, welcome  |
| `GET /members?search=&page=`            | token     | Customers with balances, 25 per page      |
| `GET /members/:customerId`              | token     | One customer, balance and last 50 changes |
| `POST /members/:customerId/adjust`      | canUpdate | Add or remove points (idempotent)         |
| `POST /members/:customerId/welcome`     | canUpdate | Give the welcome bonus, once              |
| `GET /earn/sources`                     | token     | Registered source types                   |
| `POST /earn`                            | canUpdate | Re-check one event `{source, sourceRef}`  |
| `GET /rewards`                          | token     | The catalog (active first, then archived) |
| `POST /rewards`                         | canUpdate | Add a reward                              |
| `PUT /rewards/:rewardId`                | canUpdate | Edit or archive a reward                  |
| `GET /redemptions?state=&page=`         | token     | Redemptions, newest first, 25 per page    |
| `POST /members/:customerId/redemptions` | canUpdate | Hold the points of a reward (idempotent)  |
| `POST /redemptions/:id/confirm`         | canUpdate | Confirm a held redemption                 |
| `POST /redemptions/:id/cancel`          | canUpdate | Cancel it and return the points           |

Search matches name or phone as a literal substring (`%` and `_` are escaped).
Nothing here uses `inArray` over data-sized input (bound-parameter guard).

## Slices

1. **Points ledger and manual adjustments** (done).
2. **Earning rules, a generic earn-event source registry and a welcome bonus**
   (done). Refund reversal, tier multipliers and promotions come with the slices
   that need them.
3. Rewards catalog and redemption (hold, confirm, cancel) with operator approval
   (done). The member-initiated path arrives with the wallet.
4. Customer-facing wallet: tenant-api customer routes and the Sites Rewards page
   (done). The customer app (`apps/customer`, Expo) screen is a follow-up that
   calls the same routes.
5. Tiers (rolling window, multipliers) and points expiry (tick-driven, advance
   notice).
6. Referrals (code, hold window, reversal) and bonus-point promotions.
7. Marketing hooks: journey triggers and audience filters from loyalty state.

Deliberately not backported: anything tied to orders, menus, kitchens or
coupons. This template has none of those, so a vertical registers its own source
through the registry instead of the core knowing about them.
