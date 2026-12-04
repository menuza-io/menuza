# Customer app push notifications and deep links

Push for the tenant customer app (`apps/customer`). Operator push (App and
`apps/mobile`) is a separate system with its own registry in the control plane;
see `apps/app/app/utils/push/`.

## Where the data lives

A push token is a delivery address tied to a person, so it is customer data and
follows the same residency rule as everything else the customer app stores
(`docs/tenant-data-residency.md`):

- The **device registry and the sender are in the regional tenant-api** and the
  regional per-organization SQLite (`customer_push_devices`,
  `customer_push_preferences`, migration `0030_customer_push`). Nothing is
  stored in, or proxied through, the US control plane.
- The app calls tenant-api **directly** with the customer's access token
  (`/push/*`). Sites is not involved.
- A push **payload** passes through Apple, Google and Expo, so it carries only a
  title, a short body, a kind (`service` or `marketing`), an opaque message id
  and a site path. `customerPushPayloadSchema` (`@repo/common/push`) is strict:
  there is no field for a name, phone number, email or any other personal data,
  and an absolute link is refused.
- Person erasure deletes both tables (`person-erasure-service.ts`); the schema
  guard in `person-erasure-pii-columns.test.ts` fails for a new `customer_id`
  table that is not handled.

## Routes (customer token, rate limited)

| Route                      | What it does                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `GET /push/preferences`    | `{ available: false }` when this node has push off, else `{ available, marketing }` |
| `PUT /push/preferences`    | `{ marketing: boolean }`. Marketing is opt-in and off by default                    |
| `POST /push/devices`       | Registers this phone `{ token, platform, locale }`; one row per token, max 5 phones |
| `DELETE /push/devices/:id` | Removes the caller's own device (works even when push is switched off)              |

A token is unique: signing in as someone else on the same phone moves the row,
so the previous customer stops receiving pushes on it.

## Sending

`sendCustomerPush(db, customerId, payload)` in
`apps/tenant-api/src/services/customer-push.ts` is the one entry point. No route
exposes it to a client; a feature that wants to notify a customer (a booking
reminder, a campaign step, an operator action) calls it from inside tenant-api.

- `service` messages need only a registered device.
- `marketing` messages also need the customer's opt-in, otherwise the call
  returns `skipped / no_marketing_consent`.
- Devices the provider reports as gone (`DeviceNotRegistered`) are deleted.
- The provider is Expo's push service (`ExpoPushProvider` in
  `@repo/common/expo-push`, shared with operator push). Tests install
  `MockPushProvider` with `setCustomerPushProvider`.

No feature calls the sender yet. The generic platform has no customer-facing
event to notify about, so this release ships the registry, the consent model,
the sender and the app side; the first consumer wires `sendCustomerPush`.

## Switches (tenant-api environment)

- `PUSH_ENABLED` (default on): `false`, `0`, `off` or `no` registers no device
  and sends nothing. Read on every call, so no restart is needed.
- `PUSH_KSA_APPROVED` (default `false`): the **KSA node stays off** until this
  is `true`. The token is visible to US services (Expo, Apple, Google), so
  sending to a KSA customer's phone needs legal sign-off first. Ignored on the
  US node.
- `EXPO_ACCESS_TOKEN` (optional): needed only if "Enhanced Security for Push
  Notifications" is on for the Expo project.

When a node has push off, `GET /push/preferences` answers `available: false` and
the app hides its notification settings.

## The app

- `lib/push/notifications.ts` is the only file that touches `expo-notifications`
  (loaded on first use), behind `NotificationsAdapter`; tests install a fake.
- `PushManager` asks the system, registers the token, re-registers on launch
  when notifications are already allowed (a token can change) and removes the
  device on sign-out. The profile screen removes the device **before** the
  session ends, because the call needs the customer's token. A session that
  expires on its own cannot remove its device; the next send to a dead token
  deletes it, and the next customer to **register** this phone (which needs
  notifications allowed) takes the row over.
- The profile screen shows **Notifications**: a "Turn on notifications" button,
  then a separate "Send me offers and news" switch (off by default).
- White-label builds need an Expo project id for tokens: set `easProjectId` in
  `tenants/<slug>.json` (it becomes `extra.eas.projectId`). Without one the
  phone cannot get a token and the app simply does not register.

## Accepted risks and follow-ups

- **Token takeover.** A token is not secret, and registering it moves the row to
  the caller (needed for a phone that changes hands). Tokens are high entropy
  and payloads carry no personal data, but someone who learns a token could
  redirect that phone's service messages. A signed registration nonce, or
  notifying the previous owner on takeover, is a follow-up.
- **Failed removal on sign-out** leaves the device registered until Expo refuses
  the token or the next customer on that phone registers it. A "pending removal"
  retry and a server-side expiry for devices with a stale `last_seen_at` are
  follow-ups.
- **Consent history.** `customer_push_preferences` keeps the current opt-in and
  when it changed, not an append-only log; a consent log shared with the
  email/SMS model is a follow-up.
- **Retries and receipts.** `sendCustomerPush` does not retry and nothing polls
  Expo receipts yet; callers own retries.
- **Rate limit** is per node address, as for the other customer routes.

## Deep links and tapping a push

A push carries a **site path** such as `/profile`, never an address. The app
builds the destination from the site it is bound to, so a push cannot lead to
another host (`lib/push/tap.ts`):

- a path the app has a screen for (today `/profile`) opens that screen;
- any other path opens that page of the customer's own site in the browser;
- no path, or an invalid one, opens the app where it is.

`PushLifecycle` (mounted in the signed-in tabs) handles a tap from a cold start
and while the app runs, once per message id.

The app's URL scheme (`tenant-<slug>://profile`) already opens screens through
expo-router. **Universal links and app links** (an `https://` site link opening
the app) are not part of this release: they need the site to serve
`apple-app-site-association` and `assetlinks.json` for each white-label build,
which is a Sites and build-pipeline change.

## Not included

Order, booking and loyalty pushes, an operator "send push" campaign step and
automations, and per-category preferences beyond service/marketing belong to the
features that own those events.
