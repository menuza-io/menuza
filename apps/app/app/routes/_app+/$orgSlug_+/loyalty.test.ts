import type * as AuthModule from '@repo/auth'
import { userHasOrganizationPermission } from '@repo/auth'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loyaltyEnabled } from '#app/utils/loyalty/access.server.ts'
import { isModuleReadOnly } from '#app/utils/modules/guard.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { requireUserWithOrganizationPermission } from '#app/utils/organization/permissions.server.ts'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'
import { loader } from './loyalty.tsx'

vi.mock('@repo/auth', async (importOriginal) => ({
	...(await importOriginal<typeof AuthModule>()),
	userHasOrganizationPermission: vi.fn(),
}))
vi.mock('#app/utils/loyalty/access.server.ts', () => ({
	loyaltyEnabled: vi.fn(),
}))
vi.mock('#app/utils/modules/guard.server.ts', () => ({
	isModuleReadOnly: vi.fn(),
}))
vi.mock('#app/utils/organization/loader.server.ts', () => ({
	requireUserOrganization: vi.fn(),
}))
vi.mock('#app/utils/organization/permissions.server.ts', () => ({
	ORG_PERMISSIONS: {
		READ_SETTINGS_ANY: 'read:settings:any',
		UPDATE_SETTINGS_ANY: 'update:settings:any',
	},
	requireUserWithOrganizationPermission: vi.fn(),
}))
vi.mock('#app/utils/tenant-api.server.ts', () => ({
	getOperatorTenantClient: vi.fn(),
}))

describe('loyalty loader', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.mocked(requireUserOrganization).mockResolvedValue({
			id: 'org-1',
		} as never)
		vi.mocked(loyaltyEnabled).mockResolvedValue(true)
		vi.mocked(isModuleReadOnly).mockResolvedValue(false)
		vi.mocked(requireUserWithOrganizationPermission).mockResolvedValue('user-1')
		vi.mocked(getOperatorTenantClient).mockResolvedValue({
			jwt: 'jwt',
			tenantApiUrl: 'https://tenant.example.test',
		} as never)
	})

	const load = () =>
		loader({
			request: new Request('http://localhost:3001/acme/loyalty'),
			params: { orgSlug: 'acme' },
			context: {},
		} as never)

	it('is a 404 while the flag is off, before any permission check or token', async () => {
		vi.mocked(loyaltyEnabled).mockResolvedValue(false)
		await expect(load()).rejects.toMatchObject({ status: 404 })
		expect(requireUserWithOrganizationPermission).not.toHaveBeenCalled()
		expect(getOperatorTenantClient).not.toHaveBeenCalled()
	})

	it('needs the read permission and mints no token without it', async () => {
		vi.mocked(requireUserWithOrganizationPermission).mockRejectedValue(
			new Response('Forbidden', { status: 403 }),
		)
		await expect(load()).rejects.toMatchObject({ status: 403 })
		expect(requireUserWithOrganizationPermission).toHaveBeenCalledWith(
			expect.any(Request),
			'org-1',
			'read:settings:any',
		)
		expect(getOperatorTenantClient).not.toHaveBeenCalled()
	})

	it('mints a customers-area token that can update only with update:settings:any', async () => {
		vi.mocked(userHasOrganizationPermission).mockResolvedValue(true)
		const result = await load()
		expect(result.data).toMatchObject({ canUpdate: true })
		expect(getOperatorTenantClient).toHaveBeenCalledWith(
			expect.any(Request),
			'acme',
			{ area: 'customers', canUpdate: true, claims: { loyalty: true } },
		)
		expect(result.init?.headers).toMatchObject({
			'Cache-Control': 'private, no-store',
		})

		vi.mocked(userHasOrganizationPermission).mockResolvedValue(false)
		const readOnly = await load()
		expect(readOnly.data).toMatchObject({ canUpdate: false })
		expect(getOperatorTenantClient).toHaveBeenLastCalledWith(
			expect.any(Request),
			'acme',
			{ area: 'customers', canUpdate: false, claims: { loyalty: true } },
		)
	})

	it('mints a token without write rights while the plan has dropped Loyalty (#127)', async () => {
		vi.mocked(userHasOrganizationPermission).mockResolvedValue(true)
		vi.mocked(isModuleReadOnly).mockResolvedValue(true)
		const result = await load()
		expect(isModuleReadOnly).toHaveBeenCalledWith('org-1', 'loyalty')
		expect(result.data).toMatchObject({ canUpdate: false })
		expect(getOperatorTenantClient).toHaveBeenCalledWith(
			expect.any(Request),
			'acme',
			{ area: 'customers', canUpdate: false, claims: { loyalty: true } },
		)
	})
})
