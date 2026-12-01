import { parseWithZod } from '@conform-to/zod/v4'
import { checkHoneypot, getClientIp } from '@repo/security'
import { EmailSchema } from '@repo/validation'
import { data } from 'react-router'
import { z } from 'zod'
import { startSignup } from '#app/utils/auth/account-emails.server.tsx'
import {
	checkRateLimit,
	RESEND_CODE_ADDRESS_RATE_LIMIT,
	RESEND_CODE_IP_RATE_LIMIT,
} from '#app/utils/rate-limit.server.ts'
import { type Route } from './+types/auth.signup.ts'

const SignupFormSchema = z.object({
	email: EmailSchema,
})

/**
 * `POST /api/auth/signup`: the mobile app's first sign-up step. It sends the
 * sign-up code by email through the same function as the web form
 * (`startSignup`, #346) and answers the same way whether or not the address
 * already has an account: an address with an account is sent a plain notice
 * instead of a code, so this route never tells the two apart.
 */
export async function action({ request }: Route.ActionArgs) {
	try {
		const formData = await request.formData()

		// Check honeypot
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

		const submission = parseWithZod(formData, { schema: SignupFormSchema })
		if (submission.status !== 'success') {
			return data(
				{
					success: false,
					error: 'validation_failed',
					message: 'Validation failed',
					issues: submission.status === 'error' ? submission.error : undefined,
				},
				{ status: 400 },
			)
		}

		const { email } = submission.value

		const byIp = await checkRateLimit(
			{ type: 'ip', value: getClientIp(request) },
			RESEND_CODE_IP_RATE_LIMIT,
		)
		const blocked = !byIp.allowed
			? byIp
			: await (async () => {
					const byAddress = await checkRateLimit(
						{ type: 'token', value: `onboarding:${email.toLowerCase()}` },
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
					message: 'Please wait a minute before trying again.',
					retryAfterSeconds: retryAfter,
				},
				{ status: 429, headers: { 'Retry-After': String(retryAfter) } },
			)
		}

		const started = await startSignup({ request, email })
		if (!started.ok) {
			return data(
				{
					success: false,
					error: 'email_failed',
					message: "We couldn't send the email. Please try again.",
				},
				{ status: 502 },
			)
		}

		return data({
			success: true,
			data: {
				email,
				verificationRequired: true,
			},
		})
	} catch (error) {
		console.error('Signup action error:', error)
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
