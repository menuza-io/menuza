import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	customers,
	destroyTenantDb,
	getTenantDb,
	loyaltyLedger,
	loyaltyProgram,
	provisionTenantDb,
} from '@repo/tenant-db'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	clearLoyaltyEarnSources,
	registerLoyaltyEarnSource,
	type LoyaltyEarnFacts,
} from '../services/loyalty-earn-sources.ts'
import { loyaltyOperatorRoutes } from './operator-loyalty.ts'

const ORG_A = 'clw9x0a12000008l00test61'
const ORG_B = 'clw9x0a12000008l00test62'
const secret = 'test-operator-secret-123456789'

const PROGRAM = {
	status: 'active',
	unitLabel: 'points',
	earnMethod: 'spend',
	earnPoints: 1,
	earnPerMinor: 100,
	currency: 'USD',
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
}
const SILVER = { name: 'Silver', threshold: 100, multiplierBp: 15_000 }
const GOLD = { name: 'Gold', threshold: 500, multiplierBp: 20_000 }

function mint(claims: Record<string, unknown> = {}, orgId = ORG_A) {
	return new SignJWT({
		orgId,
		role: 'operator',
		sub: 'user-1',
		area: 'customers',
		loyalty: true,
		...claims,
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api-operator')
		.setIssuer(brand.shortName)
		.setExpirationTime('15m')
		.sign(new TextEncoder().encode(secret))
}

describe('loyalty tiers and expiry (operator routes)', () => {
	let tempDir: string
	let app: Hono
	let writer: string
	let reader: string
	let writerB: string
	const events = new Map<string, LoyaltyEarnFacts>()

	const call = (
		method: string,
		route: string,
		token: string | null,
		body?: unknown,
	) =>
		app.request(`/operator/loyalty${route}`, {
			method,
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
				'Content-Type': 'application/json',
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	const putTiers = (tiers: unknown[], token = writer) =>
		call('PUT', '/tiers', token, { tiers })
	const sale = (ref: string, amountMinor: number, customerId = 'c1') => {
		events.set(ref, {
			customerId,
			occurredAt: Date.UTC(2026, 5, 1, 12),
			amountMinor,
			currency: 'USD',
			state: 'completed',
		})
	}
	const earn = (ref: string) =>
		call('POST', '/earn', writer, { source: 'shop_order', sourceRef: ref })

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-tiers-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = secret
		process.env.TENANT_OPERATOR_TOKEN = secret
		await provisionTenantDb(ORG_A)
		await provisionTenantDb(ORG_B)
		await (
			await getTenantDb(ORG_A)
		)
			.insert(customers)
			.values([{ id: 'c1', name: 'Ada', phone: '+15550001' }])
		events.clear()
		clearLoyaltyEarnSources()
		registerLoyaltyEarnSource({
			type: 'shop_order',
			read: async (_db, ref) => events.get(ref) ?? null,
		})
		app = new Hono()
		app.route('/operator/loyalty', loyaltyOperatorRoutes)
		writer = await mint({ canUpdate: true })
		reader = await mint()
		writerB = await mint({ canUpdate: true }, ORG_B)
		expect((await call('PUT', '/program', writer, PROGRAM)).status).toBe(200)
	})

	afterEach(async () => {
		clearLoyaltyEarnSources()
		await destroyTenantDb(ORG_A).catch(() => {})
		await destroyTenantDb(ORG_B).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it('refuses tier and expiry routes without the right token or claim', async () => {
		for (const token of [
			null,
			await mint({ loyalty: undefined, canUpdate: true }),
			await mint({ area: 'marketing', canUpdate: true }),
		]) {
			for (const route of ['/tiers', '/expiry']) {
				expect((await call('GET', route, token)).status).toBe(401)
				expect((await call('PUT', route, token, {})).status).toBe(401)
			}
		}
		expect((await putTiers([SILVER], reader)).status).toBe(403)
		expect((await call('PUT', '/expiry', reader, { months: 6 })).status).toBe(
			403,
		)
		expect((await call('GET', '/tiers', reader)).status).toBe(200)
		expect((await call('GET', '/expiry', reader)).status).toBe(200)
	})

	it('saves a tier list, lowest threshold first, and replaces it whole', async () => {
		const saved = await (await putTiers([GOLD, SILVER])).json()
		expect(saved.tiers.map((tier: { name: string }) => tier.name)).toEqual([
			'Silver',
			'Gold',
		])
		expect(saved.tiers[0]).toMatchObject(SILVER)
		const read = await (await call('GET', '/tiers', reader)).json()
		expect(read.tiers).toHaveLength(2)
		expect((await putTiers([GOLD])).status).toBe(200)
		const again = await (await call('GET', '/tiers', reader)).json()
		expect(again.tiers.map((tier: { name: string }) => tier.name)).toEqual([
			'Gold',
		])
		expect((await putTiers([])).status).toBe(200)
		expect((await (await call('GET', '/tiers', reader)).json()).tiers).toEqual(
			[],
		)
	})

	it('rejects invalid tiers and leaves the saved list untouched', async () => {
		expect((await putTiers([SILVER])).status).toBe(200)
		const bad: unknown[][] = [
			[SILVER, { ...GOLD, name: 'silver' }],
			[SILVER, { ...GOLD, threshold: 100 }],
			[{ ...SILVER, threshold: 0 }],
			[{ ...SILVER, threshold: 1.5 }],
			[{ ...SILVER, multiplierBp: 9_999 }],
			[{ ...SILVER, multiplierBp: 50_001 }],
			[{ ...SILVER, name: '' }],
			[1, 2, 3, 4, 5].map((n) => ({
				name: `T${n}`,
				threshold: n,
				multiplierBp: 10_000,
			})),
		]
		for (const tiers of bad) {
			expect((await putTiers(tiers)).status).toBe(400)
		}
		expect((await call('PUT', '/tiers', writer, { tiers: 'x' })).status).toBe(
			400,
		)
		const read = await (await call('GET', '/tiers', reader)).json()
		expect(read.tiers).toHaveLength(1)
		expect(read.tiers[0]).toMatchObject(SILVER)
	})

	it('keeps tiers per organization', async () => {
		await putTiers([SILVER])
		expect((await (await call('GET', '/tiers', writerB)).json()).tiers).toEqual(
			[],
		)
	})

	it('saves the expiry period, stamps when it was switched on, and validates it', async () => {
		expect(
			(await (await call('GET', '/expiry', reader)).json()).expiry,
		).toEqual({ months: null })
		for (const months of [2, 61, 6.5, '6']) {
			expect((await call('PUT', '/expiry', writer, { months })).status).toBe(
				400,
			)
		}
		expect((await call('PUT', '/expiry', writer, {})).status).toBe(400)
		const on = await (
			await call('PUT', '/expiry', writer, { months: 12 })
		).json()
		expect(on.expiry).toEqual({ months: 12 })
		const db = await getTenantDb(ORG_A)
		const [row] = await db.select().from(loyaltyProgram)
		expect(row?.expiryMonths).toBe(12)
		const stamp = row?.expiryEnabledAt
		expect(stamp).toBeGreaterThan(0)
		// Changing the length while on keeps the stamp; off clears it.
		await call('PUT', '/expiry', writer, { months: 6 })
		expect((await db.select().from(loyaltyProgram))[0]).toMatchObject({
			expiryMonths: 6,
			expiryEnabledAt: stamp,
		})
		await call('PUT', '/expiry', writer, { months: null })
		expect((await db.select().from(loyaltyProgram))[0]).toMatchObject({
			expiryMonths: null,
			expiryEnabledAt: null,
		})
	})

	it('saving the program leaves the expiry setting alone, and reads it back', async () => {
		await call('PUT', '/expiry', writer, { months: 9 })
		expect(
			(await call('PUT', '/program', writer, { ...PROGRAM, welcomePoints: 3 }))
				.status,
		).toBe(200)
		const program = await (await call('GET', '/program', reader)).json()
		expect(program.program).toMatchObject({ welcomePoints: 3, expiryMonths: 9 })
	})

	it('multiplies an earn by the tier reached, never the welcome bonus, and shows the tier', async () => {
		await putTiers([SILVER, GOLD])
		await call('PUT', '/program', writer, { ...PROGRAM, welcomePoints: 10 })
		// 20000 minor = 200 base points; no tier yet: x1 plus the welcome bonus.
		sale('o1', 20_000)
		const first = await (await earn('o1')).json()
		expect(first).toMatchObject({ points: 200, welcomePoints: 10 })
		// 210 lifetime: Silver (x1.5) on the next event.
		sale('o2', 10_000)
		const second = await (await earn('o2')).json()
		expect(second.points).toBe(150)
		const member = await (await call('GET', '/members/c1', reader)).json()
		expect(member.member).toMatchObject({
			tier: 'Silver',
			lifetimeEarned: 360,
			tierStanding: {
				current: { name: 'Silver' },
				next: { name: 'Gold', pointsToGo: 140 },
			},
		})
		const list = await (await call('GET', '/members', reader)).json()
		expect(list.members[0]).toMatchObject({ customerId: 'c1', tier: 'Silver' })
		// A replay keeps the first answer, whatever the tiers are now.
		await putTiers([])
		const replay = await (await earn('o2')).json()
		expect(replay).toMatchObject({ points: 150, replayed: true })
		const rows = await (await getTenantDb(ORG_A)).select().from(loyaltyLedger)
		expect(rows.filter((row) => row.type === 'earn')).toHaveLength(2)
	})

	it('a tier saved after reading the program still applies to the next earn', async () => {
		sale('o1', 10_000)
		expect((await (await earn('o1')).json()).points).toBe(100)
		await putTiers([{ name: 'Start', threshold: 1, multiplierBp: 30_000 }])
		sale('o2', 10_000)
		expect((await (await earn('o2')).json()).points).toBe(300)
	})
})
