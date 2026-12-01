import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loader } from './search-token.ts'

const mocks = vi.hoisted(() => ({
	organization: vi.fn(),
	menuRead: vi.fn(),
	people: vi.fn(),
	scope: vi.fn(),
	client: vi.fn(),
	impersonating: vi.fn(),
	userId: vi.fn(),
}))
vi.mock('@repo/auth', () => ({
	isImpersonating: mocks.impersonating,
	requireUserId: mocks.userId,
}))
vi.mock('#app/utils/organization/loader.server.ts', () => ({
	requireUserOrganization: mocks.organization,
}))
vi.mock('#app/utils/menu/access.server.ts', () => ({
	requireMenuRead: mocks.menuRead,
}))
vi.mock('#app/utils/people/people-access.server.ts', () => ({
	requirePeopleAccess: mocks.people,
}))
vi.mock('#app/utils/location/member-scope.server.ts', () => ({
	resolveMemberLocationIds: mocks.scope,
}))
vi.mock('#app/utils/tenant-api.server.ts', () => ({
	getOperatorTenantClient: mocks.client,
}))

const forbidden = () => new Response('Forbidden', { status: 403 })

describe('search credentials (#225)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.organization.mockResolvedValue({ id: 'organization' })
		mocks.userId.mockResolvedValue('operator')
		mocks.menuRead.mockResolvedValue('operator')
		mocks.people.mockResolvedValue({ access: { customers: true } })
		mocks.scope.mockResolvedValue(null)
		mocks.impersonating.mockResolvedValue(false)
		mocks.client.mockResolvedValue({
			jwt: 'search-credential',
			tenantApiUrl: 'https://regional.example',
		})
	})

	const run = (url = 'https://app.example/cafe/search-token') =>
		loader({
			request: new Request(url),
			params: { orgSlug: 'cafe' },
			context: {} as never,
		} as unknown as Parameters<typeof loader>[0])

	it('signs both groups for a member with the orders and customer grants', async () => {
		const result = await run()
		expect(mocks.client).toHaveBeenCalledWith(expect.any(Request), 'cafe', {
			scope: 'search',
			expiresIn: '5m',
			claims: { searchOrders: true, searchGuests: true, locationIds: null },
		})
		expect(result.data).toMatchObject({
			jwt: 'search-credential',
			tenantApiUrl: 'https://regional.example',
		})
	})

	it('signs no guest group without the customer grant', async () => {
		mocks.people.mockRejectedValue(forbidden())
		await run()
		expect(mocks.client.mock.calls[0]![2].claims).toMatchObject({
			searchOrders: true,
			searchGuests: false,
		})
	})

	it('a reservation-only host (dining facet, no customers facet) gets no guest group either', async () => {
		mocks.people.mockResolvedValue({ access: { customers: false } })
		await run()
		expect(mocks.client.mock.calls[0]![2].claims).toMatchObject({
			searchGuests: false,
		})
	})

	it('signs no order group without the orders grant', async () => {
		mocks.menuRead.mockRejectedValue(forbidden())
		await run()
		expect(mocks.client.mock.calls[0]![2].claims).toMatchObject({
			searchOrders: false,
			searchGuests: true,
		})
	})

	it('answers 403 and mints nothing when the member may search neither', async () => {
		mocks.menuRead.mockRejectedValue(forbidden())
		mocks.people.mockRejectedValue(forbidden())
		await expect(run()).rejects.toMatchObject({ status: 403 })
		expect(mocks.client).not.toHaveBeenCalled()
	})

	it("carries the member's location scope and impersonation, never the search text", async () => {
		mocks.scope.mockResolvedValue(['loc_a'])
		mocks.impersonating.mockResolvedValue(true)
		await run('https://app.example/cafe/search-token?q=secret-guest-name')
		expect(mocks.client.mock.calls[0]![2].claims).toMatchObject({
			locationIds: ['loc_a'],
			impersonated: true,
		})
		expect(JSON.stringify(mocks.client.mock.calls)).not.toContain(
			'secret-guest-name',
		)
	})

	it('rethrows anything that is not a refusal', async () => {
		mocks.menuRead.mockRejectedValue(
			new Response('Unauthorized', { status: 401 }),
		)
		await expect(run()).rejects.toMatchObject({ status: 401 })
	})
})
