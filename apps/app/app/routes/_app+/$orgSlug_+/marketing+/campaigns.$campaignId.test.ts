import { i18n } from '@lingui/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { requireUserWithOrganizationPermission } from '#app/utils/organization/permissions.server.ts'
import * as tenantApiServer from '#app/utils/tenant-api.server.ts'
import { action, loader } from './campaigns.$campaignId.tsx'

vi.mock('#app/utils/organization/permissions.server.ts', async (original) => ({
	...(await original<object>()),
	requireUserWithOrganizationPermission: vi.fn(),
}))

const request = new Request(
	'http://localhost:3001/test-org/marketing/campaigns/c1',
)
const args = {
	request,
	params: { orgSlug: 'test-org', campaignId: 'c1' },
	context: {},
} as any

// The recipient list (customer names, emails, phones) is read by the browser
// (#70). The loader reads only the PII-free summary for the breadcrumb.
describe('campaign detail loader', () => {
	let fetchTenant: ReturnType<typeof vi.fn>

	beforeEach(() => {
		fetchTenant = vi.fn()
		vi.mocked(requireUserWithOrganizationPermission).mockResolvedValue('user_1')
		vi.spyOn(tenantApiServer, 'getOperatorTenantClient').mockResolvedValue({
			orgId: 'org_1',
			orgSlug: 'test-org',
			dataRegion: 'ksa',
			jwt: 'marketing-jwt',
			tenantApiUrl: 'https://tenant-ksa.example.com',
			fetchTenant: fetchTenant as any,
		})
	})

	it('reads the summary and hands the browser a Marketing token', async () => {
		fetchTenant.mockResolvedValueOnce(
			Response.json({
				campaign: { id: 'c1', name: 'Spring' },
			}),
		)

		const result = await loader(args)

		expect(tenantApiServer.getOperatorTenantClient).toHaveBeenCalledWith(
			request,
			'test-org',
			{ area: 'marketing' },
		)
		expect(fetchTenant).toHaveBeenCalledTimes(1)
		expect(fetchTenant).toHaveBeenCalledWith(
			'/operator/marketing/campaigns/c1/summary',
		)
		expect(result).toEqual({
			orgSlug: 'test-org',
			jwt: 'marketing-jwt',
			tenantApiUrl: 'https://tenant-ksa.example.com',
			campaignId: 'c1',
			name: 'Spring',
		})
	})

	it('leaves not-found and outage states to the browser fetch', async () => {
		fetchTenant.mockResolvedValueOnce(
			Response.json({ error: 'Campaign not found' }, { status: 404 }),
		)
		expect(await loader(args)).toMatchObject({ name: null })

		fetchTenant.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
		expect(await loader(args)).toMatchObject({ name: null })
	})
})

describe('campaign detail action', () => {
	let fetchTenant: ReturnType<typeof vi.fn>
	i18n.loadAndActivate({ locale: 'en', messages: {} })
	const post = (intent: string) =>
		action({
			...args,
			request: new Request(request.url, {
				method: 'POST',
				body: new URLSearchParams({ intent }),
			}),
		})

	beforeEach(() => {
		fetchTenant = vi.fn()
		vi.mocked(requireUserWithOrganizationPermission).mockResolvedValue('user_1')
		vi.spyOn(tenantApiServer, 'getOperatorTenantClient').mockResolvedValue({
			orgId: 'org_1',
			orgSlug: 'test-org',
			dataRegion: 'ksa',
			jwt: 'jwt',
			tenantApiUrl: 'https://tenant.example.com',
			fetchTenant: fetchTenant as any,
		})
	})

	it('cancels through the cancel route', async () => {
		fetchTenant.mockResolvedValueOnce(Response.json({ success: true }))
		expect(await post('cancel')).toMatchObject({ ok: true })
		expect(fetchTenant).toHaveBeenCalledWith(
			'/operator/marketing/campaigns/c1/cancel',
			{ method: 'POST' },
		)
	})

	it('goes to the new draft after a duplicate', async () => {
		fetchTenant.mockResolvedValueOnce(Response.json({ campaignId: 'c2' }))
		const result = (await post('duplicate')) as Response
		expect(result.status).toBe(302)
		expect(result.headers.get('Location')).toBe(
			'/test-org/marketing/campaigns/c2/edit',
		)
	})

	it('goes to the re-send draft, and names why a re-send is refused', async () => {
		fetchTenant.mockResolvedValueOnce(Response.json({ campaignId: 'c3' }))
		const ok = (await post('retarget')) as Response
		expect(ok.headers.get('Location')).toBe(
			'/test-org/marketing/campaigns/c3/edit',
		)
		expect(fetchTenant.mock.calls[0]![0]).toBe(
			'/operator/marketing/campaigns/c1/retarget',
		)
		fetchTenant.mockResolvedValueOnce(
			Response.json({ error: 'retarget_too_early' }, { status: 409 }),
		)
		const early = (await post('retarget')) as { init?: { status: number } }
		expect(early.init?.status).toBe(409)
	})

	it('names why a refused delete was refused', async () => {
		fetchTenant.mockResolvedValueOnce(
			Response.json({ error: 'campaign_not_deletable' }, { status: 409 }),
		)
		const result = (await post('delete')) as { init?: { status: number } }
		expect(result.init?.status).toBe(409)
	})

	it('refuses an unknown intent', async () => {
		const result = (await post('nope')) as { init?: { status: number } }
		expect(result.init?.status).toBe(400)
		expect(fetchTenant).not.toHaveBeenCalled()
	})
})
