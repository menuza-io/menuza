# Plans, modules, previews and Labs

Control-plane only: no guest data is read, stored or sent by any of this.
Migration: control plane `0047` (`0047_plans_and_modules`); tenant database:
none. The registry covers the modules this repository has: Staff, Loyalty
rewards and Print shop.

## Modules and plans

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
(`MODULES[].defaultPlans`): Base includes Print shop, Plus includes every
module. Change the defaults in one place, or set the product metadata, which
always wins. A product that is not Base or Plus and has no metadata includes
**no** module, so no paid module is ever granted by accident. The modules of the
current plan are cached on `Organization.planModules` (written by the Stripe
webhook, the first Apps page visit for a never-synced subscription and the daily
job), so resolving a flag never calls the provider.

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
  where it is signed: the staff token mint filters its grants with
  `grantsForModuleState`, so a new route cannot forget it. Loyalty has no access
  guard or token mint of its own: its page asks `isModuleReadOnly` and mints a
  customers-area token without write rights (`canUpdate` false), so the region
  refuses changes too. `guard.server.test.ts` covers each path. The daily job
  (`/resources/jobs/module-downgrades`, the existing 03:00 slot) switches the
  module off when the window ends, starts windows the webhook missed (a trial
  that ended), and refreshes plan modules from the product metadata. Nothing is
  ever deleted.
- **Existing organizations keep exactly their modules**: the migration starts
  every module an organization has today (organization row, or a system `true`
  row) as switched on, and the Admin flag rows are untouched
  (`packages/database/src/migration-0047-modules.test.ts`).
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

## Branded previews

`apps/app/app/utils/modules/preview.ts` renders an SVG from the organization's
logo, theme colours and name, with sample dishes and sample names only (Alex,
Sam, Jo): the menu is never read. `GET /:orgSlug/module-preview/:kind` serves it
(members only), cached by a version hash of name, logo key and theme, so a
branding change shows at once. No logo and no theme gives the neutral
illustration. Claims next to a preview come from an approved list with a source
and no number (`PREVIEW_CLAIMS`).

## "Tell me when it's ready"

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

## Labs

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

## Jobs and flags

- One new daily route in the existing 03:00 slot (no sixth cron):
  `/resources/jobs/module-downgrades`.
- No new flag and no new environment variable. The module flags already exist
  (`staffing.*`, `loyalty.enabled`, `print_shop.*`); the registry only changes
  who may switch them on.
- Tests use `apps/app/tests/fake-stripe-provider.ts`, a stateful stand-in for
  the payment provider (the payment emulator covers Connect, Checkout and
  refunds, not subscriptions); nothing calls a live host.

## Deploy order

The App with control-plane migration `0047`, then jobs-cron, then Admin. Set the
`modules` metadata on the Stripe products before relying on it; until then the
default registry applies to Base and Plus.

The webhook and the daily job find a subscriber's product in the list of active
products the payment provider returns (the first page only). A product that is
archived or past that page is not found, and the organization keeps its previous
`planModules` until it is. Before relying on the metadata, check that every
product a customer is subscribed to is active and returned by that list (the
job's result counts the organizations it synced).
