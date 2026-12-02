import { describe, expect, it } from 'vitest'
import { billingPeriod } from './marketing-allowance.ts'
import {
	includedMinutesFor,
	minutesFromSeconds,
	phoneUsageReportSchema,
	summarizeUsage,
	usageSettingsInputSchema,
	usageThresholds,
} from './phone-usage.ts'

const NOV_15 = Date.UTC(2026, 10, 15, 12, 0, 0)
const day = (d: number) => `2026-11-${String(d).padStart(2, '0')}`

describe('minutes and the plan', () => {
	it('rounds the seconds of a period up to whole minutes', () => {
		expect(minutesFromSeconds(0)).toBe(0)
		expect(minutesFromSeconds(1)).toBe(1)
		expect(minutesFromSeconds(60)).toBe(1)
		expect(minutesFromSeconds(61)).toBe(2)
		expect(minutesFromSeconds(-5)).toBe(0)
	})

	it('includes minutes per location, pooled, with a flag override', () => {
		expect(includedMinutesFor({ planName: 'Growth', locationCount: 3 })).toBe(
			900,
		)
		expect(includedMinutesFor({ planName: null, locationCount: 0 })).toBe(100)
		expect(
			includedMinutesFor({
				planName: 'growth',
				locationCount: 2,
				perLocationOverride: 50,
			}),
		).toBe(100)
		expect(
			includedMinutesFor({ planName: 'unknown-plan', locationCount: 1 }),
		).toBe(100)
	})
})

describe('summarizeUsage', () => {
	const days = [
		{ locationKey: 'loc_a', day: day(1), calls: 4, seconds: 600 },
		{ locationKey: 'loc_a', day: day(2), calls: 2, seconds: 61 },
		{ locationKey: 'loc_b', day: day(2), calls: 1, seconds: 30 },
		// Last month: not in this one.
		{ locationKey: 'loc_a', day: '2026-10-31', calls: 9, seconds: 9000 },
	]

	it('shows minutes used, included and extra, with an estimated cost', () => {
		const summary = summarizeUsage({
			days,
			includedMinutes: 10,
			extraMinuteMinor: 15,
			now: NOV_15,
		})
		// loc_a: 661 s -> 12 min; loc_b: 30 s -> 1 min.
		expect(summary).toMatchObject({
			periodKey: '2026-11',
			final: false,
			calls: 7,
			minutesUsed: 13,
			minutesIncluded: 10,
			minutesExtra: 3,
			estimatedCostMinor: 45,
			currency: 'USD',
		})
		expect(summary.locations).toEqual([
			{ locationKey: 'loc_a', calls: 6, minutes: 12 },
			{ locationKey: 'loc_b', calls: 1, minutes: 1 },
		])
	})

	it('draws the days of the month so far, with the days that had no calls', () => {
		const summary = summarizeUsage({
			days,
			includedMinutes: 10,
			extraMinuteMinor: 15,
			now: NOV_15,
		})
		expect(summary.daily).toHaveLength(15)
		expect(summary.daily[0]).toEqual({ day: day(1), calls: 4, minutes: 10 })
		expect(summary.daily[1]).toEqual({ day: day(2), calls: 3, minutes: 2 })
		expect(summary.daily[2]).toEqual({ day: day(3), calls: 0, minutes: 0 })
	})

	it('projects the month end from the pace so far', () => {
		const summary = summarizeUsage({
			days: [
				{ locationKey: 'loc_a', day: day(5), calls: 10, seconds: 60 * 140 },
			],
			includedMinutes: 200,
			extraMinuteMinor: 10,
			// Halfway through a 30-day month (15 days elapsed).
			now: Date.UTC(2026, 10, 16, 0, 0, 0),
		})
		expect(summary.minutesUsed).toBe(140)
		// 140 minutes in 15 days: 280 by the 30th.
		expect(summary.projectedMinutes).toBe(280)
		expect(summary.projectedExtraMinutes).toBe(80)
		expect(summary.projectedCostMinor).toBe(800)
	})

	it('never projects below what is already used, and not from nothing on the first morning', () => {
		const first = summarizeUsage({
			days: [{ locationKey: '', day: day(1), calls: 1, seconds: 600 }],
			includedMinutes: 100,
			extraMinuteMinor: 15,
			now: Date.UTC(2026, 10, 1, 1, 0, 0),
		})
		// One day is the shortest window: 10 minutes a day is 300 for the month.
		expect(first.projectedMinutes).toBe(300)
		expect(
			summarizeUsage({
				days: [],
				includedMinutes: 100,
				extraMinuteMinor: 15,
				now: NOV_15,
			}).projectedMinutes,
		).toBe(0)
	})

	it('is final once the month has closed: no projection, the whole month drawn', () => {
		const summary = summarizeUsage({
			days,
			includedMinutes: 10,
			extraMinuteMinor: 15,
			now: Date.UTC(2026, 11, 3),
			period: billingPeriod(NOV_15),
		})
		expect(summary.final).toBe(true)
		expect(summary.projectedMinutes).toBe(summary.minutesUsed)
		expect(summary.daily).toHaveLength(30)
	})

	it('handles a plan that includes nothing', () => {
		const used = summarizeUsage({
			days,
			includedMinutes: 0,
			extraMinuteMinor: 15,
			now: NOV_15,
		})
		expect(used.minutesExtra).toBe(13)
		expect(used.percentUsed).toBe(Infinity)
		const quiet = summarizeUsage({
			days: [],
			includedMinutes: 0,
			extraMinuteMinor: 15,
			now: NOV_15,
		})
		expect(quiet.percentUsed).toBe(0)
	})
})

describe('usageThresholds', () => {
	const guards = { alertPercent: 80, capEnabled: false, capMinutes: null }

	it('fires the alert at the chosen share of the included minutes, not before', () => {
		expect(
			usageThresholds({ minutesUsed: 79, minutesIncluded: 100, guards })
				.alertReached,
		).toBe(false)
		expect(
			usageThresholds({ minutesUsed: 80, minutesIncluded: 100, guards })
				.alertReached,
		).toBe(true)
		expect(
			usageThresholds({ minutesUsed: 250, minutesIncluded: 100, guards })
				.alertReached,
		).toBe(true)
	})

	it('has no alert when none was asked for', () => {
		expect(
			usageThresholds({
				minutesUsed: 500,
				minutesIncluded: 100,
				guards: { ...guards, alertPercent: null },
			}).alertReached,
		).toBe(false)
	})

	it('rounds the alert line up, so 80 percent of 7 minutes is 6', () => {
		expect(
			usageThresholds({ minutesUsed: 5, minutesIncluded: 7, guards })
				.alertReached,
		).toBe(false)
		expect(
			usageThresholds({ minutesUsed: 6, minutesIncluded: 7, guards })
				.alertReached,
		).toBe(true)
	})

	it('reaches the cap at the plan limit, or at a limit the owner set', () => {
		const capped = { alertPercent: null, capEnabled: true, capMinutes: null }
		expect(
			usageThresholds({ minutesUsed: 99, minutesIncluded: 100, guards: capped })
				.capReached,
		).toBe(false)
		expect(
			usageThresholds({
				minutesUsed: 100,
				minutesIncluded: 100,
				guards: capped,
			}).capReached,
		).toBe(true)
		const own = { ...capped, capMinutes: 150 }
		expect(
			usageThresholds({ minutesUsed: 120, minutesIncluded: 100, guards: own })
				.capReached,
		).toBe(false)
		expect(
			usageThresholds({ minutesUsed: 150, minutesIncluded: 100, guards: own })
				.capReached,
		).toBe(true)
		expect(
			usageThresholds({ minutesUsed: 150, minutesIncluded: 100, guards: own })
				.capLimitMinutes,
		).toBe(150)
	})

	it('never reaches the cap while it is off', () => {
		expect(
			usageThresholds({
				minutesUsed: 9999,
				minutesIncluded: 100,
				guards: { alertPercent: null, capEnabled: false, capMinutes: null },
			}).capReached,
		).toBe(false)
	})
})

describe('the wire shapes', () => {
	it('accepts the region report with ids and counts only, and refuses anything else', () => {
		expect(
			phoneUsageReportSchema.safeParse({
				days: [{ day: '2026-11-02', scopeId: 'loc_a', calls: 2, seconds: 91 }],
			}).success,
		).toBe(true)
		// A caller number or a name cannot ride along: the schema is strict.
		expect(
			phoneUsageReportSchema.safeParse({
				days: [
					{
						day: '2026-11-02',
						scopeId: null,
						calls: 1,
						seconds: 5,
						callerPhone: '+12125551234',
					},
				],
			}).success,
		).toBe(false)
	})

	it('validates the owner settings', () => {
		expect(
			usageSettingsInputSchema.safeParse({
				alertPercent: 80,
				capEnabled: true,
				capMinutes: 200,
			}).success,
		).toBe(true)
		expect(
			usageSettingsInputSchema.safeParse({
				alertPercent: null,
				capEnabled: false,
				capMinutes: null,
			}).success,
		).toBe(true)
		expect(
			usageSettingsInputSchema.safeParse({
				alertPercent: 33,
				capEnabled: false,
				capMinutes: null,
			}).success,
		).toBe(false)
		expect(
			usageSettingsInputSchema.safeParse({
				alertPercent: 80,
				capEnabled: false,
				capMinutes: 0,
			}).success,
		).toBe(false)
	})
})
