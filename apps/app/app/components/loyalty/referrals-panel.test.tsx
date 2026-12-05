// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderStaff } from '#tests/staff-render.tsx'
import { ReferralsPanel } from './referrals-panel.tsx'

type Call = { method: string; url: string; body?: any }

function summary(referrerPoints = 50, refereePoints = 20, extra = {}) {
	return {
		referrals: {
			settings: { referrerPoints, refereePoints },
			pending: 2,
			credited: 3,
			referrerPointsGranted: 150,
			refereePointsGranted: 60,
			...extra,
		},
	}
}

function stub(
	options: { load?: () => Response; save?: (body: any) => Response } = {},
) {
	const calls: Call[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input)
			const method = init?.method ?? 'GET'
			const body: any = init?.body ? JSON.parse(String(init.body)) : undefined
			calls.push({ method, url, body })
			if (!url.endsWith('/referrals'))
				return new Response('{}', { status: 404 })
			if (method === 'PUT') {
				return (
					options.save?.(body) ??
					Response.json(summary(body.referrerPoints, body.refereePoints))
				)
			}
			return options.load?.() ?? Response.json(summary())
		}),
	)
	return calls
}

const props = {
	request: (route: string, init?: RequestInit) =>
		fetch(`https://us.tenant.test/operator/loyalty${route}`, init),
	canUpdate: true,
	unitName: 'points',
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT')

describe('ReferralsPanel', () => {
	it('shows the saved settings and the totals, with no names', async () => {
		stub()
		renderStaff(<ReferralsPanel {...props} />)
		expect(await screen.findByDisplayValue('50')).toBeTruthy()
		expect(screen.getByDisplayValue('20')).toBeTruthy()
		expect(screen.getByText(/Friends rewarded/).textContent).toMatch(
			/Friends rewarded: 3.*first purchase or visit: 2/,
		)
	})

	it('cannot be saved until the saved settings have loaded', async () => {
		const calls = stub({ load: () => new Response('{}', { status: 500 }) })
		renderStaff(<ReferralsPanel {...props} />)
		expect(
			await screen.findByText('Referral settings could not be loaded.'),
		).toBeTruthy()
		const save = screen.getByRole('button', { name: 'Save referrals' })
		expect(save).toBeDisabled()
		fireEvent.click(save)
		expect(puts(calls)).toHaveLength(0)
	})

	it('shows a message on the field and moves focus to it, saving nothing', async () => {
		const calls = stub()
		renderStaff(<ReferralsPanel {...props} />)
		const referrer = await screen.findByDisplayValue('50')
		fireEvent.change(referrer, { target: { value: '12.5' } })
		fireEvent.click(screen.getByRole('button', { name: 'Save referrals' }))
		await waitFor(() =>
			expect(referrer.getAttribute('aria-invalid')).toBe('true'),
		)
		expect(referrer).toHaveFocus()
		expect(screen.getAllByText(/whole number of points from 0/)).toHaveLength(1)
		for (const bad of ['-1', '1e3', '100001', '9999999999999999', '']) {
			fireEvent.change(referrer, { target: { value: bad } })
			fireEvent.click(screen.getByRole('button', { name: 'Save referrals' }))
		}
		expect(puts(calls)).toHaveLength(0)
	})

	it('saves whole numbers and shows what the server stored', async () => {
		const calls = stub({
			save: () => Response.json(summary(7, 3)),
		})
		renderStaff(<ReferralsPanel {...props} />)
		fireEvent.change(await screen.findByDisplayValue('50'), {
			target: { value: ' 8 ' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save referrals' }))
		await waitFor(() => expect(puts(calls)).toHaveLength(1))
		expect(puts(calls)[0]!.body).toEqual({
			referrerPoints: 8,
			refereePoints: 20,
		})
		// The form shows the stored values, not what was typed.
		expect(await screen.findByDisplayValue('7')).toBeTruthy()
		expect(screen.getByDisplayValue('3')).toBeTruthy()
	})

	it('keeps the old values and says so when a save fails', async () => {
		stub({ save: () => new Response('{}', { status: 500 }) })
		renderStaff(<ReferralsPanel {...props} />)
		fireEvent.change(await screen.findByDisplayValue('50'), {
			target: { value: '9' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save referrals' }))
		expect(
			await screen.findByText(/referral settings could not be saved/),
		).toBeTruthy()
		expect(screen.getByDisplayValue('9')).toBeTruthy()
	})

	it('is read only without update permission', async () => {
		stub()
		renderStaff(<ReferralsPanel {...props} canUpdate={false} />)
		const field = await screen.findByDisplayValue('50')
		expect(field).toBeDisabled()
		expect(screen.queryByRole('button', { name: 'Save referrals' })).toBeNull()
	})

	it('keeps the totals visible after both bonuses are set to 0', async () => {
		stub({ load: () => Response.json(summary(0, 0)) })
		renderStaff(<ReferralsPanel {...props} />)
		await screen.findAllByDisplayValue('0')
		expect(screen.getByText(/Friends rewarded: 3/)).toBeTruthy()
	})
})
