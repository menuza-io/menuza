# Command menu search (#225)

Cmd/Ctrl+K searches as you type, from two characters, after a short pause, and
cancels the previous request when the text changes.

| Group | Where it runs | Grant |
| ----- | ------------- | ----- |
| Orders (number, guest name, phone, dish) | the regional node, browser-direct | the Orders grant (menu read) |
| Guests (name, phone, email) | the regional node, browser-direct | the customer read grant (Customers facet only) |
| Menu (dishes, categories, menus, option groups, options) | the App, `GET /resources/search-menu` | menu read |

## Data residency

The App only mints the short-lived (5 minute) `search` token
(`/:orgSlug/search-token`, signing `searchOrders` / `searchGuests` from the
grants the matching pages check, plus the member's `locationIds`). The browser
then calls tenant-api `GET /operator/search?q=&types=&locationId=` itself, so
what a person types about a guest and every result stay between the browser and
the region. The token route takes no text. Text that looks like a phone number
or an email is never sent to the App's menu search either
(`isContactLikeQuery`).

The region reuses the Orders history query (`queryOrderHistory`) and the
Customers list query (`listPeople`, with `inLocationScope` so a location-scoped
member only finds people with an order or visit at their locations). At most
five rows per group with the full count. `locationId` (the active location)
narrows within the token's scope and can never widen it. A group without its
claim is neither searched nor returned, and the menu shows nothing for it.

## Behaviour

Results are grouped by type with a count chip per type that filters the list,
bold matches and "Show all" per group (Orders and Guests hand the typed text to
the full page in the address fragment, which the browser never sends; Menu goes
to the list page). With an empty box the menu shows recent commands and records,
kept in this browser only. If the region is unreachable, menu results still show
and Orders and Guests say "Couldn't search right now". Notes search is gone from
the command menu.

## Deploy order

tenant-api first (the new `search` scope and route), then the App.
