import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
	customers,
	destroyTenantDb,
	getTenantDb,
	loyaltyTiers,
	provisionTenantDb,
	type TenantDatabase,
} from '@repo/tenant-db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { adjustPoints, saveProgram } from './loyalty-service.ts'
import {
	loadBroadcastAudience,
	setCustomerSubscription,
} from './marketing-audience.ts'
import { readLoyaltyAudience } from '@repo/common/loyalty'

const ORG = 'clw9x0a12000008l00loyaud'

describe('broadcast audience by loyalty standing', () => {
	let dir: string
	let db: TenantDatabase
	const ids: Record<string, string> = {}
	const tier: Record<string, string> = {}

	async function person(name: string, phone: string, points: number) {
		const [row] = await db
			.insert(customers)
			.values({ name, phone, phoneVerified: true })
			.returning()
		await setCustomerSubscription(db, {
			customerId: row!.id,
			topic: 'marketing',
			channel: 'sms',
			subscribed: true,
			source: 'operator',
		})
		if (points > 0) {
			await adjustPoints(db, {
				customerId: row!.id,
				points,
				reason: 'goodwill',
				idempotencyKey: `k-${name}`,
				actor: 'op',
				now: Date.now(),
			})
		}
		ids[name] = row!.id
	}
	const names = async (
		loyalty: Parameters<typeof loadBroadcastAudience>[1]['loyalty'],
	) => {
		const rows = await loadBroadcastAudience(db, { channel: 'sms', loyalty })
		const byId = new Map(Object.entries(ids).map(([k, v]) => [v, k]))
		return rows.map((r) => byId.get(r.id)).sort()
	}

	beforeEach(async () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-loyaud-'))
		process.env.TENANT_DB_DIR = dir
		await provisionTenantDb(ORG)
		db = await getTenantDb(ORG)
		await saveProgram(
			db,
			{
				status: 'active',
				unitLabel: 'points',
				earnMethod: 'visit',
				earnPoints: 1,
				earnPerMinor: 100,
				currency: null,
				minimumSpendMinor: 0,
				timeZone: 'UTC',
				welcomePoints: 0,
			} as never,
			'op',
			Date.now(),
		)
		await db.insert(loyaltyTiers).values([
			{ name: 'Silver', threshold: 10, multiplierBp: 10000 },
			{ name: 'Gold', threshold: 50, multiplierBp: 10000 },
		] as never)
		for (const t of await db.select().from(loyaltyTiers).all()) {
			tier[t.name] = t.id
		}
		await person('none', '+15550000001', 0)
		await person('silver', '+15550000002', 20)
		await person('gold', '+15550000003', 60)
	})

	afterEach(async () => {
		await destroyTenantDb(ORG).catch(() => {})
		fs.rmSync(dir, { recursive: true, force: true })
		delete process.env.TENANT_DB_DIR
	})

	it('filters by tier band', async () => {
		expect(await names({ tierId: tier.Silver })).toEqual(['silver'])
		expect(await names({ tierId: tier.Gold })).toEqual(['gold'])
	})

	it('filters by balance range and lifetime, counting no account as zero', async () => {
		expect(await names({ minBalance: 1 })).toEqual(['gold', 'silver'])
		expect(await names({ maxBalance: 0 })).toEqual(['none'])
		expect(await names({ minBalance: 20, maxBalance: 20 })).toEqual(['silver'])
		expect(await names({ minLifetimeEarned: 50 })).toEqual(['gold'])
	})

	it('an unknown tier or a damaged rule matches nobody; no rule matches everyone', async () => {
		expect(await names({ tierId: 'gone' })).toEqual([])
		expect(await names('invalid')).toEqual([])
		expect(await names(null)).toEqual(['gold', 'none', 'silver'])
		expect(await names({})).toEqual(['gold', 'none', 'silver'])
	})

	it('reads stored rules without ever widening one', () => {
		expect(readLoyaltyAudience(undefined)).toEqual({ status: 'none' })
		expect(readLoyaltyAudience({})).toEqual({ status: 'none' })
		expect(readLoyaltyAudience({ minBalance: 5 })).toEqual({
			status: 'filter',
			filter: { minBalance: 5 },
		})
		expect(readLoyaltyAudience({ minBalance: 5, maxBalance: 1 })).toEqual({
			status: 'invalid',
		})
		expect(readLoyaltyAudience({ minBalance: -1 })).toEqual({
			status: 'invalid',
		})
		expect(readLoyaltyAudience('x')).toEqual({ status: 'invalid' })
	})
})
