# App updates (version policy)

Admin sets, per app (`operator`, `customer`) and platform (`ios`, `android`), a
recommended version, a minimum version, a message and a store link (**Admin →
App versions**, table `AppVersionPolicy`).

- Public route: `GET /resources/app-version?app=operator&platform=ios` returns
  the policy, cached five minutes, with nothing about the caller. It is listed
  in `PUBLIC_ROUTE_PATTERNS`.
- Decision logic lives in `@repo/common/app-update` (banner below the
  recommended version, block below the minimum; an unreachable policy never
  blocks) and `@repo/common/app-version` (query/response schemas).
- Not yet wired: the Expo apps (`apps/mobile`, `apps/customer`) still need a
  controller that calls the route at start and on resume.
