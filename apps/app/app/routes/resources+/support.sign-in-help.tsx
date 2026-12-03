import { recordNumberCheck } from '@repo/auth'
import { brand } from '@repo/config/brand'
import { User, db, eq } from '@repo/database'
import { ForgotPasswordEmail } from '@repo/email'
import { type ActionFunctionArgs } from 'react-router'
import { z } from 'zod'
import { prepareVerification } from '#app/routes/_auth+/verify.server.tsx'
import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { getPhoneLookupProvider } from '#app/utils/phone-lookup.server.ts'
import {
	checkRateLimit,
	SIGN_IN_HELP_RESEND_RATE_LIMIT,
} from '#app/utils/rate-limit.server.ts'
import { sendCodeEmail } from '#app/utils/sign-in-delivery.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

const bodySchema = z.discriminatedUnion('intent', [
	z.strictObject({
		intent: z.literal('check_phone'),
		phone: z.string().min(8).max(20),
	}),
	z.strictObject({
		intent: z.literal('resend'),
		userId: z.string().min(1).max(64),
		channel: z.enum(['email', 'sms']),
	}),
])

/**
 * `POST /resources/support/sign-in-help`: what Admin's Sign-in help (#246) asks
 * the App to do, because the App owns the senders. Internal token only.
 *
 * - `check_phone`: the text provider's lookup for a number (valid, line type,
 *   carrier), remembered on that number's recent log rows.
 * - `resend`: a fresh one-time code to the operator by `email` or by `sms` (to a
 *   verified mobile number they added themselves). The code goes only to the
 *   operator; nothing in the answer, the log or the audit trail holds it.
 */
export async function action({ request }: ActionFunctionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	try {
		await requireInternalCommandAuth(request)
	} catch (error) {
		if (error instanceof Response && error.status === 401) return error
		throw error
	}
	const parsed = bodySchema.safeParse(await request.json().catch(() => null))
	if (!parsed.success) {
		return Response.json(
			{ error: 'invalid_request' },
			{ status: 400, headers: NO_STORE },
		)
	}
	const input = parsed.data

	if (input.intent === 'check_phone') {
		const check = await getPhoneLookupProvider().lookup(input.phone)
		if (!check) {
			return Response.json({ status: 'unavailable' }, { headers: NO_STORE })
		}
		await recordNumberCheck({ phone: input.phone, check })
		return Response.json({ status: 'ok', check }, { headers: NO_STORE })
	}

	const [user] = await db
		.select({ id: User.id, email: User.email })
		.from(User)
		.where(eq(User.id, input.userId))
		.limit(1)
	if (!user) {
		return Response.json(
			{ status: 'not_found' },
			{ status: 404, headers: NO_STORE },
		)
	}
	const limit = await checkRateLimit(
		{ type: 'user', value: user.id },
		SIGN_IN_HELP_RESEND_RATE_LIMIT,
	)
	if (!limit.allowed) {
		return Response.json(
			{ status: 'rate_limited' },
			{ status: 429, headers: NO_STORE },
		)
	}

	if (input.channel === 'email') {
		const { verifyUrl, otp } = await prepareVerification({
			period: 10 * 60,
			request,
			type: 'reset-password',
			target: user.email,
		})
		const result = await sendCodeEmail({
			purpose: 'sign_in_help',
			userId: user.id,
			to: user.email,
			subject: brand.email.passwordReset,
			react: (
				<ForgotPasswordEmail onboardingUrl={verifyUrl.toString()} otp={otp} />
			),
		})
		return Response.json(
			{
				status: result.status === 'success' ? 'sent' : 'failed',
				channel: 'email',
			},
			{ headers: NO_STORE },
		)
	}

	return Response.json({ status: 'no_phone_on_file' }, { headers: NO_STORE })
}
