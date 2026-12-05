// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderStaff } from '#tests/staff-render.tsx'
import { LoyaltyPage } from './loyalty-page.tsx'

type Call = { method: string; url: string; body?: any; auth: string | null }

const ENTRY = {
	id: 'e1',
	points: 20,
	balanceAfter: 20,
	type: 'adjustment',
	reason: 'goodwill',
	source: null,
	createdAt: Date.UTC(2026, 2, 4),
}

const PROGRAM = {
	unitLabel: 'points',
	earnMethod: 'spend',
	earnPoints: 1,
	earnPerMinor: 100,
	currency: 'USD',
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
	expiryMonths: null,
	updatedAt: 1,
}

/** The rewards, tiers, promotions and referrals panels' reads, for tests that stub fetch by hand. */
function catalogRoutes(url: string): Response | null {
	if (url.endsWith('/tiers')) return Response.json({ tiers: [] })
	if (url.endsWith('/promotions')) return Response.json({ promotions: [] })
	if (url.endsWith('/referrals'))
		return Response.json({
			referrals: {
				settings: { referrerPoints: 0, refereePoints: 0 },
				pending: 0,
				credited: 0,
				referrerPointsGranted: 0,
				refereePointsGranted: 0,
			},
		})
	if (url.endsWith('/expiry'))
		return Response.json({ expiry: { months: null } })
	if (url.endsWith('/rewards')) return Response.json({ rewards: [] })
	if (url.includes('/redemptions?')) {
		return Response.json({ redemptions: [], total: 0, page: 1, limit: 25 })
	}
	return null
}

function stub(
	options: {
		status?: 'paused' | 'active'
		program?: Record<string, unknown>
		welcome?: () => Response
		adjust?: () => Response
		members?: unknown[]
		rewards?: unknown[]
		held?: unknown[]
		total?: number
	} = {},
) {
	const calls: Call[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input)
			const method = init?.method ?? 'GET'
			const headers = init?.headers as Record<string, string> | undefined
			calls.push({
				method,
				url,
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
				auth: headers?.Authorization ?? null,
			})
			if (url.endsWith('/tiers')) return Response.json({ tiers: [] })
			if (url.endsWith('/promotions')) {
				return Response.json({ promotions: [] })
			}
			if (url.endsWith('/referrals'))
				return Response.json({
					referrals: {
						settings: { referrerPoints: 0, refereePoints: 0 },
						pending: 0,
						credited: 0,
						referrerPointsGranted: 0,
						refereePointsGranted: 0,
					},
				})
			if (url.endsWith('/expiry')) {
				return Response.json({ expiry: { months: null } })
			}
			if (url.endsWith('/rewards')) {
				return Response.json({ rewards: options.rewards ?? [] })
			}
			if (url.includes('/redemptions?')) {
				return Response.json({
					redemptions: options.held ?? [],
					total: (options.held ?? []).length,
					page: 1,
					limit: 25,
				})
			}
			if (url.endsWith('/program')) {
				return Response.json({
					program: {
						...PROGRAM,
						status: options.status ?? 'active',
						...options.program,
					},
				})
			}
			if (url.includes('/welcome')) {
				return (
					options.welcome?.() ??
					Response.json(
						{ balance: 70, replayed: false, entry: { ...ENTRY, points: 50 } },
						{ status: 201 },
					)
				)
			}
			if (url.includes('/adjust')) {
				return (
					options.adjust?.() ??
					Response.json(
						{ balance: 30, replayed: false, entry: { ...ENTRY, points: 10 } },
						{ status: 201 },
					)
				)
			}
			if (url.includes('/members/c1')) {
				return Response.json({
					member: {
						customerId: 'c1',
						name: 'Ada Lovelace',
						phone: '+15550001',
						balance: 20,
						lifetimeEarned: 20,
						tier: 'Silver',
						tierStanding: {
							current: { name: 'Silver', multiplierBp: 15000 },
							next: { name: 'Gold', threshold: 500, pointsToGo: 480 },
						},
						history: [ENTRY],
						redemptions: [],
					},
				})
			}
			if (url.includes('/members')) {
				return Response.json({
					members: options.members ?? [
						{
							customerId: 'c1',
							name: 'Ada Lovelace',
							phone: '+15550001',
							balance: 20,
							lifetimeEarned: 20,
							tier: 'Silver',
						},
					],
					total: options.total ?? 1,
					page: 1,
					limit: 25,
				})
			}
			return new Response('{}', { status: 404 })
		}),
	)
	return calls
}

const props = {
	jwt: 'tok',
	tenantApiUrl: 'https://us.tenant.test',
	canUpdate: true,
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

describe('LoyaltyPage', () => {
	it('lists customers with balances and sends the operator token', async () => {
		const calls = stub()
		renderStaff(<LoyaltyPage {...props} />)
		expect(await screen.findByText('Ada Lovelace')).toBeTruthy()
		expect(screen.getByText('20')).toBeTruthy()
		expect(calls.every((c) => c.auth === 'Bearer tok')).toBe(true)
		expect(
			calls.every((c) =>
				c.url.startsWith('https://us.tenant.test/operator/loyalty'),
			),
		).toBe(true)
	})

	it('saves the program with the chosen state', async () => {
		const calls = stub({ status: 'paused' })
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		fireEvent.click(screen.getByRole('button', { name: 'Save' }))
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
				status: 'paused',
				unitLabel: 'points',
				earnMethod: 'spend',
				earnPoints: 1,
				earnPerMinor: 100,
				currency: 'USD',
				minimumSpendMinor: 0,
				timeZone: 'UTC',
				welcomePoints: 0,
			}),
		)
	})

	it('saves an edited earning rule and welcome bonus', async () => {
		const calls = stub()
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		fireEvent.change(screen.getByLabelText(/Points earned/), {
			target: { value: '2' },
		})
		fireEvent.change(screen.getByLabelText(/Currency/), {
			target: { value: 'eur' },
		})
		fireEvent.change(screen.getByLabelText(/Welcome bonus/), {
			target: { value: '50' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save' }))
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({
				earnPoints: 2,
				currency: 'EUR',
				welcomePoints: 50,
			}),
		)
	})

	it('does not send a spend rule without a currency', async () => {
		const calls = stub({ program: { currency: null } })
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		fireEvent.click(screen.getByRole('button', { name: 'Save' }))
		expect(await screen.findByText(/Fix the highlighted fields/)).toBeTruthy()
		expect(calls.some((c) => c.method === 'PUT')).toBe(false)
	})

	it('gives the welcome bonus from the customer window', async () => {
		const calls = stub({ program: { welcomePoints: 50 } })
		renderStaff(<LoyaltyPage {...props} />)
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		fireEvent.click(
			await screen.findByRole('button', { name: /Give the welcome bonus/ }),
		)
		await waitFor(() =>
			expect(
				calls.find((c) => c.url.includes('/members/c1/welcome'))?.method,
			).toBe('POST'),
		)
	})

	it('adjusts a balance with a stable idempotency key and shows history', async () => {
		const calls = stub()
		renderStaff(<LoyaltyPage {...props} />)
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		expect(await screen.findByText('+20')).toBeTruthy()
		const save = screen.getByRole('button', { name: 'Save change' })
		expect(save).toBeDisabled()
		fireEvent.change(screen.getByLabelText(/Points to add or remove/), {
			target: { value: '10' },
		})
		fireEvent.click(save)
		await waitFor(() => {
			const post = calls.find((c) => c.method === 'POST')
			expect(post?.url).toContain('/members/c1/adjust')
			expect(post?.body).toMatchObject({ points: 10, reason: 'goodwill' })
			expect(post?.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
		})
	})

	it('refuses zero, decimals and amounts above the limit before sending', async () => {
		const calls = stub()
		renderStaff(<LoyaltyPage {...props} />)
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		const input = await screen.findByLabelText(/Points to add or remove/)
		const save = screen.getByRole('button', { name: 'Save change' })
		for (const value of [
			'0',
			'1.5',
			'abc',
			'100001',
			'',
			'0x10',
			'1e2',
			'+5',
			' ',
		]) {
			fireEvent.change(input, { target: { value } })
			expect(save).toBeDisabled()
		}
		fireEvent.change(input, { target: { value: '-5' } })
		expect(save).toBeEnabled()
		expect(calls.some((c) => c.method === 'POST')).toBe(false)
	})

	it('explains a refused change in words', async () => {
		stub({
			adjust: () =>
				Response.json({ error: 'insufficient_balance' }, { status: 409 }),
		})
		renderStaff(<LoyaltyPage {...props} />)
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		fireEvent.change(await screen.findByLabelText(/Points to add or remove/), {
			target: { value: '-50' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save change' }))
		expect(
			await screen.findByText('That would take the balance below zero.'),
		).toBeTruthy()
	})

	it('blocks changes while the program is paused', async () => {
		stub({ status: 'paused' })
		renderStaff(<LoyaltyPage {...props} />)
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		expect(
			await screen.findByText(/The program is paused\. Turn it on to change/),
		).toBeTruthy()
		fireEvent.change(await screen.findByLabelText(/Points to add or remove/), {
			target: { value: '5' },
		})
		expect(screen.getByRole('button', { name: 'Save change' })).toBeDisabled()
	})

	it('is read-only without update rights', async () => {
		stub()
		renderStaff(<LoyaltyPage {...props} canUpdate={false} />)
		await screen.findByText('Ada Lovelace')
		expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: 'History' }))
		expect(await screen.findByText('+20')).toBeTruthy()
		expect(screen.queryByLabelText(/Points to add or remove/)).toBeNull()
	})

	it('shows a retryable error when the list cannot load', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}', { status: 500 })),
		)
		renderStaff(<LoyaltyPage {...props} />)
		expect(
			await screen.findByText('Customers could not be loaded.'),
		).toBeTruthy()
		// Program, rewards, tiers, expiry, promotions, referrals and customers each
		// offer a retry.
		expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(7)
	})

	it('does not let the form save defaults when the program failed to load', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input)
				const catalog = catalogRoutes(url)
				if (catalog) return catalog
				if (url.endsWith('/program')) return new Response('{}', { status: 500 })
				return Response.json({ members: [], total: 0, page: 1, limit: 25 })
			}),
		)
		renderStaff(<LoyaltyPage {...props} />)
		expect(
			await screen.findByText(/The program could not be loaded/),
		).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
		expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
	})

	it('keeps the newest search result when an older answer arrives late', async () => {
		const row = (customerId: string, name: string) => ({
			customerId,
			name,
			phone: null,
			balance: 0,
			lifetimeEarned: 0,
			tier: null,
		})
		let releaseSlow: () => void = () => {}
		const slow = new Promise<void>((resolve) => {
			releaseSlow = resolve
		})
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input)
				const catalog = catalogRoutes(url)
				if (catalog) return catalog
				if (url.endsWith('/program')) {
					return Response.json({
						program: { ...PROGRAM, status: 'active' },
					})
				}
				const members = (...rows: unknown[]) =>
					Response.json({
						members: rows,
						total: rows.length,
						page: 1,
						limit: 25,
					})
				if (url.includes('search=slow')) {
					await slow
					return members(row('s', 'Slow Result'))
				}
				if (url.includes('search=fast')) return members(row('f', 'Fast Result'))
				return members(row('a', 'Everyone'))
			}),
		)
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Everyone')
		const box = screen.getByLabelText('Search customers')
		const submit = screen.getByRole('button', { name: 'Search' })
		fireEvent.change(box, { target: { value: 'slow' } })
		fireEvent.click(submit)
		fireEvent.change(box, { target: { value: 'fast' } })
		fireEvent.click(submit)
		expect(await screen.findByText('Fast Result')).toBeTruthy()
		releaseSlow()
		await new Promise((resolve) => setTimeout(resolve, 20))
		expect(screen.queryByText('Slow Result')).toBeNull()
		expect(screen.getByText('Fast Result')).toBeTruthy()
	})

	it('does not flash the empty state while retrying a failed list', async () => {
		let fail = true
		// The retry's answer is held until the test lets it go, so the check for
		// a flashed empty state does not depend on how fast the machine is.
		let release: () => void = () => {}
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input)
				const catalog = catalogRoutes(url)
				if (catalog) return catalog
				if (url.endsWith('/program')) {
					return Response.json({
						program: { ...PROGRAM, status: 'active' },
					})
				}
				if (fail) return new Response('{}', { status: 500 })
				await gate
				return Response.json({ members: [], total: 0, page: 1, limit: 25 })
			}),
		)
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Customers could not be loaded.')
		fail = false
		fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
		await waitFor(() =>
			expect(screen.queryByText('Customers could not be loaded.')).toBeNull(),
		)
		expect(screen.queryByText('No customers found')).toBeNull()
		release()
		expect(await screen.findByText('No customers found')).toBeTruthy()
	})

	it('offers the saved welcome bonus, not the unsaved draft', async () => {
		stub({ program: { welcomePoints: 50 } })
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		fireEvent.change(screen.getByLabelText(/Welcome bonus/), {
			target: { value: '999' },
		})
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		expect(
			await screen.findByRole('button', { name: /welcome bonus \(50\)/i }),
		).toBeTruthy()
	})

	it('hides the welcome button when none is saved, even with a draft', async () => {
		stub()
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		fireEvent.change(screen.getByLabelText(/Welcome bonus/), {
			target: { value: '20' },
		})
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		await screen.findByText('+20')
		expect(
			screen.queryByRole('button', { name: /Give the welcome/ }),
		).toBeNull()
	})

	it('marks the invalid field and sends nothing', async () => {
		const calls = stub()
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		const points = screen.getByLabelText(/Points earned/)
		fireEvent.change(points, { target: { value: 'abc' } })
		fireEvent.click(screen.getByRole('button', { name: 'Save' }))
		expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0)
		await waitFor(() =>
			expect(points.getAttribute('aria-invalid')).toBe('true'),
		)
		expect(points).toHaveFocus()
		expect(calls.some((c) => c.method === 'PUT')).toBe(false)
	})

	it('saves a visit rule even when hidden spend fields hold out-of-range values', async () => {
		const calls = stub({
			program: { earnMethod: 'visit', earnPerMinor: 0, minimumSpendMinor: -5 },
		})
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		fireEvent.click(screen.getByRole('button', { name: 'Save' }))
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({
				earnMethod: 'visit',
				earnPerMinor: 100,
				minimumSpendMinor: 0,
			}),
		)
	})

	it('blocks the welcome action when the saved program is paused, even if the draft is on', async () => {
		stub({ status: 'paused', program: { welcomePoints: 50 } })
		renderStaff(<LoyaltyPage {...props} />)
		await screen.findByText('Ada Lovelace')
		fireEvent.click(screen.getByRole('combobox', { name: /^Program/ }))
		fireEvent.click(await screen.findByRole('option', { name: 'On' }))
		fireEvent.click(await screen.findByRole('button', { name: 'Adjust' }))
		const button = await screen.findByRole('button', {
			name: /welcome bonus \(50\)/i,
		})
		expect(button).toBeDisabled()
	})
})
