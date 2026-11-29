/**
 * The one location the whole operator app follows (#226).
 *
 * The sidebar switcher, the `?location=` link parameter and the remembered
 * choice all go through `resolveActiveLocation`, so a link, a cookie or a
 * hand-edited URL can never select a location the member may not see. The
 * visible set is the member's resolved scope (`resolveMemberLocationIds` in the
 * App): "All locations" for a scoped member means only their own set
 * (`activeLocationIds`), never the whole organization.
 *
 * Pure: no I/O, no framework. The App's root loader resolves the choice once
 * per request and exposes it to every module through `useActiveLocation()`.
 */

/** The `?location=` link parameter. Old per-module `?locationId=` links still read. */
export const ACTIVE_LOCATION_PARAM = 'location'
export const LEGACY_LOCATION_PARAM = 'locationId'

/** The value for "every location the member can see". */
export const ALL_LOCATIONS = 'all'

/** A switcher with more locations than this opens a searchable dialog. */
export const LOCATION_LIST_LIMIT = 5

/** The longest location id a link may carry (longer values are dropped unread). */
const MAX_LOCATION_ID_LENGTH = 100

/** Reads the requested location from a link: `?location=`, then the legacy `?locationId=`. */
export function readRequestedLocation(
	params: Pick<URLSearchParams, 'get'>,
): string | null {
	const raw =
		params.get(ACTIVE_LOCATION_PARAM) ?? params.get(LEGACY_LOCATION_PARAM)
	if (!raw) return null
	const value = raw.trim()
	return value && value.length <= MAX_LOCATION_ID_LENGTH ? value : null
}

/** Whether the member sees more than one location, so the switcher is worth showing. */
export function showLocationSwitcher(visibleCount: number): boolean {
	return visibleCount > 1
}

/** A plain list up to five locations, a searchable dialog beyond. */
export function locationSwitcherMode(visibleCount: number): 'list' | 'dialog' {
	return visibleCount > LOCATION_LIST_LIMIT ? 'dialog' : 'list'
}

export type ActiveLocationSource = 'link' | 'remembered' | 'default'

export type ResolvedActiveLocation = {
	/** `all` or one visible location id. */
	activeLocationId: string
	/** The location ids every module reads: the one location, or the visible set for `all`. */
	activeLocationIds: string[]
	source: ActiveLocationSource
}

/**
 * Picks the active location. A requested id (from the link) wins over the
 * remembered one, and either is adopted only when it is `all` or a location
 * the member may see; anything else is dropped silently. One visible location
 * is always the active one (there is nothing to choose); none means `all`.
 */
export function resolveActiveLocation(input: {
	/** Ids of the locations the member may see, in display order. */
	visibleIds: readonly string[]
	requested?: string | null
	remembered?: string | null
}): ResolvedActiveLocation {
	const { visibleIds } = input
	if (visibleIds.length === 0) {
		return {
			activeLocationId: ALL_LOCATIONS,
			activeLocationIds: [],
			source: 'default',
		}
	}
	if (visibleIds.length === 1) {
		return {
			activeLocationId: visibleIds[0]!,
			activeLocationIds: [visibleIds[0]!],
			source: 'default',
		}
	}
	const allowed = (value: string | null | undefined) =>
		value === ALL_LOCATIONS || (!!value && visibleIds.includes(value))
	let activeLocationId: string = ALL_LOCATIONS
	let source: ActiveLocationSource = 'default'
	if (allowed(input.requested)) {
		activeLocationId = input.requested!
		source = 'link'
	} else if (allowed(input.remembered)) {
		activeLocationId = input.remembered!
		source = 'remembered'
	}
	return {
		activeLocationId,
		activeLocationIds:
			activeLocationId === ALL_LOCATIONS ? [...visibleIds] : [activeLocationId],
		source,
	}
}

/**
 * Whether the loader should write the remembered cookie: a link choice that
 * differs from what is stored. The remembered value is only ever a choice the
 * member made (a link or the switcher), never the single-location default.
 */
export function shouldRememberLocation(
	resolved: ResolvedActiveLocation,
	remembered: string | null | undefined,
	visibleCount: number,
): boolean {
	return (
		visibleCount > 1 &&
		resolved.source === 'link' &&
		resolved.activeLocationId !== (remembered ?? ALL_LOCATIONS)
	)
}

/**
 * Module pages that belong to one specific place (an order, a count, a
 * delivery): a different location has no such page, so switching goes to the
 * module's first page instead. Matched against the path after the org slug.
 * Static siblings of a detail route (`/orders/problems`) are listed so they
 * are kept.
 */
const DETAIL_PAGES: ReadonlyArray<{ pattern: RegExp; parent: string }> = [
	{
		pattern:
			/^orders\/(?!catering$|disputes|problems|history$|test-code$|ordering-controls$|daily-limits|slot-limits)[^/]+$/,
		parent: 'orders',
	},
	{
		pattern: /^inventory\/counts\/(?!variance$)[^/]+(?:\/review)?$/,
		parent: 'inventory/counts',
	},
	{
		pattern: /^inventory\/purchasing\/(?:deliveries|orders)\/[^/]+$/,
		parent: 'inventory/purchasing',
	},
	{
		pattern: /^reservations\/experiences\/[^/]+$/,
		parent: 'reservations/experiences',
	},
]

/**
 * Where switching to `locationId` lands: the current page (path and other
 * parameters kept) with `?location=` set, or the module's first page when the
 * current one belongs to a single place. Stale per-module location and paging
 * parameters are dropped. Returns a path plus query, never an absolute URL.
 */
export function locationSwitchTarget(input: {
	pathname: string
	search: string
	orgSlug: string
	locationId: string
}): string {
	const { orgSlug, locationId } = input
	const prefix = `/${orgSlug}/`
	let pathname = input.pathname.replace(/\/+$/, '') || '/'
	let keepQuery = true
	if (pathname.startsWith(prefix)) {
		const rest = pathname.slice(prefix.length)
		const detail = DETAIL_PAGES.find((entry) => entry.pattern.test(rest))
		if (detail) {
			pathname = `${prefix}${detail.parent}`
			keepQuery = false
		}
	}
	const params = new URLSearchParams(keepQuery ? input.search : '')
	params.delete(LEGACY_LOCATION_PARAM)
	params.delete('cursor')
	params.delete('page')
	params.set(ACTIVE_LOCATION_PARAM, locationId)
	return `${pathname}?${params.toString()}`
}

/** Keeps the active location on an in-app link (a path, with or without a query). */
export function withActiveLocation(
	href: string,
	activeLocationId: string,
): string {
	if (!href.startsWith('/') || activeLocationId === ALL_LOCATIONS) return href
	const hashAt = href.indexOf('#')
	const hash = hashAt === -1 ? '' : href.slice(hashAt)
	const withoutHash = hashAt === -1 ? href : href.slice(0, hashAt)
	const queryAt = withoutHash.indexOf('?')
	const path = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt)
	const params = new URLSearchParams(
		queryAt === -1 ? '' : withoutHash.slice(queryAt + 1),
	)
	if (!params.has(ACTIVE_LOCATION_PARAM)) {
		params.set(ACTIVE_LOCATION_PARAM, activeLocationId)
	}
	return `${path}?${params.toString()}${hash}`
}

/**
 * Module pages that work on one place at a time and show "Choose a location"
 * while the choice is "All locations". `exempt` lists the page paths (after
 * the module root) that are organization-wide or compare places themselves.
 */
export function pageNeedsOneLocation(input: {
	activeLocationId: string
	visibleCount: number
	pathname: string
	orgSlug: string
	module: 'reservations' | 'inventory'
}): boolean {
	if (input.activeLocationId !== ALL_LOCATIONS || input.visibleCount < 2) {
		return false
	}
	const root = `/${input.orgSlug}/${input.module}`
	const rest = input.pathname.slice(root.length).replace(/^\/+|\/+$/g, '')
	const exempt =
		input.module === 'reservations'
			? ['reports', 'guests']
			: ['settings', 'purchasing/suppliers', 'purchasing/prices']
	return !exempt.some((path) => rest === path || rest.startsWith(`${path}/`))
}
