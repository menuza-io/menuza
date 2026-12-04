import { i18n } from '@lingui/core'
import { describe, expect, it, vi } from 'vitest'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import { sendTestBroadcast } from './campaign-test-send.server.ts'

i18n.loadAndActivate({ locale: 'en', messages: {} })

const message = {
	channel: 'email' as const,
	subject: 'Hi {{name}}',
	content: 'Hello',
	contentHtml: null,
}

describe('sendTestBroadcast', () => {
	it("signs the operator's own address into the token and posts only the message", async () => {
		const { user } = await setupTestOrgWithUser()
		const fetchTenant = vi.fn(
			async (_path: string, _init?: RequestInit) =>
				new Response(JSON.stringify({ success: true }), { status: 200 }),
		)
		const makeFetchTenant = vi.fn(async () => fetchTenant)
		const result = await sendTestBroadcast({
			makeFetchTenant,
			userId: user.id,
			message,
		})
		expect(result.ok).toBe(true)
		expect(makeFetchTenant).toHaveBeenCalledWith({ testEmail: user.email })
		const [path, init] = fetchTenant.mock.calls[0]!
		expect(path).toBe('/operator/marketing/test-send')
		expect(String(init?.body)).not.toContain(user.email)
	})

	it('does not test a text, and says why', async () => {
		const { user } = await setupTestOrgWithUser()
		const makeFetchTenant = vi.fn()
		const result = await sendTestBroadcast({
			makeFetchTenant,
			userId: user.id,
			message: { ...message, channel: 'sms' },
		})
		expect(result.ok).toBe(false)
		expect(makeFetchTenant).not.toHaveBeenCalled()
	})

	it('maps the limit and a provider failure to a readable message', async () => {
		const { user } = await setupTestOrgWithUser()
		const respond = (status: number, error: string) => async () => async () =>
			new Response(JSON.stringify({ error }), { status })
		const limited = await sendTestBroadcast({
			makeFetchTenant: respond(429, 'test_send_limited'),
			userId: user.id,
			message,
		})
		expect(limited.ok).toBe(false)
		expect(limited.message).toMatch(/limit for test sends/)
		const failed = await sendTestBroadcast({
			makeFetchTenant: respond(502, 'test_send_failed'),
			userId: user.id,
			message,
		})
		expect(failed.message).toMatch(/could not be sent/)
	})

	it('answers when the region cannot be reached, without retrying', async () => {
		const { user } = await setupTestOrgWithUser()
		const fetchTenant = vi.fn(async () => {
			throw new TypeError('network down')
		})
		const result = await sendTestBroadcast({
			makeFetchTenant: async () => fetchTenant,
			userId: user.id,
			message,
		})
		expect(result.ok).toBe(false)
		expect(result.message).toMatch(/Check your inbox/)
		expect(fetchTenant).toHaveBeenCalledTimes(1)
	})

	it('lets a client setup failure through, as no request was made', async () => {
		const { user } = await setupTestOrgWithUser()
		await expect(
			sendTestBroadcast({
				makeFetchTenant: async () => {
					throw new Response(null, { status: 302 })
				},
				userId: user.id,
				message,
			}),
		).rejects.toBeInstanceOf(Response)
	})
})
