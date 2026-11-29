import { brand } from '@repo/config/brand'
import { db, eq, or, User } from '@repo/database'
import { ForgotPasswordEmail, sendEmail, SignupEmail } from '@repo/email'
import { prepareVerification } from '#app/routes/_auth+/verify.server.tsx'
import { sendCodeEmail } from '#app/utils/sign-in-delivery.server.ts'

/**
 * The two emails that carry a one-time code to someone who is not signed in:
 * the sign-up code and the password reset. The web forms and the mobile app's
 * JSON routes (`/api/auth/signup`, `/api/auth/forgot-password`,
 * `/api/auth/resend-code`) all go through here, so there is one flow, one
 * template per email and one rule about what an address reveals (#346).
 *
 * Neither function reveals whether an address has an account: the caller gets
 * the same `redirectTo` either way, and an address that already has an account
 * is sent a plain "you already have an account" notice (sign-up) or nothing
 * but a code that cannot verify (reset).
 */

type Started = { ok: true; redirectTo: URL } | { ok: false; message: string }

export async function startSignup({
	request,
	email,
}: {
	request: Request
	email: string
}): Promise<Started> {
	const [existingUser] = await db
		.select({ id: User.id })
		.from(User)
		.where(eq(User.email, email))
		.limit(1)

	const { verifyUrl, redirectTo, otp } = await prepareVerification({
		period: 10 * 60,
		request,
		type: 'onboarding',
		target: email,
	})

	const response = existingUser
		? // A generic notice: the page and the API answer exactly as for a new address.
			await sendEmail({
				to: email,
				subject: brand.email.welcome,
				html: '<p>You recently attempted to sign up for an account with this email address, but an account already exists. Please log in instead.</p>',
				text: 'You recently attempted to sign up for an account with this email address, but an account already exists. Please log in instead.',
			})
		: await sendCodeEmail({
				purpose: 'signup',
				userId: null,
				to: email,
				subject: brand.email.welcome,
				react: <SignupEmail onboardingUrl={verifyUrl.toString()} otp={otp} />,
			})

	return response.status === 'success'
		? { ok: true, redirectTo }
		: { ok: false, message: response.error.message }
}

export async function startPasswordReset({
	request,
	usernameOrEmail,
}: {
	request: Request
	usernameOrEmail: string
}): Promise<Started> {
	const [user] = await db
		.select({ id: User.id, email: User.email, username: User.username })
		.from(User)
		.where(
			or(eq(User.email, usernameOrEmail), eq(User.username, usernameOrEmail)),
		)
		.limit(1)

	// Without an account the code is still prepared, so the answer (and the
	// time it takes) does not tell an unknown address from a known one.
	const { verifyUrl, redirectTo, otp } = await prepareVerification({
		period: 10 * 60,
		request,
		type: 'reset-password',
		target: usernameOrEmail,
	})
	if (!user) return { ok: true, redirectTo }

	const response = await sendCodeEmail({
		purpose: 'reset_password',
		userId: user.id,
		to: user.email,
		subject: brand.email.passwordReset,
		react: (
			<ForgotPasswordEmail onboardingUrl={verifyUrl.toString()} otp={otp} />
		),
	})
	return response.status === 'success'
		? { ok: true, redirectTo }
		: { ok: false, message: response.error.message }
}
