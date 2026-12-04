import {
	and,
	db,
	eq,
	inArray,
	isNull,
	Organization,
	ReportSchedule,
	ReportScheduleRecipient,
	SavedReport,
	User,
	UserOrganization,
} from '@repo/database'
import { sendEmail } from '@repo/email'
import {
	definitionAllowed,
	dueRunKey,
	getCatalog,
	nextRetryAt,
	personalFieldsUsed,
	REPORT_HAS_PERSONAL_FIELDS,
	REPORT_SCHEDULE_FAILED_DAYS_TO_PAUSE,
	type ReportDefinition,
} from '@repo/reports'
import {
	reportSendRecipientSchema,
	reportSendRequestSchema,
	reportSendResponseSchema,
	type ReportGrants,
	type ReportLinkCheckResponse,
} from '@repo/reports/send-contract'
import { parseDefinition } from '@repo/reports/server'
import { zonedLocalToUtc } from '@repo/staffing'
import { readLiveEnv } from '#app/utils/env.server.ts'
import { postRegionalReports } from './regional-reports.server.ts'
import { reportUnsubscribeUrl } from './report-unsubscribe.server.ts'
import { resolveReportTokenGrantsForMember } from './token-grants.server.ts'

/**
 * Sends the scheduled report emails (#121), App side. The App knows members,
 * grants and schedules and decides what is due and who may receive it; the
 * organization's region holds the data, runs the report and sends the email.
 * Only ids, member emails and the report definition go out; what comes back is
 * a status per recipient. Report data never passes through the US plane.
 */

export type RunSchedulesDeps = {
	now?: Date
	/** Sends one request to the region; tests inject a fake. */
	post?: typeof postRegionalReports
	sendEmailImpl?: typeof sendEmail
}

export type RunSchedulesSummary = {
	checked: number
	due: number
	sent: number
	retried: number
	failed: number
	paused: number
	skipped: number
}

type ScheduleRecord = typeof ReportSchedule.$inferSelect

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

function escapeHtml(value: string) {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
}

/** The instant a run is for: the scheduled hour of its local date in the schedule's zone. */
function runInstant(runKey: string, hour: number, timeZone: string): Date {
	const [y, m, d] = runKey.split('-').map(Number) as [number, number, number]
	return new Date(zonedLocalToUtc(y, m, d, hour, 0, timeZone))
}

async function notifyCreatorPaused(
	schedule: ScheduleRecord,
	send: typeof sendEmail,
) {
	const [org] = await db
		.select({ name: Organization.name, slug: Organization.slug })
		.from(Organization)
		.where(eq(Organization.id, schedule.organizationId))
		.limit(1)
	const [creator] = await db
		.select({ email: User.email })
		.from(User)
		.where(eq(User.id, schedule.createdById))
		.limit(1)
	if (!org || !creator) return
	const [report] = schedule.savedReportId
		? await db
				.select({ title: SavedReport.title })
				.from(SavedReport)
				.where(eq(SavedReport.id, schedule.savedReportId))
				.limit(1)
		: []
	const title = report?.title ?? 'Report'
	const url = `${readLiveEnv('BASE_URL').replace(/\/$/u, '')}/${org.slug}/reports`
	try {
		const result = await send({
			to: creator.email,
			subject: `Scheduled report paused: ${title}`,
			html: `<p>The scheduled report "${escapeHtml(title)}" for ${escapeHtml(org.name)} failed ${REPORT_SCHEDULE_FAILED_DAYS_TO_PAUSE} days in a row and was paused.</p><p><a href="${escapeHtml(url)}">Open reports</a></p>`,
			text: `The scheduled report "${title}" for ${org.name} failed ${REPORT_SCHEDULE_FAILED_DAYS_TO_PAUSE} days in a row and was paused.\nOpen reports: ${url}`,
		})
		if (result.status === 'error') {
			console.error('Report schedule pause notice failed')
		}
	} catch {
		console.error('Report schedule pause notice failed')
	}
}

/**
 * Sends every schedule that is due (called hourly by jobs-cron). Idempotent: a
 * schedule runs once per local date (`lastRunKey`), a failed run is retried
 * from the same instant, and a paused schedule is left alone.
 */
export async function runDueReportSchedules(
	deps: RunSchedulesDeps = {},
): Promise<RunSchedulesSummary> {
	const now = deps.now ?? new Date()
	const post = deps.post ?? postRegionalReports
	const send = deps.sendEmailImpl ?? sendEmail
	const summary: RunSchedulesSummary = {
		checked: 0,
		due: 0,
		sent: 0,
		retried: 0,
		failed: 0,
		paused: 0,
		skipped: 0,
	}
	const schedules = await db
		.select()
		.from(ReportSchedule)
		.where(isNull(ReportSchedule.pausedAt))
	// A retry delay counts from when the attempt failed, not from the tick start.
	const failedAt = () => deps.now ?? new Date()
	const processSchedule = async (schedule: ScheduleRecord) => {
		summary.checked += 1
		const key = dueRunKey(
			{
				cadence: schedule.cadence as 'daily' | 'weekly' | 'monthly',
				weekday: schedule.weekday,
				hour: schedule.hour,
				timeZone: schedule.timeZone,
				createdAt: schedule.createdAt,
			},
			now,
		)
		const retryDue =
			schedule.nextAttemptAt !== null &&
			schedule.nextAttemptAt <= now &&
			schedule.lastRunKey !== null
		let runKey: string
		let failureDays = schedule.failureDays
		let retryCount = schedule.retryCount
		if (key && key !== schedule.lastRunKey) {
			// A new run. A retry still pending from an earlier day is given up:
			// that day counts as failed.
			if (schedule.nextAttemptAt !== null) failureDays += 1
			if (failureDays >= REPORT_SCHEDULE_FAILED_DAYS_TO_PAUSE) {
				// The abandoned day was the last of three: pause now, send nothing.
				await db
					.update(ReportSchedule)
					.set({
						failureDays,
						retryCount: 0,
						nextAttemptAt: null,
						pausedAt: failedAt(),
						pausedReason: 'failures',
					})
					.where(eq(ReportSchedule.id, schedule.id))
				summary.failed += 1
				summary.paused += 1
				await notifyCreatorPaused(schedule, send)
				return
			}
			runKey = key
			retryCount = 0
		} else if (retryDue) {
			runKey = schedule.lastRunKey!
			summary.retried += 1
		} else {
			return
		}
		summary.due += 1
		// One schedule failing never stops the others.
		const outcome = await runOneSchedule({ schedule, runKey, post }).catch(
			(): RunOutcome => ({ kind: 'failed', reason: 'send_failed' }),
		)
		if (outcome.kind === 'sent' || outcome.kind === 'skipped') {
			if (outcome.kind === 'sent') summary.sent += 1
			else summary.skipped += 1
			await db
				.update(ReportSchedule)
				.set({
					lastRunKey: runKey,
					lastSentAt: outcome.kind === 'sent' ? now : schedule.lastSentAt,
					lastError: null,
					failureDays: 0,
					retryCount: 0,
					nextAttemptAt: null,
				})
				.where(eq(ReportSchedule.id, schedule.id))
			return
		}
		// A failure: retry twice with backoff, then record the error.
		const wait = nextRetryAt(retryCount, failedAt())
		if (wait) {
			await db
				.update(ReportSchedule)
				.set({
					lastRunKey: runKey,
					retryCount: retryCount + 1,
					nextAttemptAt: wait,
					lastError: outcome.reason,
					failureDays,
				})
				.where(eq(ReportSchedule.id, schedule.id))
			return
		}
		summary.failed += 1
		failureDays += 1
		const pause = failureDays >= REPORT_SCHEDULE_FAILED_DAYS_TO_PAUSE
		await db
			.update(ReportSchedule)
			.set({
				lastRunKey: runKey,
				retryCount: 0,
				nextAttemptAt: null,
				lastError: outcome.reason,
				failureDays,
				...(pause ? { pausedAt: failedAt(), pausedReason: 'failures' } : {}),
			})
			.where(eq(ReportSchedule.id, schedule.id))
		if (pause) {
			summary.paused += 1
			await notifyCreatorPaused(schedule, send)
		}
	}
	for (const schedule of schedules) {
		// One schedule failing, even in its own bookkeeping, never stops the others.
		await processSchedule(schedule).catch(() => {
			console.error('Report schedule run failed')
		})
	}
	return summary
}

type RunOutcome =
	{ kind: 'sent' } | { kind: 'skipped' } | { kind: 'failed'; reason: string }

async function recordStatuses(
	scheduleId: string,
	statuses: Map<string, string>,
) {
	for (const [userId, status] of statuses) {
		await db
			.update(ReportScheduleRecipient)
			.set({ lastStatus: status })
			.where(
				and(
					eq(ReportScheduleRecipient.scheduleId, scheduleId),
					eq(ReportScheduleRecipient.userId, userId),
				),
			)
	}
}

async function runOneSchedule(input: {
	schedule: ScheduleRecord
	runKey: string
	post: typeof postRegionalReports
}): Promise<RunOutcome> {
	const { schedule, runKey, post } = input
	// The built-in daily summary has no figures here: nothing to send.
	if (!schedule.savedReportId) return { kind: 'skipped' }
	const [org] = await db
		.select({
			id: Organization.id,
			name: Organization.name,
			slug: Organization.slug,
			dataRegion: Organization.dataRegion,
			hasProvisionedDb: Organization.hasProvisionedDb,
		})
		.from(Organization)
		.where(eq(Organization.id, schedule.organizationId))
		.limit(1)
	if (!org || !org.hasProvisionedDb) return { kind: 'skipped' }

	const [report] = await db
		.select()
		.from(SavedReport)
		.where(
			and(
				eq(SavedReport.id, schedule.savedReportId),
				eq(SavedReport.organizationId, org.id),
			),
		)
		.limit(1)
	if (!report) return { kind: 'failed', reason: 'report_deleted' }
	const definition: ReportDefinition = parseDefinition(report.definition)
	const catalog = getCatalog('organization')
	// A report edited to read a personal field since it was scheduled is not sent.
	if (personalFieldsUsed(catalog, definition).length > 0) {
		return { kind: 'failed', reason: REPORT_HAS_PERSONAL_FIELDS }
	}

	const rows = await db
		.select({
			userId: ReportScheduleRecipient.userId,
			unsubscribedAt: ReportScheduleRecipient.unsubscribedAt,
			email: User.email,
		})
		.from(ReportScheduleRecipient)
		.innerJoin(User, eq(User.id, ReportScheduleRecipient.userId))
		.where(eq(ReportScheduleRecipient.scheduleId, schedule.id))
	const live = rows.filter((r) => r.unsubscribedAt === null)
	const members = await activeMemberIds(
		org.id,
		live.map((r) => r.userId),
	)
	const statuses = new Map<string, string>()
	const recipients = []
	for (const row of live) {
		if (!members.has(row.userId)) {
			statuses.set(row.userId, 'skipped_not_member')
			continue
		}
		const grants = await resolveReportTokenGrantsForMember({
			userId: row.userId,
			organizationId: org.id,
		})
		// The report must be one this member may still run.
		if (!definitionAllowed(catalog, definition, grants.subjects)) {
			statuses.set(row.userId, 'skipped_no_access')
			continue
		}
		// One address the region would refuse must not fail the whole batch.
		const recipient = reportSendRecipientSchema.safeParse({
			userId: row.userId,
			email: row.email,
			grants: { subjects: grants.subjects, scopeIds: grants.scopeIds },
			unsubscribeUrl: reportUnsubscribeUrl({
				kind: 'schedule',
				scheduleId: schedule.id,
				userId: row.userId,
			}),
		})
		if (!recipient.success) {
			statuses.set(row.userId, 'skipped_invalid_recipient')
			continue
		}
		recipients.push(recipient.data)
	}
	if (recipients.length === 0) {
		await recordStatuses(schedule.id, statuses)
		return { kind: 'skipped' }
	}
	const base = readLiveEnv('BASE_URL').replace(/\/$/u, '')
	// Check the body against the region's contract before sending, so a bad
	// value is a clear local failure and not a 4xx that reads like an outage.
	// Free-text names are cut to the contract's length.
	const body = reportSendRequestSchema.safeParse({
		orgId: org.id,
		scheduleId: schedule.id,
		runKey,
		now: runInstant(runKey, schedule.hour, schedule.timeZone).toISOString(),
		timeZone: schedule.timeZone,
		locale: schedule.locale,
		organizationName: org.name.slice(0, 120),
		reportUrl: `${base}/${org.slug}/reports/${schedule.savedReportId}`,
		report: { kind: 'saved', title: report.title.slice(0, 120), definition },
		recipients,
	})
	if (!body.success) {
		await recordStatuses(schedule.id, statuses)
		return { kind: 'failed', reason: 'invalid_request' }
	}
	let response: Response
	try {
		response = await post({
			dataRegion: org.dataRegion,
			path: 'send',
			body: body.data,
		})
	} catch {
		return { kind: 'failed', reason: 'region_unreachable' }
	}
	if (response.status === 422) {
		return { kind: 'failed', reason: REPORT_HAS_PERSONAL_FIELDS }
	}
	if (!response.ok) {
		void response.body?.cancel().catch(() => undefined)
		return { kind: 'failed', reason: `region_${response.status}` }
	}
	const parsed = reportSendResponseSchema.safeParse(
		await response.json().catch(() => null),
	)
	if (!parsed.success) return { kind: 'failed', reason: 'region_bad_answer' }
	let anyFailed = false
	let anySent = false
	let firstReason = 'send_failed'
	for (const result of parsed.data.results) {
		statuses.set(result.userId, result.status)
		if (result.status === 'sent') anySent = true
		if (result.status === 'failed') {
			anyFailed = true
			firstReason = result.reason ?? firstReason
		}
	}
	await recordStatuses(schedule.id, statuses)
	if (anyFailed && !anySent) return { kind: 'failed', reason: firstReason }
	// Some delivered, some failed: the day is sent; the failures show in the list.
	return anySent ? { kind: 'sent' } : { kind: 'skipped' }
}

/**
 * Whether a scheduled report email's CSV link may still be served, and to
 * what: the answer to the region's `report-link-check` (ids in, grants out).
 * The link is a bearer capability, so every download asks again: a deleted or
 * paused schedule, a recipient who unsubscribed or left the organization, or a
 * report they may no longer run all revoke it, and the grants are today's, not
 * those of the day the email went out.
 */
export async function resolveCsvLinkGrants(input: {
	organizationId: string
	scheduleId: string
	userId: string
}): Promise<ReportLinkCheckResponse> {
	const revoked = { active: false } as const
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
	if (!schedule || schedule.pausedAt !== null || !schedule.savedReportId) {
		return revoked
	}
	const [recipient] = await db
		.select({ unsubscribedAt: ReportScheduleRecipient.unsubscribedAt })
		.from(ReportScheduleRecipient)
		.where(
			and(
				eq(ReportScheduleRecipient.scheduleId, schedule.id),
				eq(ReportScheduleRecipient.userId, input.userId),
			),
		)
		.limit(1)
	if (!recipient || recipient.unsubscribedAt !== null) return revoked
	const members = await activeMemberIds(input.organizationId, [input.userId])
	if (!members.has(input.userId)) return revoked
	const [report] = await db
		.select({ definition: SavedReport.definition })
		.from(SavedReport)
		.where(
			and(
				eq(SavedReport.id, schedule.savedReportId),
				eq(SavedReport.organizationId, input.organizationId),
			),
		)
		.limit(1)
	if (!report) return revoked
	const grants = await resolveReportTokenGrantsForMember({
		userId: input.userId,
		organizationId: input.organizationId,
	})
	if (
		!definitionAllowed(
			getCatalog('organization'),
			parseDefinition(report.definition),
			grants.subjects,
		)
	) {
		return revoked
	}
	const answer: ReportGrants = {
		subjects: grants.subjects,
		scopeIds: grants.scopeIds,
	}
	return { active: true, grants: answer }
}
