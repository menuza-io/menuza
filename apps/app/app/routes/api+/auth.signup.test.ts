import { describe, it, expect, vi, beforeEach } from 'vitest'
import { action } from './auth.signup.ts'

process.env.SESSION_SECRET = 'test-session-secret'

const mocks = vi.hoisted(() => ({ startSignup: vi.fn() }))

vi.mock('@repo/security', () => ({
	checkHoneypot: vi.fn().mockResolvedValue(undefined),
	getClientIp: vi.fn(() => '203.0.113.9'),
}))
vi.mock('#app/utils/auth/account-emails.server.tsx', () => ({
	startSignup: mocks.startSignup,
}))

function post(email: string) {
	const formData = new FormData()
	formData.append('email', email)
	return action({
		request: new Request('http://localhost:3000/api/auth/signup', {
			method: 'POST',
			body: formData,
		}),
		params: {},
		context: {},
	} as any) as Promise<any>
}

describe('auth.signup API action (#346)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.startSignup.mockResolvedValue({
			ok: true,
			redirectTo: new URL('http://localhost:3000/verify'),
		})
	})

	it('sends the code and returns success omitting verifyUrl and raw OTP code (WO-86)', async () => {
		const response = await post('testuser@example.com')
		const body = response.data ?? (await response.json())
		expect(body).toEqual({
			success: true,
			data: { email: 'testuser@example.com', verificationRequired: true },
		})
		expect(body.data).not.toHaveProperty('verifyUrl')
		expect(body.data).not.toHaveProperty('otp')
		expect(body.data).not.toHaveProperty('code')
		expect(mocks.startSignup).toHaveBeenCalledWith(
			expect.objectContaining({ email: 'testuser@example.com' }),
		)
	})

	it('answers an address that already has an account exactly like a new one', async () => {
		// `startSignup` decides what to send; the route's answer never varies.
		const fresh = await post('new@example.com')
		mocks.startSignup.mockResolvedValue({
			ok: true,
			redirectTo: new URL('http://localhost:3000/verify'),
		})
		const existing = await post('taken@example.com')
		expect(existing.data.success).toBe(true)
		expect({
			...existing.data,
			data: { ...existing.data.data, email: '' },
		}).toEqual({
			...fresh.data,
			data: { ...fresh.data.data, email: '' },
		})
	})

	it('says when the email could not be sent', async () => {
		mocks.startSignup.mockResolvedValue({ ok: false, message: 'provider down' })
		const response = await post('fail@example.com')
		expect(response.init.status).toBe(502)
		expect(response.data).toMatchObject({
			success: false,
			error: 'email_failed',
		})
		expect(JSON.stringify(response.data)).not.toContain('provider down')
	})

	it('rejects a malformed address', async () => {
		const response = await post('not-an-email')
		expect(response.init.status).toBe(400)
		expect(response.data.error).toBe('validation_failed')
		expect(mocks.startSignup).not.toHaveBeenCalled()
	})
})
