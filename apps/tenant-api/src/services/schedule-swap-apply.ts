import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import {
	schedulePublications,
	scheduleWeeks,
	shifts,
	type SchedulePublicationChange,
	type ShiftRow,
} from '@repo/tenant-db'
import {
	effectiveShift,
	FrameCache,
	hourCapBreachesFor,
	isLive,
	MAX_BREACHES_LISTED,
	snapWeekStart,
	type ScheduleContext,
	type ScheduleResult,
} from './schedule-shared.ts'
import { type PublishHourCapBreach } from '@repo/staffing'
import {
	loadLiveStaffIds,
	planPublicationNotices,
	queueManagerNotice,
} from './schedule-notify-service.ts'
import { type StaffDb, writeStaffAudit } from './staff-audit.ts'
import { fail, ok } from './timesheet-shared.ts'

/**
 * Putting an approved swap, cover or drop on the live schedule.
 *
 * An approval changes whose shift it is. The change first goes through the same
 * draft mechanics as any edit (`applyShiftChange`); this then publishes exactly
 * that change, in the caller's transaction: the shift's person changes on the
 * published row, the week's publish counter moves, one publication row records
 * it (ids only), and both people are queued the usual "your schedule changed"
 * message (the person who loses a shift hears about it too). Nothing else
 * pending in the week is published: another unpublished edit to the same shift
 * stays a draft.
 *
 * Hour caps are the same soft gate as publishing a week: the new holder's
 * daily and weekly hours are re-checked on the shifts as they will be, and an
 * approval that takes someone over a cap needs a reason (`capReason`, audited).
 * Without one it is refused with the breaches and nothing is written.
 *
 * Other conflicts stay warnings, as for any edit: the manager sees them on the
 * returned shifts. A shift that moved or changed hands since the request is
 * refused earlier as stale, so the manager reviews it instead.
 */

export type AppliedSwap = {
	/** The publications written, one per scope and week the change touches. */
	publicationIds: string[]
}

/** What a request changed: who held the shift, and who holds it now. */
export type RequestedChange = {
	shiftId: string
	fromStaffId: string | null
	toStaffId: string | null
}

export async function publishRequestChanges(
	tx: StaffDb,
	ctx: ScheduleContext,
	input: {
		requestId: string
		kind: 'swap' | 'cover' | 'drop'
		changes: readonly RequestedChange[]
		capReason?: string
	},
): Promise<ScheduleResult<AppliedSwap>> {
	const wanted = new Map(input.changes.map((c) => [c.shiftId, c]))
	const rows: ShiftRow[] =
		wanted.size === 0
			? []
			: await tx
					.select()
					.from(shifts)
					// bounded: at most the two shifts of one request
					.where(inArray(shifts.id, [...wanted.keys()]))
	const frames = new FrameCache({ db: tx, auth: ctx.auth, now: ctx.now })

	// Hour caps, on the shifts as they will be (the draft holds the new person).
	const byScope = new Map<string, ShiftRow[]>()
	for (const row of rows) {
		byScope.set(row.scopeId, [...(byScope.get(row.scopeId) ?? []), row])
	}
	const breaches: PublishHourCapBreach[] = []
	for (const [scopeId, group] of byScope) {
		const frame = await frames.get(scopeId, group[0]!.timeZone)
		if (!frame) return fail(409, 'time_zone_unknown')
		breaches.push(
			...(await hourCapBreachesFor(
				{ ...ctx, db: tx },
				frame,
				group.map(effectiveShift).filter((shift) => isLive(shift)),
			)),
		)
	}
	// A swap across workplaces checks each scope's shifts against the person's
	// whole day or week, so the same breach can come back once per scope.
	const seen = new Set<string>()
	const unique = breaches.filter((breach) => {
		const key = `${breach.staffId}:${breach.shiftId}:${breach.kind}:${breach.date}`
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
	breaches.length = 0
	breaches.push(...unique)
	if (breaches.length > 0 && input.capReason === undefined) {
		return fail(409, 'hour_caps_exceeded', {
			breaches: breaches.slice(0, MAX_BREACHES_LISTED),
			total: breaches.length,
		})
	}

	// One publication per scope and workweek.
	type Group = { scopeId: string; weekStart: string; rows: ShiftRow[] }
	const groups = new Map<string, Group>()
	for (const row of rows) {
		// The live row must still be the one the request was checked against:
		// the same holder, not begun. A pending draft move or reassignment does
		// not count (it stays a draft and is never published here).
		const want = wanted.get(row.id)
		if (!want || row.status !== 'published') return fail(409, 'request_stale')
		if (row.staffId !== want.fromStaffId) return fail(409, 'request_stale')
		if (row.startsAt <= ctx.now) return fail(409, 'shift_started')
		const frame = await frames.get(row.scopeId, row.timeZone)
		if (!frame) return fail(409, 'time_zone_unknown')
		const weekStart = snapWeekStart(row.localDate, frame)
		const key = `${row.scopeId}:${weekStart}`
		const group = groups.get(key) ?? {
			scopeId: row.scopeId,
			weekStart,
			rows: [],
		}
		group.rows.push(row)
		groups.set(key, group)
	}

	const publicationIds: string[] = []
	// Oldest week first, so the first id is stable.
	const ordered = [...groups.values()].sort((a, b) =>
		`${a.weekStart}:${a.scopeId}`.localeCompare(`${b.weekStart}:${b.scopeId}`),
	)
	for (const group of ordered) {
		let [week] = await tx
			.select()
			.from(scheduleWeeks)
			.where(
				and(
					eq(scheduleWeeks.scopeId, group.scopeId),
					eq(scheduleWeeks.weekStartDate, group.weekStart),
				),
			)
			.limit(1)
		if (!week) {
			await tx
				.insert(scheduleWeeks)
				.values({
					scopeId: group.scopeId,
					weekStartDate: group.weekStart,
					version: 0,
					createdAt: ctx.now,
					updatedAt: ctx.now,
				})
				.onConflictDoNothing()
			;[week] = await tx
				.select()
				.from(scheduleWeeks)
				.where(
					and(
						eq(scheduleWeeks.scopeId, group.scopeId),
						eq(scheduleWeeks.weekStartDate, group.weekStart),
					),
				)
				.limit(1)
		}
		if (!week) return fail(409, 'stale_week')
		const newVersion = week.version + 1

		const changes: SchedulePublicationChange[] = []
		for (const row of group.rows) {
			const patch = row.draftPatch ?? {}
			const want = wanted.get(row.id)!
			// The draft must hold exactly what this request wrote. Another pending
			// reassignment is not ours to publish.
			if (patch.staffId !== want.toStaffId) return fail(409, 'request_stale')
			// Only the person changes hands; any other pending edit stays pending.
			const { staffId: ignoredStaff, ...rest } = patch
			void ignoredStaff
			const updated = await tx
				.update(shifts)
				.set({
					staffId: want.toStaffId,
					draftPatch: Object.keys(rest).length > 0 ? rest : null,
					publishedAt: ctx.now,
					publishedVersion: newVersion,
					version: sql`${shifts.version} + 1`,
					updatedBy: ctx.auth.userId,
					updatedAt: ctx.now,
				})
				.where(and(eq(shifts.id, row.id), eq(shifts.version, row.version)))
				.returning({ id: shifts.id })
			if (updated.length === 0) {
				// Someone changed the shift while this was being approved.
				return fail(409, 'stale_shift')
			}
			changes.push({
				shiftId: row.id,
				kind: 'changed',
				staffId: want.toStaffId,
				previousStaffId: row.staffId,
			})
		}
		if (changes.length === 0) continue

		const bumped = await tx
			.update(scheduleWeeks)
			.set({
				version: newVersion,
				lastPublishedAt: ctx.now,
				lastPublishedBy: ctx.auth.userId,
				updatedAt: ctx.now,
			})
			.where(
				and(
					eq(scheduleWeeks.id, week.id),
					eq(scheduleWeeks.version, week.version),
				),
			)
			.returning({ id: scheduleWeeks.id })
		if (bumped.length === 0) return fail(409, 'stale_week')

		const publicationId = randomUUID()
		const liveStaffIds = await loadLiveStaffIds(
			tx,
			group.scopeId,
			group.weekStart,
		)
		const notification = await planPublicationNotices(tx, {
			publication: {
				id: publicationId,
				scopeId: group.scopeId,
				weekStart: group.weekStart,
				version: newVersion,
			},
			mode: 'changed',
			changes,
			liveStaffIds,
			now: ctx.now,
		})
		await tx.insert(schedulePublications).values({
			id: publicationId,
			scopeId: group.scopeId,
			weekStartDate: group.weekStart,
			version: newVersion,
			notifyMode: 'changed',
			// A swap that spans two weeks is counted once, on the first publication.
			summary: {
				created: 0,
				changed: changes.length,
				cancelled: 0,
				swaps: input.kind === 'swap' && publicationIds.length === 0 ? 1 : 0,
				covers: input.kind === 'cover' ? 1 : 0,
				drops: input.kind === 'drop' ? 1 : 0,
			},
			changes,
			notification,
			publishedBy: ctx.auth.userId,
			publishedAt: ctx.now,
		})
		await queueManagerNotice(tx, {
			publicationId,
			scopeId: group.scopeId,
			publishedBy: ctx.auth.userId,
			now: ctx.now,
		})
		publicationIds.push(publicationId)
		await writeStaffAudit(tx, ctx.auth, ctx.ipHash, {
			action: `schedule.${input.kind}.approved`,
			entityType: 'shift_request',
			entityId: input.requestId,
			scopeId: group.scopeId,
			changes: {
				publicationId,
				weekStart: group.weekStart,
				version: newVersion,
				shifts: changes.length,
				notified: notification.queued,
				...(breaches.length > 0
					? { capBreaches: breaches.length, capReason: input.capReason }
					: {}),
			},
		})
	}
	return ok({ publicationIds })
}
