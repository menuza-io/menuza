import { beforeEach, describe, expect, it, vi } from 'vitest'
import { action, loader } from './auth.forgot-password.ts'

const mocks = vi.hoisted(() => ({ startPasswordReset: vi.fn() }))
vi.mock('@repo/security', async (importOriginal) => ({
	...(await importOriginal<object>()),
	checkHoneypot: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('#app/utils/auth/account-emails.server.tsx', () => ({
	startPasswordReset: mocks.startPasswordReset,
}))

function post(email: string, ip = '203.0.113.7') {
	const formData = new FormData()
	formData.append('email', email)
	return action({
		request: new Request('http://localhost:3000/api/auth/forgot-password', {
			method: 'POST',
			body: formData,
			headers: { 'x-forwarded-for': ip, 'cf-connecting-ip': ip },
		}),
		params: {},
		context: {},
	} as any) as Promise<any>
}

const unique = (label: string) =>
	`${label}-${crypto.randomUUID().slice(0, 8)}@example.com`

describe('auth.forgot-password API (#346)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.startPasswordReset.mockResolvedValue({
			ok: true,
			redirectTo: new URL('http://localhost:3000/verify'),
		})
	})

	it('sends the reset email through the web flow and answers success', async () => {
		const email = unique('known')
		const response = await post(email)
		expect(response.data).toEqual({
			success: true,
			data: { requested: true, resendAvailableInSeconds: 60 },
		})
		expect(mocks.startPasswordReset).toHaveBeenCalledWith(
			expect.objectContaining({ usernameOrEmail: email }),
		)
	})

	it('does not reveal whether an address has an account: same answer when sending fails or nothing is sent', async () => {
		const known = await post(unique('known'))
		vi.spyOn(console, 'error').mockImplementation(() => {})
		mocks.startPasswordReset.mockResolvedValue({
			ok: false,
			message: 'provider down',
		})
		const failing = await post(unique('failing'))
		expect(failing.data).toEqual(known.data)
		expect(JSON.stringify(failing.data)).not.toContain('provider down')
	})

	it('allows one request a minute per address, whether or not the address has an account', async () => {
		const email = unique('again')
		expect((await post(email)).data.success).toBe(true)
		const second = await post(email, '203.0.113.8')
		expect(second.init.status).toBe(429)
		expect(second.data).toMatchObject({
			success: false,
			error: 'rate_limit_exceeded',
		})
		expect(second.data.retryAfterSeconds).toBeGreaterThan(0)
		expect(mocks.startPasswordReset).toHaveBeenCalledTimes(1)
	})

	it('rejects a malformed address and a GET', async () => {
		const bad = await post('nope')
		expect(bad.init.status).toBe(400)
		expect(mocks.startPasswordReset).not.toHaveBeenCalled()
		expect(((await loader()) as any).init.status).toBe(405)
	})
})
