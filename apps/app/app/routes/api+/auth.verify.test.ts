import { generateTOTP } from '@epic-web/totp'
import { db, eq, Verification } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { createTestUser, getResponseStatus } from '#tests/test-utils.ts'
import { action, loader } from './auth.verify.ts'

describe('api/auth/verify integration', () => {
	it('returns 405 on GET request', async () => {
		const response = await loader()
		expect(getResponseStatus(response)).toBe(405)
		const body = (response as any).data
		expect(body.success).toBe(false)
		expect(body.error).toBe('method_not_allowed')
	})

	it('returns error when verification code is invalid', async () => {
		const user = await createTestUser()

		// Create an unexpired reset-password verification record
		const secret = 'JBSWY3DPEHPK3PXP'
		const { otp } = await generateTOTP({
			secret,
			algorithm: 'SHA-1',
			period: 600,
			digits: 6,
		})

		await db.insert(Verification).values({
			type: 'reset-password',
			target: user.email.toLowerCase(),
			secret,
			algorithm: 'SHA-1',
			digits: 6,
			period: 600,
			charSet: '0123456789',
			expiresAt: new Date(Date.now() + 600 * 1000),
		})

		const wrongCode = otp === '999999' ? '000000' : '999999'

		const formData = new FormData()
		formData.append('type', 'reset-password')
		formData.append('target', user.email)
		formData.append('code', wrongCode)

		const request = new Request('http://localhost:3000/api/auth/verify', {
			method: 'POST',
			body: formData,
		})

		const response = await action({
			request,
			params: {},
			context: {},
		} as any)

		expect(getResponseStatus(response)).toBe(400)
		const body = (response as any).data
		expect(body.result).toBeDefined()
		expect(body.result.status).toBe('error')
		expect(body.result.error?.code).toBeDefined()
		expect(body.result.error.code).toContain('Invalid code')
		// The mobile app reads these (#346): a wrong code is an error, not a success.
		expect(body).toMatchObject({
			success: false,
			error: 'invalid_code',
			message: 'Invalid code',
		})
		// Nothing was verified: the code is still waiting and no session was made.
		const [stillThere] = await db
			.select({ id: Verification.id })
			.from(Verification)
			.where(eq(Verification.target, user.email.toLowerCase()))
		expect(stillThere).toBeDefined()
		const headers = (response as any).init?.headers
		expect(new Headers(headers).get('set-cookie')).toBeNull()
	})

	it('says an expired code has expired, and a code that was never requested reads as invalid', async () => {
		const user = await createTestUser()
		const secret = 'JBSWY3DPEHPK3PXP'
		const { otp } = await generateTOTP({
			secret,
			algorithm: 'SHA-1',
			period: 600,
			digits: 6,
		})
		await db.insert(Verification).values({
			type: 'reset-password',
			target: user.email.toLowerCase(),
			secret,
			algorithm: 'SHA-1',
			digits: 6,
			period: 600,
			charSet: '0123456789',
			expiresAt: new Date(Date.now() - 1000),
		})
		const send = async (target: string, code: string) => {
			const formData = new FormData()
			formData.append('type', 'reset-password')
			formData.append('target', target)
			formData.append('code', code)
			return (await action({
				request: new Request('http://localhost:3000/api/auth/verify', {
					method: 'POST',
					body: formData,
				}),
				params: {},
				context: {},
			} as any)) as any
		}
		const expired = await send(user.email.toLowerCase(), otp)
		expect(expired.init.status).toBe(400)
		expect(expired.data).toMatchObject({
			success: false,
			error: 'code_expired',
		})
		expect(expired.data.message).toMatch(/expired/i)

		const unknown = await send(
			`nobody-${crypto.randomUUID().slice(0, 8)}@example.com`,
			'123456',
		)
		expect(unknown.data).toMatchObject({
			success: false,
			error: 'invalid_code',
		})
	})

	it('successfully verifies a valid reset-password OTP code', async () => {
		const user = await createTestUser()

		// Generate valid TOTP
		const secret = 'JBSWY3DPEHPK3PXP'
		const { otp } = await generateTOTP({
			secret,
			algorithm: 'SHA-1',
			period: 600,
			digits: 6,
		})

		await db.insert(Verification).values({
			type: 'reset-password',
			target: user.email.toLowerCase(),
			secret,
			algorithm: 'SHA-1',
			digits: 6,
			period: 600,
			charSet: '0123456789',
			expiresAt: new Date(Date.now() + 1000 * 60 * 10),
		})

		const formData = new FormData()
		formData.append('type', 'reset-password')
		formData.append('target', user.email.toLowerCase())
		formData.append('code', otp)

		const request = new Request('http://localhost:3000/api/auth/verify', {
			method: 'POST',
			body: formData,
		})

		const response = await action({
			request,
			params: {},
			context: {},
		} as any)

		expect(getResponseStatus(response)).toBe(200)
		const body = (response as any).data
		expect(body.success).toBe(true)
		expect(body.data.verified).toBe(true)
		expect(body.data.redirectTo).toBeDefined()
	})
})
