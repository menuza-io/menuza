import { userHasOrganizationPermission } from '@repo/auth'
import { data, useLoaderData, type LoaderFunctionArgs } from 'react-router'
import { LoyaltyPage } from '#app/components/loyalty/loyalty-page.tsx'
import { loyaltyEnabled } from '#app/utils/loyalty/access.server.ts'
import { isModuleReadOnly } from '#app/utils/modules/guard.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'

/**
 * Loyalty (points): `/:orgSlug/loyalty`. 404 while `loyalty.enabled` is off.
 * Balances are customer data, so the page needs the same permission as the
 * Customers page (`read:settings:any`) and changes need
 * `update:settings:any`. The browser token is the `customers`-area one:
 * tenant-api accepts it on the customer routes, and on the loyalty routes
 * only with the `loyalty` claim signed here (the Customers page mints the same
 * area token without it, so the flag cannot be bypassed from there).
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const organization = await requireUserOrganization(request, orgSlug, {
		id: true,
	})
	if (!(await loyaltyEnabled(organization.id))) {
		throw new Response('Not found', { status: 404 })
	}
	const userId = await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.READ_SETTINGS_ANY,
	)
	// A plan that dropped Loyalty leaves it readable for 30 days (#127): the
	// token then carries no write rights, so the region refuses changes too.
	const canUpdate =
		(await userHasOrganizationPermission(
			userId,
			organization.id,
			ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
		)) && !(await isModuleReadOnly(organization.id, 'loyalty'))
	const { jwt, tenantApiUrl } = await getOperatorTenantClient(
		request,
		orgSlug,
		{ area: 'customers', canUpdate, claims: { loyalty: true } },
	)
	// An area-bound token always carries a jwt; refuse rather than hand the
	// browser a page that cannot authenticate.
	if (!jwt) throw new Response('Service unavailable', { status: 503 })
	return data(
		{ jwt, tenantApiUrl, canUpdate },
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}

export default function LoyaltyRoute() {
	const { jwt, tenantApiUrl, canUpdate } = useLoaderData<typeof loader>()
	return (
		<LoyaltyPage jwt={jwt} tenantApiUrl={tenantApiUrl} canUpdate={canUpdate} />
	)
}
