import {
	and,
	db,
	eq,
	ReportSchedule,
	ReportScheduleRecipient,
	SavedReport,
	UserOrganization,
} from '@repo/database'
import { createReportDefinition, REPORT_SCHEDULE_LIMITS } from '@repo/reports'
import { describe, expect, it } from 'vitest'
import {
	addOrganizationMember,
	createAuthenticatedRequest,
	createTestSession,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import {
	createReportSchedule,
	deleteReportSchedule,
	listMemberReportEmails,
	listReportSchedules,
	setMemberReportEmail,
	setReportSchedulePaused,
	updateReportSchedule,
	type ScheduleInput,
} from './schedules.server.ts'

function definition(subject: 'notes' | 'customers', columns: string[]) {
	return createReportDefinition({
		subject,
		timeframe: { field: 'createdAt', preset: 'all_time' },
		groupBy: [],
		columns,
		visualization: {
			chartStyle: 'table',
			measure: 'count',
			sortBy: 'none',
			hideCounts: false,
		},
		settings: { title: 'Saved', notes: '', timezone: 'UTC' },
	})
}

async function setup() {
	const { user, organization, cookie } = await setupTestOrgWithUser('admin')
	const request = createAuthenticatedRequest(
		'http://localhost:3000/x',
		{ method: 'POST' },
		cookie,
	)
	return { user, organization, request }
}

async function savedReport(
	organizationId: string,
	createdById: string,
	body = definition('notes', ['title']),
) {
	const [report] = await db
		.insert(SavedReport)
		.values({
			scope: 'organization',
			organizationId,
			createdById,
			title: 'Report',
			notes: '',
			definition: JSON.stringify(body),
		})
		.returning()
	return report!
}

function input(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
	return {
		cadence: 'daily',
		weekday: null,
		hour: 8,
		timeZone: 'UTC',
		savedReportId: null,
		recipientUserIds: [],
		locale: 'en',
		...overrides,
	}
}

describe('createReportSchedule', () => {
	it('creates the built-in daily summary with its recipients', async () => {
		const { user, organization, request } = await setup()
		const result = await createReportSchedule({
			organizationId: organization.id,
			userId: user.id,
			request,
			schedule: input({ recipientUserIds: [user.id, user.id] }),
		})
		expect(result.ok).toBe(true)
		const list = await listReportSchedules(organization.id)
		expect(list).toHaveLength(1)
		expect(list[0]).toMatchObject({
			builtIn: 'daily_summary',
			createdById: user.id,
		})
		expect(list[0]!.recipients).toHaveLength(1)
	})

	it('creates a weekly schedule for a saved report and drops a stray weekday on daily', async () => {
		const { user, organization, request } = await setup()
		const report = await savedReport(organization.id, user.id)
		const weekly = await createReportSchedule({
			organizationId: organization.id,
			userId: user.id,
			request,
			schedule: input({
				cadence: 'weekly',
				weekday: 2,
				savedReportId: report.id,
				recipientUserIds: [user.id],
			}),
		})
		expect(weekly.ok).toBe(true)
		const daily = await createReportSchedule({
			organizationId: organization.id,
			userId: user.id,
			request,
			schedule: input({
				weekday: 4,
				savedReportId: report.id,
				recipientUserIds: [user.id],
			}),
		})
		expect(daily.ok).toBe(true)
		const list = await listReportSchedules(organization.id)
		expect(list.map((s) => s.weekday)).toEqual([2, null])
	})

	it('validates the schedule', async () => {
		const { user, organization, request } = await setup()
		const run = (schedule: ScheduleInput) =>
			createReportSchedule({
				organizationId: organization.id,
				userId: user.id,
				request,
				schedule,
			})
		const rec = [user.id]
		expect(await run(input({ hour: 24, recipientUserIds: rec }))).toMatchObject(
			{ error: 'invalid_schedule' },
		)
		expect(
			await run(input({ timeZone: 'Mars/Base', recipientUserIds: rec })),
		).toMatchObject({ error: 'invalid_schedule' })
		expect(
			await run(
				input({ cadence: 'weekly', weekday: null, recipientUserIds: rec }),
			),
		).toMatchObject({ error: 'invalid_schedule' })
		expect(
			await run(input({ cadence: 'monthly', recipientUserIds: rec })),
		).toMatchObject({ error: 'daily_summary_is_daily' })
		expect(await run(input())).toMatchObject({ error: 'no_recipients' })
		expect(await listReportSchedules(organization.id)).toHaveLength(0)
	})

	it('refuses recipients who are not active members of the organization', async () => {
		const { user, organization, request } = await setup()
		const outsider = await createTestUser()
		const gone = await createTestUser()
		await addOrganizationMember(gone.id, organization.id)
		await db
			.update(UserOrganization)
			.set({ active: false })
			.where(
				and(
					eq(UserOrganization.userId, gone.id),
					eq(UserOrganization.organizationId, organization.id),
				),
			)
		for (const bad of [outsider.id, gone.id]) {
			const result = await createReportSchedule({
				organizationId: organization.id,
				userId: user.id,
				request,
				schedule: input({ recipientUserIds: [user.id, bad] }),
			})
			expect(result).toMatchObject({ ok: false, error: 'invalid_recipient' })
		}
	})

	it('caps recipients per schedule', async () => {
		const { user, organization, request } = await setup()
		const ids = Array.from(
			{ length: REPORT_SCHEDULE_LIMITS.recipientsPerSchedule + 1 },
			(_, i) => `user-${i}`,
		)
		const result = await createReportSchedule({
			organizationId: organization.id,
			userId: user.id,
			request,
			schedule: input({ recipientUserIds: ids }),
		})
		expect(result).toMatchObject({ error: 'too_many_recipients' })
	})

	it('caps schedules per organization but not across organizations', async () => {
		const { user, organization, request } = await setup()
		const other = await setup()
		const make = (orgId: string, userId: string, req: Request) =>
			createReportSchedule({
				organizationId: orgId,
				userId,
				request: req,
				schedule: input({ recipientUserIds: [userId] }),
			})
		for (let i = 0; i < REPORT_SCHEDULE_LIMITS.schedulesPerOrganization; i++) {
			expect((await make(organization.id, user.id, request)).ok).toBe(true)
		}
		expect(await make(organization.id, user.id, request)).toMatchObject({
			error: 'too_many_schedules',
		})
		expect(
			(await make(other.organization.id, other.user.id, other.request)).ok,
		).toBe(true)
	})

	it('refuses a saved report from another organization or one with personal fields', async () => {
		const { user, organization, request } = await setup()
		const other = await setup()
		const foreign = await savedReport(other.organization.id, other.user.id)
		const personal = await savedReport(
			organization.id,
			user.id,
			definition('customers', ['name']),
		)
		const run = (savedReportId: string) =>
			createReportSchedule({
				organizationId: organization.id,
				userId: user.id,
				request,
				schedule: input({ savedReportId, recipientUserIds: [user.id] }),
			})
		expect(await run(foreign.id)).toMatchObject({ error: 'report_not_found' })
		expect(await run('missing')).toMatchObject({ error: 'report_not_found' })
		expect(await run(personal.id)).toMatchObject({
			error: 'report_has_personal_fields',
			detail: ['customers.name'],
		})
	})
})

describe('managing a schedule', () => {
	async function withSchedule() {
		const ctx = await setup()
		const created = await createReportSchedule({
			organizationId: ctx.organization.id,
			userId: ctx.user.id,
			request: ctx.request,
			schedule: input({ recipientUserIds: [ctx.user.id] }),
		})
		if (!created.ok) throw new Error('setup failed')
		return { ...ctx, scheduleId: created.data.id }
	}

	it('updates timing, swaps recipients and wakes a schedule paused by failures', async () => {
		const { user, organization, request, scheduleId } = await withSchedule()
		const second = await createTestUser()
		await addOrganizationMember(second.id, organization.id)
		await db
			.update(ReportSchedule)
			.set({
				pausedAt: new Date(),
				pausedReason: 'failures',
				failureDays: 3,
				lastError: 'x',
			})
			.where(eq(ReportSchedule.id, scheduleId))
		const result = await updateReportSchedule({
			organizationId: organization.id,
			userId: user.id,
			request,
			scheduleId,
			schedule: input({
				hour: 17,
				locale: 'ar',
				recipientUserIds: [second.id],
			}),
		})
		expect(result.ok).toBe(true)
		const [row] = await listReportSchedules(organization.id)
		expect(row).toMatchObject({
			hour: 17,
			locale: 'ar',
			pausedAt: null,
			failureDays: 0,
			lastError: null,
		})
		expect(row!.recipients.map((r) => r.userId)).toEqual([second.id])
	})

	it('keeps a manual pause on edit and resumes it explicitly', async () => {
		const { user, organization, request, scheduleId } = await withSchedule()
		await setReportSchedulePaused({
			organizationId: organization.id,
			userId: user.id,
			scheduleId,
			paused: true,
		})
		const [before] = await listReportSchedules(organization.id)
		const edited = await updateReportSchedule({
			organizationId: organization.id,
			userId: user.id,
			request,
			scheduleId,
			schedule: input({ hour: 19, recipientUserIds: [user.id] }),
		})
		expect(edited.ok).toBe(true)
		let [row] = await listReportSchedules(organization.id)
		expect(row).toMatchObject({ hour: 19, pausedReason: 'manual' })
		expect(row!.pausedAt).toEqual(before!.pausedAt)
		await setReportSchedulePaused({
			organizationId: organization.id,
			userId: user.id,
			scheduleId,
			paused: false,
		})
		;[row] = await listReportSchedules(organization.id)
		expect(row).toMatchObject({ pausedAt: null, pausedReason: null })
	})

	it('hides a schedule from another organization on every operation', async () => {
		const { scheduleId, organization } = await withSchedule()
		const other = await setup()
		const common = {
			organizationId: other.organization.id,
			userId: other.user.id,
			canManageAll: true,
			scheduleId,
		}
		expect(
			await updateReportSchedule({
				...common,
				request: other.request,
				schedule: input({ recipientUserIds: [other.user.id] }),
			}),
		).toMatchObject({ error: 'not_found' })
		expect(
			await setReportSchedulePaused({ ...common, paused: true }),
		).toMatchObject({ error: 'not_found' })
		expect(await deleteReportSchedule(common)).toMatchObject({
			error: 'not_found',
		})
		expect(await listReportSchedules(other.organization.id)).toEqual([])
		expect(await listReportSchedules(organization.id)).toHaveLength(1)
	})

	it('lets only the creator or a manager change a schedule', async () => {
		const { scheduleId, organization } = await withSchedule()
		const member = await createTestUser()
		await addOrganizationMember(member.id, organization.id)
		const { cookie } = await createTestSession(member.id)
		const request = createAuthenticatedRequest(
			'http://localhost:3000/x',
			{ method: 'POST' },
			cookie,
		)
		const base = {
			organizationId: organization.id,
			userId: member.id,
			scheduleId,
		}
		expect(
			await updateReportSchedule({
				...base,
				request,
				schedule: input({ recipientUserIds: [member.id] }),
			}),
		).toMatchObject({ error: 'not_allowed' })
		expect(
			await setReportSchedulePaused({ ...base, paused: true }),
		).toMatchObject({ error: 'not_allowed' })
		expect(await deleteReportSchedule(base)).toMatchObject({
			error: 'not_allowed',
		})
		expect(await listReportSchedules(organization.id)).toHaveLength(1)
		expect(
			(await deleteReportSchedule({ ...base, canManageAll: true })).ok,
		).toBe(true)
		expect(await listReportSchedules(organization.id)).toHaveLength(0)
	})

	it('deletes recipients with the schedule', async () => {
		const { user, organization, scheduleId } = await withSchedule()
		await deleteReportSchedule({
			organizationId: organization.id,
			userId: user.id,
			scheduleId,
		})
		const rows = await db
			.select()
			.from(ReportScheduleRecipient)
			.where(eq(ReportScheduleRecipient.scheduleId, scheduleId))
		expect(rows).toEqual([])
	})

	it('lets a recipient opt out and back in for their own row only', async () => {
		const { user, organization, scheduleId } = await withSchedule()
		const other = await setup()
		expect(
			await setMemberReportEmail({
				userId: user.id,
				organizationId: other.organization.id,
				scheduleId,
				subscribed: false,
			}),
		).toBe(false)
		expect(
			await setMemberReportEmail({
				userId: other.user.id,
				organizationId: organization.id,
				scheduleId,
				subscribed: false,
			}),
		).toBe(false)
		await setMemberReportEmail({
			userId: user.id,
			organizationId: organization.id,
			scheduleId,
			subscribed: false,
		})
		let emails = await listMemberReportEmails({
			userId: user.id,
			organizationId: organization.id,
		})
		expect(emails.map((e) => e.subscribed)).toEqual([false])
		// The row carries the delivery time, so rows for one report can be told apart.
		expect(emails[0]).toMatchObject({
			hour: expect.any(Number),
			timeZone: expect.any(String),
		})
		await setMemberReportEmail({
			userId: user.id,
			organizationId: organization.id,
			scheduleId,
			subscribed: true,
		})
		emails = await listMemberReportEmails({
			userId: user.id,
			organizationId: organization.id,
		})
		expect(emails.map((e) => e.subscribed)).toEqual([true])
	})
})
