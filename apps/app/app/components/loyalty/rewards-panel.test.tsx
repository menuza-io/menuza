// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderStaff } from '#tests/staff-render.tsx'
import { MemberRewards, RewardsPanel } from './rewards-panel.tsx'

type Call = { method: string; route: string; body?: any }

const REWARD = {
	id: 'r1',
	name: 'Free drink',
	description: 'Any size',
	pointsCost: 50,
	status: 'active',
	updatedAt: 1,
}
const HELD = {
	id: 'd1',
	customerId: 'c1',
	customerName: 'Ada Lovelace',
	rewardId: 'r1',
	rewardName: 'Free drink',
	points: 50,
	state: 'held' as const,
	initiator: 'operator' as const,
	createdAt: Date.UTC(2026, 2, 4),
	decidedAt: null,
}

function makeRequest(
	handler: (call: Call) => Response | undefined = () => undefined,
	state: { rewards: unknown[]; held: unknown[] } = {
		rewards: [REWARD],
		held: [],
	},
) {
	const calls: Call[] = []
	const request = vi.fn(async (route: string, init?: RequestInit) => {
		const call: Call = {
			method: init?.method ?? 'GET',
			route,
			body: init?.body ? JSON.parse(String(init.body)) : undefined,
		}
		calls.push(call)
		const custom = handler(call)
		if (custom) return custom
		if (route === '/rewards' && call.method === 'GET') {
			return Response.json({ rewards: state.rewards })
		}
		if (route.startsWith('/redemptions?')) {
			return Response.json({
				redemptions: state.held,
				total: state.held.length,
				page: 1,
				limit: 25,
			})
		}
		return new Response('{}', { status: 404 })
	})
	return { request, calls }
}

afterEach(cleanup)

/** A request whose answer never arrives. */
function lose(): never {
	throw new Error('network')
}

function renderPanel(
	request: ReturnType<typeof makeRequest>['request'],
	options: { canUpdate?: boolean; onChanged?: () => void } = {},
) {
	renderStaff(
		<RewardsPanel
			request={request}
			canUpdate={options.canUpdate ?? true}
			unitName="points"
			onChanged={options.onChanged ?? (() => {})}
		/>,
	)
}

describe('RewardsPanel', () => {
	it('lists rewards and the redemptions waiting for approval', async () => {
		const { request } = makeRequest(undefined, {
			rewards: [REWARD],
			held: [HELD],
		})
		renderPanel(request)
		expect(await screen.findByText('Free drink')).toBeTruthy()
		expect(screen.getByText('Any size')).toBeTruthy()
		expect(await screen.findByText(/Waiting for approval \(1\)/)).toBeTruthy()
		expect(screen.getByRole('button', { name: /^Confirm/ })).toBeTruthy()
	})

	it('hides the write controls without update access', async () => {
		const { request } = makeRequest(undefined, {
			rewards: [REWARD],
			held: [HELD],
		})
		renderPanel(request, { canUpdate: false })
		await screen.findByText('Free drink')
		expect(screen.queryByRole('button', { name: 'Add reward' })).toBeNull()
		expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull()
		expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull()
	})

	it('marks each invalid field, focuses the first and sends nothing', async () => {
		const { request, calls } = makeRequest()
		renderPanel(request)
		fireEvent.click(await screen.findByRole('button', { name: 'Add reward' }))
		fireEvent.change(await screen.findByLabelText('Cost'), {
			target: { value: '1e3x' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save reward' }))
		const name = screen.getByLabelText('Name')
		expect(name.getAttribute('aria-invalid')).toBe('true')
		expect(name.getAttribute('aria-describedby')).toContain('-error')
		expect(screen.getByLabelText('Cost').getAttribute('aria-invalid')).toBe(
			'true',
		)
		expect(name).toHaveFocus()
		expect(calls.some((c) => c.method === 'POST')).toBe(false)
	})

	it('creates a reward with the typed values', async () => {
		const { request, calls } = makeRequest((call) =>
			call.method === 'POST' && call.route === '/rewards'
				? Response.json(
						{
							reward: {
								...REWARD,
								id: 'r2',
								name: 'Sticker',
								pointsCost: 5,
							},
						},
						{ status: 201 },
					)
				: undefined,
		)
		renderPanel(request)
		fireEvent.click(await screen.findByRole('button', { name: 'Add reward' }))
		fireEvent.change(await screen.findByLabelText('Name'), {
			target: { value: ' Sticker ' },
		})
		fireEvent.change(screen.getByLabelText('Cost'), { target: { value: '5' } })
		fireEvent.click(screen.getByRole('button', { name: 'Save reward' }))
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
				id: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
				name: 'Sticker',
				description: null,
				pointsCost: 5,
				status: 'active',
			}),
		)
		await waitFor(() =>
			expect(screen.queryByRole('button', { name: 'Save reward' })).toBeNull(),
		)
	})

	it('edits an existing reward with PUT and shows a server error', async () => {
		const { request, calls } = makeRequest((call) =>
			call.method === 'PUT'
				? Response.json({ error: 'reward_not_found' }, { status: 404 })
				: undefined,
		)
		renderPanel(request)
		fireEvent.click(
			await screen.findByRole('button', { name: 'Edit Free drink' }),
		)
		fireEvent.change(await screen.findByLabelText('Cost'), {
			target: { value: '60' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save reward' }))
		expect(
			await screen.findByText('That reward no longer exists.'),
		).toBeTruthy()
		expect(calls.find((c) => c.method === 'PUT')).toMatchObject({
			route: '/rewards/r1',
			body: { pointsCost: 60 },
		})
	})

	it('confirms and cancels a held redemption and reloads', async () => {
		const decided = { ...HELD, state: 'confirmed', decidedAt: 5 }
		const { request, calls } = makeRequest(
			(call) =>
				call.route.startsWith('/redemptions/')
					? Response.json({
							redemption: decided,
							balance: 10,
							replayed: false,
						})
					: undefined,
			{ rewards: [REWARD], held: [HELD] },
		)
		const onChanged = vi.fn()
		renderPanel(request, { onChanged })
		fireEvent.click(await screen.findByRole('button', { name: /^Confirm/ }))
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
		expect(calls.some((c) => c.route === '/redemptions/d1/confirm')).toBe(true)
		fireEvent.click(screen.getByRole('button', { name: /^Cancel/ }))
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))
		expect(calls.some((c) => c.route === '/redemptions/d1/cancel')).toBe(true)
	})

	it('explains a decision that lost the race', async () => {
		const { request } = makeRequest(
			(call) =>
				call.route.startsWith('/redemptions/')
					? Response.json({ error: 'redemption_decided' }, { status: 409 })
					: undefined,
			{ rewards: [REWARD], held: [HELD] },
		)
		renderPanel(request)
		fireEvent.click(await screen.findByRole('button', { name: /^Confirm/ }))
		expect(await screen.findByText(/already decided/)).toBeTruthy()
	})

	it('offers a retry when the catalog cannot load', async () => {
		const request = vi.fn(async () => new Response('{}', { status: 500 }))
		renderPanel(request)
		expect(await screen.findByText('Rewards could not be loaded.')).toBeTruthy()
	})
})

describe('RewardsPanel paging and ids', () => {
	it('shows more held redemptions with a page request', async () => {
		const pages: string[] = []
		const request = vi.fn(async (route: string) => {
			if (route === '/rewards') return Response.json({ rewards: [REWARD] })
			pages.push(route)
			const page = Number(new URL(`http://x${route}`).searchParams.get('page'))
			return Response.json({
				redemptions: [
					{ ...HELD, id: `d${page}`, customerName: `Cust ${page}` },
				],
				total: 2,
				page,
				limit: 1,
			})
		})
		renderPanel(request)
		fireEvent.click(await screen.findByRole('button', { name: /Show more/ }))
		expect(await screen.findByText(/Cust 2/)).toBeTruthy()
		expect(screen.getByText(/Cust 1/)).toBeTruthy()
		expect(pages).toContain('/redemptions?state=held&page=2')
		expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull()
	})

	it('names each action by reward and customer', async () => {
		const { request } = makeRequest(undefined, {
			rewards: [REWARD],
			held: [HELD],
		})
		renderPanel(request)
		expect(
			await screen.findByRole('button', {
				name: 'Confirm Free drink for Ada Lovelace',
			}),
		).toBeTruthy()
	})

	it('sends one client id for a create and reuses it on retry', async () => {
		let fail = true
		const { request, calls } = makeRequest((call) =>
			call.method === 'POST'
				? fail
					? new Response('{}', { status: 500 })
					: Response.json({ reward: REWARD }, { status: 200 })
				: undefined,
		)
		renderPanel(request)
		fireEvent.click(await screen.findByRole('button', { name: 'Add reward' }))
		fireEvent.change(await screen.findByLabelText('Name'), {
			target: { value: 'Mug' },
		})
		fireEvent.change(screen.getByLabelText('Cost'), { target: { value: '9' } })
		fireEvent.click(screen.getByRole('button', { name: 'Save reward' }))
		await screen.findByText('The reward could not be saved. Try again.')
		fail = false
		fireEvent.click(screen.getByRole('button', { name: 'Save reward' }))
		await waitFor(() =>
			expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2),
		)
		const ids = calls.filter((c) => c.method === 'POST').map((c) => c.body.id)
		expect(ids[0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
		expect(ids[1]).toBe(ids[0])
	})
})

describe('MemberRewards', () => {
	const baseProps = {
		customerId: 'c1',
		unitName: 'points',
		canUpdate: true,
		programOn: true,
		redemptions: [] as any[],
	}

	async function choose(label: string) {
		fireEvent.click(await screen.findByRole('combobox'))
		fireEvent.click(await screen.findByRole('option', { name: label }))
	}

	it('holds the points for a chosen reward', async () => {
		const { request, calls } = makeRequest((call) =>
			call.method === 'POST'
				? Response.json(
						{ redemption: HELD, balance: 20, replayed: false },
						{ status: 201 },
					)
				: undefined,
		)
		const onChanged = vi.fn()
		renderStaff(
			<MemberRewards
				{...baseProps}
				balance={70}
				request={request}
				onChanged={onChanged}
			/>,
		)
		await choose('Free drink (50)')
		fireEvent.click(screen.getByRole('button', { name: 'Hold the points' }))
		await waitFor(() => expect(onChanged).toHaveBeenCalled())
		const post = calls.find((c) => c.method === 'POST')
		expect(post?.route).toBe('/members/c1/redemptions')
		expect(post?.body.rewardId).toBe('r1')
		expect(post?.body.idempotencyKey).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
	})

	it('reuses the key after a failed attempt', async () => {
		let fail = true
		const { request, calls } = makeRequest((call) =>
			call.method === 'POST'
				? fail
					? new Response('{}', { status: 500 })
					: Response.json(
							{ redemption: HELD, balance: 20, replayed: true },
							{ status: 200 },
						)
				: undefined,
		)
		renderStaff(
			<MemberRewards
				{...baseProps}
				balance={70}
				request={request}
				onChanged={() => {}}
			/>,
		)
		await choose('Free drink (50)')
		fireEvent.click(screen.getByRole('button', { name: 'Hold the points' }))
		expect(
			await screen.findByText('The reward could not be redeemed. Try again.'),
		).toBeTruthy()
		fail = false
		fireEvent.click(screen.getByRole('button', { name: 'Hold the points' }))
		await waitFor(() =>
			expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2),
		)
		const keys = calls
			.filter((c) => c.method === 'POST')
			.map((c) => c.body.idempotencyKey)
		expect(keys[0]).toBe(keys[1])
	})

	it('blocks a reward the balance cannot cover', async () => {
		const { request } = makeRequest()
		renderStaff(
			<MemberRewards
				{...baseProps}
				balance={10}
				request={request}
				onChanged={() => {}}
			/>,
		)
		await choose('Free drink (50)')
		expect(
			screen
				.getByRole('button', { name: 'Hold the points' })
				.hasAttribute('disabled'),
		).toBe(true)
		expect(screen.getByText(/Not enough points/)).toBeTruthy()
	})

	it('lists redemptions and decides a held one', async () => {
		const { request, calls } = makeRequest((call) =>
			call.route.startsWith('/redemptions/')
				? Response.json({
						redemption: { ...HELD, state: 'cancelled' },
						balance: 70,
						replayed: false,
					})
				: undefined,
		)
		const onChanged = vi.fn()
		renderStaff(
			<MemberRewards
				{...baseProps}
				balance={20}
				redemptions={[HELD, { ...HELD, id: 'd2', state: 'confirmed' }]}
				request={request}
				onChanged={onChanged}
			/>,
		)
		expect(await screen.findByText(/Confirmed/)).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: /^Cancel/ }))
		await waitFor(() => expect(onChanged).toHaveBeenCalled())
		expect(calls.some((c) => c.route === '/redemptions/d1/cancel')).toBe(true)
	})

	it('reloads after a lost answer so an existing hold shows', async () => {
		const { request } = makeRequest((call) =>
			call.method === 'POST' ? lose() : undefined,
		)
		const onChanged = vi.fn()
		renderStaff(
			<MemberRewards
				{...baseProps}
				balance={70}
				request={request}
				onChanged={onChanged}
			/>,
		)
		await choose('Free drink (50)')
		fireEvent.click(screen.getByRole('button', { name: 'Hold the points' }))
		await waitFor(() => expect(onChanged).toHaveBeenCalled())
	})

	it('says why the button is off while the program is paused', async () => {
		const { request } = makeRequest()
		renderStaff(
			<MemberRewards
				{...baseProps}
				programOn={false}
				balance={70}
				request={request}
				onChanged={() => {}}
			/>,
		)
		await choose('Free drink (50)')
		expect(screen.getByText(/The program is paused, so points/)).toBeTruthy()
	})

	it('is read-only without update access', async () => {
		const { request } = makeRequest()
		renderStaff(
			<MemberRewards
				{...baseProps}
				canUpdate={false}
				balance={100}
				redemptions={[HELD]}
				request={request}
				onChanged={() => {}}
			/>,
		)
		await screen.findByText(/Free drink/)
		expect(screen.queryByRole('combobox')).toBeNull()
		expect(screen.queryByRole('button', { name: /^Confirm/ })).toBeNull()
	})
})
