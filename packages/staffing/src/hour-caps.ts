import { z } from 'zod'
import { businessDateOf, weekStartFor } from './tz.ts'

/**
 * Hour caps: the most paid time a person may be scheduled in a day and a week.
 * Pure and data-driven: a scope's labor policy carries the numbers and a person
 * may have their own. Nothing here refuses a schedule: callers show a warning
 * and, when publishing, ask for a reason.
 *
 * No place words, no legal claims: a cap is a number the organization chose,
 * and every figure is an estimate.
 */

const MINUTES_PER_DAY = 24 * 60

const capMinutes = (max: number) => z.number().int().min(60).max(max).nullable()

export const hourCapsSchema = z
	.object({
		/** Most paid minutes in one business day; null is no cap. */
		dailyMinutes: capMinutes(MINUTES_PER_DAY),
		/** Most paid minutes in one workweek; null is no cap. */
		weeklyMinutes: capMinutes(7 * MINUTES_PER_DAY),
	})
	.strict()
export type HourCaps = z.infer<typeof hourCapsSchema>

export const NO_HOUR_CAPS: HourCaps = {
	dailyMinutes: null,
	weeklyMinutes: null,
}

/** A person's own limits, which replace the scope's caps (part-time, minors). */
export const personHourLimitsSchema = z
	.object({
		dailyMinutes: capMinutes(MINUTES_PER_DAY),
		weeklyMinutes: capMinutes(7 * MINUTES_PER_DAY),
	})
	.strict()
export type PersonHourLimits = z.infer<typeof personHourLimitsSchema>

export const NO_PERSON_HOUR_LIMITS: PersonHourLimits = {
	dailyMinutes: null,
	weeklyMinutes: null,
}

// ---------------------------------------------------------------------------
// Which caps apply
// ---------------------------------------------------------------------------

/** The daily cap in force for a person: their own limit, else the scope's. */
export function dailyCapFor(
	caps: HourCaps,
	person: PersonHourLimits,
): number | null {
	return person.dailyMinutes ?? caps.dailyMinutes
}

/** The weekly cap in force for a person: their own limit, else the scope's. */
export function weeklyCapFor(
	caps: HourCaps,
	person: PersonHourLimits,
): number | null {
	return person.weeklyMinutes ?? caps.weeklyMinutes
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

export type CapShift = {
	id: string
	/** The shift's own zone; its business day and week are dated in it. */
	timeZone?: string
	startsAt: number
	endsAt: number
	unpaidBreakMinutes: number
}

export type HourCapBreach = {
	kind: 'daily' | 'weekly'
	/** The shift that takes the person over the cap. */
	shiftId: string
	/** Business date for a daily breach, the workweek's first date for a weekly one. */
	date: string
	capMinutes: number
	/** Paid minutes scheduled in the day or week up to and including this shift. */
	scheduledMinutes: number
}

const MS_PER_MINUTE = 60_000

function paidMinutes(shift: CapShift): number {
	const duration = Math.round((shift.endsAt - shift.startsAt) / MS_PER_MINUTE)
	return Math.max(0, duration - Math.max(0, shift.unpaidBreakMinutes))
}

/**
 * Every shift that takes a person over a daily or weekly cap, judged on all of
 * the person's shifts (across scopes). A shift's paid time counts on the
 * business date it starts. Shifts are taken in start order, and every shift
 * from the one that crosses the cap onward is reported, so the manager sees
 * which shift to move. `only` limits what is reported to those shifts (not what
 * is counted). `touching` instead reports every breach in a day or week that
 * holds one of those shifts, even on another shift: the answer to "does this
 * change take someone over a cap", whichever shift crosses it.
 */
export function detectHourCapBreaches(input: {
	shifts: readonly CapShift[]
	caps: HourCaps
	person: PersonHourLimits
	timeZone: string
	weekStartsOn: number
	workdayStartMinute: number
	only?: ReadonlySet<string>
	touching?: ReadonlySet<string>
}): HourCapBreach[] {
	const { caps, person } = input
	const sorted = [...input.shifts].sort(
		(a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id),
	)
	const dayTotal = new Map<string, number>()
	const weekTotal = new Map<string, number>()
	const out: HourCapBreach[] = []
	const dated = new Map(
		sorted.map((shift) => {
			const date = businessDateOf(
				shift.startsAt,
				shift.timeZone ?? input.timeZone,
				input.workdayStartMinute,
			)
			return [shift.id, { date, weekStart: weekStartFor(date, input.weekStartsOn) }]
		}),
	)
	const touchedDays = new Set<string>()
	const touchedWeeks = new Set<string>()
	for (const id of input.touching ?? []) {
		const when = dated.get(id)
		if (when) {
			touchedDays.add(when.date)
			touchedWeeks.add(when.weekStart)
		}
	}
	for (const shift of sorted) {
		const { date, weekStart } = dated.get(shift.id)!
		const minutes = paidMinutes(shift)
		const day = (dayTotal.get(date) ?? 0) + minutes
		const week = (weekTotal.get(weekStart) ?? 0) + minutes
		dayTotal.set(date, day)
		weekTotal.set(weekStart, week)
		if (input.only && !input.only.has(shift.id)) continue
		const dailyCap = dailyCapFor(caps, person)
		if (
			dailyCap !== null &&
			day > dailyCap &&
			(!input.touching || touchedDays.has(date))
		) {
			out.push({
				kind: 'daily',
				shiftId: shift.id,
				date,
				capMinutes: dailyCap,
				scheduledMinutes: day,
			})
		}
		const weeklyCap = weeklyCapFor(caps, person)
		if (
			weeklyCap !== null &&
			week > weeklyCap &&
			(!input.touching || touchedWeeks.has(weekStart))
		) {
			out.push({
				kind: 'weekly',
				shiftId: shift.id,
				date: weekStart,
				capMinutes: weeklyCap,
				scheduledMinutes: week,
			})
		}
	}
	return out
}
