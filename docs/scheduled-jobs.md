# Scheduled Jobs

Epic Stack runs control-plane maintenance on a schedule without a separate job
runner like Trigger.dev. A lightweight **Cloudflare Worker** (`apps/jobs-cron`)
fires cron triggers that POST to authenticated routes on the **App primary
instance**. The App holds the control-plane SQLite database, so the actual work
always runs where the database lives.

## Architecture

```
Cloudflare Cron (apps/jobs-cron)
        │  POST + Bearer INTERNAL_COMMAND_TOKEN
        ▼
App instance (Cloudflare Workers)
        ▼
/resources/jobs/* route handlers
        │
        ▼
Control-plane SQLite (audit logs, MCP tokens, GDPR requests, …)
```

Job routes live under `apps/app/app/routes/resources+/jobs.*.ts` and share the
auth guard in `apps/app/app/utils/internal-command-auth.server.ts` (same pattern
as the Admin cache route).

## Cron schedules (UTC)

| Cron           | Route                                                | Purpose                                                                                                                               |
| -------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `*/15 * * * *` | `/resources/jobs/domain-status`                      | Domains: pending hosts, nameservers, registrations, renewals, forwarding, sending domains (see [custom domains](./custom-domains.md)) |
| `0 2 * * *`    | `/resources/jobs/audit-log-archival`                 | Archive old audit logs                                                                                                                |
| `0 3 * * *`    | `/resources/jobs/mcp-token-cleanup`                  | Remove expired MCP tokens                                                                                                             |
| `0 3 * * *`    | `/resources/jobs/job-postings-expiry`                | Mark job postings past their closing date                                                                                             |
| `0 3 * * *`    | `/resources/jobs/seat-reconcile`                     | Sync Stripe quantities: members, or live locations for a per-location subscription (#128)                                             |
| `0 3 * * *`    | `/resources/jobs/module-downgrades`                  | Read-only window and switch-off for modules the plan dropped; refresh plan modules from product metadata (#127)                       |
| `0 3 * * *`    | `/resources/jobs/season-resume`                      | Seven-day notice and automatic resume of season-paused locations (#128)                                                               |
| `0 3 * * *`    | `/resources/jobs/seo-rank-check`                     | Weekly local rank check per keyword (#182)                                                                                            |
| `0 3 * * *`    | `/resources/jobs/setup-reminders`                    | Setup reminders to owners who stalled before going live, at 1, 3 and 7 days (#271)                                                    |
| `0 3 * * *`    | `/resources/jobs/search-console-sync`                | Search Console setup retry and 28-day fetch                                                                                           |
| `0 4 * * *`    | `/resources/jobs/gdpr-erasure`                       | Process pending GDPR erasures                                                                                                         |
| `0 4 * * *`    | `/resources/jobs/voice-retention`                    | Delete expired call recordings and caller data                                                                                        |
| `0 4 * * *`    | `/resources/jobs/staffing-outbox`                    | Deliver staffing link, unlink, and erase events                                                                                       |
| `0 5 * * *`    | `/resources/jobs/form-submission-retention`          | Not scheduled (see below)                                                                                                             |
| `0 * * * *`    | `/resources/jobs/reservation-payments-reconcile`     | Re-check lingering reservation payments                                                                                               |
| `0 * * * *`    | `/resources/jobs/restaurant-order-refunds-reconcile` | Finish pending order refunds                                                                                                          |

The hourly `0 * * * *` trigger fans out to every regional tenant-api node: the
tenant engagement sync, the staff tick, the reservations tick, the loyalty tick
and the inventory tick (below), and also calls the App job that reconciles
reservation payments (below). They are independent requests, so one failing
never blocks the others. The same trigger also runs
`/resources/jobs/restaurant-order-refunds-reconcile` (below) and three more App
jobs: `/resources/jobs/print-sync`; `/resources/jobs/social-publish`, a sweep
behind the per-post `SocialPostWorkflow` that wakes the App when a scheduled
social post is due (see `docs/social-media.md`); and
`/resources/jobs/impersonation-cleanup`, which ends expired admin impersonation
sessions and writes each one's `ADMIN_IMPERSONATION_END` audit entry. The
Workers free plan allows five cron triggers per Worker, so new daily jobs share
an existing trigger (each job is still its own request with its own error
logging).

### Shared organization alarm (staffing and reservations)

A Durable Object has a single storage alarm slot, so the US Worker cannot arm
one alarm per module. `apps/tenant-api/src/lib/org-alarm.ts` is the generic
scheduler: a module (`staff`, `reservations`, `loyalty`, `inventory`) registers
its tick path, an activity matcher and a `run` that reports whether it needs a
follow-up and when its next work is due. A request that shows a module is in use
arms the alarm; the shared `alarm()` handler runs the modules and re-arms the
single alarm for the earliest due time (clamped between 30 seconds and one hour)
only while some module still has something to watch, and a module stops
re-arming after six failed alarms in a row. An idle organization goes quiet and
costs nothing; the hourly cron or the next request wakes it again. The Node
(OCI) runtime drives the same modules from its interval loops
(`STAFFING_TICK_INTERVAL_SECONDS`, `RESERVATIONS_TICK_INTERVAL_SECONDS`,
`LOYALTY_TICK_INTERVAL_SECONDS`, `INVENTORY_TICK_INTERVAL_SECONDS`). Arming or
firing one module therefore never clobbers a pending alarm of another.

### Staff tick

`POST /api/staff/tick` on each tenant-api node (token: `INTERNAL_COMMAND_TOKEN`)
runs the time clock's reminders and alerts for every organization on that node:
the missed clock-out reminder, the optional automatic clock-out (off by
default), the "has not clocked in" and overtime alerts for managers, the
pre-shift reminder, the "new applicant" manager alert, the retention of declined
applicants (below), and delivery of the regional notification outbox. It adds
**no cron slot**: it copies the engagement sync fan-out on the hourly trigger.
The response is counts only.

Granularity is therefore **hourly** when nothing else drives it: a reminder, an
automatic clock-out or an alert can lag up to an hour behind its due time, and
the policy screen says so. Two runtime-native timers make it sub-hourly where
people are actually clocked in, with this hourly call as the safety net for
both:

- **US node (Cloudflare Worker, Durable Object per organization):** each
  organization's object arms a storage alarm (5 minutes) when a kiosk call or a
  staff operator call shows staffing is in use, and re-arms it only while the
  tick reports something to watch (an open entry, a queued message, a shift
  coming up). An idle organization goes quiet and costs nothing.
- **KSA node (OCI, Node process):** an in-process interval runs the same tick
  for every organization on the node. `STAFFING_TICK_INTERVAL_SECONDS` sets it
  (default 300, minimum 60, `0` turns it off).

Every task is idempotent (a message is queued once per `dedupe_key`, an
automatic clock-out is a guarded update, and a second tick for an organization
already being ticked returns "busy"), so the drivers may overlap. The tick does
nothing for an organization whose `staffing.*` flags it cannot confirm are on:
it reads them from the App (`/resources/staffing/scope-context`), fails closed,
and a flag turned off takes effect within five minutes.
`STAFFING_EMAIL_ENABLED=false` stops staff email on a node (messages are
dropped, not held) and manager alert email in the App; in-app notifications are
unaffected.

Hiring retention runs inside the same pass: declined applicants whose retention
period has passed (the organization's setting, 365 days by default) are deleted,
200 at a time, with one audit row carrying only a count. It runs while the
master `staffing.enabled` flag is on even if `staffing.hiring` was turned off,
and it only ever selects declined rows. An organization with applicants but no
staff yet is still ticked, so its first managers are told about new applicants.

### Reservations tick

`POST /api/reservations/tick` on each tenant-api node (token:
`INTERNAL_COMMAND_TOKEN`, empty body `{}`) runs the Reservations module's
scheduled work for every organization on that node: expiring holds and
large-party requests, automatic no-shows, due guest messages and reminders with
their retries, and delivery of manager alerts to the App. It adds **no cron
slot**: it is the third request in the hourly fan-out
(`Tenant reservations tick`), after the staff tick, and a failing node or task
never blocks the others. The response is counts only.

Tasks (`RESERVATIONS_TICK_TASK_NAMES`): `expire_holds`, `expire_requests`
(unapproved large-party requests and unpaid `pending_payment` bookings),
`auto_no_show`, `waitlist_offers`, `notify_me_match`, `deliver_messages`,
`deliver_outbox` (manager alerts and payment commands),
`reconcile_guest_counters` and `purge`. A tick is skipped for an organization
whose flags it cannot confirm (`flags_unknown`, it reads them from the App and
fails closed), that is busy, has no database or has `reservations.enabled` off.
A body of `{ "orgId": "..." }` ticks one organization; an empty body fans out
over every organization on the node with a 50-second budget, and what is not
reached is reported as deferred.

Hourly is the safety net. The US Workers node arms a per-organization Durable
Object alarm and the Node (OCI) node runs an in-process interval
(`RESERVATIONS_TICK_INTERVAL_SECONDS`, default 120, minimum 60, `0` turns it
off), so reminders and retries are not an hour late where Reservations is in
use. Every task is idempotent, so the drivers may overlap.

Manager alerts reach the App at `POST /resources/reservations/notify` (the
regional node posts `{ orgId, eventId, kind, locationId, count }` with the
internal token). The App turns each into one in-app notification per eligible
member, plus an email unless `RESERVATIONS_EMAIL_ENABLED=false` (the switch also
stops guest email on a tenant-api node; in-app notifications are unaffected).

### Loyalty tick

`POST /api/loyalty/tick` on each tenant-api node (token:
`INTERNAL_COMMAND_TOKEN`, empty body `{}`) finishes loyalty work that already
started, for every organization on that node: expired reward holds give their
points back, till approvals expire, queued purchases and redemptions are
reconciled again (the loyalty outbox, with backoff, parked for an operator after
12 attempts), a till redemption whose sale has not uploaded a day later goes to
the review queue, and spent codes, till bindings, idempotency records, finished
outbox rows and rate counters are purged. It adds **no cron slot**: it is the
fourth request in the hourly fan-out (`Tenant loyalty tick`), after the
reservations tick. The response is counts only. The run fails while any
organization has a source parked for an operator (`outboxParkedTotal`) or a till
redemption in review because its sale never uploaded (`uploadsMissingTotal`),
not only in the hour it happened.

The tick reads no flags and ignores the `LOYALTY_ENABLED` kill switch, so
turning loyalty off never strands a hold or a reconciliation. It skips an
organization that never saved a program. A body of `{ "orgId": "..." }` ticks
one organization; an empty body fans out over every organization on the node
with a 50-second budget, and what is not reached is reported as `orgsDeferred`.

Hourly is the safety net. The US Workers node registers a `loyalty` module on
the shared organization alarm (2 minutes, armed by customer, till and operator
loyalty calls), and the Node (OCI) node runs an in-process interval
(`LOYALTY_TICK_INTERVAL_SECONDS`, default 120, minimum 60, `0` turns it off).
Every task is idempotent, so the drivers may overlap. Details:
[loyalty operations](loyalty.md#operations).

### Inventory tick

`POST /api/inventory/tick` on each tenant-api node (token:
`INTERNAL_COMMAND_TOKEN`, empty body `{}`, `INVENTORY_TICK_PATH` in
`@repo/inventory`) works out what a manager should hear about, per organization
and location, and hands it to the App (`POST /resources/inventory/notify`, the
same internal token): a **low-stock digest** (a daily count of items below their
level, from 07:00 at the location), **counts waiting for review** (one event per
count), **orders due today or overdue** (a daily count, from 07:00), and **price
rises** over 5% on the latest priced delivery (one event per delivery, from the
prices set in the last week; a quantity-only delivery counts from the day its
prices are confirmed). It adds **no cron slot**: it is the last request in the
hourly fan-out (`Tenant inventory tick`). The response is counts only (ids and
counts are all an alert carries: no item name and no amount of money).

Every alert is one row in the regional `inv_alert_log`, unique on
`(kind, location, dedupe key)` (a date for the digests and due orders, a count
id, a delivery id), so an hourly tick never resends. The App receives `eventId`,
the SHA-256 of `inventoryNotifyDedupeKey(...)`, and drops a repeat. A post the
App cannot take (401, 408, 425, 429, 5xx, no network) stays `pending` and is
retried by the next tick under the same event id; any other refusal is not
retried and counts as an error; an alert still pending after three days (or 40
attempts) is given up. The tick reads the organization's flags from the App
(`inventory.enabled`) and stops for the `INVENTORY_ENABLED` node kill switch; it
skips an organization with no items. A body of `{ "orgId": "..." }` ticks one
organization; an empty body fans out over every organization on the node with a
50-second budget, and what is not reached is reported as `orgsDeferred`.

Hourly is the safety net and does the digests. A tick that still has an alert
waiting asks to be run again (`needsFollowUp`, in 5 minutes): the US Workers
node registers an `inventory` module on the shared organization alarm (armed
only by such a tick, never by plain activity), and the Node (OCI) node runs an
in-process interval (`INVENTORY_TICK_INTERVAL_SECONDS`, default 300, minimum 60,
`0` turns it off). Every task is idempotent, so the drivers may overlap. The
sale-usage outbox of phase 3 will settle in the same tick (`salesSettled`, 0
until then).

### Order messages tick

`POST /api/order-messages/tick` on each tenant-api node (token:
`INTERNAL_COMMAND_TOKEN`, empty body `{}`) first turns down orders still
`pending_acceptance` past their `acceptance_deadline_at` (#107,
`processOrderAcceptance` in `services/order-acceptance.ts`: reason
`not_accepted_in_time`, `cancelled_by = 'system'`, a full provider refund with
origin `system` for a paid online order and the ids-only kick to the App, the
guest's `cancelled` message; each order in its own transaction, only while it
still waits, so an accept that won is left alone), then sends guest order
messages (#79: receipts, ready, cancelled; `order_messages`) that are still
`queued`: in practice the retries of a send that failed. Messages are queued in
the order's own transaction and first sent right after it commits; a failed send
is retried after 1, 5, 30 and 120 minutes, then ends `failed` with a machine
code. A row found while `ORDERS_EMAIL_ENABLED` / `ORDERS_SMS_ENABLED` is off
ends `dropped` (no backlog when switched back on). It adds **no cron slot**: it
rides the hourly fan-out (`Tenant order messages tick`). The response is counts
only. A body of `{ "orgId": "..." }` ticks one organization; an empty body fans
out over every organization on the node with a 50-second budget.

Hourly is the safety net. The US Workers node registers an `orders` module on
the shared organization alarm (2 minutes, armed by order writes: placing an
order, a payment event, a status change in the App, Station's Orders app or the
kitchen screen; the tick asks for a follow-up while queued rows remain or an
order waits for acceptance, at the earliest retry or deadline), and the Node
(OCI) node runs two in-process intervals. Message retries use
`ORDER_MESSAGES_TICK_INTERVAL_SECONDS` (default 120, minimum 60, `0` turns it
off). The acceptance timeout (#107) and the owed cancel refund sweep have their
own, `ORDER_ACCEPTANCE_TICK_INTERVAL_SECONDS` (default 60, minimum 30), which
cannot be turned off (`0`, a negative or an unreadable value means the default)
and which `ORDER_MESSAGES_TICK_INTERVAL_SECONDS=0` does not touch, so a waiting
order is turned down at the deadline the guest was shown, not up to an hour
later. Each row is claimed before it is sent and each waiting order is decided
only while it still waits, so the drivers may overlap.

Updated times (`eta_changed`): every push-back of 10 minutes or more queues one
row per channel, keyed by the order's new `promised_version` (every other kind
is still sent at most once per order and channel). Queueing one drops the older
updated-time rows of that order and channel that still wait (`dropped`,
`superseded`), and a row whose version is older than the order's when it is
reached is dropped the same way, so a backlog sends only the newest time. A row
that finds an older one mid-send waits 30 seconds and goes after it, so the
guest's last message always carries the newest time.

Order texts are capped at **200 per organization in any rolling 24 hours**
(`ORDER_SMS_CAP` in `apps/tenant-api/src/lib/order-messages-sms-cap.ts`). A text
reserves its unit atomically before it is handed to the provider, in the
organization's `loyalty_rate_counters` (bucket `order_sms_daily`, one row per
hour): a reservation counts every hourly slot that overlaps the last 24 hours,
so a text weighs against the cap for 24 to 25 hours. Over the cap, the row ends
`dropped` with `sms_daily_cap` and nothing is sent; parallel senders cannot both
take the last unit. A unit is reserved once per row, before its first attempt: a
retry of the same row after a provider error does not count again (a unit stays
counted when the provider then fails for good). The bucket prunes its own rows
after 26 hours; the loyalty tick's two-hour purge skips it.

### Reservation payments reconcile

`/resources/jobs/reservation-payments-reconcile` (App, hourly, rides the
existing `0 * * * *` trigger, no cron slot of its own) re-checks every
reservation payment session and refund the regions still list as pending, and
pushes terminal provider states through the same paths as the browser poll and
the webhooks. The App is the only caller of Stripe and Checkout.com, so this job
lives in the App. It is idempotent, skips an item after a transient provider
failure until the next run, and answers with counts only.

### Restaurant order refunds reconcile

`/resources/jobs/restaurant-order-refunds-reconcile` (App, hourly, rides the
existing `0 * * * *` trigger, no cron slot of its own) re-drives provider
refunds of online orders (#80) that the regions still list as `pending`. For
every active organization with a provisioned regional database and a Stripe
Connect account or Checkout.com sub-entity, it reads the pending refunds from
`POST /api/orders/refunds-pending` (ids and amounts only) and:

- executes a refund that never reached the provider (no provider refund id, at
  least a minute old): the same idempotency key as the operator action and the
  region's kick, and an earlier provider refund of the same row is adopted
  before a new one is asked for, so a refund is never made twice;
- reads back a refund sent more than 15 minutes ago (Stripe refund, or the
  Checkout.com refund action) and reports its final state to
  `POST /api/orders/refund-status` (a missed webhook).

A region that predates the route answers 404 and is skipped. A transient
provider or regional failure skips the refund until the next run; the answer is
counts only (`organizations`, `refundsChecked`, `refundsExecuted`,
`refundsReported`, `skipped`, `failedOrganizations`).

### Staffing outbox

`/resources/jobs/staffing-outbox` drains the control-plane `StaffingOutbox`
table: events that must reach the regional staff database but cannot be applied
in the US (link a login to a staff record when an invitation carrying a staff id
is accepted, unlink it when a member is removed, anonymize the record when an
account is erased). Rows hold opaque ids only, never names, contact details, pay
or times, and the route answers with counts only.

It runs on the **existing `0 4 * * *` trigger**. It deliberately has no cron
slot of its own: `apps/jobs-cron/wrangler.jsonc` is near the five-trigger limit,
so the free-slot count is treated as zero. That trigger is the only scheduled
drain, which means a failed delivery is retried at most once a day. Two things
keep that acceptable:

- the App makes a best-effort delivery attempt right after enqueueing (accepting
  a staff-linked invitation, removing a member, the GDPR erasure job), so the
  normal case does not wait for the cron at all;
- each row backs off exponentially (1 minute doubling to a 24-hour cap) and is
  tried at most 20 times before it is marked `failed` and logged.

Events for the same login in the same organization are delivered in order, so an
erase never overtakes the unlink queued before it. Finished rows are purged
after 7 days and failed rows after 30. If the trigger is ever moved or the
hourly trigger gains room, point the same route at it; the route is idempotent
and safe to call as often as you like.

### Job postings expiry

`/resources/jobs/job-postings-expiry` flips every published job posting whose
closing date has passed to `expired` (control-plane `JobPosting`, public content
with no person data). It rides the **existing `0 3 * * *` trigger** next to the
MCP token cleanup, so it needs no cron slot, and it is idempotent: a retry or an
overlapping run changes nothing. The route answers with a count only.

The job only keeps the stored status honest for the editor. The careers pages do
not wait for it: the public route refuses an ended posting the moment its date
passes, so a failed or late run never leaves an expired role open to applicants.

Form-submission retention (delete regional website-form submissions older than
365 days) is mapped in `JOB_ROUTES`, but `0 5 * * *` is not in
`apps/jobs-cron/wrangler.jsonc`, so it does not run. Add that trigger only when
you want old form submissions deleted.

## Platform broadcasts (Admin cron)

Platform broadcasts (Admin, Marketing, Platform Broadcasts) are sent by
`dispatchPlatformCampaign` in `@repo/marketing/server/platform-campaigns`. The
Admin action starts the dispatch after its response, but on Workers that work
only lives about 30 seconds (`waitUntil`), so it sends for 20 seconds and then
hands the rest on. The **Admin Worker's own Cron Trigger** finishes it:

| Cron          | Worker               | Purpose                                    |
| ------------- | -------------------- | ------------------------------------------ |
| `*/5 * * * *` | Admin (`apps/admin`) | `resumeStalePlatformCampaigns` (scheduled) |

`scheduled` in `apps/admin/workers/app.ts` resumes every campaign still
`Processing` with no heartbeat for `PLATFORM_CAMPAIGN_STALE_MS` (3 minutes) and
keeps each dispatch alive with `ctx.waitUntil`. A cron run may last up to 15
minutes, so each dispatch sends for at most 10 minutes, then stops between sends
and hands the rest to the next run. It lives on Admin rather than jobs-cron
because jobs-cron only reaches the App and is near its five-trigger limit.

How the pieces fit:

- A live dispatch writes a heartbeat (`updatedAt`) at most every 15 seconds,
  before each send. A send times out after 60 seconds, so a live dispatch never
  looks stale; a resume claims a campaign with a conditional update, so two
  runners never resume the same one.
- A dispatch that stops early (its time budget ran out, or a recipient's message
  row could not be written) leaves the campaign `Processing` and marks it stale
  at once, so the next cron run picks it up.
- Every recipient gets one message row, written before the send. A resume skips
  anyone who has a row, so nobody is mailed twice. A row left `Processing` (the
  send timed out, or its outcome could not be recorded) is reported as
  unconfirmed and never re-sent.
- Only an error before the first send (loading the campaign or its audience)
  marks a campaign `Failed`. A database error during sending costs at most that
  recipient; the campaign stays `Processing` and the cron finishes it.

The Node runtime (local dev, self-hosting) has no cron. There a dispatch is not
cut short by `waitUntil`, and opening the broadcasts list as someone who may
send campaigns resumes any campaign a crash or restart stopped.

## Secrets and configuration

| Variable                 | Where                           | Purpose                                           |
| ------------------------ | ------------------------------- | ------------------------------------------------- |
| `INTERNAL_COMMAND_TOKEN` | App, tenant-api, jobs-cron      | Bearer token for internal POST routes (≥16 chars) |
| `APP_BASE_URL`           | `apps/jobs-cron/wrangler.jsonc` | Base URL the worker POSTs to (staging/production) |

Set the worker secret (must match App):

```bash
cd apps/jobs-cron
npx wrangler secret put INTERNAL_COMMAND_TOKEN
```

Update `APP_BASE_URL` in `wrangler.jsonc` for each environment before deploy.

## Deployment

The `deploy-jobs-cron` GitHub Actions job deploys when `apps/jobs-cron/**`
changes. Locally:

```bash
cd apps/jobs-cron
npm run dev      # wrangler dev with cron simulation
npm run deploy   # production deploy
```

See also [deployment checklist](./deployment-checklist.md) and
[secrets](./secrets.md).

## One-off ops scripts

Some maintenance tasks are **not** on the cron schedule and are run manually
from the repo root:

| Script / npm command               | Purpose                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run audit:integrity-backfill` | Backfill HMAC integrity hashes on existing audit logs (dry-run by default; pass `--apply` to `npx tsx scripts/audit-integrity-backfill.ts`) |
| `scripts/transfer-s3-files.ts`     | Copy objects between S3 buckets when onboarding BYO storage (see [organization S3 storage](./organization-s3-storage.md))                   |

GDPR erasure processing previously lived in `scripts/process-gdpr-requests.mjs`;
that flow is now the `/resources/jobs/gdpr-erasure` cron route.

## Storage migration (Cloudflare Workflow)

When an org admin enables BYO S3 or changes buckets, existing note/comment media
can be copied in the background:

1. Admin saves S3 settings (optionally checks **Migrate existing org media**) or
   clicks **Migrate existing media** on the settings page.
2. App creates a `StorageMigration` row and POSTs to
   `JOBS_CRON_WORKER_URL/workflows/storage-migration/start`.
3. `StorageMigrationWorkflow` on `apps/jobs-cron` loops:
   - `POST /resources/storage/migration/:id/batch` — App copies the next batch
     server-side (then deletes each object from the source bucket), and
     **finalizes** the migration (`completed` / `failed`) when no objects remain
   - On unrecoverable workflow errors, `POST .../complete` marks the migration
     `failed`

Secrets stay on the App (Cloudflare D1/Workers); the Worker never stores org
credentials.

**App env:** `JOBS_CRON_WORKER_URL` (Worker public URL — `http://localhost:8787`
in dev; production: `https://jobs.<your-apex-domain>` on a custom domain).

## Video note media (no background jobs)

Note video **posters** and **hover preview clips** are generated **on demand**
via
[Cloudflare Media Transformations](https://developers.cloudflare.com/images/transform-images/transform-videos/)
(`/cdn-cgi/media/`), not ffmpeg or async workers.

1. The App exposes `/resources/videos/source?objectKey=…`, which proxies the
   org's object from Cloudflare R2 or custom S3 (HEAD + Range support).
2. URL helpers in `@repo/common` build transform URLs when
   `MEDIA_TRANSFORM_BASE_URL` is set on the App.
3. The `VideoPoster` component shows a frame poster and plays a short silent
   clip on hover.

**Production requirements:**

- App hostname must be **Cloudflare-proxied** (orange cloud).
- Enable **Media Transformations** on that zone.
- Set `MEDIA_TRANSFORM_BASE_URL=https://app.yourdomain.com` on the App
  (Cloudflare secret).

Leave `MEDIA_TRANSFORM_BASE_URL` empty in local dev; the UI falls back to direct
source URLs.

## Related docs

- [Organization S3 storage](./organization-s3-storage.md) — per-org buckets and
  BYO migration
- [Image storage](./image-storage.md) — Tigris / proxy pattern for images
- [Tenant data residency](./tenant-data-residency.md) — `INTERNAL_COMMAND_TOKEN`
  for tenant-api provision
