# Loyalty (points)

Status: slices 1 and 2 of a staged backport. Behind the `loyalty.enabled` flag
(default off). What exists today is the points ledger with manual adjustments,
earning rules, a generic earn-event source registry and a welcome bonus.
Rewards, tiers, expiry, referrals and promotions are later slices (see
[Slices](#slices)).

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

| Where         | What                                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Regional DB   | `loyalty_program` (one row), `loyalty_accounts`, `loyalty_ledger` (`packages/tenant-db/src/schema.ts`, migrations `0029`, `0031`) |
| Control plane | Only the `loyalty.enabled` flag. No balance, name or phone                                                                        |
| Browser       | Reads and writes go straight to the regional tenant-api with a short-lived operator token. The App server never proxies them      |

The ledger holds a customer id, a signed integer, the balance after, a reason
**code** (never free text), an idempotency key and the operator's control-plane
user id. Nothing in it names a person.

**Person erasure.** `loyalty_accounts` and `loyalty_ledger` are keyed by
`customer_id`. `erasePerson` deletes both inside its regional transaction, and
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
- **Ledger types**: `adjustment`, `earn`, `welcome`. An earn row carries the
  source type and an opaque `source_ref` (ids only, never a name); the actor is
  `system`. Migration `0031` rebuilt the table to widen the type CHECK and
  recreated the append-only triggers (`loyalty-schema.test.ts` migrates slice 1
  data through it).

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

| Route                               | Needs     | Purpose                                   |
| ----------------------------------- | --------- | ----------------------------------------- |
| `GET /program`                      | token     | State and currency label                  |
| `PUT /program`                      | canUpdate | Save state, label, earning rule, welcome  |
| `GET /members?search=&page=`        | token     | Customers with balances, 25 per page      |
| `GET /members/:customerId`          | token     | One customer, balance and last 50 changes |
| `POST /members/:customerId/adjust`  | canUpdate | Add or remove points (idempotent)         |
| `POST /members/:customerId/welcome` | canUpdate | Give the welcome bonus, once              |
| `GET /earn/sources`                 | token     | Registered source types                   |
| `POST /earn`                        | canUpdate | Re-check one event `{source, sourceRef}`  |

Search matches name or phone as a literal substring (`%` and `_` are escaped).
Nothing here uses `inArray` over data-sized input (bound-parameter guard).

## Slices

1. **Points ledger and manual adjustments** (done).
2. **Earning rules, a generic earn-event source registry and a welcome bonus**
   (this slice). Refund reversal, tier multipliers and promotions come with the
   slices that need them.
3. Rewards catalog and redemption (hold, confirm, cancel) with member approval.
4. Customer-facing wallet: Sites block and the customer app, browser-direct.
5. Tiers (rolling window, multipliers) and points expiry (tick-driven, advance
   notice).
6. Referrals (code, hold window, reversal) and bonus-point promotions.
7. Marketing hooks: journey triggers and audience filters from loyalty state.

Deliberately not backported: anything tied to orders, menus, kitchens or
coupons. This template has none of those, so a vertical registers its own source
through the registry instead of the core knowing about them.
