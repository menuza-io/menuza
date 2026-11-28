import { AssistantFeedback, db, eq } from '@repo/database'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import { action } from './assistant-feedback.ts'

const auth = vi.hoisted(() => ({ userId: 'nobody' as string | null }))
vi.mock('@repo/auth', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	requireUserId: vi.fn(async () => {
		if (!auth.userId) throw new Response('Unauthorized', { status: 401 })
		return auth.userId
	}),
}))

async function send(method: string, body: unknown) {
	return action({
		request: new Request('http://localhost:3001/resources/assistant-feedback', {
			method,
			headers: { 'Content-Type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		}),
		params: {},
		context: {},
	} as never)
}

const input = (orgSlug: string, overrides: Record<string, unknown> = {}) => ({
	orgSlug,
	conversationId: 'conv_1',
	messageId: 'msg_1',
	rating: 'down',
	reasons: ['wrong_information'],
	note: 'It said we are closed',
	tools: ['pauseOrdering'],
	question: 'Are we open today?',
	answer: 'You are closed today.',
	sensitiveTerms: [],
	...overrides,
})

const rowsFor = (userId: string) =>
	db
		.select()
		.from(AssistantFeedback)
		.where(eq(AssistantFeedback.userId, userId))

describe('assistant feedback', () => {
	let user: { id: string }
	let org: { id: string; slug: string }

	beforeEach(async () => {
		const setup = await setupTestOrgWithUser('admin')
		user = setup.user
		org = setup.organization
		auth.userId = user.id
	})

	it('saves a thumbs down with reasons, a note and the tools that ran', async () => {
		const res = await send('PUT', input(org.slug))
		expect(res.status).toBe(200)
		const [row] = await rowsFor(user.id)
		expect(row).toMatchObject({
			organizationId: org.id,
			conversationId: 'conv_1',
			messageId: 'msg_1',
			rating: 'down',
			reasons: ['wrong_information'],
			note: 'It said we are closed',
			toolsUsed: ['pauseOrdering'],
			question: 'Are we open today?',
			answer: 'You are closed today.',
		})
	})

	it('changes the rating in place and then withdraws it (one row per member per answer)', async () => {
		await send('PUT', input(org.slug))
		await send(
			'PUT',
			input(org.slug, { rating: 'up', reasons: [], note: 'Found the page' }),
		)
		const rows = await rowsFor(user.id)
		expect(rows).toHaveLength(1)
		expect(rows[0]).toMatchObject({
			rating: 'up',
			reasons: [],
			note: 'Found the page',
		})
		const withdrawn = await send('DELETE', {
			orgSlug: org.slug,
			messageId: 'msg_1',
		})
		expect(await withdrawn.json()).toEqual({ ok: true, removed: 1 })
		expect(await rowsFor(user.id)).toHaveLength(0)
		// Withdrawing again is not an error.
		const again = await send('DELETE', {
			orgSlug: org.slug,
			messageId: 'msg_1',
		})
		expect(await again.json()).toEqual({ ok: true, removed: 0 })
	})

	it('masks emails, numbers and the guest values from tool results before saving', async () => {
		await send(
			'PUT',
			input(org.slug, {
				question: 'What did Maria Lopez order? Her number is +1 212 555 1234.',
				answer: 'Maria Lopez (maria@example.com) ordered for 14 Elm Street.',
				note: 'Maria Lopez was wrong',
				sensitiveTerms: ['Maria Lopez', '14 Elm Street'],
			}),
		)
		const [row] = await rowsFor(user.id)
		const saved = JSON.stringify([row!.question, row!.answer, row!.note])
		expect(saved).not.toMatch(/maria|lopez|example\.com|555|elm street/i)
	})

	it('cuts a long exchange to the excerpt length', async () => {
		await send(
			'PUT',
			input(org.slug, {
				question: 'q'.repeat(9000),
				answer: 'a'.repeat(15000),
			}),
		)
		const [row] = await rowsFor(user.id)
		expect(row!.question).toHaveLength(2000)
		expect(row!.answer).toHaveLength(2000)
	})

	it('refuses a rating that does not make sense', async () => {
		for (const bad of [
			input(org.slug, { rating: 'meh' }),
			input(org.slug, { rating: 'up', reasons: ['other'] }),
			input(org.slug, { reasons: ['made_up'] }),
			input(org.slug, { messageId: '' }),
			{ orgSlug: org.slug },
		]) {
			expect((await send('PUT', bad)).status).toBe(400)
		}
		expect(await rowsFor(user.id)).toHaveLength(0)
	})

	it('needs a signed-in member of the organization, and keeps members apart', async () => {
		auth.userId = null
		await expect(send('PUT', input(org.slug))).rejects.toMatchObject({
			status: 401,
		})

		const other = await setupTestOrgWithUser('admin')
		auth.userId = other.user.id
		// Not a member of `org`.
		await expect(send('PUT', input(org.slug))).rejects.toBeInstanceOf(Response)
		expect(await rowsFor(other.user.id)).toHaveLength(0)

		// A member cannot withdraw someone else's rating of the same message id.
		auth.userId = user.id
		await send('PUT', input(org.slug))
		auth.userId = other.user.id
		const res = await send('DELETE', {
			orgSlug: other.organization.slug,
			messageId: 'msg_1',
		})
		expect(await res.json()).toEqual({ ok: true, removed: 0 })
		expect(await rowsFor(user.id)).toHaveLength(1)
	})

	it('only accepts PUT and DELETE', async () => {
		expect((await send('POST', input(org.slug))).status).toBe(405)
		expect((await send('GET', undefined)).status).toBe(405)
	})

	it('is rate limited per member', async () => {
		let last: Response | undefined
		for (let index = 0; index < 121; index++) {
			last = await send('PUT', input(org.slug, { messageId: `msg_${index}` }))
			if (index < 120) expect(last.status).toBe(200)
		}
		expect(last!.status).toBe(429)
		expect(Number(last!.headers.get('Retry-After'))).toBeGreaterThan(0)
		// Withdrawing a rating is the same write path and held to the same limit.
		const withdrawn = await send('DELETE', {
			orgSlug: org.slug,
			messageId: 'msg_1',
		})
		expect(withdrawn.status).toBe(429)
		// Someone else is not held back by it.
		const other = await setupTestOrgWithUser('admin')
		auth.userId = other.user.id
		expect((await send('PUT', input(other.organization.slug))).status).toBe(200)
	})
})
