import { act, screen, waitFor } from '@testing-library/react-native'
import { AppState } from 'react-native'
import { ProfileScreen } from '../profile/profile-screen'
import {
	makeApp,
	ORGANIZATION,
	PROFILE,
	renderWithStore,
	SIGNED_IN,
} from '@/test/app-harness'

const WALLET = {
	wallet: {
		program: { status: 'active', unitLabel: 'points' },
		balance: 120,
		lifetimeEarned: 300,
		redemptions: [
			{
				id: 'r1',
				rewardId: 'w1',
				rewardName: 'Free coffee',
				points: 50,
				state: 'held',
			},
		],
		tier: {
			current: { name: 'Silver', multiplierBp: 15000 },
			next: { name: 'Gold', threshold: 500, pointsToGo: 200 },
		},
		expiry: null,
	},
}

async function profile(routes: Parameters<typeof makeApp>[0]) {
	const app = makeApp(
		{
			'/resources/sites': { json: ORGANIZATION },
			'/auth/me': { json: PROFILE },
			...routes,
		},
		{ tokens: SIGNED_IN },
	)
	await app.store.start()
	await waitFor(() =>
		expect(app.store.getSnapshot().profileStatus).toBe('loaded'),
	)
	renderWithStore(app.store, <ProfileScreen />)
	return app
}

describe('LoyaltyCard', () => {
	it('shows the balance, tier and held rewards', async () => {
		await profile({ '/loyalty/wallet': { json: WALLET } })
		expect(await screen.findByText('120 points')).toBeTruthy()
		expect(screen.getByText('Tier: Silver')).toBeTruthy()
		expect(screen.getByText('200 more to reach Gold')).toBeTruthy()
		expect(screen.getByText('Free coffee (50)')).toBeTruthy()
	})

	it('shows nothing when loyalty is off', async () => {
		await profile({
			'/loyalty/wallet': {
				status: 404,
				raw: '{"error":"loyalty_unavailable"}',
			},
		})
		await screen.findByText('Your profile')
		expect(screen.queryByTestId('loyalty-card')).toBeNull()
	})

	it('describes the next batch to expire, with its own count', async () => {
		await profile({
			'/loyalty/wallet': {
				json: {
					wallet: {
						...WALLET.wallet,
						expiry: {
							months: 12,
							nextExpiryAt: Date.UTC(2030, 0, 15, 12),
							nextExpiryPoints: 40,
							expiringWithin30d: 70,
						},
					},
				},
			},
		})
		expect(await screen.findByText(/^40 points expire on /)).toBeTruthy()
	})

	it('reads the wallet again when the app returns to the foreground', async () => {
		const handlers: Array<(status: string) => void> = []
		const spy = jest
			.spyOn(AppState, 'addEventListener')
			.mockImplementation((_type, listener) => {
				handlers.push(listener as (status: string) => void)
				return { remove: () => {} } as never
			})
		let calls = 0
		await profile({
			'/loyalty/wallet': () => {
				calls += 1
				return { json: WALLET }
			},
		})
		await screen.findByText('120 points')
		const before = calls
		for (const handler of handlers) handler('active')
		await waitFor(() => expect(calls).toBeGreaterThan(before))
		spy.mockRestore()
	})

	it('keeps the wallet on screen when a foreground refresh fails', async () => {
		const handlers: Array<(status: string) => void> = []
		const spy = jest
			.spyOn(AppState, 'addEventListener')
			.mockImplementation((_type, listener) => {
				handlers.push(listener as (status: string) => void)
				return { remove: () => {} } as never
			})
		let calls = 0
		await profile({
			'/loyalty/wallet': () => {
				calls += 1
				return calls === 1
					? { json: WALLET }
					: { status: 500, raw: '{"error":"boom"}' }
			},
		})
		await screen.findByText('120 points')
		for (const handler of handlers) handler('active')
		await waitFor(() => expect(calls).toBeGreaterThan(1))
		expect(screen.getByText('120 points')).toBeTruthy()
		spy.mockRestore()
	})

	it('hides the card when a refresh says loyalty is no longer offered', async () => {
		const handlers: Array<(status: string) => void> = []
		const spy = jest
			.spyOn(AppState, 'addEventListener')
			.mockImplementation((_type, listener) => {
				handlers.push(listener as (status: string) => void)
				return { remove: () => {} } as never
			})
		let calls = 0
		await profile({
			'/loyalty/wallet': () => {
				calls += 1
				return calls === 1
					? { json: WALLET }
					: { status: 404, raw: '{"error":"loyalty_unavailable"}' }
			},
		})
		await screen.findByText('120 points')
		const returnToForeground = async () => {
			for (const handler of handlers) handler('active')
			await new Promise((resolve) => setTimeout(resolve, 50))
		}
		await act(returnToForeground)
		expect(screen.queryByText('120 points')).toBeNull()
		spy.mockRestore()
	})
})
