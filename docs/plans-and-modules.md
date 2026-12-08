# Plans, modules, previews, Labs and per-location billing

Issues #127, #326, #323, #322 and #128. Control-plane only: no guest data is
read, stored or sent by any of this. Migration: control plane `0090`
(`0090_plans_and_modules`); tenant database: none. `POS_CONTRACT_VERSION` stays
13 and `INVENTORY_POS_CONTRACT_VERSION` stays 2.

## Modules and plans (#127)

One registry, `packages/common/src/modules.ts`, says which feature flags are a
module (master flag plus boolean sub-features) and which plan includes it by
default. `getFeatureFlag` (`feature-flags.server.ts`) resolves a registered
module flag through it and behaves exactly as before for every other key.

A module is **on** when:

1. an **Admin override** exists: any user or organization `ConfigFlag` row for
   the module's key, or a system row that is literally `true` (the seeded system
   `false` rows are the default, not an override). `true` is on, anything else
   that is set is off, and it wins over everything ("Set by Menuza"); or
2. the plan includes it **and** the organization switched it on
   (`OrganizationModule.enabled`).

Only a literal `true` counts, and a sub-feature also needs its module in use.
`packages/common/src/modules.test.ts` and
`apps/app/app/utils/modules/registry.guards.test.ts` pin the registry to the
flag keys each module's guard reads.

**Plans** come from the payment product metadata key `modules` (a comma
separated list or a JSON array of module keys; `none` or empty is no modules). A
product without the key falls back to the **default registry**
(`MODULES[].defaultPlans`): Base includes Discounts and QR ordering, Plus
includes every module. A product that is not Base or Plus and has no metadata
includes **no** module, so no paid module is ever granted by accident. The
modules of the current plan are cached on `Organization.planModules` (written by
the Stripe webhook, the first Apps page visit for a never-synced subscription
and the daily job), so resolving a flag never calls the provider.

- **Trial**: a Stripe trial uses the modules of the plan being trialled; a
  manual trial (no subscription, inside `TRIAL_DAYS`) can use every module of
  the trial plan (`TRIAL_PLAN_SLUG`, Plus).
- **Past due** keeps the modules on through dunning; a canceled or unpaid plan
  includes nothing.
- **Downgrade**: the webhook starts a **30-day read-only window**
  (`OrganizationModule.readOnlyUntil`) for each module the plan no longer
  includes. Loaders keep working; every action answers 403 `module_read_only`
  (`requireModuleWritable`, called by each module's access guard) and tokens for
  the region carry read grants only. A token is a GET, so the window is enforced
  where it is signed: every `mint*Token` (discounts, staff, inventory on the web
  and the phone, loyalty, reservations) filters its grants with
  `grantsForModuleState`, so a new route cannot forget it, and the QR token
  guard refuses a write credential (`requireQrOrderingAccess` with `write`).
  `guard.server.test.ts` covers every mint. The daily job
  (`/resources/jobs/module-downgrades`, the existing 03:00 slot) switches the
  module off when the window ends, starts windows the webhook missed (a trial
  that ended), and refreshes plan modules from the product metadata. Nothing is
  ever deleted.
- **Existing organizations keep exactly their modules**: the migration starts
  every module an organization has today (organization row, or a system `true`
  row) as switched on, and the Admin flag rows are untouched
  (`packages/database/src/migration-0090-modules.test.ts`).
- **Settings, Apps** (`settings+/apps.tsx`): a card per module with its state,
  sub-features, the date a read-only module switches off and "Set by Menuza".
  `update:settings:any` switches modules (`setModuleEnabled`: unregistered
  flags, a module not in the plan, an Admin override and a sub-feature without
  its module are refused by the **server**); every switch is audited.
- **Locks**: modules the next plan up includes show with a lock in the menu
  ("Not on your plan") and open one upgrade sheet. They load after the page
  (`/:orgSlug/module-locks`) so the menu never flickers; modules further away
  stay hidden; a module in use or switched off by Admin never shows a lock; a
  member who cannot manage billing sees "Ask an owner to upgrade".
- **Comparison table** (every module a row, every plan a column) on Billing and
  in the upgrade sheet; Billing plan cards list their modules from the same
  data.
- Admin: the organization page shows each module's source (plan, organization
  switch, read-only window, Set by Menuza).

## Branded previews (#326)

`apps/app/app/utils/modules/preview.ts` renders an SVG from the organization's
logo, theme colours and first dish names, with sample names only (Alex, Sam,
Jo). `GET /:orgSlug/module-preview/:kind` serves it (members only), cached by a
version hash of name, logo key, theme and dishes, so a branding change shows at
once. No logo and no dishes gives the neutral illustration. Claims next to a
preview come from an approved list with a source and no number
(`PREVIEW_CLAIMS`).

## "Tell me when it's ready" (#323)

`FeatureDefinition` marks a flag as `announced`. `/:orgSlug/features/:key` shows
the page (what it is, why it is not open, Tell me when it's ready, or Upgrade
when the plan is the reason) only for an announced feature that is not open for
the organization; every other key is a 404. One `FeatureRequest` per
organization per feature, withdrawable, grants nothing. Any member can ask (it
is interest, not a setting, and the row is unique per organization, so it cannot
be repeated into spam); withdrawing is the asker or an admin. Nothing notifies
Menuza when someone asks: Admin reads the demand. Admin, Previews and requests:
demand per feature (by plan and region, `account.test` organizations left out)
and **Notify requesters**; turning a flag on in Admin tells the organizations
that asked. The notice is one email and one in-app notice, once
(`notifyFeatureRequesters`, claimed by `FeatureRequest.notifiedAt`).

## Labs (#322)

Admin marks a flag with `labs`, a scope (owner/admin for the whole restaurant,
or any member for themselves), plans, regions, a path for the Preview badge and
a feedback link. Payments, billing, data residency, secrets, accounts, platform
flags and every module can never be offered (`isLabsEligibleFlag`, checked by
Admin and again by the App). Settings, Labs (`settings+/labs.tsx`) switches the
flag for the organization (or the member); the flag is mirrored into
`ConfigFlag` so readers keep using `getFeatureFlag`, and `LabsOptIn` records who
opted in (the Admin adoption view). Turning off removes the flag row only. Admin
can withdraw a preview with a note: it is turned off for everyone, data is kept
and owners are told.

## Per-location billing and season pause (#128)

- `billing.per_location` is a **system flag, default off** (a `false` row is
  seeded). While it is on, a **new** subscription is priced per live location:
  `Organization.billingModel` is set to `location` at checkout, only when the
  organization has no live subscription, so an existing subscription is never
  moved. Prices and plan design are outside this change: Menuza configures a
  per-unit price; the App only sets the quantity.
- Billed locations: `isActive`, launched (`OrganizationLocation.liveAt`, the
  first time the launch checklist found it live) and not season-paused, never
  fewer than one (`getOrganizationBillableLocationCount`,
  `getOrganizationBillableQuantity`). Never-launched locations are free. A
  paused location is **not billed** (a plan-level reduced "paused" price is a
  documented hook, not built).
- The quantity is always the **absolute real count**, read from the database
  each time and skipped when the provider already has it, so a retried webhook,
  a second job run or two admins acting at once never change it twice
  (`updateSeatQuantity` / `reconcileBillableQuantity`, daily job
  `/resources/jobs/seat-reconcile`). The provider prorates. Launches found in
  one read are one change; the owners get one email and one in-app notice per
  change (Timeline event `billing_quantity_changed` is the claim).
- **Pause season** (Settings, Locations, a location): `pauseSeason` /
  `resumeSeason` (`utils/location/season-pause.server.ts`, route
  `locations_.$locationId.season.ts`), `update:settings:any` plus the owner
  role. Refused: the only active location (`last_active_location`), bookings in
  the window (`future_bookings_exist`, a count from the reservations operator
  token, `GET /operator/reservations/book/upcoming-count`; a region that cannot
  answer refuses too), a length under 30 days or over 9 months
  (`invalid_pause_length`; "until I resume" lasts nine months at most and then
  reopens by itself).
- While paused the location is **closed on every local date** from the pause
  start to the day it reopens: `seasonClosure: { from, until }` is read by the
  one hours engine (`@repo/opening-hours` `ruleForDate`), so orders (now and
  scheduled), available times and public booking all refuse it. It reaches the
  region in the order context and the reservations context as optional, additive
  fields (an older node ignores them), and Sites says "Closed for the season,
  back on <date>" and offers no ordering or booking. Everything else about the
  location is kept. Walk-in sales at the till are not online orders and are not
  blocked.
- Known limit: `pauseSeason` counts the future bookings and then writes the
  pause, so a booking placed between the two lands in a paused location. The
  region closes the gap once it reads the new context (reservation writes at a
  paused location answer 409 `location_paused`); the window is the time to
  `notifyReservationsContextChanged`, and nothing already booked is cancelled.
- The daily job `/resources/jobs/season-resume` (the 03:00 slot) emails the
  owners seven days before an automatic resume (once per pause) and resumes
  locations whose date has come; ordering and billing return on the date itself
  because everything reads the dates, and the job only cleans up and notifies.
  It reads only pauses that can be near their end (a fixed date inside the
  notice window, or an open-ended pause old enough to reach its cap), ordered by
  id, up to 2000 a run; reopened locations are billed with one quantity write
  per organization, and a failed write shows as `billingFailed` in the job
  result.

## Jobs and flags

- New daily routes in the existing 03:00 slot (no sixth cron):
  `module-downgrades`, `season-resume`. `seat-reconcile` now settles members or
  live locations per organization.
- Flags: `billing.per_location` (system, default off). No new environment
  variable.
- Tests use `apps/app/tests/fake-stripe-provider.ts`, a stateful stand-in for
  the payment provider (the payment emulator covers Connect, Checkout and
  refunds, not subscriptions); nothing calls a live host.

## Deploy order

tenant-api first (reservations and orders read the optional `seasonClosure` and
the new `upcoming-count` route), then the App with control-plane migration
`0090`, then Admin, Sites and the customer app. Set the `modules` metadata on
the Stripe products before relying on it; until then the default registry
applies to Base and Plus.
