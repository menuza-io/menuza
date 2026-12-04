import { randomUUID } from 'node:crypto'
import { and, count, eq, gt, lt, sql } from 'drizzle-orm'
import {
	interpolateMergeTags,
	interpolateMergeTagsHtml,
	marketingTestSends,
	type TenantDatabase,
} from '@repo/tenant-db'
import { sendTenantEmail } from '../lib/tenant-email.ts'

/**
 * "Send a test": the broadcast to the operator's own address, with sample merge
 * values and a "[Test]" subject. The address comes from a signed claim on the
 * operator token (never the request body), is used for this one send and is
 * not kept.
 */

type Db = TenantDatabase

/**
 * Test sends per operator, and per organization across all its operators, per
 * rolling hour. The organization cap stops N operators multiplying the limit.
 */
export const TEST_SEND_LIMIT = {
	max: 10,
	orgMax: 30,
	windowMs: 60 * 60 * 1000,
} as const

/** The sample guest a test is written to, so merge tags show something real. */
export const TEST_SAMPLE_NAME = 'Alex'

/**
 * Reserves one test send for an operator. One INSERT ... SELECT guarded by the
 * counts, so two parallel sends at the limit cannot both pass. The unit stays
 * counted whether the send then works or not. The row holds the control-plane
 * user id, the channel and the time: never the address. Rows older than a day
 * are pruned.
 */
export async function reserveTestSend(
	db: Db,
	operatorId: string,
	channel: 'email' | 'sms',
	now = Date.now(),
): Promise<boolean> {
	const { max, orgMax, windowMs } = TEST_SEND_LIMIT
	const id = randomUUID()
	const sentAt = Math.floor(now / 1000)
	const cutoff = Math.floor((now - windowMs) / 1000)
	await db.run(sql`
		INSERT INTO marketing_test_sends (id, operator_id, channel, sent_at)
		SELECT ${id}, ${operatorId}, ${channel}, ${sentAt}
		WHERE (
			SELECT COUNT(*) FROM marketing_test_sends
			WHERE operator_id = ${operatorId} AND sent_at > ${cutoff}
		) < ${max}
		AND (
			SELECT COUNT(*) FROM marketing_test_sends
			WHERE sent_at > ${cutoff}
		) < ${orgMax}
	`)
	const reserved = await db
		.select({ id: marketingTestSends.id })
		.from(marketingTestSends)
		.where(eq(marketingTestSends.id, id))
		.get()
	// Housekeeping only; never fails the send.
	await db
		.delete(marketingTestSends)
		.where(lt(marketingTestSends.sentAt, new Date(now - 24 * 60 * 60 * 1000)))
		.catch(() => undefined)
	return Boolean(reserved)
}

/** Test sends this operator made in the last hour. */
export async function testSendsInWindow(
	db: Db,
	operatorId: string,
	now = Date.now(),
): Promise<number> {
	const [row] = await db
		.select({ n: count() })
		.from(marketingTestSends)
		.where(
			and(
				eq(marketingTestSends.operatorId, operatorId),
				gt(marketingTestSends.sentAt, new Date(now - TEST_SEND_LIMIT.windowMs)),
			),
		)
	return row?.n ?? 0
}

function escapeHtml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
}

export async function sendTestEmail(input: {
	orgId: string
	to: string
	subject: string | null
	content: string
	contentHtml: string | null
}): Promise<boolean> {
	const sample = { name: TEST_SAMPLE_NAME, email: input.to, phone: null }
	const text = interpolateMergeTags(input.content, sample, {})
	const subject = input.subject
		? interpolateMergeTags(input.subject, sample, {})
		: ''
	const html = input.contentHtml
		? interpolateMergeTagsHtml(input.contentHtml, sample, {})
		: `<p>${escapeHtml(text)}</p>`
	const result = await sendTenantEmail({
		to: input.to,
		toName: sample.name,
		subject: `[Test] ${subject || 'Notification'}`,
		text: `${text}\n\n(This is a test. Merge tags use sample values.)`,
		html,
		context: { orgId: input.orgId },
	})
	return result.status !== 'error'
}
