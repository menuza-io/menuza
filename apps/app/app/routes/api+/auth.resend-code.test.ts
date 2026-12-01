import { beforeEach, describe, expect, it, vi } from 'vitest'
import { action, loader } from './auth.resend-code.ts'

const mocks = vi.hoisted(() => ({
	startSignup: vi.fn(),
	startPasswordReset: vi.fn(),
}))
vi.mock('@repo/security', async (importOriginal) => ({
	...(await importOriginal<object>()),
	checkHoneypot: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('#app/utils/auth/account-emails.server.tsx', () => ({
	startSignup: mocks.startSignup,
	startPasswordReset: mocks.startPasswordReset,
}))

function post(fields: Record<string, string>, ip = '198.51.100.9') {
	const formData = new FormData()
	for (const [key, value] of Object.entries(fields)) formData.append(key, value)
	return action({
		request: new Request('http://localhost:3000/api/auth/resend-code', {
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

describe('auth.resend-code API (#346)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		const ok = { ok: true, redirectTo: new URL('http://localhost:3000/verify') }
		mocks.startSignup.mockResolvedValue(ok)
		mocks.startPasswordReset.mockResolvedValue(ok)
	})

	it('sends a new sign-up code, or a new reset code, through the same functions as the first send', async () => {
		const a = unique('signup')
		const b = unique('reset')
		expect((await post({ email: a, type: 'onboarding' })).data).toEqual({
			success: true,
			data: { resendAvailableInSeconds: 60 },
		})
		await post({ email: b, type: 'reset-password' })
		expect(mocks.startSignup).toHaveBeenCalledWith(
			expect.objectContaining({ email: a }),
		)
		expect(mocks.startPasswordReset).toHaveBeenCalledWith(
			expect.objectContaining({ usernameOrEmail: b }),
		)
	})

	it('limits resends to once a minute per address and kind, with the wait in the answer', async () => {
		const email = unique('limit')
		expect((await post({ email, type: 'onboarding' })).data.success).toBe(true)
		const again = await post({ email, type: 'onboarding' }, '198.51.100.10')
		expect(again.init.status).toBe(429)
		expect(again.data).toMatchObject({
			success: false,
			error: 'rate_limit_exceeded',
		})
		expect(again.data.retryAfterSeconds).toBeGreaterThan(0)
		expect(again.data.retryAfterSeconds).toBeLessThanOrEqual(60)
		// A different kind for the same address is its own budget.
		expect(
			(await post({ email, type: 'reset-password' }, '198.51.100.11')).data
				.success,
		).toBe(true)
		expect(mocks.startSignup).toHaveBeenCalledTimes(1)
	})

	it('answers an address with an account and one without in exactly the same way', async () => {
		const known = await post({ email: unique('known'), type: 'reset-password' })
		vi.spyOn(console, 'error').mockImplementation(() => {})
		mocks.startPasswordReset.mockResolvedValue({ ok: false, message: 'x' })
		const unknown = await post(
			{ email: unique('unknown'), type: 'reset-password' },
			'198.51.100.12',
		)
		expect(unknown.data).toEqual(known.data)
	})

	it('rejects an unknown kind, a malformed address and a GET', async () => {
		expect(
			(await post({ email: unique('x'), type: 'change-email' })).init.status,
		).toBe(400)
		expect(
			(await post({ email: 'nope', type: 'onboarding' })).init.status,
		).toBe(400)
		expect(((await loader()) as any).init.status).toBe(405)
		expect(mocks.startSignup).not.toHaveBeenCalled()
	})
})
