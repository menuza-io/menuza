import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brand } from '@repo/config/brand'
import {
	customers,
	customerSubscriptions,
	destroyTenantDb,
	getTenantDb,
	marketingCampaigns,
	marketingMessages,
	provisionTenantDb,
	type TenantDatabase,
} from '@repo/tenant-db'
import { sendTenantEmail } from '../lib/tenant-email.ts'
import { cancelCampaign, updateCampaign } from '../services/campaign-actions.ts'
import {
	claimBroadcast,
	runBroadcastTick,
} from '../services/broadcast-dispatch.ts'
import { emailConsentHash } from '../services/marketing-audience.ts'
import { operatorRoutes } from './operator.ts'

vi.mock('@repo/email', () => ({
	getOciMarketingMetrics: vi.fn().mockResolvedValue(null),
	isOciEngagementLoggingConfigured: vi.fn().mockReturnValue(false),
}))
vi.mock('../lib/tenant-email.ts', () => ({
	sendTenantEmail: vi.fn().mockResolvedValue({ status: 'success' }),
}))

const orgId = 'clw9x0a12000008l00actns01'
const operatorSecret = 'test-operator-secret-123456789'
const HOUR = 3_600_000

function mint(claims: Record<string, unknown> = {}) {
	return new SignJWT({
		orgId,
		role: 'operator',
		area: 'marketing',
		sub: 'user-1',
		canUpdate: true,
		canDelete: true,
		...claims,
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api-operator')
		.setIssuer(brand.shortName)
		.setExpirationTime('1h')
		.sign(new TextEncoder().encode(operatorSecret))
}
describe('broadcast actions: edit, cancel, delete, duplicate', () => {
	let tempDir: string
	let app: Hono
	let db: TenantDatabase

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-actions-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = operatorSecret
		process.env.TENANT_OPERATOR_TOKEN = operatorSecret
		await provisionTenantDb(orgId)
		db = await getTenantDb(orgId)
		app = new Hono()
		app.route('/operator', operatorRoutes)
		vi.mocked(sendTenantEmail).mockReset()
		vi.mocked(sendTenantEmail).mockResolvedValue({ status: 'success' } as never)
	})

	afterEach(async () => {
		await destroyTenantDb(orgId).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	async function call(
		method: string,
		route: string,
		body?: unknown,
		token?: string,
	) {
		return app.request(`/operator/marketing${route}`, {
			method,
			headers: {
				Authorization: `Bearer ${token ?? (await mint())}`,
				'Content-Type': 'application/json',
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	}

	async function campaign(
		values: Partial<typeof marketingCampaigns.$inferInsert> = {},
	) {
		const id = randomUUID()
		await db.insert(marketingCampaigns).values({
			id,
			name: 'Promo',
			channel: 'email',
			subject: 'Hi',
			content: 'Hello {{name}}',
			status: 'Draft',
			segmentationRules: JSON.stringify({ audience: 'all' }),
			...values,
		})
		return id
	}

	const row = (id: string) =>
		db
			.select()
			.from(marketingCampaigns)
			.where(eq(marketingCampaigns.id, id))
			.get()

	async function subscribed(n: number) {
		const rows = await db
			.insert(customers)
			.values(
				Array.from({ length: n }, (_, i) => ({
					name: `C${i}`,
					email: `c${i}@example.com`,
				})),
			)
			.returning()
		await db.insert(customerSubscriptions).values(
			rows.map((c) => ({
				customerId: c.id,
				topic: 'marketing' as const,
				channel: 'email' as const,
				source: 'signup' as const,
				subscribedAt: new Date(),
				confirmedEmailHash: emailConsentHash(c.email!),
			})),
		)
		return rows
	}

	it('a Processing campaign is campaign_already_sending for edit, cancel and delete', async () => {
		const id = await campaign({ status: 'Processing' })
		for (const [method, route, body] of [
			['PATCH', `/campaigns/${id}`, { name: 'x' }],
			['POST', `/campaigns/${id}/cancel`, undefined],
			['DELETE', `/campaigns/${id}`, undefined],
		] as const) {
			const res = await call(method, route, body)
			expect(res.status).toBe(409)
			expect(await res.json()).toEqual({ error: 'campaign_already_sending' })
		}
		expect((await row(id))?.name).toBe('Promo')
	})

	it('answers 404 for a campaign that does not exist', async () => {
		const res = await call('POST', `/campaigns/${randomUUID()}/cancel`)
		expect(res.status).toBe(404)
	})

	it('an edit that loses the race to the tick claim changes nothing', async () => {
		const now = Date.now()
		const id = await campaign({
			status: 'Scheduled',
			scheduledAt: new Date(now - 1000),
		})
		const result = await updateCampaign(db, id, { name: 'Edited' }, now, {
			afterRead: async () => {
				expect(await claimBroadcast(db, id, now)).not.toBeNull()
			},
		})
		expect(result).toEqual({ ok: false, error: 'campaign_already_sending' })
		const after = await row(id)
		expect(after?.status).toBe('Processing')
		expect(after?.name).toBe('Promo')
	})

	it('a cancel that wins keeps the tick from ever sending it', async () => {
		const now = Date.now()
		await subscribed(1)
		const id = await campaign({
			status: 'Scheduled',
			scheduledAt: new Date(now - 1000),
		})
		expect((await cancelCampaign(db, id, now)).ok).toBe(true)
		expect(await claimBroadcast(db, id, now)).toBeNull()
		const result = await runBroadcastTick(orgId, db, now)
		expect(result.claimed).toBe(0)
		expect(vi.mocked(sendTenantEmail)).not.toHaveBeenCalled()
		expect((await row(id))?.status).toBe('Cancelled')
	})

	it('a cancel that arrives after the claim is refused', async () => {
		const now = Date.now()
		const id = await campaign({
			status: 'Scheduled',
			scheduledAt: new Date(now - 1000),
		})
		expect(await claimBroadcast(db, id, now)).not.toBeNull()
		expect(await cancelCampaign(db, id, now)).toEqual({
			ok: false,
			error: 'campaign_already_sending',
		})
	})

	it('edits the audience without dropping other stored rules', async () => {
		const id = await campaign({
			segmentationRules: { audience: 'all', extra: 1 } as never,
		})
		const res = await call('PATCH', `/campaigns/${id}`, {
			audience: 'verified',
		})
		expect(res.status).toBe(200)
		expect((await row(id))?.segmentationRules).toEqual({
			audience: 'verified',
			extra: 1,
		})
	})

	it('schedules, un-schedules, and refuses a time in the past', async () => {
		const id = await campaign()
		const future = new Date(Date.now() + 2 * HOUR).toISOString()
		let res = await call('PATCH', `/campaigns/${id}`, { scheduledAt: future })
		expect((await res.json()).status).toBe('Scheduled')
		res = await call('PATCH', `/campaigns/${id}`, { scheduledAt: null })
		expect((await res.json()).status).toBe('Draft')
		res = await call('PATCH', `/campaigns/${id}`, {
			scheduledAt: new Date(Date.now() - HOUR).toISOString(),
		})
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ error: 'scheduled_in_past' })
	})

	it('refuses unknown fields, SMS to unverified, and a read-only token', async () => {
		const id = await campaign()
		expect(
			(await call('PATCH', `/campaigns/${id}`, { channel: 'sms' })).status,
		).toBe(400)
		const sms = await campaign({ channel: 'sms' })
		expect(
			(await call('PATCH', `/campaigns/${sms}`, { audience: 'unverified' }))
				.status,
		).toBe(400)
		const readOnly = await mint({ canUpdate: false })
		expect(
			(await call('PATCH', `/campaigns/${id}`, { name: 'x' }, readOnly)).status,
		).toBe(403)
	})

	it('deletes a Draft or Cancelled broadcast only, with the delete claim', async () => {
		const draft = await campaign()
		const noDelete = await mint({ canDelete: false })
		expect(
			(await call('DELETE', `/campaigns/${draft}`, undefined, noDelete)).status,
		).toBe(403)
		expect((await call('DELETE', `/campaigns/${draft}`)).status).toBe(200)
		expect(await row(draft)).toBeUndefined()
		const done = await campaign({ status: 'Completed' })
		const res = await call('DELETE', `/campaigns/${done}`)
		expect(res.status).toBe(409)
		expect(await res.json()).toEqual({ error: 'campaign_not_deletable' })
	})

	it('duplicates into a Draft with nothing scheduled or sent', async () => {
		const id = await campaign({ status: 'Completed', scheduledAt: new Date() })
		const res = await call('POST', `/campaigns/${id}/duplicate`)
		const { campaignId } = await res.json()
		const copy = await row(campaignId)
		expect(copy).toMatchObject({
			name: 'Promo (copy)',
			status: 'Draft',
			scheduledAt: null,
			content: 'Hello {{name}}',
		})
	})

	it('another organization cannot touch this one\u2019s broadcast', async () => {
		const id = await campaign()
		const other = await new SignJWT({
			orgId: 'clw9x0a12000008l00actns02',
			role: 'operator',
			area: 'marketing',
			sub: 'user-9',
			canUpdate: true,
			canDelete: true,
		})
			.setProtectedHeader({ alg: 'HS256' })
			.setAudience('tenant-api-operator')
			.setIssuer(brand.shortName)
			.setExpirationTime('1h')
			.sign(new TextEncoder().encode(operatorSecret))
		const res = await call('POST', `/campaigns/${id}/cancel`, undefined, other)
		expect(res.status).not.toBe(200)
		expect((await row(id))?.status).toBe('Draft')
	})

	it('reads the message back without any recipient', async () => {
		await subscribed(1)
		const id = await campaign({ scheduledAt: null })
		const res = await call('GET', `/campaigns/${id}/message`)
		const body = await res.json()
		expect(Object.keys(body.campaign).sort()).toEqual([
			'audience',
			'channel',
			'content',
			'contentBlocks',
			'id',
			'name',
			'scheduledAt',
			'status',
			'subject',
		])
		expect(body.campaign.audience).toBe('all')
	})

	it('refuses a partial email message update, so parts never disagree', async () => {
		const id = await campaign({ contentHtml: '<p>old</p>' })
		const res = await call('PATCH', `/campaigns/${id}`, {
			content: 'New',
			sendNow: true,
		})
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ error: 'message_parts_incomplete' })
		expect((await row(id))?.status).toBe('Draft')
		const ok = await call('PATCH', `/campaigns/${id}`, {
			content: 'New',
			contentHtml: null,
			contentBlocks: null,
		})
		expect(ok.status).toBe(200)
		expect((await row(id))?.contentHtml).toBeNull()
	})
	it('refuses to send an empty message, whatever the client checked', async () => {
		const created = await call('POST', '/campaigns', {
			name: 'Blank',
			channel: 'sms',
			audience: 'all',
			content: '   ',
		})
		expect(created.status).toBe(400)
		expect(await created.json()).toEqual({
			error: 'broadcast_blocked',
			problems: ['empty_message'],
		})
		const id = await campaign()
		const sent = await call('PATCH', `/campaigns/${id}`, {
			content: ' ',
			contentHtml: null,
			contentBlocks: null,
			sendNow: true,
		})
		expect(sent.status).toBe(400)
		expect((await row(id))?.status).toBe('Draft')
		// A warning (placeholder text) is the operator's call: it still sends.
		const warned = await call('PATCH', `/campaigns/${id}`, {
			content: 'lorem ipsum',
			contentHtml: null,
			contentBlocks: null,
		})
		expect(warned.status).toBe(200)
	})

	it('judges the stored message when send-now brings none', async () => {
		const id = await campaign({ content: '  ', contentHtml: null })
		const res = await call('PATCH', `/campaigns/${id}`, { sendNow: true })
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({
			error: 'broadcast_blocked',
			problems: ['empty_message'],
		})
		expect((await row(id))?.status).toBe('Draft')
		const good = await campaign()
		expect(
			(await call('PATCH', `/campaigns/${good}`, { sendNow: true })).status,
		).toBe(200)
	})
})
