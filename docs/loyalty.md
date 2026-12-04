# Loyalty (points)

Status: slice 1 of a staged backport. Behind the `loyalty.enabled` flag (default
off). What exists today is the points ledger with manual adjustments. Earning
rules, rewards, tiers, expiry, referrals and promotions are later slices (see
[Slices](#slices)).

## What it does

- One points program per organization, with a state (`paused` or `active`) and a
  display name for the currency (`points` or `stars`, a label only).
- One points balance per customer. Every change is a row in an append-only
  ledger; the balance is the running total, written in the same transaction.
- An operator finds a customer, adds or removes points with a reason code, and
  sees the customer's recent changes. This is the page at `/:orgSlug/loyalty`;
  the Customers page links to it while the flag is on.

## Data and residency

Balances belong to a customer, so they follow customer data
([tenant-data-residency.md](./tenant-data-residency.md)):

| Where         | What                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Regional DB   | `loyalty_program` (one row), `loyalty_accounts`, `loyalty_ledger` (`packages/tenant-db/src/schema.ts`, migration `0029`)     |
| Control plane | Only the `loyalty.enabled` flag. No balance, name or phone                                                                   |
| Browser       | Reads and writes go straight to the regional tenant-api with a short-lived operator token. The App server never proxies them |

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

| Route                              | Needs     | Purpose                                   |
| ---------------------------------- | --------- | ----------------------------------------- |
| `GET /program`                     | token     | State and currency label                  |
| `PUT /program`                     | canUpdate | Save state and currency label             |
| `GET /members?search=&page=`       | token     | Customers with balances, 25 per page      |
| `GET /members/:customerId`         | token     | One customer, balance and last 50 changes |
| `POST /members/:customerId/adjust` | canUpdate | Add or remove points (idempotent)         |

Search matches name or phone as a literal substring (`%` and `_` are escaped).
Nothing here uses `inArray` over data-sized input (bound-parameter guard).

## Slices

1. **Points ledger and manual adjustments** (this slice).
2. Earning rules and a generic earn event: a source registry like
   `registerOrderSource`, so a vertical (not this template) reports qualifying
   purchases. Welcome bonus.
3. Rewards catalog and redemption (hold, confirm, cancel) with member approval.
4. Customer-facing wallet: Sites block and the customer app, browser-direct.
5. Tiers (rolling window, multipliers) and points expiry (tick-driven, advance
   notice).
6. Referrals (code, hold window, reversal) and bonus-point promotions.
7. Marketing hooks: journey triggers and audience filters from loyalty state.

Deliberately not backported: anything tied to orders, menus, kitchens or
coupons. This template has none of those, so a vertical registers its own source
in slice 2 instead of the core knowing about them.
