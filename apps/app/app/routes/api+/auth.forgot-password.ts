import { checkHoneypot, getClientIp } from '@repo/security'
import { EmailSchema } from '@repo/validation'
import { data } from 'react-router'
import { z } from 'zod'
import { startPasswordReset } from '#app/utils/auth/account-emails.server.tsx'
import {
	checkRateLimit,
	FORGOT_PASSWORD_RATE_LIMIT,
	RESEND_CODE_ADDRESS_RATE_LIMIT,
	RESEND_CODE_COOLDOWN_SECONDS,
} from '#app/utils/rate-limit.server.ts'
import { type Route } from './+types/auth.forgot-password.ts'

const ForgotPasswordApiSchema = z.object({ email: EmailSchema })

/**
 * `POST /api/auth/forgot-password` (#346): the mobile app's "Forgot password".
 * The same flow as the web form (`startPasswordReset`: the reset email with its
 * link and code, the same template), and it answers the same way whether or not
 * the address has an account. Limits: three an hour per client address (shared
 * with the web form) and one a minute per address, neither of which depends on
 * whether an account exists.
 */
export async function action({ request }: Route.ActionArgs) {
	try {
		const formData = await request.formData()
		try {
			await checkHoneypot(formData)
		} catch {
			return data(
				{
					success: false,
					error: 'spam_detected',
					message: 'Form submission failed security check',
				},
				{ status: 400 },
			)
		}

		const parsed = ForgotPasswordApiSchema.safeParse({
			email: formData.get('email'),
		})
		if (!parsed.success) {
			return data(
				{
					success: false,
					error: 'validation_failed',
					message: 'Enter a valid email address.',
				},
				{ status: 400 },
			)
		}
		const email = parsed.data.email

		// Check IP limit before address limit so a blocked IP cannot burn a
		// target address's 60-second cooldown budget.
		const byIp = await checkRateLimit(
			{ type: 'ip', value: getClientIp(request) },
			FORGOT_PASSWORD_RATE_LIMIT,
		)
		const blocked = !byIp.allowed
			? byIp
			: await (async () => {
					const byAddress = await checkRateLimit(
						{ type: 'token', value: `reset-password:${email.toLowerCase()}` },
						RESEND_CODE_ADDRESS_RATE_LIMIT,
					)
					return !byAddress.allowed ? byAddress : null
				})()
		if (blocked) {
			const retryAfter = Math.max(
				1,
				Math.ceil((blocked.resetAt.getTime() - Date.now()) / 1000),
			)
			return data(
				{
					success: false,
					error: 'rate_limit_exceeded',
					message: 'Too many requests. Please try again later.',
					retryAfterSeconds: retryAfter,
				},
				{ status: 429, headers: { 'Retry-After': String(retryAfter) } },
			)
		}

		try {
			const started = await startPasswordReset({
				request,
				usernameOrEmail: email,
			})
			if (!started.ok) {
				// Only an address with an account can reach a send failure, so the
				// message stays generic and the detail goes to the log (no address).
				console.error('Password reset email failed to send')
			}
		} catch (sendError) {
			console.error('Password reset email threw:', sendError)
		}
		return data({
			success: true,
			data: {
				requested: true,
				resendAvailableInSeconds: RESEND_CODE_COOLDOWN_SECONDS,
			},
		})
	} catch (error) {
		console.error('Forgot password action error:', error)
		return data(
			{
				success: false,
				error: 'internal_error',
				message: 'An unexpected error occurred. Please try again.',
			},
			{ status: 500 },
		)
	}
}

export async function loader() {
	return data(
		{
			success: false,
			error: 'method_not_allowed',
			message: 'Use POST method',
		},
		{ status: 405 },
	)
}
