import { AuditAction, auditService } from '@repo/audit'
import { usageSettingsInputSchema } from '@repo/common/phone-usage'
import {
	data,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
} from 'react-router'
import { z } from 'zod'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'
import { requirePhoneAgentAccess } from '#app/utils/phone-agent/access.server.ts'
import {
	checkPhoneUsage,
	loadUsageView,
	saveUsageSettings,
} from '#app/utils/phone-agent/usage.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * The phone agent's usage and what it will cost this month (#308): minutes and
 * calls per location against the plan, a daily chart, a projected month end and
 * the owner's spending alert and cap. Counts and durations only: no caller
 * number, no transcript. It needs the billing permission (`update:settings:any`,
 * the one the Billing page asks for), which is also what changing the alert or
 * the cap takes. The estimate is labelled as one until the month has closed.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const organization = await requirePhoneAgentAccess(
		request,
		params.orgSlug,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	// Reads the region's totals (at most once a minute) and tells the owner if a
	// line was crossed, then shows what the rollup holds.
	await checkPhoneUsage({
		id: organization.orgId,
		dataRegion: organization.dataRegion,
	})
	const view = await loadUsageView(organization.orgId)
	return data(
		{
			...view,
			// Infinity is not JSON: a plan with nothing included shows no percent.
			summary: {
				...view.summary,
				percentUsed: Number.isFinite(view.summary.percentUsed)
					? view.summary.percentUsed
					: null,
			},
			regionSupported: organization.dataRegion === 'us',
		},
		{ headers: NO_STORE },
	)
}

const actionSchema = z.object({
	intent: z.literal('save-usage-settings'),
	settings: usageSettingsInputSchema,
})

export type UsageActionResult =
	{ ok: true } | { ok: false; error: 'invalid_request' }

export async function action({
	request,
	params,
}: ActionFunctionArgs): Promise<UsageActionResult> {
	const { orgId, userId } = await requirePhoneAgentAccess(
		request,
		params.orgSlug,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	const parsed = actionSchema.safeParse(await request.json().catch(() => null))
	if (!parsed.success) return { ok: false, error: 'invalid_request' }
	await saveUsageSettings(orgId, parsed.data.settings)
	await auditService.log({
		action: AuditAction.PHONE_AGENT_USAGE_UPDATED,
		userId,
		organizationId: orgId,
		details: 'Phone agent spending alert and cap changed',
		// Only what was chosen: numbers, no names.
		metadata: {
			alertPercent: parsed.data.settings.alertPercent,
			capEnabled: parsed.data.settings.capEnabled,
			capMinutes: parsed.data.settings.capMinutes,
		},
		request,
		resourceType: 'phone_agent',
		resourceId: orgId,
	})
	return { ok: true }
}
