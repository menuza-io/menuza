import { data } from 'react-router'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'
import {
	canUpdatePhoneAgent,
	getPhoneCallPermissions,
	requirePhoneAgentAccess,
} from '#app/utils/phone-agent/access.server.ts'
import { isLearningEnabled } from '#app/utils/phone-agent/learning.server.ts'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'
import { type Route } from './+types/calls-token.ts'

/**
 * Call logs hold caller PII, so they live in the regional tenant-api. App only
 * mints the short-lived operator token; the browser fetches the data directly.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
	const { orgId } = await requirePhoneAgentAccess(
		request,
		params.orgSlug,
		ORG_PERMISSIONS.READ_PHONE_CALL_ANY,
	)
	const { canUpdate, canDelete } = await getPhoneCallPermissions(request, orgId)
	// Call search and training suggestions (#200) exist for the browser only
	// while the organization has them on; the region checks these claims.
	const [learning, canEditAgent] = await Promise.all([
		isLearningEnabled(orgId),
		canUpdatePhoneAgent(request, orgId),
	])
	const { jwt, tenantApiUrl } = await getOperatorTenantClient(
		request,
		params.orgSlug || '',
		{
			scope: 'phone_calls',
			canUpdate,
			canDelete,
			...(learning ? { claims: { learning: true, canEditAgent } } : {}),
		},
	)
	return data(
		{ jwt, tenantApiUrl },
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}
