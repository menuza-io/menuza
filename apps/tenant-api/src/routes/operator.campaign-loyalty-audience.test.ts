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
	destroyTenantDb,
	getTenantDb,
	loyaltyTiers,
	marketingCampaigns,
	provisionTenantDb,
	type TenantDatabase,
} from '@repo/tenant-db'
import { operatorRoutes } from './operator.ts'

vi.mock('@repo/email', () => ({
	getOciMarketingMetrics: vi.fn().mockResolvedValue(null),
	isOciEngagementLoggingConfigured: vi.fn().mockReturnValue(false),
}))
const flag = vi.hoisted(() => vi.fn())
vi.mock('../lib/loyalty-flag.ts', () => ({ isLoyaltyEnabled: flag }))

const orgId = 'clw9x0a12000008l00loyca01'
const operatorSecret = 'test-operator-secret-123456789'

async function mint() {
	return new SignJWT({
		orgId,
		role: 'operator',
		area: 'marketing',
		sub: 'user-1',
		canUpdate: true,
		canDelete: true,
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api-operator')
		.setIssuer(brand.shortName)
		.setExpirationTime('1h')
		.sign(new TextEncoder().encode(operatorSecret))
}

describe('broadcast loyalty audience rule', () => {
	let dir: string
	let app: Hono
	let db: TenantDatabase
	let tierId: string

	beforeEach(async () => {
		flag.mockReset()
		flag.mockResolvedValue(true)
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-loyca-'))
		process.env.TENANT_DB_DIR = dir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = operatorSecret
		process.env.TENANT_OPERATOR_TOKEN = operatorSecret
		await provisionTenantDb(orgId)
		db = await getTenantDb(orgId)
		const [tier] = await db
			.insert(loyaltyTiers)
			.values({ name: 'Gold', threshold: 50, multiplierBp: 10000 } as never)
			.returning()
		tierId = tier!.id
		app = new Hono()
		app.route('/operator', operatorRoutes)
	})

	afterEach(async () => {
		await destroyTenantDb(orgId).catch(() => {})
		fs.rmSync(dir, { recursive: true, force: true })
	})

	async function patch(id: string, body: unknown) {
		return app.request(`/operator/marketing/campaigns/${id}`, {
			method: 'PATCH',
			headers: {
				Authorization: `Bearer ${await mint()}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})
	}
	async function draft() {
		const id = randomUUID()
		await db.insert(marketingCampaigns).values({
			id,
			name: 'Promo',
			channel: 'email',
			subject: 'Hi',
			content: 'Hello',
			status: 'Draft',
			segmentationRules: JSON.stringify({ audience: 'verified' }),
		})
		return id
	}
	const rules = async (id: string) => {
		const stored = (
			await db
				.select({ r: marketingCampaigns.segmentationRules })
				.from(marketingCampaigns)
				.where(eq(marketingCampaigns.id, id))
				.get()
		)?.r
		return typeof stored === 'string' ? JSON.parse(stored) : stored
	}

	it('saves a rule beside the audience, and null removes only the rule', async () => {
		const id = await draft()
		const saved = await patch(id, { loyalty: { tierId, minBalance: 1 } })
		expect(saved.status).toBe(200)
		expect(await rules(id)).toEqual({
			audience: 'verified',
			loyalty: { tierId, minBalance: 1 },
		})
		await patch(id, { audience: 'all' })
		expect(await rules(id)).toMatchObject({
			audience: 'all',
			loyalty: { tierId, minBalance: 1 },
		})
		await patch(id, { loyalty: null })
		expect(await rules(id)).toEqual({ audience: 'all' })
	})

	it('refuses a rule while the loyalty flag is off or unknown', async () => {
		const id = await draft()
		for (const value of [false, null]) {
			flag.mockResolvedValue(value)
			const res = await patch(id, { loyalty: { minBalance: 1 } })
			expect(res.status).toBe(403)
			expect(await res.json()).toEqual({ error: 'loyalty_off' })
		}
		expect(await rules(id)).toEqual({ audience: 'verified' })
		// Removing a rule never needs the flag.
		flag.mockResolvedValue(false)
		expect((await patch(id, { loyalty: null })).status).toBe(200)
	})

	it('refuses an unknown tier, a reversed range and stray keys', async () => {
		const id = await draft()
		const unknown = await patch(id, { loyalty: { tierId: 'nope' } })
		expect(unknown.status).toBe(400)
		expect(await unknown.json()).toEqual({ error: 'unknown_tier' })
		expect(
			(await patch(id, { loyalty: { minBalance: 9, maxBalance: 1 } })).status,
		).toBe(400)
		expect((await patch(id, { loyalty: { name: 'Sam' } })).status).toBe(400)
		expect(await rules(id)).toEqual({ audience: 'verified' })
	})

	it('keeps a damaged stored rule on an audience-only edit, and returns the rule on read', async () => {
		const id = randomUUID()
		await db.insert(marketingCampaigns).values({
			id,
			name: 'Promo',
			channel: 'email',
			subject: 'Hi',
			content: 'Hello',
			status: 'Draft',
			segmentationRules: JSON.stringify({ audience: 'all', loyalty: false }),
		})
		await patch(id, { audience: 'verified' })
		expect(await rules(id)).toEqual({ audience: 'verified', loyalty: false })
		const ok = await draft()
		await patch(ok, { loyalty: { minBalance: 1 } })
		const res = await app.request(`/operator/marketing/campaigns/${ok}`, {
			headers: { Authorization: `Bearer ${await mint()}` },
		})
		expect(((await res.json()) as any).campaign.loyalty).toEqual({
			minBalance: 1,
		})
	})

	it('the message read returns the stored rule: a filter, null, or invalid', async () => {
		const read = async (id: string) =>
			(
				(await (
					await app.request(`/operator/marketing/campaigns/${id}/message`, {
						headers: { Authorization: `Bearer ${await mint()}` },
					})
				).json()) as any
			).campaign.loyalty
		const plain = await draft()
		expect(await read(plain)).toBeNull()
		await patch(plain, { loyalty: { minBalance: 3 } })
		expect(await read(plain)).toEqual({ minBalance: 3 })
		const damaged = randomUUID()
		await db.insert(marketingCampaigns).values({
			id: damaged,
			name: 'Promo',
			channel: 'email',
			subject: 'Hi',
			content: 'Hello',
			status: 'Draft',
			segmentationRules: JSON.stringify({ audience: 'all', loyalty: false }),
		})
		expect(await read(damaged)).toBe('invalid')
		const unparseable = randomUUID()
		await db.insert(marketingCampaigns).values({
			id: unparseable,
			name: 'Promo',
			channel: 'email',
			subject: 'Hi',
			content: 'Hello',
			status: 'Draft',
			segmentationRules: '{not json' as never,
		})
		expect(await read(unparseable)).toBe('invalid')
	})

	it('an unchanged rule can be saved after the flag goes off', async () => {
		const id = await draft()
		await patch(id, { loyalty: { minBalance: 1 } })
		flag.mockResolvedValue(false)
		expect(
			(await patch(id, { loyalty: { minBalance: 1 }, name: 'Renamed' })).status,
		).toBe(200)
		expect(
			(await patch(id, { loyalty: { minBalance: 2 }, name: 'Renamed' })).status,
		).toBe(403)
	})

	it('an edit never turns a damaged stored rule into a wider audience', async () => {
		for (const damaged of ['[]', '42', 'not json', '', '   ', '0', 'false']) {
			const id = randomUUID()
			await db.insert(marketingCampaigns).values({
				id,
				name: 'Promo',
				channel: 'email',
				subject: 'Hi',
				content: 'Hello',
				status: 'Draft',
				segmentationRules: damaged,
			})
			await patch(id, { audience: 'verified' })
			const kept = await rules(id)
			expect(kept).toMatchObject({ audience: 'verified', loyalty: false })
			// Explicitly replacing the rule is allowed.
			await patch(id, { loyalty: null })
			expect(await rules(id)).toEqual({ audience: 'verified' })
		}
	})

	it('absent rules (null text, empty object) stay ordinary on edit', async () => {
		for (const stored of ['null', '{}']) {
			const id = randomUUID()
			await db.insert(marketingCampaigns).values({
				id,
				name: 'Promo',
				channel: 'email',
				subject: 'Hi',
				content: 'Hello',
				status: 'Draft',
				segmentationRules: stored,
			})
			await patch(id, { audience: 'verified' })
			expect(await rules(id)).toEqual({ audience: 'verified' })
		}
	})
})
