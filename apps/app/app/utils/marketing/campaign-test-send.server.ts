import { i18n } from '@lingui/core'
import { msg } from '@lingui/macro'
import { db, eq, User } from '@repo/database'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'

type FetchTenant = (path: string, init?: RequestInit) => Promise<Response>

/**
 * Makes a server-only tenant-api client whose token carries the recipient as a
 * signed claim (`testEmail`). tenant-api reads the address from the token and
 * never from the request body, so the browser cannot aim a test elsewhere.
 */
export type TestSendClientFactory = (claims: {
	testEmail: string
}) => Promise<FetchTenant>

/** The factory the routes hand to a test send: a short-lived, server-only token. */
export function testSendClientFor(
	request: Request,
	orgSlug: string,
): TestSendClientFactory {
	return async (claims) =>
		(
			await getOperatorTenantClient(request, orgSlug, {
				area: 'marketing',
				canUpdate: true,
				claims,
				expiresIn: '5m',
			})
		).fetchTenant
}

export type TestSendResult = { ok: boolean; message: string }

function failure(code: unknown): string {
	switch (code) {
		case 'test_send_limited':
			return i18n._(
				msg`The limit for test sends has been reached. Try again later.`,
			)
		case 'test_send_failed':
			return i18n._(msg`The test could not be sent. Try again in a moment.`)
		case 'broadcast_blocked':
			return i18n._(msg`The message is empty, so there is nothing to test.`)
		default:
			return i18n._(msg`Something went wrong. Try again.`)
	}
}

/**
 * "Send a test": the message to the operator's own address, with sample merge
 * values and a "[Test]" subject. The address is read from the operator's own
 * control-plane account and signed into the token; the region uses it for this
 * one send and does not keep it. Email only: the control plane keeps no
 * verified phone number for an operator.
 */
export async function sendTestBroadcast(input: {
	makeFetchTenant: TestSendClientFactory
	userId: string
	message: {
		channel: 'email' | 'sms'
		subject: string | null
		content: string
		contentHtml: string | null
	}
}): Promise<TestSendResult> {
	if (input.message.channel !== 'email') {
		return {
			ok: false,
			message: i18n._(
				msg`Test sends are available for email only. Texts cannot be tested yet.`,
			),
		}
	}
	const [user] = await db
		.select({ email: User.email })
		.from(User)
		.where(eq(User.id, input.userId))
		.limit(1)
	if (!user?.email) {
		return {
			ok: false,
			message: i18n._(
				msg`Your account has no email address to send a test to.`,
			),
		}
	}

	// Client setup runs outside the try: a failure there (a sign-in redirect, a
	// missing organization) means no request was made, so it must not read as
	// "sent, unconfirmed".
	const fetchTenant = await input.makeFetchTenant({ testEmail: user.email })
	let res: Response
	try {
		res = await fetchTenant('/operator/marketing/test-send', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				channel: 'email',
				subject: input.message.subject || null,
				content: input.message.content,
				contentHtml: input.message.contentHtml,
			}),
		})
	} catch {
		// Not retried: the region may have sent the email before the connection
		// dropped, and a second one would be a duplicate.
		return {
			ok: false,
			message: i18n._(
				msg`We could not confirm the test was sent. Check your inbox before trying again.`,
			),
		}
	}
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: unknown }
		return { ok: false, message: failure(body.error) }
	}
	const address = user.email
	return { ok: true, message: i18n._(msg`A test was sent to ${address}.`) }
}
