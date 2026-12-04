import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	customers,
	destroyTenantDb,
	getTenantDb,
	loyaltyAccounts,
	loyaltyLedger,
	provisionTenantDb,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { erasePerson } from '../services/person-erasure-service.ts'
import { loyaltyOperatorRoutes } from './operator-loyalty.ts'

const ORG_A = 'clw9x0a12000008l00test81'
const ORG_B = 'clw9x0a12000008l00test82'
const secret = 'test-operator-secret-123456789'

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

const PROGRAM = {
	status: 'active',
	unitLabel: 'stars',
	earnMethod: 'spend',
	earnPoints: 1,
	earnPerMinor: 100,
	currency: 'USD',
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
}

describe('operator loyalty routes', () => {
	let tempDir: string
	let app: Hono
	let writer: string
	let reader: string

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
	const adjust = (
		customerId: string,
		points: number,
		key: string,
		token = writer,
		reason = 'goodwill',
	) =>
		call('POST', `/members/${customerId}/adjust`, token, {
			points,
			reason,
			idempotencyKey: key,
		})

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-loyalty-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = secret
		process.env.TENANT_OPERATOR_TOKEN = secret
		await provisionTenantDb(ORG_A)
		await provisionTenantDb(ORG_B)
		const db = await getTenantDb(ORG_A)
		await db.insert(customers).values([
			{ id: 'c1', name: 'Ada Lovelace', phone: '+15550001' },
			{ id: 'c2', name: '100% Fan', phone: '+15550002' },
			{ id: 'c3', name: 'Grace', phone: '+15550003' },
		])
		await (
			await getTenantDb(ORG_B)
		)
			.insert(customers)
			.values({ id: 'b1', name: 'Other Org', phone: '+15559999' })
		app = new Hono()
		app.route('/operator/loyalty', loyaltyOperatorRoutes)
		writer = await mint({ canUpdate: true })
		reader = await mint()
	})

	afterEach(async () => {
		await destroyTenantDb(ORG_A).catch(() => {})
		await destroyTenantDb(ORG_B).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	async function activate(changes: Record<string, unknown> = {}) {
		const res = await call('PUT', '/program', writer, {
			...PROGRAM,
			...changes,
		})
		expect(res.status).toBe(200)
	}

	it('refuses a missing, wrong-area, wrong-scope or forged token', async () => {
		const forged = await new SignJWT({ orgId: ORG_A, role: 'operator' })
			.setProtectedHeader({ alg: 'HS256' })
			.setAudience('tenant-api-operator')
			.setIssuer(brand.shortName)
			.setExpirationTime('15m')
			.sign(new TextEncoder().encode('some-other-secret-1234567890'))
		for (const token of [
			null,
			forged,
			await mint({ area: 'marketing' }),
			await mint({ area: 'automations' }),
			await mint({ scope: 'funnel' }),
		]) {
			expect((await call('GET', '/program', token)).status).toBe(401)
			expect((await call('GET', '/members', token)).status).toBe(401)
			expect((await call('GET', '/members/c1', token)).status).toBe(401)
			expect((await call('PUT', '/program', token, {})).status).toBe(401)
			expect((await adjust('c1', 5, 'key-00001', token as string)).status).toBe(
				401,
			)
		}
	})

	it('refuses a plain customers token (flag claim missing) on every route', async () => {
		const plain = await mint({ canUpdate: true, loyalty: undefined })
		const falsy = await mint({ canUpdate: true, loyalty: false })
		for (const token of [plain, falsy]) {
			expect((await call('GET', '/program', token)).status).toBe(401)
			expect((await call('PUT', '/program', token, {})).status).toBe(401)
			expect((await call('GET', '/members', token)).status).toBe(401)
			expect((await call('GET', '/members/c1', token)).status).toBe(401)
			expect((await adjust('c1', 5, 'key-00001', token)).status).toBe(401)
		}
	})

	it('lets a read-only token read but not change anything', async () => {
		expect((await call('GET', '/program', reader)).status).toBe(200)
		expect((await call('GET', '/members', reader)).status).toBe(200)
		const put = await call('PUT', '/program', reader, {
			...PROGRAM,
		})
		expect(put.status).toBe(403)
		expect((await adjust('c1', 5, 'key-00001', reader)).status).toBe(403)
	})

	it('reads a paused default program and saves changes', async () => {
		const first = await (await call('GET', '/program', reader)).json()
		expect(first.program).toMatchObject({
			status: 'paused',
			unitLabel: 'points',
		})
		await activate()
		const again = await (await call('GET', '/program', reader)).json()
		expect(again.program).toMatchObject({
			status: 'active',
			unitLabel: 'stars',
		})
		expect(
			(await call('PUT', '/program', writer, { status: 'live' })).status,
		).toBe(400)
	})

	it('refuses an adjustment while the program is paused', async () => {
		const res = await adjust('c1', 5, 'key-00001')
		expect(res.status).toBe(409)
		expect((await res.json()).error).toBe('program_inactive')
	})

	it('adds and removes points, keeping the ledger and the balance in step', async () => {
		await activate()
		const added = await adjust('c1', 50, 'key-00001')
		expect(added.status).toBe(201)
		expect(await added.json()).toMatchObject({ balance: 50, replayed: false })
		const removed = await adjust('c1', -20, 'key-00002', writer, 'correction')
		expect(await removed.json()).toMatchObject({ balance: 30 })

		const detail = (await (await call('GET', '/members/c1', reader)).json())
			.member
		expect(detail).toMatchObject({
			customerId: 'c1',
			balance: 30,
			lifetimeEarned: 50,
		})
		expect(detail.history.map((h: { points: number }) => h.points)).toEqual([
			-20, 50,
		])
		const db = await getTenantDb(ORG_A)
		const [row] = await db
			.select()
			.from(loyaltyLedger)
			.where(eq(loyaltyLedger.idempotencyKey, 'key-00001'))
		expect(row).toMatchObject({ actor: 'user-1', balanceAfter: 50 })
	})

	it('never lets a balance go below zero', async () => {
		await activate()
		await adjust('c1', 10, 'key-00001')
		const res = await adjust('c1', -11, 'key-00002')
		expect(res.status).toBe(409)
		expect((await res.json()).error).toBe('insufficient_balance')
		const db = await getTenantDb(ORG_A)
		const [account] = await db.select().from(loyaltyAccounts)
		expect(account?.balance).toBe(10)
	})

	it('leaves no account row behind when a change is refused', async () => {
		await activate()
		const res = await adjust('c3', -5, 'key-00001')
		expect(res.status).toBe(409)
		const db = await getTenantDb(ORG_A)
		expect(await db.select().from(loyaltyAccounts)).toHaveLength(0)
		expect(await db.select().from(loyaltyLedger)).toHaveLength(0)
	})

	it('refuses a balance above the limit', async () => {
		await activate()
		let n = 0
		// 100 x 100,000 reaches the 10,000,000 ceiling exactly.
		for (; n < 100; n++) {
			const res = await adjust('c1', 100_000, `key-big-${n}`)
			expect(res.status).toBe(201)
		}
		const res = await adjust('c1', 1, 'key-over-1')
		expect((await res.json()).error).toBe('balance_limit')
	})

	it('treats a repeated key as the same change and a reused key as a conflict', async () => {
		await activate()
		const first = await adjust('c1', 10, 'key-00001')
		expect(first.status).toBe(201)
		const repeat = await adjust('c1', 10, 'key-00001')
		expect(repeat.status).toBe(200)
		expect(await repeat.json()).toMatchObject({ balance: 10, replayed: true })
		const db = await getTenantDb(ORG_A)
		expect(await db.select().from(loyaltyLedger)).toHaveLength(1)

		const other = await adjust('c1', 11, 'key-00001')
		expect(other.status).toBe(409)
		expect((await other.json()).error).toBe('idempotency_conflict')
		const otherCustomer = await adjust('c3', 10, 'key-00001')
		expect(otherCustomer.status).toBe(409)
	})

	it('adds up overlapping adjustments instead of overwriting them', async () => {
		await activate()
		const results = await Promise.all(
			Array.from({ length: 12 }, (_, i) => adjust('c1', 5, `key-par-${i}`)),
		)
		expect(results.map((r) => r.status)).toEqual(Array(12).fill(201))
		const db = await getTenantDb(ORG_A)
		const [account] = await db.select().from(loyaltyAccounts)
		expect(account).toMatchObject({ balance: 60, lifetimeEarned: 60 })
		const rows = await db.select().from(loyaltyLedger)
		expect(rows).toHaveLength(12)
		expect(Math.max(...rows.map((r) => r.balanceAfter))).toBe(60)
	})

	it('answers two simultaneous requests with the same key as one change', async () => {
		await activate()
		const [a, b] = await Promise.all([
			adjust('c1', 10, 'key-same-1'),
			adjust('c1', 10, 'key-same-1'),
		])
		expect([a.status, b.status].sort()).toEqual([200, 201])
		const db = await getTenantDb(ORG_A)
		expect(await db.select().from(loyaltyLedger)).toHaveLength(1)
		const [account] = await db.select().from(loyaltyAccounts)
		expect(account?.balance).toBe(10)
	})

	it('rejects bad bodies and unknown customers', async () => {
		await activate()
		for (const body of [
			{ points: 0, reason: 'goodwill', idempotencyKey: 'key-00001' },
			{ points: 1.5, reason: 'goodwill', idempotencyKey: 'key-00001' },
			{ points: 100_001, reason: 'goodwill', idempotencyKey: 'key-00001' },
			{ points: 5, reason: 'free text', idempotencyKey: 'key-00001' },
			{ points: 5, reason: 'goodwill', idempotencyKey: 'short' },
			{ points: 5, reason: 'goodwill', idempotencyKey: "x'; DROP TABLE--" },
		]) {
			const res = await call('POST', '/members/c1/adjust', writer, body)
			expect(res.status, JSON.stringify(body)).toBe(400)
		}
		expect((await adjust('nope', 5, 'key-00001')).status).toBe(404)
		expect((await call('GET', '/members/nope', reader)).status).toBe(404)
		expect((await call('GET', '/members/a%20b', reader)).status).toBe(400)
	})

	it('lists customers with balances, searches literally, and pages', async () => {
		await activate()
		await adjust('c3', 40, 'key-00001')
		const all = await (await call('GET', '/members', reader)).json()
		expect(all.total).toBe(3)
		expect(all.members[0]).toMatchObject({ customerId: 'c3', balance: 40 })
		expect(all.members.map((m: { name: string }) => m.name)).not.toContain(
			'Other Org',
		)

		const byName = await (
			await call('GET', '/members?search=ada', reader)
		).json()
		expect(
			byName.members.map((m: { customerId: string }) => m.customerId),
		).toEqual(['c1'])
		const byPhone = await (
			await call('GET', '/members?search=5550003', reader)
		).json()
		expect(byPhone.total).toBe(1)
		// `%` is a literal here, not a wildcard.
		const percent = await (
			await call('GET', '/members?search=%25', reader)
		).json()
		expect(
			percent.members.map((m: { customerId: string }) => m.customerId),
		).toEqual(['c2'])
		const underscore = await (
			await call('GET', '/members?search=_', reader)
		).json()
		expect(underscore.total).toBe(0)
		const page2 = await (await call('GET', '/members?page=2', reader)).json()
		expect(page2.members).toEqual([])
	})

	it('keeps organizations apart', async () => {
		await activate()
		await adjust('c1', 10, 'key-00001')
		const tokenB = await mint({ canUpdate: true }, ORG_B)
		expect((await call('GET', '/members/c1', tokenB)).status).toBe(404)
		expect((await adjust('c1', 5, 'key-00009', tokenB)).status).toBe(409)
		const members = await (await call('GET', '/members', tokenB)).json()
		expect(
			members.members.map((m: { customerId: string }) => m.customerId),
		).toEqual(['b1'])
	})

	it('sends no-store on every answer', async () => {
		const res = await call('GET', '/members', reader)
		expect(res.headers.get('Cache-Control')).toBe('private, no-store')
	})

	it('is gone with the person when they are erased', async () => {
		await activate()
		await adjust('c1', 10, 'key-00001')
		await adjust('c3', 10, 'key-00002')
		const db = await getTenantDb(ORG_A)
		await erasePerson(db, { customerId: 'c1' }, { actorId: 'user-1' })
		const accounts = await db.select().from(loyaltyAccounts)
		expect(accounts.map((a) => a.customerId)).toEqual(['c3'])
		const ledger = await db.select().from(loyaltyLedger)
		expect(ledger.map((l) => l.customerId)).toEqual(['c3'])
	})
})
