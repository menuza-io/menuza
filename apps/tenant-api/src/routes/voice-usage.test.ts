import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { phoneUsageReportSchema } from '@repo/common/phone-usage'
import {
	destroyTenantDb,
	getTenantDb,
	provisionTenantDb,
	voiceCalls,
} from '@repo/tenant-db'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { voiceSystemRoutes } from './voice.ts'

vi.mock('@repo/sms', () => ({ sendSms: vi.fn() }))
vi.mock('../lib/origin.ts', () => ({
	findActiveOrganizationById: vi.fn(),
	resolveOrganizationForBrowserAuth: vi.fn(),
}))

const orgId = 'clw9x0a12000008l00usage001'
const internalToken = 'test-internal-token-123456789'
const voiceToken = 'test-voice-agent-token-0123456789abcdef'

describe('phone agent usage report (#308)', () => {
	let tempDir: string
	let app: Hono

	const report = (body: unknown, token = internalToken) =>
		app.request('/api/voice/usage', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		})

	async function seed(
		startedAt: string,
		over: Partial<typeof voiceCalls.$inferInsert> = {},
	) {
		const db = await getTenantDb(orgId)
		await db.insert(voiceCalls).values({
			channel: 'phone',
			roomName: `room-${Math.random().toString(36).slice(2)}`,
			startedAt: new Date(startedAt),
			durationSeconds: 60,
			callerPhone: '+12125551234',
			summary: 'secret summary',
			transcript: [{ role: 'caller', text: 'my name is Maria', at: 0 }],
			...over,
		})
	}

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-usage-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.INTERNAL_COMMAND_TOKEN = internalToken
		process.env.VOICE_AGENT_TOKEN = voiceToken
		await provisionTenantDb(orgId)
		app = new Hono()
		app.route('/api/voice', voiceSystemRoutes)
	})

	afterEach(async () => {
		await destroyTenantDb(orgId).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it('reports calls and seconds per UTC day and location, and nothing about the callers', async () => {
		await seed('2026-11-02T10:00:00Z', {
			scopeId: 'loc_a',
			durationSeconds: 90,
		})
		await seed('2026-11-02T23:30:00Z', {
			scopeId: 'loc_a',
			durationSeconds: 30,
		})
		await seed('2026-11-02T11:00:00Z', {
			scopeId: 'loc_b',
			durationSeconds: 45,
		})
		await seed('2026-11-03T00:10:00Z', {
			scopeId: null,
			durationSeconds: 10,
			channel: 'web_test',
		})
		const res = await report({
			orgId,
			dataRegion: 'us',
			from: '2026-11-01',
			to: '2026-11-30',
		})
		expect(res.status).toBe(200)
		const body = await res.json()
		expect(body).toEqual({
			days: [
				{ day: '2026-11-02', scopeId: 'loc_a', calls: 2, seconds: 120 },
				{ day: '2026-11-02', scopeId: 'loc_b', calls: 1, seconds: 45 },
				{ day: '2026-11-03', scopeId: null, calls: 1, seconds: 10 },
			],
		})
		// The wire shape is the strict one the App parses, and carries no guest data.
		expect(phoneUsageReportSchema.safeParse(body).success).toBe(true)
		const text = JSON.stringify(body)
		for (const secret of [
			'2125551234',
			'Maria',
			'secret summary',
			'transcript',
		]) {
			expect(text).not.toContain(secret)
		}
	})

	it('counts only finished calls inside the range, the end day included', async () => {
		await seed('2026-10-31T23:59:00Z')
		await seed('2026-11-30T23:59:00Z')
		await seed('2026-12-01T00:00:00Z')
		await seed('2026-11-10T09:00:00Z', { durationSeconds: null })
		const body = (await (
			await report({
				orgId,
				dataRegion: 'us',
				from: '2026-11-01',
				to: '2026-11-30',
			})
		).json()) as { days: Array<{ day: string }> }
		expect(body.days.map((day) => day.day)).toEqual(['2026-11-30'])
	})

	it('needs the internal token, and a sane request', async () => {
		const body = {
			orgId,
			dataRegion: 'us',
			from: '2026-11-01',
			to: '2026-11-30',
		}
		expect((await report(body, voiceToken)).status).toBe(401)
		expect(
			(
				await app.request('/api/voice/usage', {
					method: 'POST',
					body: JSON.stringify(body),
				})
			).status,
		).toBe(401)
		expect((await report({ ...body, from: 'yesterday' })).status).toBe(400)
		expect(
			(await report({ ...body, from: '2026-11-30', to: '2026-11-01' })).status,
		).toBe(400)
		expect(
			(await report({ ...body, from: '2026-01-01', to: '2026-12-31' })).status,
		).toBe(400)
		expect((await report({ ...body, dataRegion: 'ksa' })).status).toBe(404)
		expect(
			(await report({ ...body, orgId: 'clw9x0a12000008l00missing0' })).status,
		).toBe(404)
	})
})
