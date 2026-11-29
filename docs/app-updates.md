# Telling app users when an update is needed (#299)

Control-plane table `AppVersionPolicy` (migration `0089_app_version_policy`):
one row per app (`operator`, `customer`) and platform (`ios`, `android`) with a
recommended version, a minimum version, a message and a store link.

- **Admin:** App versions (`/app-versions`) edits the four rows (admin role,
  audited as `app_version_policy_updated`). The minimum may not be above the
  recommended version; the store link must be https.
- **Policy route:** public, cached five minutes, rate limited,
  `GET /resources/app-version?app=&platform=[&slug=]` on the App. It returns the
  four policy fields and nothing about the caller.
- **White-label customer apps** pass their build slug (`extra.customer.tenantSlug`)
  and get their own store listing from `CustomerApp.storeUrls` (never the
  default link, and none when the app has no listing for that platform). The
  versions are the customer app's shared policy.
- **Apps:** `@repo/common/app-update` is the shared controller. At start and on
  resume (throttled to once per 10 minutes) it asks the route. Below the
  recommended version: a dismissable banner (dismissed until the recommended
  version moves). Below the minimum: a blocking screen over the app, which stays
  mounted. The Update button opens the store link, or the Play listing derived
  from the package on Android when none is set.
- **Failure is quiet:** an unreachable or malformed policy never prompts or
  blocks. What was already known stays on a failed refresh.
- **Payments:** a required update never interrupts one. The customer app marks
  the in-app browser (website checkout, reservation payment pages) as a payment
  session; the blocking screen waits until it closes.
- **Over-the-air:** neither app ships `expo-updates`, so there is no store-free
  update to apply silently; the prompt is for store updates only. If it is
  added later, apply it at start and keep this policy for store builds.

Deploy order: App and Admin (with `0089`), then the apps.
