import { getUserId, userHasOrganizationPermission } from '@repo/auth'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'

/** The billing permission: the one the Billing page asks for (`update:settings:any`). */
export async function canManageBilling(request: Request, orgId: string) {
	const userId = await getUserId(request)
	if (!userId) return false
	return userHasOrganizationPermission(
		userId,
		orgId,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
}
