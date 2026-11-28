import { randomUUID } from 'node:crypto'
import { ASSISTANT_FEEDBACK_PERMISSION } from '@repo/common/assistant-feedback'
import { AssistantFeedback, db, eq, Organization, User } from '@repo/database'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	detailLoader,
	feedbackTools,
	listAssistantFeedback,
	loader,
	weeklyHelpfulRates,
} from './assistant-feedback.server.ts'

const auth = vi.hoisted(() => ({ denied: false, seen: [] as string[] }))
vi.mock('@repo/auth', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	requireUserWithPermission: vi.fn(
		async (_request: Request, permission: string) => {
			auth.seen.push(permission)
			if (auth.denied) throw new Response('Forbidden', { status: 403 })
			return 'admin_user'
		},
	),
}))

const DAY = 86_400_000
const orgIds: string[] = []
afterEach(async () => {
	for (const id of orgIds.splice(0)) {
		await db.delete(Organization).where(eq(Organization.id, id))
	}
})

async function makeOrg(name = 'Cafe') {
	const [organization] = await db
		.insert(Organization)
		.values({ name, slug: `cafe-${randomUUID().slice(0, 8)}` })
		.returning()
	orgIds.push(organization!.id)
	return organization!
}

async function makeUser() {
	const id = randomUUID()
	const [user] = await db
		.insert(User)
		.values({
			username: `member-${id.slice(0, 8)}`,
			email: `member-${id}@example.com`,
			name: 'Pat Member',
		})
		.returning()
	return user!
}

let counter = 0
async function rate(
	organizationId: string,
	over: Partial<typeof AssistantFeedback.$inferInsert> = {},
) {
	counter += 1
	const [row] = await db
		.insert(AssistantFeedback)
		.values({
			organizationId,
			conversationId: `conv_${counter}`,
			messageId: `msg_${counter}_${randomUUID().slice(0, 6)}`,
			rating: 'down',
			reasons: ['wrong_information'],
			toolsUsed: [],
			question: 'Are we open?',
			answer: 'Yes.',
			...over,
		})
		.returning()
	return row!
}

function request(search = '') {
	return new Request(`http://localhost:3005/assistant-feedback${search}`)
}

describe('assistant feedback in Admin', () => {
	beforeEach(() => {
		auth.denied = false
		auth.seen = []
	})

	it('needs the organization-content permission, on the list and on a conversation', async () => {
		auth.denied = true
		await expect(
			loader({ request: request(), params: {}, context: {} } as never),
		).rejects.toMatchObject({ status: 403 })
		await expect(
			detailLoader({
				request: request(),
				params: { id: 'x' },
				context: {},
			} as never),
		).rejects.toMatchObject({ status: 403 })
		expect(auth.seen).toEqual([
			ASSISTANT_FEEDBACK_PERMISSION,
			ASSISTANT_FEEDBACK_PERMISSION,
		])
	})

	it('shows each rating with its reasons, tools and organization, newest first', async () => {
		const org = await makeOrg('Blue Door')
		const user = await makeUser()
		const old = await rate(org.id, {
			userId: user.id,
			createdAt: new Date(Date.now() - 3 * DAY),
			rating: 'up',
			reasons: [],
			toolsUsed: ['navigateToAppPage'],
		})
		const fresh = await rate(org.id, {
			userId: user.id,
			reasons: ['wrong_location', 'too_slow'],
			toolsUsed: ['pauseOrdering'],
			note: 'Wrong shop',
		})
		const rows = (await listAssistantFeedback({ days: 30 })).filter(
			(row) => row.organizationId === org.id,
		)
		expect(rows.map((row) => row.id)).toEqual([fresh.id, old.id])
		expect(rows[0]).toMatchObject({
			organizationName: 'Blue Door',
			memberName: 'Pat Member',
			rating: 'down',
			reasons: ['wrong_location', 'too_slow'],
			tools: ['pauseOrdering'],
			note: 'Wrong shop',
		})
	})

	it('filters by rating, reason, tool and age', async () => {
		const org = await makeOrg()
		const a = await rate(org.id, {
			reasons: ['wrong_location'],
			toolsUsed: ['pauseOrdering'],
		})
		const b = await rate(org.id, {
			rating: 'up',
			reasons: [],
			toolsUsed: ['navigateToAppPage'],
		})
		const c = await rate(org.id, {
			reasons: ['too_slow'],
			toolsUsed: ['pauseOrdering', 'navigateToAppPage'],
			createdAt: new Date(Date.now() - 40 * DAY),
		})
		const ids = async (filters: Parameters<typeof listAssistantFeedback>[0]) =>
			(await listAssistantFeedback(filters))
				.filter((row) => row.organizationId === org.id)
				.map((row) => row.id)
				.sort()
		expect(await ids({ days: 90 })).toEqual([a.id, b.id, c.id].sort())
		expect(await ids({ days: 30 })).toEqual([a.id, b.id].sort())
		expect(await ids({ days: 90, rating: 'up' })).toEqual([b.id])
		expect(await ids({ days: 90, reason: 'wrong_location' })).toEqual([a.id])
		expect(await ids({ days: 90, tool: 'pauseOrdering' })).toEqual(
			[a.id, c.id].sort(),
		)
		expect(
			await ids({ days: 90, tool: 'navigateToAppPage', rating: 'down' }),
		).toEqual([c.id])
		expect(await feedbackTools()).toEqual(
			expect.arrayContaining(['navigateToAppPage', 'pauseOrdering']),
		)
	})

	it('shows the helpful rate per tool for the last seven days', async () => {
		const org = await makeOrg()
		const before = await weeklyHelpfulRates()
		const base = (tool: string) =>
			before.find((rate) => rate.tool === tool) ?? { up: 0, down: 0 }
		await rate(org.id, { rating: 'up', reasons: [], toolsUsed: ['zzToolA'] })
		await rate(org.id, { rating: 'up', reasons: [], toolsUsed: ['zzToolA'] })
		await rate(org.id, { toolsUsed: ['zzToolA'] })
		await rate(org.id, {
			rating: 'up',
			reasons: [],
			toolsUsed: ['zzToolB', 'zzToolA'],
		})
		// Older than a week: not in this week's figure.
		await rate(org.id, {
			toolsUsed: ['zzToolA'],
			createdAt: new Date(Date.now() - 9 * DAY),
		})
		const rates = await weeklyHelpfulRates()
		const a = rates.find((rate) => rate.tool === 'zzToolA')!
		const b = rates.find((rate) => rate.tool === 'zzToolB')!
		expect(a.up - base('zzToolA').up).toBe(3)
		expect(a.down - base('zzToolA').down).toBe(1)
		expect(b).toMatchObject({ up: 1, down: 0, total: 1, helpfulRate: 1 })
	})

	it('hides guest details again when it reads, whatever an older row kept', async () => {
		const org = await makeOrg()
		const row = await rate(org.id, {
			question: 'Where is the order for maria@example.com, +1 212 555 1234?',
			answer: 'Call 212-555-1234 or write maria@example.com.',
			note: 'Phone 2125551234 was wrong',
		})
		const [listed] = (await listAssistantFeedback({ days: 30 })).filter(
			(entry) => entry.id === row.id,
		)
		const detail = await detailLoader({
			request: request(),
			params: { id: row.id },
			context: {},
		} as never)
		for (const text of [JSON.stringify(listed), JSON.stringify(detail)]) {
			expect(text).not.toMatch(/maria|example\.com|555/i)
		}
	})

	it('links a rated answer to the other rated answers of its conversation, in order', async () => {
		const org = await makeOrg()
		const other = await makeOrg('Elsewhere')
		const first = await rate(org.id, {
			conversationId: 'conv_shared',
			question: 'First?',
			createdAt: new Date(Date.now() - 2000),
		})
		const second = await rate(org.id, {
			conversationId: 'conv_shared',
			question: 'Second?',
		})
		// The same conversation id in another organization is not this conversation.
		await rate(other.id, {
			conversationId: 'conv_shared',
			question: 'Not ours',
		})
		const detail = (await detailLoader({
			request: request(),
			params: { id: second.id },
			context: {},
		} as never)) as {
			feedback: { id: string }
			conversation: Array<{ id: string; question: string }>
		}
		expect(detail.feedback.id).toBe(second.id)
		expect(detail.conversation.map((entry) => entry.id)).toEqual([
			first.id,
			second.id,
		])
		expect(JSON.stringify(detail)).not.toContain('Not ours')
	})

	it('answers 404 for a conversation that does not exist', async () => {
		await expect(
			detailLoader({
				request: request(),
				params: { id: 'missing' },
				context: {},
			} as never),
		).rejects.toMatchObject({ status: 404 })
	})
})
