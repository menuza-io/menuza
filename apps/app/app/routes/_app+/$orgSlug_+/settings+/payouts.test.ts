import { db, eq, Organization } from '@repo/database'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	createAuthenticatedRequest,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { loader } from './payouts.tsx'

const providerMocks = vi.hoisted(() => ({
	fetchSnapshot: vi.fn(),
	mockEnabled: { value: false },
	rateAllowed: { value: true },
}))

vi.mock(import('@repo/payments'), async (importOriginal) => ({
	...(await importOriginal()),
	fetchStripeConnectPayoutsSnapshot: providerMocks.fetchSnapshot,
}))
vi.mock(
	import('#app/utils/payments-mock/gate.server.ts'),
	async (importOriginal) => ({
		...(await importOriginal()),
		getPaymentsMockStatus: () => ({
			enabled: providerMocks.mockEnabled.value,
			stripe: providerMocks.mockEnabled.value,
			checkout: false,
		}),
	}),
)

vi.mock(import('#app/utils/rate-limit.server.ts'), async (importOriginal) => {
	const actual = await importOriginal()
	return {
		...actual,
		checkRateLimit: async (
			...args: Parameters<typeof actual.checkRateLimit>
		) =>
			providerMocks.rateAllowed.value
				? actual.checkRateLimit(...args)
				: { allowed: false, remaining: 0, resetAt: new Date() },
	}
})

async function load(
	role: 'admin' | 'member' | 'viewer' | 'guest',
	patch?: Partial<typeof Organization.$inferInsert>,
) {
	const { organization, cookie } = await setupTestOrgWithUser(role)
	if (patch) {
		await db
			.update(Organization)
			.set(patch)
			.where(eq(Organization.id, organization.id))
	}
	return loader({
		request: createAuthenticatedRequest(
			`http://localhost:3000/${organization.slug}/settings/payouts`,
			{},
			cookie,
		),
		params: { orgSlug: organization.slug },
		context: {},
	} as never)
}

const connected = {
	dataRegion: 'us',
	shopPaymentProvider: 'connect',
	stripeConnectAccountId: 'acct_test_1',
} as const

afterEach(() => {
	providerMocks.fetchSnapshot.mockReset()
	providerMocks.mockEnabled.value = false
	providerMocks.rateAllowed.value = true
})

describe('settings payouts loader', () => {
	it.each(['member', 'viewer', 'guest'] as const)(
		'refuses a %s with 403 before any provider call',
		async (role) => {
			await expect(load(role, connected)).rejects.toSatisfy(
				(res: unknown) => res instanceof Response && res.status === 403,
			)
			expect(providerMocks.fetchSnapshot).not.toHaveBeenCalled()
		},
	)

	it('returns the balance and payouts for an admin with a connected account', async () => {
		providerMocks.fetchSnapshot.mockResolvedValue({
			provider: 'connect',
			balance: {
				currency: 'usd',
				availableCents: 100,
				inTransitCents: 200,
				pendingCents: 300,
				reservedCents: 0,
			},
			payouts: [],
		})
		const data = await load('admin', connected)
		expect(providerMocks.fetchSnapshot).toHaveBeenCalledWith(
			expect.anything(),
			'acct_test_1',
		)
		expect(data.view).toMatchObject({
			state: 'ready',
			snapshot: { balance: { availableCents: 100 } },
		})
	})

	it('reports not-connected without calling the provider', async () => {
		const data = await load('admin', {
			...connected,
			stripeConnectAccountId: null,
		})
		expect(data.view).toEqual({ state: 'not-connected' })
		expect(providerMocks.fetchSnapshot).not.toHaveBeenCalled()
	})

	it('is unsupported for Checkout.com and non-US organizations', async () => {
		const checkout = await load('admin', {
			...connected,
			shopPaymentProvider: 'checkout',
		})
		expect(checkout.view).toEqual({ state: 'unsupported' })
		const ksa = await load('admin', { ...connected, dataRegion: 'ksa' })
		expect(ksa.view).toEqual({ state: 'unsupported' })
		expect(providerMocks.fetchSnapshot).not.toHaveBeenCalled()
	})

	it('hides provider error text from the client', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
		providerMocks.fetchSnapshot.mockRejectedValue(
			new Error('boom sk_live_secret123'),
		)
		const data = await load('admin', connected)
		expect(data.view).toEqual({ state: 'unavailable' })
		expect(JSON.stringify(spy.mock.calls)).not.toContain('sk_live')
		spy.mockRestore()
	})

	it('serves the emulator fixture when payment mocks are on', async () => {
		providerMocks.mockEnabled.value = true
		const data = await load('admin', {
			...connected,
			stripeConnectAccountId: null,
		})
		expect(data.view).toMatchObject({ state: 'ready' })
		expect(providerMocks.fetchSnapshot).not.toHaveBeenCalled()
	})

	it('degrades inline instead of throwing when rate limited', async () => {
		providerMocks.rateAllowed.value = false
		const data = await load('admin', connected)
		expect(data.view).toEqual({ state: 'rate-limited' })
		expect(providerMocks.fetchSnapshot).not.toHaveBeenCalled()
	})
})
