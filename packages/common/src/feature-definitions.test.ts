import { describe, expect, it } from 'vitest'
import {
	isAnnouncedFor,
	isLabsEligibleFlag,
	isLabsOfferedTo,
	isNeverSelfService,
	parseStringList,
} from './feature-definitions.ts'

describe('flags that can be offered in Labs (#322)', () => {
	it('accepts an ordinary product flag', () => {
		expect(isLabsEligibleFlag('ordering.upsell')).toBe(true)
		expect(isLabsEligibleFlag('marketing.calendar')).toBe(true)
	})

	it('never offers payments, billing, residency, secrets, accounts or platform flags', () => {
		for (const key of [
			'reservations.payments',
			'billing.per_location',
			'payments.mock',
			'account.test',
			'tenant.data_region',
			'jobs.seat_reconcile.cursor',
			'security.csrf',
			'sso.enforce',
			'reservations.platform_fee_bp',
			'ordering.refund_review',
			'media.api_token',
		]) {
			expect(isNeverSelfService(key), key).toBe(true)
			expect(isLabsEligibleFlag(key), key).toBe(false)
		}
	})

	it('never offers a module: those are switched on the Apps page', () => {
		expect(isLabsEligibleFlag('loyalty.enabled')).toBe(false)
		expect(isLabsEligibleFlag('reservations.waitlist')).toBe(false)
	})

	it('refuses a malformed key', () => {
		for (const key of [
			'',
			'nodot',
			'Upper.case',
			'a b.c',
			`a.${'x'.repeat(100)}`,
		]) {
			expect(isLabsEligibleFlag(key), key).toBe(false)
		}
	})
})

describe('who a preview is offered to', () => {
	const definition = {
		key: 'ordering.upsell',
		labs: true,
		labsScope: 'organization',
		labsPlans: null,
		labsRegions: null,
		labsWithdrawnAt: null,
	}
	it('is offered to everyone when Admin chose no plan or region', () => {
		expect(
			isLabsOfferedTo(definition, { planSlug: null, dataRegion: 'ksa' }),
		).toBe(true)
	})
	it('respects the plans and regions Admin chose', () => {
		const chosen = {
			...definition,
			labsPlans: JSON.stringify(['plus']),
			labsRegions: JSON.stringify(['us']),
		}
		expect(
			isLabsOfferedTo(chosen, { planSlug: 'plus', dataRegion: 'us' }),
		).toBe(true)
		expect(
			isLabsOfferedTo(chosen, { planSlug: 'base', dataRegion: 'us' }),
		).toBe(false)
		expect(isLabsOfferedTo(chosen, { planSlug: null, dataRegion: 'us' })).toBe(
			false,
		)
		expect(
			isLabsOfferedTo(chosen, { planSlug: 'plus', dataRegion: 'ksa' }),
		).toBe(false)
	})
	it('is not offered when not marked, withdrawn or no longer eligible', () => {
		const org = { planSlug: 'plus' as const, dataRegion: 'us' }
		expect(isLabsOfferedTo({ ...definition, labs: false }, org)).toBe(false)
		expect(
			isLabsOfferedTo({ ...definition, labsWithdrawnAt: new Date() }, org),
		).toBe(false)
		expect(
			isLabsOfferedTo({ ...definition, key: 'billing.per_location' }, org),
		).toBe(false)
	})
})

describe('who sees the request page (#323)', () => {
	const announced = {
		announced: true,
		announcedReason: 'rollout',
		announcedRegions: null,
	}
	it('shows an announced feature that is not open', () => {
		expect(
			isAnnouncedFor(announced, { dataRegion: 'us', available: false }),
		).toBe(true)
	})
	it('hides it once the feature is open for the organization', () => {
		expect(
			isAnnouncedFor(announced, { dataRegion: 'us', available: true }),
		).toBe(false)
	})
	it('hides an unannounced feature', () => {
		expect(
			isAnnouncedFor(
				{ ...announced, announced: false },
				{ dataRegion: 'us', available: false },
			),
		).toBe(false)
	})
	it('a region page shows only in the regions it is for', () => {
		const regional = { ...announced, announcedRegions: JSON.stringify(['ksa']) }
		expect(
			isAnnouncedFor(regional, { dataRegion: 'ksa', available: false }),
		).toBe(true)
		expect(
			isAnnouncedFor(regional, { dataRegion: 'us', available: false }),
		).toBe(false)
	})
})

describe('parseStringList', () => {
	it('reads a JSON list and treats anything else as no list', () => {
		expect(parseStringList('["a","b"]')).toEqual(['a', 'b'])
		expect(parseStringList('[]')).toBeNull()
		expect(parseStringList('nope')).toBeNull()
		expect(parseStringList(null)).toBeNull()
		expect(parseStringList('{"a":1}')).toBeNull()
	})
})
