import {
	ACTIVE_LOCATION_PARAM,
	ALL_LOCATIONS,
	locationSwitchTarget,
	showLocationSwitcher,
} from '@repo/common/active-location'
import { pickLocalized } from '@repo/common/site-locales'
import { useCallback } from 'react'
import { useLocation, useNavigate, useRouteLoaderData } from 'react-router'

export type LocationSummary = {
	id: string
	name: string
	slug: string
	isDefault: boolean
	isActive: boolean
}

type RootLocationData = {
	locations?: LocationSummary[]
	activeLocationId?: string
	activeLocationIds?: string[]
	userOrganizations?: {
		currentOrganization?: { organization: { slug: string } } | null
	} | null
}

/**
 * The root loader's active-location decision (#226): the locations the member
 * may see (their scope, not the whole organization) and the one choice every
 * module follows (`all` or one visible id).
 */
export function useLocationsData(): {
	locations: LocationSummary[]
	activeLocationId: string
	activeLocationIds: string[]
} {
	const data = useRouteLoaderData('root') as RootLocationData | undefined
	return {
		locations: data?.locations ?? [],
		activeLocationId: data?.activeLocationId ?? ALL_LOCATIONS,
		activeLocationIds: data?.activeLocationIds ?? [],
	}
}

/** The one active location, or null for "All locations". */
export function useSelectedLocation(): LocationSummary | null {
	const { locations, activeLocationId } = useLocationsData()
	if (activeLocationId === ALL_LOCATIONS) return null
	return locations.find((location) => location.id === activeLocationId) ?? null
}

/**
 * The hook every module reads instead of its own location state (#226).
 * `select` keeps the current page when it exists for that location and
 * otherwise goes to the module's first page; the choice lives in `?location=`
 * and is remembered by the root loader.
 */
export function useActiveLocation() {
	const { locations, activeLocationId, activeLocationIds } = useLocationsData()
	const root = useRouteLoaderData('root') as RootLocationData | undefined
	const orgSlug =
		root?.userOrganizations?.currentOrganization?.organization.slug ?? ''
	const navigate = useNavigate()
	const { pathname, search } = useLocation()
	const active =
		activeLocationId === ALL_LOCATIONS
			? null
			: (locations.find((location) => location.id === activeLocationId) ?? null)
	const select = useCallback(
		(locationId: string) => {
			if (!orgSlug) return
			void navigate(
				locationSwitchTarget({ pathname, search, orgSlug, locationId }),
			)
		},
		[navigate, orgSlug, pathname, search],
	)
	return {
		orgSlug,
		locations,
		activeLocationId,
		/** Every location the module should read: the one place, or the visible set for "All". */
		activeLocationIds,
		activeLocation: active,
		/** More than one visible location: otherwise there is no switcher and nothing to choose. */
		hasChoice: showLocationSwitcher(locations.length),
		select,
	}
}

export { ACTIVE_LOCATION_PARAM }

export function getLocationDisplayName(
	name: string,
	locale: string = 'en',
	defaultLocale: string = 'en',
): string {
	if (!name) return ''
	const localized = pickLocalized(name, locale, defaultLocale)
	return localized || name
}
