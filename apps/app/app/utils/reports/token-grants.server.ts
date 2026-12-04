import { isImpersonating, userHasOrganizationPermission } from '@repo/auth'
import {
	ORG_WIDE_REPORT_SUBJECTS,
	type RestrictedReportSubject,
} from '@repo/reports/token'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'
import { resolveStaffReportAccess } from '#app/utils/staffing/report-access.server.ts'
import { hasAdminReportAccess } from '#app/utils/staffing/report-grants.server.ts'

/**
 * What a member's reports token would carry: the restricted subjects and the
 * scopes they are limited to. The same rules as the browser's token route
 * (`reports+/token.ts`), for jobs that run a report for a member who is not at
 * a keyboard (scheduled report emails, #121), so an email never reaches
 * further than the member's own token would.
 */
export type ReportTokenGrants = {
	subjects: RestrictedReportSubject[]
	/** `null` is every scope. Never widened by omission. */
	scopeIds: string[] | null
}

export async function resolveReportTokenGrants(input: {
	request: Request
	userId: string
	organizationId: string
}): Promise<ReportTokenGrants> {
	const { request, userId, organizationId } = input
	const hasAdminAccess = await hasAdminReportAccess(userId, organizationId)
	const canReadPhoneCalls =
		hasAdminAccess &&
		(await userHasOrganizationPermission(
			userId,
			organizationId,
			ORG_PERMISSIONS.READ_PHONE_CALL_ANY,
		))
	const staff = await resolveStaffReportAccess({
		userId,
		organizationId,
		impersonated: await isImpersonating(request),
	})
	return {
		subjects: [
			...(hasAdminAccess ? ORG_WIDE_REPORT_SUBJECTS : []),
			...(canReadPhoneCalls ? (['phone_calls'] as const) : []),
			...staff.subjects,
		],
		scopeIds: staff.scopeIds,
	}
}

/**
 * The same resolution for a member with no session (a job): never
 * impersonated, so the request is a placeholder with no cookies.
 */
export function resolveReportTokenGrantsForMember(input: {
	userId: string
	organizationId: string
}): Promise<ReportTokenGrants> {
	return resolveReportTokenGrants({
		request: new Request('https://job.invalid/'),
		...input,
	})
}
