import { isImpersonating, requireUserId } from '@repo/auth'
import { data, type LoaderFunctionArgs } from 'react-router'
import { resolveMemberLocationIds } from '#app/utils/location/member-scope.server.ts'
import { requireMenuRead } from '#app/utils/menu/access.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { requirePeopleAccess } from '#app/utils/people/people-access.server.ts'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'

/**
 * Credentials for the command menu's browser-direct record search (#225):
 * tenant-api `GET /operator/search`. The App signs which groups the member may
 * read, from the grants the matching pages already check, and never sees the
 * query or the results (the browser calls the region itself):
 *  - `searchOrders`: the Orders grant (menu read, as `orders-token`);
 *  - `searchGuests`: the customer read grant (the Customers facet).
 * A member with neither gets 403, so the menu shows no regional group at all.
 * `locationIds` is the member's location scope (null: every location); the
 * region applies it, and the active location can only narrow within it.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const organization = await requireUserOrganization(request, orgSlug, {
		id: true,
	})
	const [searchOrders, searchGuests] = await Promise.all([
		requireMenuRead(request, organization.id).then(
			() => true,
			(error) => {
				if (error instanceof Response && error.status === 403) return false
				throw error
			},
		),
		requirePeopleAccess(request, orgSlug).then(
			(context) => context.access.customers,
			(error) => {
				if (error instanceof Response && error.status === 403) return false
				throw error
			},
		),
	])
	if (!searchOrders && !searchGuests) {
		throw new Response('Forbidden: no searchable records', { status: 403 })
	}
	const userId = await requireUserId(request)
	const [locationIds, impersonated] = await Promise.all([
		resolveMemberLocationIds(userId, organization.id),
		isImpersonating(request),
	])
	const { jwt, tenantApiUrl } = await getOperatorTenantClient(
		request,
		orgSlug,
		{
			scope: 'search',
			expiresIn: '5m',
			claims: {
				searchOrders,
				searchGuests,
				locationIds,
				...(impersonated ? { impersonated: true } : {}),
			},
		},
	)
	return data(
		{
			jwt,
			tenantApiUrl,
			expiresAt: Date.now() + 5 * 60_000,
			searchOrders,
			searchGuests,
		},
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}
