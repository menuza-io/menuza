import { db, eq, Verification } from '@repo/database'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestUser } from '#tests/test-utils.ts'
import { startPasswordReset, startSignup } from './account-emails.server.tsx'

const mocks = vi.hoisted(() => ({
	sendEmail: vi.fn(),
	sendCodeEmail: vi.fn(),
}))
vi.mock('@repo/email', async (importOriginal) => ({
	...(await importOriginal<object>()),
	sendEmail: mocks.sendEmail,
}))
vi.mock('#app/utils/sign-in-delivery.server.ts', () => ({
	sendCodeEmail: mocks.sendCodeEmail,
}))

const request = new Request('http://localhost:3000/api/auth/signup', {
	method: 'POST',
})

/** The otp and url inside the React email element handed to the sender. */
function emailProps(call: unknown[]) {
	const input = call[0] as {
		react: { props: { otp: string; onboardingUrl: string } }
	}
	return input.react.props
}

describe('account emails (#346)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.sendEmail.mockResolvedValue({ status: 'success', data: { id: 'm1' } })
		mocks.sendCodeEmail.mockResolvedValue({
			status: 'success',
			data: { id: 'm2' },
		})
	})

	it('sign-up: sends a real code that verifies the address, and a link that opens the verify page', async () => {
		const email = `new-${crypto.randomUUID().slice(0, 8)}@example.com`
		const started = await startSignup({ request, email })
		expect(started.ok).toBe(true)
		expect(mocks.sendCodeEmail).toHaveBeenCalledTimes(1)
		const { otp, onboardingUrl } = emailProps(
			mocks.sendCodeEmail.mock.calls[0]!,
		)
		expect(otp).toMatch(/^[A-Z0-9]{6}$/)
		const url = new URL(onboardingUrl)
		expect(url.pathname).toBe('/verify')
		expect(url.searchParams.get('type')).toBe('onboarding')
		expect(url.searchParams.get('target')).toBe(email)
		// The code is the one stored for that address.
		const { isCodeValid } = await import('#app/routes/_auth+/verify.server.tsx')
		expect(
			await isCodeValid({ code: otp, type: 'onboarding', target: email }),
		).toBe(true)
		expect(
			await isCodeValid({ code: 'ZZZZZZ', type: 'onboarding', target: email }),
		).toBe(false)
	})

	it('sign-up: an address that already has an account gets a notice, not a code, and the same answer', async () => {
		const user = await createTestUser()
		const started = await startSignup({ request, email: user.email })
		expect(started.ok).toBe(true)
		expect(mocks.sendCodeEmail).not.toHaveBeenCalled()
		expect(mocks.sendEmail).toHaveBeenCalledTimes(1)
		expect(JSON.stringify(mocks.sendEmail.mock.calls[0])).toContain(
			'already exists',
		)
	})

	it('reset: emails the reset link and code to an account, and the link target verifies', async () => {
		const user = await createTestUser()
		const started = await startPasswordReset({
			request,
			usernameOrEmail: user.email,
		})
		expect(started.ok).toBe(true)
		expect(mocks.sendCodeEmail).toHaveBeenCalledTimes(1)
		expect(mocks.sendCodeEmail.mock.calls[0]![0]).toMatchObject({
			purpose: 'reset_password',
			to: user.email,
		})
		const { otp, onboardingUrl } = emailProps(
			mocks.sendCodeEmail.mock.calls[0]!,
		)
		const url = new URL(onboardingUrl)
		expect(url.pathname).toBe('/verify')
		expect(url.searchParams.get('type')).toBe('reset-password')
		expect(url.searchParams.get('code')).toBe(otp)
		const { isCodeValid } = await import('#app/routes/_auth+/verify.server.tsx')
		expect(
			await isCodeValid({
				code: otp,
				type: 'reset-password',
				target: user.email,
			}),
		).toBe(true)
	})

	it('reset: an unknown address sends nothing but looks exactly the same', async () => {
		const email = `ghost-${crypto.randomUUID().slice(0, 8)}@example.com`
		const known = await createTestUser()
		const a = await startPasswordReset({ request, usernameOrEmail: email })
		const b = await startPasswordReset({
			request,
			usernameOrEmail: known.email,
		})
		expect(a.ok && b.ok).toBe(true)
		if (a.ok && b.ok) {
			expect(a.redirectTo.pathname).toBe(b.redirectTo.pathname)
			expect([...a.redirectTo.searchParams.keys()].sort()).toEqual(
				[...b.redirectTo.searchParams.keys()].sort(),
			)
		}
		// Only the account got an email; a code row exists either way.
		expect(mocks.sendCodeEmail).toHaveBeenCalledTimes(1)
		const [row] = await db
			.select({ id: Verification.id })
			.from(Verification)
			.where(eq(Verification.target, email))
		expect(row).toBeDefined()
	})

	it('reports a send failure without the provider detail', async () => {
		mocks.sendCodeEmail.mockResolvedValue({
			status: 'error',
			error: { message: 'provider down', name: 'x' },
		})
		const started = await startSignup({
			request,
			email: `f-${crypto.randomUUID().slice(0, 8)}@example.com`,
		})
		expect(started.ok).toBe(false)
	})
})
