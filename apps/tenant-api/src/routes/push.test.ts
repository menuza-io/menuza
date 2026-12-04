import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MockPushProvider } from '@repo/common/expo-push'
import { brand } from '@repo/config/brand'
import {
	customerPushDevices,
	customers,
	destroyTenantDb,
	getTenantDb,
	provisionTenantDb,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncEnvFromProcess } from '../lib/secrets.ts'
import {
	sendCustomerPush,
	setCustomerPushProvider,
} from '../services/customer-push.ts'
import { pushRoutes } from './push.ts'

const orgId = 'clw9x0a12000008l00test09'
const jwtSecret = 'test-jwt-secret-123456789'

vi.mock('../lib/origin.ts', () => ({
	// The organization lives in whichever region this node serves.
	findActiveOrganizationById: vi.fn(async () => ({
		id: 'clw9x0a12000008l00test09',
		slug: 'push-test',
		customDomain: null,
		hasProvisionedDb: true,
		dataRegion: process.env.DATA_REGION ?? 'us',
	})),
}))

async function tokenFor(customerId: string) {
	return new SignJWT({
		customerId,
		orgId,
		name: 'Sam',
		orgSlug: 'push-test',
		type: 'access',
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api')
		.setIssuer(brand.slug)
		.setExpirationTime('15m')
		.sign(new TextEncoder().encode(jwtSecret))
}

const expoToken = (n: string) => `ExponentPushToken[device-${n}-abcdefgh]`

describe('customer push routes and sender', () => {
	let app: Hono
	let tempDir: string
	let customerId: string
	let otherId: string
	let accessToken: string
	let otherToken: string
	let provider: MockPushProvider

	const call = (
		method: string,
		url: string,
		body?: unknown,
		token: string | null = accessToken,
	) =>
		app.request(url, {
			method,
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
				'Content-Type': 'application/json',
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	const register = (n: string, token = accessToken) =>
		call(
			'POST',
			'/push/devices',
			{ token: expoToken(n), platform: 'ios', locale: 'ar' },
			token,
		)

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-push-test-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.JWT_SECRET = jwtSecret
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		delete process.env.PUSH_ENABLED
		delete process.env.PUSH_KSA_APPROVED
		syncEnvFromProcess()
		provider = new MockPushProvider()
		setCustomerPushProvider(provider)

		await provisionTenantDb(orgId)
		const db = await getTenantDb(orgId)
		const [a, b] = await db
			.insert(customers)
			.values([
				{ name: 'Sam', phone: '+15555550111', phoneVerified: true },
				{ name: 'Alex', phone: '+15555550112', phoneVerified: true },
			])
			.returning()
		customerId = a!.id
		otherId = b!.id
		accessToken = await tokenFor(customerId)
		otherToken = await tokenFor(otherId)
		app = new Hono()
		app.route('/push', pushRoutes)
	})

	afterEach(async () => {
		setCustomerPushProvider(null)
		vi.unstubAllEnvs()
		process.env.DATA_REGION = 'us'
		syncEnvFromProcess()
		await destroyTenantDb(orgId).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
		delete process.env.TENANT_DB_DIR
	})

	it('requires a signed-in customer on every route', async () => {
		expect(
			(await call('GET', '/push/preferences', undefined, null)).status,
		).toBe(401)
		expect(
			(await call('PUT', '/push/preferences', { marketing: true }, null))
				.status,
		).toBe(401)
		expect((await call('POST', '/push/devices', {}, null)).status).toBe(401)
		expect(
			(await call('DELETE', '/push/devices/x', undefined, null)).status,
		).toBe(401)
	})

	it('registers a device once per token and refreshes it', async () => {
		const first = await register('1')
		expect(first.status).toBe(201)
		const { id } = (await first.json()) as { id: string }
		const again = await register('1')
		expect(((await again.json()) as { id: string }).id).toBe(id)
		const db = await getTenantDb(orgId)
		expect(await db.select().from(customerPushDevices)).toHaveLength(1)
	})

	it('moves a token to the customer who signs in on the phone next', async () => {
		await register('1')
		await register('1', otherToken)
		const db = await getTenantDb(orgId)
		const rows = await db.select().from(customerPushDevices)
		expect(rows).toHaveLength(1)
		expect(rows[0]!.customerId).toBe(otherId)
	})

	it('rejects a token that is not an Expo token and extra fields', async () => {
		const bad = await call('POST', '/push/devices', {
			token: 'not-a-token',
			platform: 'ios',
		})
		expect(bad.status).toBe(400)
		const extra = await call('POST', '/push/devices', {
			token: expoToken('1'),
			platform: 'ios',
			phone: '+15555550111',
		})
		expect(extra.status).toBe(400)
	})

	it('keeps at most five devices, dropping the oldest', async () => {
		for (const n of ['1', '2', '3', '4', '5', '6']) {
			expect((await register(n)).status).toBe(201)
			await new Promise((resolve) => setTimeout(resolve, 3))
		}
		const db = await getTenantDb(orgId)
		const tokens = (await db.select().from(customerPushDevices)).map(
			(row) => row.pushToken,
		)
		expect(tokens).toHaveLength(5)
		expect(tokens).not.toContain(expoToken('1'))
		expect(tokens).toContain(expoToken('6'))
	})

	it("deletes only the caller's own device", async () => {
		const { id } = (await (await register('1')).json()) as { id: string }
		expect(
			(await call('DELETE', `/push/devices/${id}`, undefined, otherToken))
				.status,
		).toBe(404)
		expect((await call('DELETE', `/push/devices/${id}`)).status).toBe(204)
		expect((await call('DELETE', `/push/devices/${id}`)).status).toBe(404)
	})

	it('keeps marketing off until the customer turns it on', async () => {
		const before = await (await call('GET', '/push/preferences')).json()
		expect(before).toEqual({ available: true, marketing: false })
		const set = await call('PUT', '/push/preferences', { marketing: true })
		expect(await set.json()).toEqual({ available: true, marketing: true })
		expect(await (await call('GET', '/push/preferences')).json()).toEqual({
			available: true,
			marketing: true,
		})
		// Preferences are per customer.
		expect(
			await (
				await call('GET', '/push/preferences', undefined, otherToken)
			).json(),
		).toEqual({
			available: true,
			marketing: false,
		})
		expect(
			(await call('PUT', '/push/preferences', { marketing: 'yes' })).status,
		).toBe(400)
	})

	it('reports unavailable and refuses registration when the kill switch is off', async () => {
		vi.stubEnv('PUSH_ENABLED', 'false')
		expect(await (await call('GET', '/push/preferences')).json()).toEqual({
			available: false,
		})
		expect((await register('1')).status).toBe(503)
		expect(
			(await call('PUT', '/push/preferences', { marketing: true })).status,
		).toBe(503)
	})

	it('is off on the KSA node until it is approved', async () => {
		vi.stubEnv('DATA_REGION', 'ksa')
		syncEnvFromProcess()
		expect(await (await call('GET', '/push/preferences')).json()).toEqual({
			available: false,
		})
		vi.stubEnv('PUSH_KSA_APPROVED', 'true')
		expect((await call('GET', '/push/preferences')).status).toBe(200)
		expect(
			(
				(await (await call('GET', '/push/preferences')).json()) as {
					available: boolean
				}
			).available,
		).toBe(true)
	})

	it('still lets a device be removed when push is switched off', async () => {
		const { id } = (await (await register('1')).json()) as { id: string }
		vi.stubEnv('PUSH_ENABLED', 'false')
		expect((await call('DELETE', `/push/devices/${id}`)).status).toBe(204)
	})

	describe('sendCustomerPush', () => {
		it('sends a service push to every device with an id-only payload', async () => {
			await register('1')
			await register('2')
			const db = await getTenantDb(orgId)
			const result = await sendCustomerPush(db, customerId, {
				kind: 'service',
				title: 'Your visit',
				body: 'See your latest update',
				path: '/profile',
				messageId: 'msg_1',
			})
			expect(result).toEqual({
				status: 'sent',
				accepted: 2,
				failed: 0,
				removed: 0,
			})
			expect(provider.sent).toHaveLength(2)
			for (const message of provider.sent) {
				expect(message.data).toEqual({
					kind: 'service',
					url: '/profile',
					messageId: 'msg_1',
				})
				expect(JSON.stringify(message)).not.toMatch(/Sam|\+1555|sam@/)
			}
		})

		it('needs the marketing opt-in for a marketing push', async () => {
			await register('1')
			const db = await getTenantDb(orgId)
			const payload = {
				kind: 'marketing',
				title: 'Offer',
				body: 'Come in',
			} as const
			expect(await sendCustomerPush(db, customerId, payload)).toEqual({
				status: 'skipped',
				reason: 'no_marketing_consent',
			})
			await call('PUT', '/push/preferences', { marketing: true })
			expect((await sendCustomerPush(db, customerId, payload)).status).toBe(
				'sent',
			)
			await call('PUT', '/push/preferences', { marketing: false })
			expect((await sendCustomerPush(db, customerId, payload)).status).toBe(
				'skipped',
			)
		})

		it('skips with no device or when disabled, and never reaches another customer', async () => {
			const db = await getTenantDb(orgId)
			const payload = { kind: 'service', title: 'Hi', body: 'There' } as const
			expect(await sendCustomerPush(db, customerId, payload)).toEqual({
				status: 'skipped',
				reason: 'no_device',
			})
			await register('1', otherToken)
			expect((await sendCustomerPush(db, customerId, payload)).status).toBe(
				'skipped',
			)
			expect(provider.sent).toHaveLength(0)
			vi.stubEnv('PUSH_ENABLED', 'off')
			expect(await sendCustomerPush(db, otherId, payload)).toEqual({
				status: 'skipped',
				reason: 'disabled',
			})
		})

		it('refuses payloads with extra fields or an absolute link', async () => {
			const db = await getTenantDb(orgId)
			const base = { kind: 'service', title: 'Hi', body: 'There' } as const
			await expect(
				sendCustomerPush(db, customerId, { ...base, phone: '+1555' } as never),
			).rejects.toThrow()
			await expect(
				sendCustomerPush(db, customerId, {
					...base,
					path: 'https://evil.test/x',
				}),
			).rejects.toThrow()
			await expect(
				sendCustomerPush(db, customerId, { ...base, path: '//evil.test/x' }),
			).rejects.toThrow()
		})

		it('deletes a device the provider says is gone', async () => {
			await register('1')
			await register('2')
			provider.invalidTokens.add(expoToken('1'))
			const db = await getTenantDb(orgId)
			const result = await sendCustomerPush(db, customerId, {
				kind: 'service',
				title: 'Hi',
				body: 'There',
			})
			expect(result).toEqual({
				status: 'sent',
				accepted: 1,
				failed: 1,
				removed: 1,
			})
			const left = await db
				.select()
				.from(customerPushDevices)
				.where(eq(customerPushDevices.customerId, customerId))
			expect(left.map((row) => row.pushToken)).toEqual([expoToken('2')])
		})
	})
})
