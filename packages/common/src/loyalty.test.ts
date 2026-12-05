import { describe, expect, it } from 'vitest'
import {
	addCalendarMonths,
	applyTierMultiplier,
	computePromotionBonus,
	loyaltyPromotionInputSchema,
	promotionIsLive,
	computeExpiry,
	earnedPoints,
	loyaltyExpiryUpdateSchema,
	loyaltyTiersUpdateSchema,
	tierStanding,
	isValidTimeZone,
	loyaltyProgramUpdateSchema,
	loyaltyRedeemSchema,
	loyaltyRewardInputSchema,
	localDay,
	loyaltyReferralSettingsSchema,
	normalizeReferralCode,
	referralsOn,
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

describe('tiers', () => {
	const tiers = [
		{ name: 'Gold', threshold: 500, multiplierBp: 20_000 },
		{ name: 'Silver', threshold: 100, multiplierBp: 15_000 },
	]

	it('finds the tier reached and the next one, whatever the list order', () => {
		expect(tierStanding(tiers, 99)).toEqual({
			current: null,
			next: { name: 'Silver', threshold: 100, pointsToGo: 1 },
		})
		expect(tierStanding(tiers, 100).current).toEqual({
			name: 'Silver',
			multiplierBp: 15_000,
		})
		expect(tierStanding(tiers, 499).next).toMatchObject({ pointsToGo: 1 })
		expect(tierStanding(tiers, 500)).toEqual({
			current: { name: 'Gold', multiplierBp: 20_000 },
			next: null,
		})
		expect(tierStanding([], 1_000)).toEqual({ current: null, next: null })
	})

	it('multiplies an earn, rounds down, and never takes points away', () => {
		expect(applyTierMultiplier(10, 15_000)).toBe(15)
		expect(applyTierMultiplier(7, 15_000)).toBe(10)
		expect(applyTierMultiplier(10, 10_000)).toBe(10)
		expect(applyTierMultiplier(10, 0)).toBe(10)
		expect(applyTierMultiplier(10, 5_000)).toBe(10)
		expect(applyTierMultiplier(10, 1.5)).toBe(10)
		expect(applyTierMultiplier(100_000, 50_000)).toBe(100_000)
		expect(applyTierMultiplier(0, 20_000)).toBe(0)
		expect(applyTierMultiplier(Number.NaN, 20_000)).toBe(0)
		expect(applyTierMultiplier(1.5, 20_000)).toBe(0)
	})

	it('validates a tier list', () => {
		const ok = loyaltyTiersUpdateSchema.safeParse({
			tiers: [{ name: ' Silver ', threshold: 100, multiplierBp: 15_000 }],
		})
		expect(ok.success && ok.data.tiers[0]?.name).toBe('Silver')
		expect(loyaltyTiersUpdateSchema.safeParse({ tiers: [] }).success).toBe(true)
		const bad = (tiers: unknown[]) =>
			loyaltyTiersUpdateSchema.safeParse({ tiers }).success
		const t = (name: string, threshold: number, multiplierBp = 10_000) => ({
			name,
			threshold,
			multiplierBp,
		})
		expect(bad([t('A', 1), t('a', 2)])).toBe(false)
		expect(bad([t('A', 1), t('B', 1)])).toBe(false)
		expect(bad([t('', 1)])).toBe(false)
		expect(bad([t('A', 0)])).toBe(false)
		expect(bad([t('A', 1.5)])).toBe(false)
		expect(bad([t('A', 1, 9_999)])).toBe(false)
		expect(bad([t('A', 1, 50_001)])).toBe(false)
		expect(bad([t('A', 1), t('B', 2), t('C', 3), t('D', 4), t('E', 5)])).toBe(
			false,
		)
	})
})

describe('expiry', () => {
	const DAY = 24 * 60 * 60 * 1000
	const at = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d, 12)
	const entry = (
		id: string,
		points: number,
		createdAt: number,
		type: 'earn' | 'redeem_hold' | 'adjustment' | 'expire' = 'earn',
	) => ({ id, type, points, createdAt })

	it('adds calendar months and clamps the day', () => {
		expect(addCalendarMonths(at(2026, 1, 31), 1)).toBe(at(2026, 2, 28))
		expect(addCalendarMonths(at(2028, 1, 31), 1)).toBe(at(2028, 2, 29))
		expect(addCalendarMonths(at(2026, 11, 15), 3)).toBe(at(2027, 2, 15))
		expect(addCalendarMonths(at(2026, 3, 15), -3)).toBe(at(2025, 12, 15))
	})

	it('expires the lots past their date, oldest first', () => {
		const result = computeExpiry({
			months: 6,
			enabledAt: null,
			entries: [entry('a', 10, at(2026, 1, 1)), entry('b', 5, at(2026, 4, 1))],
			balance: 15,
			now: at(2026, 7, 2),
		})
		expect(result.expiredDue).toBe(10)
		expect(result.dueThrough).toBe(at(2026, 7, 1))
		expect(result.nextExpiryAt).toBe(at(2026, 10, 1))
		expect(result.nextExpiryPoints).toBe(5)
	})

	it('lets spending use the oldest points first', () => {
		const entries = [
			entry('a', 10, at(2026, 1, 1)),
			entry('b', 5, at(2026, 4, 1)),
			entry('h', -12, at(2026, 5, 1), 'redeem_hold'),
		]
		const result = computeExpiry({
			months: 6,
			enabledAt: null,
			entries,
			balance: 3,
			now: at(2026, 7, 2),
		})
		// 12 spent from a (10) then b (2): nothing of lot a is left to expire.
		expect(result.expiredDue).toBe(0)
		expect(result.nextExpiryPoints).toBe(3)
	})

	it('finds nothing due after an expiry row has been posted (a replay)', () => {
		const entries = [
			entry('a', 10, at(2026, 1, 1)),
			entry('b', 5, at(2026, 4, 1)),
		]
		const first = computeExpiry({
			months: 6,
			enabledAt: null,
			entries,
			balance: 15,
			now: at(2026, 7, 2),
		})
		const again = computeExpiry({
			months: 6,
			enabledAt: null,
			entries: [
				...entries,
				entry('x', -first.expiredDue, at(2026, 7, 2), 'expire'),
			],
			balance: 15 - first.expiredDue,
			now: at(2026, 7, 2),
		})
		expect(again.expiredDue).toBe(0)
	})

	it('gives points earned before expiry was switched on a full period', () => {
		const result = computeExpiry({
			months: 6,
			enabledAt: at(2026, 6, 1),
			entries: [entry('a', 10, at(2025, 1, 1))],
			balance: 10,
			now: at(2026, 7, 2),
		})
		expect(result.expiredDue).toBe(0)
		expect(result.nextExpiryAt).toBe(at(2026, 12, 1))
	})

	it('reports what expires within 30 and 7 days, and never more than the balance', () => {
		const now = at(2026, 7, 1)
		const result = computeExpiry({
			months: 6,
			enabledAt: null,
			entries: [
				entry('a', 4, now - 6 * 30 * DAY + 3 * DAY),
				entry('b', 6, now - 6 * 30 * DAY + 20 * DAY),
			],
			balance: 10,
			now,
		})
		expect(result.expiringWithin7d).toBe(4)
		expect(result.expiringWithin30d).toBe(10)
		const capped = computeExpiry({
			months: 6,
			enabledAt: null,
			entries: [entry('a', 10, at(2026, 1, 1))],
			balance: 4,
			now: at(2026, 7, 2),
		})
		expect(capped.expiredDue).toBe(4)
	})

	it('removes exactly the due lots when month-end clamping reorders them', () => {
		// 30 Jan 23:00 lapses 30 Apr 23:00; 31 Jan 01:00 lapses 30 Apr 01:00.
		const first = Date.UTC(2026, 0, 30, 23)
		const second = Date.UTC(2026, 0, 31, 1)
		const entries = [entry('a', 5, first), entry('b', 10, second)]
		const now = Date.UTC(2026, 3, 30, 12)
		const due = computeExpiry({
			months: 3,
			enabledAt: null,
			entries,
			balance: 15,
			now,
		})
		expect(due.expiredDue).toBe(10)
		const after = computeExpiry({
			months: 3,
			enabledAt: null,
			entries: [...entries, entry('x', -due.expiredDue, now, 'expire')],
			balance: 5,
			now,
		})
		// Nothing more is due at the same tick: the 5 points lapse at 23:00.
		expect(after.expiredDue).toBe(0)
		expect(after.nextExpiryAt).toBe(Date.UTC(2026, 3, 30, 23))
		expect(after.nextExpiryPoints).toBe(5)
	})

	it('replays a long ledger quickly', () => {
		const entries = []
		for (let i = 0; i < 5000; i++) {
			entries.push(entry(`e${i}`, 2, at(2026, 1, 1) + i * 2000))
			entries.push(
				entry(`s${i}`, -2, at(2026, 1, 1) + i * 2000 + 1000, 'redeem_hold'),
			)
		}
		entries.push(entry('last', 3, at(2026, 2, 1)))
		const started = Date.now()
		const result = computeExpiry({
			months: 3,
			enabledAt: null,
			entries,
			balance: 3,
			now: at(2026, 6, 1),
		})
		expect(result.expiredDue).toBe(3)
		expect(Date.now() - started).toBeLessThan(1000)
	})

	it('returns nothing for a zero balance and validates the setting', () => {
		expect(
			computeExpiry({
				months: 6,
				enabledAt: null,
				entries: [entry('a', 10, at(2020, 1, 1))],
				balance: 0,
				now: at(2026, 1, 1),
			}).expiredDue,
		).toBe(0)
		for (const months of [null, 3, 60]) {
			expect(loyaltyExpiryUpdateSchema.safeParse({ months }).success).toBe(true)
		}
		for (const months of [2, 61, 6.5, '6', undefined]) {
			expect(loyaltyExpiryUpdateSchema.safeParse({ months }).success).toBe(
				false,
			)
		}
	})
})

describe('referrals', () => {
	it('normalizes a typed code and refuses anything that cannot be one', () => {
		expect(normalizeReferralCode(' abcd-2345 ')).toBe('ABCD2345')
		expect(normalizeReferralCode('abcd 2345')).toBe('ABCD2345')
		for (const bad of [
			'ABCD234',
			'ABCD23456',
			'ABCD234O',
			'ABCD2341',
			'ABCD234!',
			'ABCD23ß',
			'ＡＢＣＤ２３４５',
			'',
			'x'.repeat(41),
			null,
			undefined,
			12345678,
			{},
		]) {
			expect(normalizeReferralCode(bad)).toBeNull()
		}
	})

	it('accepts whole numbers of points from 0 and nothing else', () => {
		const ok = (value: unknown) =>
			loyaltyReferralSettingsSchema.safeParse(value).success
		expect(ok({ referrerPoints: 0, refereePoints: 0 })).toBe(true)
		expect(ok({ referrerPoints: 100_000, refereePoints: 1 })).toBe(true)
		expect(ok({ referrerPoints: -1, refereePoints: 0 })).toBe(false)
		expect(ok({ referrerPoints: 100_001, refereePoints: 0 })).toBe(false)
		expect(ok({ referrerPoints: 1.5, refereePoints: 0 })).toBe(false)
		expect(ok({ referrerPoints: Number.NaN, refereePoints: 0 })).toBe(false)
		expect(ok({ referrerPoints: '5', refereePoints: 0 })).toBe(false)
		expect(ok({ referrerPoints: 5 })).toBe(false)
	})

	it('is on when either side gets points', () => {
		expect(referralsOn({ referrerPoints: 0, refereePoints: 0 })).toBe(false)
		expect(referralsOn({ referrerPoints: 1, refereePoints: 0 })).toBe(true)
		expect(referralsOn({ referrerPoints: 0, refereePoints: 1 })).toBe(true)
	})
})

describe('promotions', () => {
	const base = {
		id: 'p1',
		name: 'Promo',
		kind: 'multiplier' as const,
		value: 20000,
		startsAt: null,
		endsAt: null,
		enabled: true,
		maxPoints: null,
		createdAt: 1,
	}
	const bonus = (promotions: (typeof base)[], earned = 25, room = 100_000) =>
		computePromotionBonus({ promotions, earned, occurredAt: 1000, room })

	it('works out a multiplier extra rounded down, and a flat bonus', () => {
		expect(bonus([base])).toMatchObject({ points: 25 })
		expect(bonus([{ ...base, value: 15000 }], 25)).toMatchObject({ points: 12 })
		expect(bonus([{ ...base, kind: 'bonus', value: 7 }])).toMatchObject({
			points: 7,
		})
	})

	it('honours the window (start inclusive, end exclusive) and the enabled flag', () => {
		const at = (p: Partial<typeof base>, t: number) =>
			promotionIsLive({ ...base, ...p }, t)
		expect(at({ startsAt: 1000 }, 999)).toBe(false)
		expect(at({ startsAt: 1000 }, 1000)).toBe(true)
		expect(at({ endsAt: 1000 }, 999)).toBe(true)
		expect(at({ endsAt: 1000 }, 1000)).toBe(false)
		expect(at({ enabled: false }, 1000)).toBe(false)
		expect(promotionIsLive(base, Number.NaN)).toBe(false)
	})

	it('picks the largest bonus, never adds, and breaks a tie by creation', () => {
		const small = { ...base, id: 'a', kind: 'bonus' as const, value: 5 }
		const big = { ...base, id: 'b', kind: 'bonus' as const, value: 40 }
		const tie = { ...big, id: 'c', createdAt: 0 }
		expect(bonus([small, big])).toMatchObject({ id: 'b', points: 40 })
		expect(bonus([big, tie])).toMatchObject({ id: 'c' })
	})

	it('applies the per-event cap and the room, and never goes unsafe', () => {
		expect(bonus([{ ...base, maxPoints: 10 }])).toMatchObject({ points: 10 })
		expect(bonus([base], 25, 3)).toMatchObject({ points: 3 })
		expect(bonus([base], 25, 0)).toBeNull()
		expect(bonus([base], 0)).toBeNull()
		expect(bonus([base], Number.MAX_SAFE_INTEGER, 100_000)).toMatchObject({
			points: 100_000,
		})
		expect(bonus([{ ...base, value: 10000 }])).toBeNull()
		expect(bonus([base], 25, Number.NaN)).toBeNull()
	})

	it('validates the input schema', () => {
		const ok = {
			name: 'x',
			kind: 'multiplier',
			value: 20000,
			startsAt: null,
			endsAt: null,
			enabled: true,
			maxPoints: null,
		}
		expect(loyaltyPromotionInputSchema.safeParse(ok).success).toBe(true)
		for (const bad of [
			{ value: 10000 },
			{ value: 100001 },
			{ kind: 'bonus', value: 100001 },
			{ value: 1.5 },
			{ startsAt: 10, endsAt: 10 },
			{ endsAt: Number.POSITIVE_INFINITY },
			{ name: ' ' },
		]) {
			expect(
				loyaltyPromotionInputSchema.safeParse({ ...ok, ...bad }).success,
			).toBe(false)
		}
	})
})
