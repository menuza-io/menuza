import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { brand } from '@repo/config/brand'
import {
	destroyTenantDb,
	getTenantDb,
	marketingTestSends,
	provisionTenantDb,
} from '@repo/tenant-db'
import { sendTenantEmail } from '../lib/tenant-email.ts'
import { TEST_SEND_LIMIT } from '../services/broadcast-test-send.ts'
import { operatorRoutes } from './operator.ts'

vi.mock('@repo/email', () => ({
	getOciMarketingMetrics: vi.fn().mockResolvedValue(null),
	isOciEngagementLoggingConfigured: vi.fn().mockReturnValue(false),
}))
vi.mock('../lib/tenant-email.ts', () => ({
	sendTenantEmail: vi.fn().mockResolvedValue({ status: 'success' }),
}))

const orgId = 'clw9x0a12000008l00tstsnd1'
const secret = 'test-operator-secret-123456789'

function mint(claims: Record<string, unknown> = {}) {
	return new SignJWT({
		orgId,
		role: 'operator',
		area: 'marketing',
		sub: 'user-1',
		canUpdate: true,
		testEmail: 'owner@example.test',
		...claims,
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api-operator')
		.setIssuer(brand.shortName)
		.setExpirationTime('5m')
		.sign(new TextEncoder().encode(secret))
}

describe('POST /operator/marketing/test-send', () => {
	let tempDir: string
	let app: Hono

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-testsend-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = secret
		process.env.TENANT_OPERATOR_TOKEN = secret
		await provisionTenantDb(orgId)
		app = new Hono()
		app.route('/operator', operatorRoutes)
		vi.mocked(sendTenantEmail).mockReset()
		vi.mocked(sendTenantEmail).mockResolvedValue({ status: 'success' } as never)
	})

	afterEach(async () => {
		await destroyTenantDb(orgId).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	async function post(body: unknown, claims?: Record<string, unknown>) {
		return app.request('/operator/marketing/test-send', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${await mint(claims)}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})
	}

	const message = {
		channel: 'email',
		subject: 'Hi {{name}}',
		content: 'Hello {{name}}',
		contentHtml: '<p>Hello {{name}}</p>',
	}

	it('sends to the address in the token, with a [Test] subject and a sample name', async () => {
		const res = await post({ ...message, to: 'attacker@example.test' })
		expect(res.status).toBe(200)
		const sent = vi.mocked(sendTenantEmail).mock.calls[0]![0]
		expect(sent.to).toBe('owner@example.test')
		expect(sent.subject).toBe('[Test] Hi Alex')
		expect(sent.html).toContain('Hello Alex')
	})

	it('refuses a token with no recipient or no update right', async () => {
		expect((await post(message, { testEmail: undefined })).status).toBe(400)
		expect((await post(message, { testEmail: 'not-an-email' })).status).toBe(
			400,
		)
		expect((await post(message, { canUpdate: false })).status).toBe(403)
		expect(sendTenantEmail).not.toHaveBeenCalled()
	})

	it('refuses an empty message and an sms channel', async () => {
		expect(
			(await post({ ...message, content: ' ', contentHtml: null })).status,
		).toBe(400)
		expect((await post({ ...message, channel: 'sms' })).status).toBe(400)
	})

	it('limits an operator to ten an hour, and keeps no address', async () => {
		for (let i = 0; i < TEST_SEND_LIMIT.max; i += 1) {
			expect((await post(message)).status).toBe(200)
		}
		const limited = await post(message)
		expect(limited.status).toBe(429)
		expect(await limited.json()).toEqual({ error: 'test_send_limited' })
		const db = await getTenantDb(orgId)
		const rows = await db.select().from(marketingTestSends)
		expect(rows).toHaveLength(TEST_SEND_LIMIT.max)
		expect(JSON.stringify(rows)).not.toContain('owner@example.test')
		// Another operator still has their own allowance.
		expect((await post(message, { sub: 'user-2' })).status).toBe(200)
	})

	it('answers 502 when the provider fails', async () => {
		vi.mocked(sendTenantEmail).mockResolvedValue({
			status: 'error',
			error: { message: 'down' },
		} as never)
		const res = await post(message)
		expect(res.status).toBe(502)
		expect(await res.json()).toEqual({ error: 'test_send_failed' })
	})
})
