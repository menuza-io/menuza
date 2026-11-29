# Multi-location control

Tools for owners with several locations (#125, #365, #332, #374, #418, #417).
Everything here is control-plane business data: no guest data, no regional call.

## Where things live

| Tool                         | Screen                                          | Server code                                                                                     |
| ---------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Settings registry            | (none)                                          | `packages/common/src/location-settings-registry.ts` (the one place to add a copyable setting)   |
| Copy settings, add a holiday | Settings, Locations, "All locations" menu       | `utils/location/copy-settings.server.ts`, `packages/common/src/location-settings-copy.ts`       |
| Pause or resume many         | Locations list, select rows                     | `utils/location/bulk-ordering.server.ts` (calls `applyOrderingControl`, the Orders page writer) |
| Status                       | `/<org>/status` and the Status dashboard block  | `packages/common/src/location-health.ts`, `utils/status/location-status.server.ts`              |
| Tags, CSV                    | Settings, Locations, Tags and import            | `utils/location/tags.server.ts`, `locations-csv(.server).ts`                                    |
| Compare and edit             | Settings, Locations, Compare and edit a setting | `utils/location/bulk-edit.server.ts`                                                            |
| Chain defaults and locks     | Settings, Locations, Chain defaults and locks   | `utils/location/chain-defaults.server.ts`                                                       |

## Rules

- **Location scope** is resolved in one place, `resolveMemberLocationIds`
  (`utils/location/member-scope.server.ts`): explicit grants plus every location
  carrying a granted tag, read at the time. The staffing, reservations, loyalty
  and discounts resolvers delegate to it, so every token mint and scoped loader
  sees tags. `location-scope-guards.test.ts` fails if another file reads the
  grant tables. Tags and chain defaults are head office only (a member with
  every location): a scoped member who could tag locations could widen their own
  access.
- **Location managers (#126).** The permission `update:member:own_locations`
  (migration `0075`; the "General manager" role preset holds it) lets a member
  invite, change and remove team members at their own locations, through one
  guard (`utils/organization/member-management.server.ts`,
  `assertCanManageMember`). Nobody grants a location outside their own scope
  (`location_not_in_your_scope`) or a role with a permission they lack, Admin
  included (`role_above_yours`); a location manager cannot change an admin
  (`cannot_manage_admin`), themselves (`cannot_change_self`), or a member whose
  scope reaches outside theirs (`member_outside_your_scope`, still listed so the
  team is visible), and cannot hand out a tag or make an all-locations invite
  link. An invitation carries `locationScope` (`all`, the default, or
  `selected`) and `OrganizationInvitationLocation` rows; accepting it creates
  the member with exactly those locations. A deleted location leaves pending
  invitations, and one left with none is void (`invitation_has_no_locations`). A
  manager sees only members who share one of their locations. The scope change
  reaches regional tokens at the next mint (existing ones expire within 15
  minutes). Every change is audited with before and after; the locations control
  no longer depends on the Staff module.
- **Bulk writes** go through `commitLocationPatches`: one `db.batch`, so every
  location changes or none. (`db.transaction` on D1 does not wrap in a
  transaction.) D1 allows 100 bound parameters per statement: load by
  organization and filter in memory, chunk inserts.
- **Overrides** are not stored. A location overrides a chain default when its
  value differs from it. The default is copied into each inheriting location's
  own columns when it changes, so Sites and the region read the same columns as
  before. A location that already differs keeps its value and is listed.
- **Locks** are enforced by the server on every write path to a registry
  setting: the location form (compares in "form view" so an untouched save is
  never a change), copy, compare and edit, and the Google Business Profile and
  POS location imports. Clearing an override on a locked setting is allowed: it
  moves the location onto the locked default. Station and the phone agent never
  write a registry setting (they write pause and busy mode, Station register
  settings and the phone agent's own settings).
- **Status** checks run on page load from data the App has. Not covered: whether
  a kitchen screen or printer is online (per Station terminal, in the regional
  database).

## One active location (#226)

The whole App follows one location choice. The sidebar switcher (under the
organization name; a plain list for five or fewer locations, a searchable
dialog beyond that) sets it; nothing renders for a member who can see one
location.

- **Where it lives:** the `?location=` link parameter, remembered per member and
  organization in the `selected-location` cookie (`user:orgSlug` key, written by
  the root loader when a link changes the choice). `ActiveLocationUrlSync` puts
  the parameter back in the address bar so a copied link opens on the same
  location. Old `?locationId=` links still read.
- **One decision per request:** `resolveActiveLocationState`
  (`utils/location/active-location.server.ts`) runs in the root loader and
  exposes `locations` (the locations the member may see, never the whole
  organization), `activeLocationId` (`all` or one id) and `activeLocationIds`.
  A loader that needs it calls `loadActiveLocation`. The pure rules are
  `@repo/common/active-location`: a link or remembered id is adopted only when
  it is `all` or a visible location; anything else is dropped silently. A
  scoped member's "All locations" is only their own set; a member who sees one
  location always has it active.
- **Modules read it, never their own picker:** `useActiveLocation()`
  (`utils/location/locations.ts`) gives `activeLocationId`, `activeLocationIds`,
  `hasChoice` and `select`. Reservations, inventory, Orders (live board,
  history, the per-location panels) and new reports use it; Terminals and
  printers start on it. Pages that work on one place (every reservations and
  inventory page except reports, guests, settings, suppliers and prices) show
  "Choose a location" (`ChooseLocation`) while "All locations" is chosen
  (`pageNeedsOneLocation`). Switching keeps the current page, or goes to the
  module's first page when the page belongs to one place (`locationSwitchTarget`).
  Module pickers stay where two locations are compared on one screen
  (transfers, the compare panel). The job posting's location scope is a form
  field, not a view filter.
- **Decision (open question):** Station pairing and cloud printers default to
  the active location when it is one of the choices; the Print shop's designs
  are organization-wide and have no location default.

## Adding a setting

Add one entry to `LOCATION_SETTINGS_REGISTRY` (columns, `read`, `write`,
`summarize`, `parse`, and `readForForm` if the edit form fills in a default) and
its Lingui labels in `components/locations/location-setting-labels.ts`. Copy,
compare and edit, chain defaults and locks then cover it.

## Deploy order

App only (one control-plane migration,
`0060_location_tags_and_setting_policies`, adds tables). Nothing changes for the
regions, Station, Sites or POS contract 11.
