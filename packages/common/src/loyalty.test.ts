import { describe, expect, it } from 'vitest'
import {
	earnedPoints,
	isValidTimeZone,
	loyaltyProgramUpdateSchema,
	loyaltyRedeemSchema,
	loyaltyRewardInputSchema,
	localDay,
} from './loyalty.ts'

const spend = {
	earnMethod: 'spend' as const,
	earnPoints: 1,
	earnPerMinor: 100,
	minimumSpendMinor: 0,
}

describe('earnedPoints', () => {
	it('rounds a spend down once per event', () => {
		expect(earnedPoints(spend, 199)).toBe(1)
		expect(earnedPoints(spend, 99)).toBe(0)
		expect(
			earnedPoints({ ...spend, earnPoints: 3, earnPerMinor: 1000 }, 2550),
		).toBe(7)
	})

	it('honours the minimum spend', () => {
		const rule = { ...spend, minimumSpendMinor: 1000 }
		expect(earnedPoints(rule, 999)).toBe(0)
		expect(earnedPoints(rule, 1000)).toBe(10)
	})

	it('gives a flat amount for a visit and ignores spend', () => {
		const rule = { ...spend, earnMethod: 'visit' as const, earnPoints: 4 }
		expect(earnedPoints(rule, 0)).toBe(4)
		expect(earnedPoints(rule, 1_000_000)).toBe(4)
	})

	it('earns nothing for an amount that is not a safe integer', () => {
		for (const bad of [12.5, Number.NaN, -1, Number.POSITIVE_INFINITY]) {
			expect(earnedPoints(spend, bad)).toBe(0)
		}
	})

	it('is capped for huge amounts', () => {
		expect(
			earnedPoints({ ...spend, earnPoints: 99_999 }, 1_000_000_000_000),
		).toBe(100_000)
	})
})

describe('local day', () => {
	it('uses the zone, not UTC', () => {
		const at = Date.UTC(2026, 5, 1, 23, 30)
		expect(localDay(at, 'UTC')).toBe('2026-06-01')
		expect(localDay(at, 'Asia/Riyadh')).toBe('2026-06-02')
		expect(localDay(at, 'America/Los_Angeles')).toBe('2026-06-01')
	})

	it('knows valid zones', () => {
		expect(isValidTimeZone('Asia/Riyadh')).toBe(true)
		expect(isValidTimeZone('Mars/Base')).toBe(false)
	})
})

describe('loyaltyProgramUpdateSchema', () => {
	const ok = {
		status: 'active',
		unitLabel: 'points',
		earnMethod: 'spend',
		earnPoints: 1,
		earnPerMinor: 100,
		currency: 'USD',
		minimumSpendMinor: 0,
		timeZone: 'UTC',
		welcomePoints: 0,
	}

	it('accepts a full program and refuses a spend rule without a currency', () => {
		expect(loyaltyProgramUpdateSchema.safeParse(ok).success).toBe(true)
		expect(
			loyaltyProgramUpdateSchema.safeParse({ ...ok, currency: null }).success,
		).toBe(false)
		expect(
			loyaltyProgramUpdateSchema.safeParse({
				...ok,
				earnMethod: 'visit',
				currency: null,
			}).success,
		).toBe(true)
	})
})

describe('loyaltyRewardInputSchema', () => {
	const ok = {
		name: ' Free drink ',
		description: '',
		pointsCost: 50,
		status: 'active',
	}

	it('trims the name and turns an empty description into null', () => {
		const parsed = loyaltyRewardInputSchema.parse(ok)
		expect(parsed).toMatchObject({ name: 'Free drink', description: null })
	})

	it('refuses an unsafe, fractional or out-of-range cost', () => {
		for (const pointsCost of [
			0,
			-1,
			1.5,
			10_000_001,
			Number.NaN,
			Number.POSITIVE_INFINITY,
			Number.MAX_SAFE_INTEGER + 2,
		]) {
			expect(
				loyaltyRewardInputSchema.safeParse({ ...ok, pointsCost }).success,
				String(pointsCost),
			).toBe(false)
		}
	})

	it('refuses a blank or long name, a long description and an unknown status', () => {
		for (const bad of [
			{ name: '   ' },
			{ name: 'x'.repeat(81) },
			{ description: 'x'.repeat(281) },
			{ status: 'deleted' },
		]) {
			expect(
				loyaltyRewardInputSchema.safeParse({ ...ok, ...bad }).success,
			).toBe(false)
		}
	})
})

describe('loyaltyRedeemSchema', () => {
	it('needs a safe reward id and an idempotency key', () => {
		expect(
			loyaltyRedeemSchema.safeParse({
				rewardId: 'abc-123',
				idempotencyKey: 'key-00001',
			}).success,
		).toBe(true)
		for (const bad of [
			{ rewardId: 'a b', idempotencyKey: 'key-00001' },
			{ rewardId: 'abc', idempotencyKey: 'short' },
			{ rewardId: '', idempotencyKey: 'key-00001' },
		]) {
			expect(loyaltyRedeemSchema.safeParse(bad).success).toBe(false)
		}
	})
})
