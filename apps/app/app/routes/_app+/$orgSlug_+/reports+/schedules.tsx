import { userHasOrganizationPermission } from '@repo/auth'
import {
	and,
	asc,
	db,
	eq,
	SavedReport,
	User,
	UserOrganization,
} from '@repo/database'
import {
	definitionAllowed,
	getCatalog,
	personalFieldsUsed,
	REPORT_SCHEDULE_LIMITS,
} from '@repo/reports'
import { parseDefinition } from '@repo/reports/server'
import { data, useLoaderData } from 'react-router'
import { z } from 'zod'
import { ReportSchedulesScreen } from '#app/components/reports/report-schedules-screen.tsx'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'
import {
	createReportSchedule,
	deleteReportSchedule,
	listReportSchedules,
	setReportSchedulePaused,
	updateReportSchedule,
} from '#app/utils/reports/schedules.server.ts'
import { resolveReportGrantsForRequest } from '#app/utils/staffing/report-grants.server.ts'
import { type Route } from './+types/schedules.ts'

/**
 * Scheduling needs the analytics grant. Anyone with it sees every schedule of
 * the organization; changing one needs to be its creator or to hold the
 * organization-wide settings permission (`canManageAll`).
 */
async function requireSchedulesAccess(request: Request, orgSlug?: string) {
	const organization = await requireUserOrganization(request, orgSlug, {
		id: true,
		slug: true,
		staffingTimeZone: true,
	})
	const userId = await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.READ_ANALYTICS_ANY,
	)
	const canManageAll = await userHasOrganizationPermission(
		userId,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	return { organization, userId, canManageAll }
}

export async function loader({ request, params }: Route.LoaderArgs) {
	const { organization, userId, canManageAll } = await requireSchedulesAccess(
		request,
		params.orgSlug,
	)
	const schedules = await listReportSchedules(organization.id)
	const grants = await resolveReportGrantsForRequest(
		request,
		userId,
		organization.id,
	)
	const catalog = getCatalog('organization')
	const saved = await db
		.select()
		.from(SavedReport)
		.where(
			and(
				eq(SavedReport.organizationId, organization.id),
				eq(SavedReport.scope, 'organization'),
			),
		)
		.orderBy(asc(SavedReport.title))
	const reports = saved
		.map((report) => ({
			report,
			definition: parseDefinition(report.definition),
		}))
		.filter(({ definition }) => definitionAllowed(catalog, definition, grants))
		.map(({ report, definition }) => ({
			id: report.id,
			title: report.title,
			personal: personalFieldsUsed(catalog, definition).length > 0,
		}))
	const members = await db
		.select({ id: User.id, name: User.name, email: User.email })
		.from(UserOrganization)
		.innerJoin(User, eq(User.id, UserOrganization.userId))
		.where(
			and(
				eq(UserOrganization.organizationId, organization.id),
				eq(UserOrganization.active, true),
			),
		)
		.orderBy(asc(User.email))
	const asked = new URL(request.url).searchParams.get('report')
	return data({
		orgSlug: organization.slug,
		schedules: schedules.map((s) => ({
			id: s.id,
			title: s.title,
			builtIn: s.builtIn,
			savedReportId: s.savedReportId,
			cadence: s.cadence,
			weekday: s.weekday,
			hour: s.hour,
			timeZone: s.timeZone,
			locale: s.locale,
			pausedAt: s.pausedAt?.toISOString() ?? null,
			pausedReason: s.pausedReason,
			lastSentAt: s.lastSentAt?.toISOString() ?? null,
			lastError: s.lastError,
			canManage: canManageAll || s.createdById === userId,
			recipients: s.recipients,
		})),
		reports,
		members,
		defaultTimeZone: organization.staffingTimeZone || 'UTC',
		initialReport:
			asked === 'daily_summary' || reports.some((r) => r.id === asked)
				? asked
				: null,
	})
}

const timingShape = {
	cadence: z.enum(['daily', 'weekly', 'monthly']),
	weekday: z.number().int().nullable().default(null),
	hour: z.number().int(),
	timeZone: z.string().max(64),
	locale: z.enum(['en', 'ar']).default('en'),
	recipientUserIds: z.array(z.string()).max(100).default([]),
}

const actionSchema = z.discriminatedUnion('intent', [
	z.object({
		intent: z.literal('create'),
		savedReportId: z.string().nullable().default(null),
		...timingShape,
	}),
	z.object({ intent: z.literal('update'), id: z.string(), ...timingShape }),
	z.object({ intent: z.literal('pause'), id: z.string() }),
	z.object({ intent: z.literal('resume'), id: z.string() }),
	z.object({ intent: z.literal('delete'), id: z.string() }),
])

export async function action({ request, params }: Route.ActionArgs) {
	const { organization, userId, canManageAll } = await requireSchedulesAccess(
		request,
		params.orgSlug,
	)
	const parsed = actionSchema.safeParse(await request.json().catch(() => null))
	if (!parsed.success) {
		return data({ ok: false, error: 'invalid_request' }, { status: 400 })
	}
	const input = parsed.data
	const scope = { organizationId: organization.id, userId, canManageAll }
	let result
	switch (input.intent) {
		case 'create':
			result = await createReportSchedule({
				organizationId: organization.id,
				userId,
				request,
				schedule: input,
			})
			break
		case 'update':
			result = await updateReportSchedule({
				...scope,
				request,
				scheduleId: input.id,
				schedule: input,
			})
			break
		case 'pause':
		case 'resume':
			result = await setReportSchedulePaused({
				...scope,
				scheduleId: input.id,
				paused: input.intent === 'pause',
			})
			break
		case 'delete':
			result = await deleteReportSchedule({ ...scope, scheduleId: input.id })
			break
	}
	if (result.ok) return data({ ok: true })
	const status =
		result.error === 'not_found'
			? 404
			: result.error === 'not_allowed'
				? 403
				: 422
	return data(
		{ ok: false, error: result.error, detail: result.detail },
		{ status },
	)
}

export default function ReportSchedulesRoute() {
	const loaded = useLoaderData<typeof loader>()
	return (
		<ReportSchedulesScreen
			{...loaded}
			limits={{
				schedules: REPORT_SCHEDULE_LIMITS.schedulesPerOrganization,
				recipients: REPORT_SCHEDULE_LIMITS.recipientsPerSchedule,
			}}
		/>
	)
}
