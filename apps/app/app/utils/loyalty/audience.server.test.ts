import { describe, expect, it } from 'vitest'
import { readLoyaltyAudienceForm } from './audience.server.ts'

function form(entries: Record<string, string>) {
	const data = new FormData()
	for (const [key, value] of Object.entries(entries)) data.set(key, value)
	return data
}

describe('readLoyaltyAudienceForm', () => {
	it('leaves the stored rule alone when the control was not shown', () => {
		expect(readLoyaltyAudienceForm(form({}))).toEqual({ status: 'untouched' })
	})

	it('removes the rule when every field is empty', () => {
		expect(readLoyaltyAudienceForm(form({ loyaltyAudience: '1' }))).toEqual({
			status: 'set',
			filter: null,
		})
	})

	it('builds a filter from the fields', () => {
		expect(
			readLoyaltyAudienceForm(
				form({
					loyaltyAudience: '1',
					loyaltyTierId: 't1',
					loyaltyMinBalance: '10',
					loyaltyMaxBalance: '50',
					loyaltyMinLifetime: '100',
				}),
			),
		).toEqual({
			status: 'set',
			filter: {
				tierId: 't1',
				minBalance: 10,
				maxBalance: 50,
				minLifetimeEarned: 100,
			},
		})
	})

	it('refuses bad numbers and an inverted range', () => {
		expect(
			readLoyaltyAudienceForm(
				form({ loyaltyAudience: '1', loyaltyMinBalance: '-3' }),
			),
		).toEqual({ status: 'invalid' })
		expect(
			readLoyaltyAudienceForm(
				form({
					loyaltyAudience: '1',
					loyaltyMinBalance: '9',
					loyaltyMaxBalance: '2',
				}),
			),
		).toEqual({ status: 'invalid' })
	})

	describe('editing a saved broadcast', () => {
		it('keeps the stored rule when the fields are unchanged', () => {
			expect(
				readLoyaltyAudienceForm(
					form({
						loyaltyAudience: '1',
						loyaltyInitial: JSON.stringify({ tierId: 't1', minBalance: 5 }),
						loyaltyTierId: 't1',
						loyaltyMinBalance: '5',
					}),
				),
			).toEqual({ status: 'untouched' })
			expect(
				readLoyaltyAudienceForm(
					form({ loyaltyAudience: '1', loyaltyInitial: 'null' }),
				),
			).toEqual({ status: 'untouched' })
		})

		it('replaces or clears it only on an explicit change', () => {
			const initial = JSON.stringify({ minBalance: 5 })
			expect(
				readLoyaltyAudienceForm(
					form({
						loyaltyAudience: '1',
						loyaltyInitial: initial,
						loyaltyMinBalance: '9',
					}),
				),
			).toEqual({ status: 'set', filter: { minBalance: 9 } })
			expect(
				readLoyaltyAudienceForm(
					form({ loyaltyAudience: '1', loyaltyInitial: initial }),
				),
			).toEqual({ status: 'set', filter: null })
		})

		it('keeps an unreadable rule unless it is replaced or explicitly removed', () => {
			const base = { loyaltyAudience: '1', loyaltyInitial: 'invalid' }
			expect(readLoyaltyAudienceForm(form(base))).toEqual({
				status: 'untouched',
			})
			expect(
				readLoyaltyAudienceForm(form({ ...base, loyaltyClear: '1' })),
			).toEqual({ status: 'set', filter: null })
			expect(
				readLoyaltyAudienceForm(form({ ...base, loyaltyMinBalance: '2' })),
			).toEqual({ status: 'set', filter: { minBalance: 2 } })
		})
	})
})
