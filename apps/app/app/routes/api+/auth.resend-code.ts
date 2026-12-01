import { checkHoneypot, getClientIp } from '@repo/security'
import { EmailSchema } from '@repo/validation'
import { data } from 'react-router'
import { z } from 'zod'
import {
	startPasswordReset,
	startSignup,
} from '#app/utils/auth/account-emails.server.tsx'
import {
	checkRateLimit,
	RESEND_CODE_ADDRESS_RATE_LIMIT,
	RESEND_CODE_COOLDOWN_SECONDS,
	RESEND_CODE_IP_RATE_LIMIT,
} from '#app/utils/rate-limit.server.ts'
import { type Route } from './+types/auth.resend-code.ts'

const ResendCodeSchema = z.object({
	email: EmailSchema,
	type: z.enum(['onboarding', 'reset-password']),
})

/**
 * `POST /api/auth/resend-code` (#346): sends the sign-up or password reset
 * code again. A new code replaces the old one (`prepareVerification`), through
 * the same functions as the web forms and the first send. Once a minute per
 * address and kind, ten an hour per client address; the limit and the answer
 * are the same for an address with an account and one without, so neither
 * reveals which exist.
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
		const parsed = ResendCodeSchema.safeParse({
			email: formData.get('email'),
			type: formData.get('type'),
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
		const { email, type } = parsed.data

		// Check IP limit before address limit so a blocked IP cannot burn a
		// target address's 60-second cooldown budget.
		const byIp = await checkRateLimit(
			{ type: 'ip', value: getClientIp(request) },
			RESEND_CODE_IP_RATE_LIMIT,
		)
		const blocked = !byIp.allowed
			? byIp
			: await (async () => {
					const byAddress = await checkRateLimit(
						{ type: 'token', value: `${type}:${email.toLowerCase()}` },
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
					message: 'Please wait a minute before asking for another code.',
					retryAfterSeconds: retryAfter,
				},
				{ status: 429, headers: { 'Retry-After': String(retryAfter) } },
			)
		}

		try {
			const started =
				type === 'onboarding'
					? await startSignup({ request, email })
					: await startPasswordReset({ request, usernameOrEmail: email })
			if (!started.ok) {
				console.error('Resend code email failed to send', { type })
			}
		} catch (sendError) {
			console.error('Resend code email threw:', { type, error: sendError })
		}
		return data({
			success: true,
			data: { resendAvailableInSeconds: RESEND_CODE_COOLDOWN_SECONDS },
		})
	} catch (error) {
		console.error('Resend code action error:', error)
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
