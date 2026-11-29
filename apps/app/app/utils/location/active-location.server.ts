import {
	type ResolvedActiveLocation,
	readRequestedLocation,
	resolveActiveLocation,
	shouldRememberLocation,
} from '@repo/common/active-location'
import { asc, db, desc, eq, OrganizationLocation } from '@repo/database'
import {
	getSelectedLocation,
	setSelectedLocation,
} from './location-cookie.server.ts'
import { type LocationSummary } from './locations.ts'
import { resolveMemberLocationIds } from './member-scope.server.ts'

/**
 * The one active-location decision per request (#226): which of the
 * organization's locations the member may see (their resolved scope, never the
 * whole organization), which of those the link or the remembered choice picks,
 * and the cookie to write when a link changed the choice. The root loader
 * exposes the result to every module; a loader that needs the location on the
 * server calls `loadActiveLocation`.
 */
export type ActiveLocationState = ResolvedActiveLocation & {
	/** The locations the member may see, in display order. */
	visibleLocations: LocationSummary[]
	/** A `Set-Cookie` value to send when a link changed the remembered choice. */
	rememberCookie: string | null
}

/** The remembered choice is per member and per organization. */
export function rememberedLocationKey(userId: string, orgSlug: string) {
	return `${userId}:${orgSlug}`
}

export async function resolveActiveLocationState(input: {
	request: Request
	userId: string
	organizationId: string
	orgSlug: string
	locations: LocationSummary[]
}): Promise<ActiveLocationState> {
	const scope = await resolveMemberLocationIds(
		input.userId,
		input.organizationId,
	)
	const visibleLocations =
		scope === null
			? input.locations
			: input.locations.filter((location) => scope.includes(location.id))
	const key = rememberedLocationKey(input.userId, input.orgSlug)
	const remembered = await getSelectedLocation(input.request, key)
	const resolved = resolveActiveLocation({
		visibleIds: visibleLocations.map((location) => location.id),
		requested: readRequestedLocation(new URL(input.request.url).searchParams),
		remembered,
	})
	const rememberCookie = shouldRememberLocation(
		resolved,
		remembered,
		visibleLocations.length,
	)
		? await setSelectedLocation(input.request, key, resolved.activeLocationId)
		: null
	return { ...resolved, visibleLocations, rememberCookie }
}

/** The member's active location for a loader that has no root data (queries the rows itself). */
export async function loadActiveLocation(input: {
	request: Request
	userId: string
	organizationId: string
	orgSlug: string
}): Promise<ActiveLocationState> {
	const locations = await db
		.select({
			id: OrganizationLocation.id,
			name: OrganizationLocation.name,
			slug: OrganizationLocation.slug,
			isDefault: OrganizationLocation.isDefault,
			isActive: OrganizationLocation.isActive,
		})
		.from(OrganizationLocation)
		.where(eq(OrganizationLocation.organizationId, input.organizationId))
		.orderBy(
			desc(OrganizationLocation.isDefault),
			asc(OrganizationLocation.createdAt),
		)
	return resolveActiveLocationState({ ...input, locations })
}
