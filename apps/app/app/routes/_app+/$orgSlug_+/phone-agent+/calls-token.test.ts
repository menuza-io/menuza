import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loader } from './calls-token.ts'

const mocks = vi.hoisted(() => ({
	requirePhoneAgentAccess: vi.fn(),
	getPhoneCallPermissions: vi.fn(),
	canUpdatePhoneAgent: vi.fn(),
	isLearningEnabled: vi.fn(),
	getOperatorTenantClient: vi.fn(),
}))

vi.mock('#app/utils/phone-agent/access.server.ts', () => ({
	requirePhoneAgentAccess: mocks.requirePhoneAgentAccess,
	getPhoneCallPermissions: mocks.getPhoneCallPermissions,
	canUpdatePhoneAgent: mocks.canUpdatePhoneAgent,
}))
vi.mock('#app/utils/phone-agent/learning.server.ts', () => ({
	isLearningEnabled: mocks.isLearningEnabled,
}))
vi.mock('#app/utils/tenant-api.server.ts', () => ({
	getOperatorTenantClient: mocks.getOperatorTenantClient,
}))

const args = {
	request: new Request('http://localhost/acme/phone-agent/calls-token'),
	params: { orgSlug: 'acme' },
} as unknown as Parameters<typeof loader>[0]

describe('calls token', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.requirePhoneAgentAccess.mockResolvedValue({ orgId: 'org_1' })
		mocks.getPhoneCallPermissions.mockResolvedValue({
			canUpdate: true,
			canDelete: false,
		})
		mocks.canUpdatePhoneAgent.mockResolvedValue(true)
		mocks.getOperatorTenantClient.mockResolvedValue({
			jwt: 'jwt',
			tenantApiUrl: 'https://tenant.example.test',
		})
	})

	it('adds the learning claims only while the organization has them on (#200)', async () => {
		mocks.isLearningEnabled.mockResolvedValue(true)
		await loader(args)
		expect(mocks.getOperatorTenantClient).toHaveBeenCalledWith(
			args.request,
			'acme',
			{
				scope: 'phone_calls',
				canUpdate: true,
				canDelete: false,
				claims: { learning: true, canEditAgent: true },
			},
		)
	})

	it('never mints the claims for an organization without the flag or without transcripts', async () => {
		mocks.isLearningEnabled.mockResolvedValue(false)
		await loader(args)
		const options = mocks.getOperatorTenantClient.mock.calls[0]![2]
		expect(options).toEqual({
			scope: 'phone_calls',
			canUpdate: true,
			canDelete: false,
		})
		expect(options.claims).toBeUndefined()
	})

	it('passes the edit permission through: a call reader cannot approve suggestions', async () => {
		mocks.isLearningEnabled.mockResolvedValue(true)
		mocks.canUpdatePhoneAgent.mockResolvedValue(false)
		await loader(args)
		expect(mocks.getOperatorTenantClient.mock.calls[0]![2].claims).toEqual({
			learning: true,
			canEditAgent: false,
		})
	})

	it('needs the call read permission before anything is minted', async () => {
		mocks.requirePhoneAgentAccess.mockRejectedValue(
			new Response('Forbidden', { status: 403 }),
		)
		await expect(loader(args)).rejects.toBeInstanceOf(Response)
		expect(mocks.getOperatorTenantClient).not.toHaveBeenCalled()
	})
})
