import { createId } from '@paralleldrive/cuid2'
import {
	and,
	asc,
	count,
	db,
	eq,
	inArray,
	notInArray,
	ReportSchedule,
	ReportScheduleRecipient,
	SavedReport,
	User,
	UserOrganization,
} from '@repo/database'
import {
	DAILY_SUMMARY_BUILT_IN,
	definitionAllowed,
	getCatalog,
	personalFieldsUsed,
	REPORT_HAS_PERSONAL_FIELDS,
	REPORT_SCHEDULE_LIMITS,
	reportScheduleInputSchema,
	type ReportScheduleInput,
} from '@repo/reports'
import { parseDefinition } from '@repo/reports/server'
import { resolveReportGrantsForRequest } from '#app/utils/staffing/report-grants.server.ts'

/**
 * Scheduled report emails (#121), App side, data only: create, edit, pause,
 * resume and delete a schedule and manage who receives it. Sending is a
 * separate job. Rules:
 *  - at most 10 schedules per organization, 20 recipients per schedule;
 *  - recipients are active organization members only (no free-text address);
 *  - a report that reads a personal field cannot be scheduled;
 *  - the saved report must belong to the organization and the caller must be
 *    allowed to open it;
 *  - every query is scoped by organization; a schedule can be changed by its
 *    creator, or by anyone the caller marks with `canManageAll`.
 */

export type ScheduleInput = ReportScheduleInput & {
	/** A saved report id, or null for the built-in daily summary. */
	savedReportId: string | null
	recipientUserIds: string[]
	locale: 'en' | 'ar'
}

export type ScheduleError =
	| 'not_found'
	| 'report_not_found'
	| 'not_allowed'
	| 'too_many_schedules'
	| 'too_many_recipients'
	| 'no_recipients'
	| 'invalid_recipient'
	| 'invalid_schedule'
	| 'daily_summary_is_daily'
	| typeof REPORT_HAS_PERSONAL_FIELDS

export type ScheduleResult<T = { id: string }> =
	{ ok: true; data: T } | { ok: false; error: ScheduleError; detail?: string[] }

async function activeMemberIds(organizationId: string, userIds: string[]) {
	if (userIds.length === 0) return new Set<string>()
	const rows = await db
		.select({ userId: UserOrganization.userId })
		.from(UserOrganization)
		.where(
			and(
				eq(UserOrganization.organizationId, organizationId),
				eq(UserOrganization.active, true),
				inArray(UserOrganization.userId, userIds),
			),
		)
	return new Set(rows.map((r) => r.userId))
}

/**
 * Checks what a schedule would send: the saved report exists in this
 * organization, the caller may open it, and it holds no personal field.
 */
async function validateReport(input: {
	organizationId: string
	userId: string
	request: Request
	savedReportId: string | null
}): Promise<ScheduleResult<null>> {
	if (input.savedReportId === null) return { ok: true, data: null }
	const [report] = await db
		.select()
		.from(SavedReport)
		.where(
			and(
				eq(SavedReport.id, input.savedReportId),
				eq(SavedReport.organizationId, input.organizationId),
				eq(SavedReport.scope, 'organization'),
			),
		)
		.limit(1)
	if (!report) return { ok: false, error: 'report_not_found' }
	const definition = parseDefinition(report.definition)
	const grants = await resolveReportGrantsForRequest(
		input.request,
		input.userId,
		input.organizationId,
	)
	const catalog = getCatalog('organization')
	if (!catalog.subjects.some((subject) => subject.id === definition.subject)) {
		return { ok: false, error: 'report_not_found' }
	}
	if (!definitionAllowed(catalog, definition, grants)) {
		return { ok: false, error: 'report_not_found' }
	}
	const personal = personalFieldsUsed(catalog, definition)
	if (personal.length > 0) {
		return { ok: false, error: REPORT_HAS_PERSONAL_FIELDS, detail: personal }
	}
	return { ok: true, data: null }
}

function parseInput(input: {
	cadence: string
	weekday?: number | null
	hour: number
	timeZone: string
	savedReportId: string | null
}): ScheduleResult<ReportScheduleInput> {
	const parsed = reportScheduleInputSchema.safeParse({
		cadence: input.cadence,
		weekday: input.weekday ?? null,
		hour: input.hour,
		timeZone: input.timeZone,
	})
	if (!parsed.success) return { ok: false, error: 'invalid_schedule' }
	if (input.savedReportId === null && parsed.data.cadence !== 'daily') {
		return { ok: false, error: 'daily_summary_is_daily' }
	}
	// A weekday only means something for a weekly schedule.
	return {
		ok: true,
		data: {
			...parsed.data,
			weekday: parsed.data.cadence === 'weekly' ? parsed.data.weekday : null,
		},
	}
}

async function checkRecipients(
	organizationId: string,
	userIds: string[],
): Promise<ScheduleResult<string[]>> {
	const unique = [...new Set(userIds)]
	if (unique.length === 0) return { ok: false, error: 'no_recipients' }
	if (unique.length > REPORT_SCHEDULE_LIMITS.recipientsPerSchedule) {
		return { ok: false, error: 'too_many_recipients' }
	}
	const members = await activeMemberIds(organizationId, unique)
	if (unique.some((id) => !members.has(id))) {
		return { ok: false, error: 'invalid_recipient' }
	}
	return { ok: true, data: unique }
}

export async function createReportSchedule(input: {
	organizationId: string
	userId: string
	request: Request
	schedule: ScheduleInput
}): Promise<ScheduleResult> {
	const timing = parseInput(input.schedule)
	if (!timing.ok) return timing
	const recipients = await checkRecipients(
		input.organizationId,
		input.schedule.recipientUserIds,
	)
	if (!recipients.ok) return recipients
	const report = await validateReport({
		organizationId: input.organizationId,
		userId: input.userId,
		request: input.request,
		savedReportId: input.schedule.savedReportId,
	})
	if (!report.ok) return report
	const [counted] = await db
		.select({ n: count() })
		.from(ReportSchedule)
		.where(eq(ReportSchedule.organizationId, input.organizationId))
	if (
		Number(counted?.n ?? 0) >= REPORT_SCHEDULE_LIMITS.schedulesPerOrganization
	) {
		return { ok: false, error: 'too_many_schedules' }
	}
	// One atomic batch: the schedule never exists without its recipients.
	const id = createId()
	await db.batch([
		db.insert(ReportSchedule).values({
			id,
			organizationId: input.organizationId,
			savedReportId: input.schedule.savedReportId,
			builtIn:
				input.schedule.savedReportId === null ? DAILY_SUMMARY_BUILT_IN : null,
			cadence: timing.data.cadence,
			weekday: timing.data.weekday,
			hour: timing.data.hour,
			timeZone: timing.data.timeZone,
			locale: input.schedule.locale,
			createdById: input.userId,
		}),
		db
			.insert(ReportScheduleRecipient)
			.values(recipients.data.map((userId) => ({ scheduleId: id, userId }))),
	])
	// Overlapping creates can both pass the count above. The first N schedules
	// in a fixed order keep their place and the rest take themselves back, so
	// exactly the free slots are used and no create loses to a tie.
	const kept = await db
		.select({ id: ReportSchedule.id })
		.from(ReportSchedule)
		.where(eq(ReportSchedule.organizationId, input.organizationId))
		.orderBy(asc(ReportSchedule.createdAt), asc(ReportSchedule.id))
		.limit(REPORT_SCHEDULE_LIMITS.schedulesPerOrganization)
	if (!kept.some((row) => row.id === id)) {
		await db.delete(ReportSchedule).where(eq(ReportSchedule.id, id))
		return { ok: false, error: 'too_many_schedules' }
	}
	return { ok: true, data: { id: id } }
}

/** The schedule in this organization, or an error when absent or not the caller's to change. */
async function loadManageableSchedule(input: {
	organizationId: string
	scheduleId: string
	userId: string
	canManageAll?: boolean
}): Promise<ScheduleResult<typeof ReportSchedule.$inferSelect>> {
	const [schedule] = await db
		.select()
		.from(ReportSchedule)
		.where(
			and(
				eq(ReportSchedule.id, input.scheduleId),
				eq(ReportSchedule.organizationId, input.organizationId),
			),
		)
		.limit(1)
	if (!schedule) return { ok: false, error: 'not_found' }
	if (!input.canManageAll && schedule.createdById !== input.userId) {
		return { ok: false, error: 'not_allowed' }
	}
	return { ok: true, data: schedule }
}

export async function updateReportSchedule(input: {
	organizationId: string
	userId: string
	canManageAll?: boolean
	request: Request
	scheduleId: string
	schedule: Omit<ScheduleInput, 'savedReportId'>
}): Promise<ScheduleResult> {
	const loaded = await loadManageableSchedule(input)
	if (!loaded.ok) return loaded
	const existing = loaded.data
	const timing = parseInput({
		...input.schedule,
		savedReportId: existing.savedReportId,
	})
	if (!timing.ok) return timing
	const recipients = await checkRecipients(
		input.organizationId,
		input.schedule.recipientUserIds,
	)
	if (!recipients.ok) return recipients
	// Editing re-checks the report (a definition edited since may now read a
	// personal field), and wakes a schedule that was paused by failures.
	const report = await validateReport({
		organizationId: input.organizationId,
		userId: input.userId,
		request: input.request,
		savedReportId: existing.savedReportId,
	})
	if (!report.ok) return report
	// One atomic batch: timing and recipients change together or not at all.
	// Recipients are replaced against the rows at write time (delete those not
	// submitted, keep the ones already there), so overlapping edits cannot add
	// up to more than one submitted set.
	const statements = [
		db
			.update(ReportSchedule)
			.set({
				cadence: timing.data.cadence,
				weekday: timing.data.weekday,
				hour: timing.data.hour,
				timeZone: timing.data.timeZone,
				locale: input.schedule.locale,
				failureDays: 0,
				retryCount: 0,
				nextAttemptAt: null,
				lastError: null,
			})
			.where(eq(ReportSchedule.id, existing.id)),
		// Wake a schedule paused by failures, judged on the stored reason so a
		// manual pause that landed meanwhile stays.
		db
			.update(ReportSchedule)
			.set({ pausedAt: null, pausedReason: null })
			.where(
				and(
					eq(ReportSchedule.id, existing.id),
					eq(ReportSchedule.pausedReason, 'failures'),
				),
			),
		db
			.delete(ReportScheduleRecipient)
			.where(
				and(
					eq(ReportScheduleRecipient.scheduleId, existing.id),
					notInArray(ReportScheduleRecipient.userId, recipients.data),
				),
			),
		db
			.insert(ReportScheduleRecipient)
			.values(
				recipients.data.map((userId) => ({ scheduleId: existing.id, userId })),
			)
			.onConflictDoNothing(),
	]
	await db.batch(statements as unknown as Parameters<typeof db.batch>[0])
	return { ok: true, data: { id: existing.id } }
}

export async function setReportSchedulePaused(input: {
	organizationId: string
	userId: string
	canManageAll?: boolean
	scheduleId: string
	paused: boolean
}): Promise<ScheduleResult> {
	const loaded = await loadManageableSchedule(input)
	if (!loaded.ok) return loaded
	const existing = loaded.data
	await db
		.update(ReportSchedule)
		.set(
			input.paused
				? { pausedAt: new Date(), pausedReason: 'manual' }
				: {
						pausedAt: null,
						pausedReason: null,
						failureDays: 0,
						retryCount: 0,
						nextAttemptAt: null,
						lastError: null,
					},
		)
		.where(eq(ReportSchedule.id, existing.id))
	return { ok: true, data: { id: existing.id } }
}

export async function deleteReportSchedule(input: {
	organizationId: string
	userId: string
	canManageAll?: boolean
	scheduleId: string
}): Promise<ScheduleResult> {
	const loaded = await loadManageableSchedule(input)
	if (!loaded.ok) return loaded
	await db.delete(ReportSchedule).where(eq(ReportSchedule.id, loaded.data.id))
	return { ok: true, data: { id: loaded.data.id } }
}

export type ScheduleRow = {
	id: string
	title: string | null
	builtIn: string | null
	savedReportId: string | null
	cadence: string
	weekday: number | null
	hour: number
	timeZone: string
	locale: string
	createdById: string
	pausedAt: Date | null
	pausedReason: string | null
	lastSentAt: Date | null
	lastError: string | null
	failureDays: number
	recipients: Array<{
		userId: string
		name: string | null
		email: string
		unsubscribed: boolean
		lastStatus: string | null
	}>
}

/** Every schedule of the organization with its recipients and last send status. */
export async function listReportSchedules(
	organizationId: string,
): Promise<ScheduleRow[]> {
	const rows = await db
		.select({ schedule: ReportSchedule, title: SavedReport.title })
		.from(ReportSchedule)
		.leftJoin(SavedReport, eq(SavedReport.id, ReportSchedule.savedReportId))
		.where(eq(ReportSchedule.organizationId, organizationId))
		.orderBy(asc(ReportSchedule.createdAt))
	if (rows.length === 0) return []
	const recipients = await db
		.select({
			scheduleId: ReportScheduleRecipient.scheduleId,
			userId: ReportScheduleRecipient.userId,
			unsubscribedAt: ReportScheduleRecipient.unsubscribedAt,
			lastStatus: ReportScheduleRecipient.lastStatus,
			name: User.name,
			email: User.email,
		})
		.from(ReportScheduleRecipient)
		.innerJoin(User, eq(User.id, ReportScheduleRecipient.userId))
		.where(
			inArray(
				ReportScheduleRecipient.scheduleId,
				rows.map((r) => r.schedule.id),
			),
		)
	return rows.map(({ schedule, title }) => ({
		id: schedule.id,
		title,
		builtIn: schedule.builtIn,
		savedReportId: schedule.savedReportId,
		cadence: schedule.cadence,
		weekday: schedule.weekday,
		hour: schedule.hour,
		timeZone: schedule.timeZone,
		locale: schedule.locale,
		createdById: schedule.createdById,
		pausedAt: schedule.pausedAt,
		pausedReason: schedule.pausedReason,
		lastSentAt: schedule.lastSentAt,
		lastError: schedule.lastError,
		failureDays: schedule.failureDays,
		recipients: recipients
			.filter((r) => r.scheduleId === schedule.id)
			.map((r) => ({
				userId: r.userId,
				name: r.name,
				email: r.email,
				unsubscribed: r.unsubscribedAt !== null,
				lastStatus: r.lastStatus,
			})),
	}))
}

/** The report emails a member receives in one organization. */
export async function listMemberReportEmails(input: {
	userId: string
	organizationId: string
}) {
	const rows = await db
		.select({
			scheduleId: ReportSchedule.id,
			title: SavedReport.title,
			builtIn: ReportSchedule.builtIn,
			cadence: ReportSchedule.cadence,
			weekday: ReportSchedule.weekday,
			hour: ReportSchedule.hour,
			timeZone: ReportSchedule.timeZone,
			unsubscribedAt: ReportScheduleRecipient.unsubscribedAt,
		})
		.from(ReportScheduleRecipient)
		.innerJoin(
			ReportSchedule,
			eq(ReportSchedule.id, ReportScheduleRecipient.scheduleId),
		)
		.leftJoin(SavedReport, eq(SavedReport.id, ReportSchedule.savedReportId))
		.where(
			and(
				eq(ReportScheduleRecipient.userId, input.userId),
				eq(ReportSchedule.organizationId, input.organizationId),
			),
		)
	return rows.map((row) => ({
		scheduleId: row.scheduleId,
		title: row.title,
		builtIn: row.builtIn,
		cadence: row.cadence,
		weekday: row.weekday,
		hour: row.hour,
		timeZone: row.timeZone,
		subscribed: row.unsubscribedAt === null,
	}))
}

/** A member's own opt-in or opt-out for one schedule they receive. */
export async function setMemberReportEmail(input: {
	userId: string
	scheduleId: string
	organizationId: string
	subscribed: boolean
}) {
	const [schedule] = await db
		.select({ id: ReportSchedule.id })
		.from(ReportSchedule)
		.where(
			and(
				eq(ReportSchedule.id, input.scheduleId),
				eq(ReportSchedule.organizationId, input.organizationId),
			),
		)
		.limit(1)
	if (!schedule) return false
	const updated = await db
		.update(ReportScheduleRecipient)
		.set({ unsubscribedAt: input.subscribed ? null : new Date() })
		.where(
			and(
				eq(ReportScheduleRecipient.scheduleId, input.scheduleId),
				eq(ReportScheduleRecipient.userId, input.userId),
			),
		)
		.returning({ userId: ReportScheduleRecipient.userId })
	return updated.length > 0
}
