import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
	customerSubscriptions,
	customers,
	destroyTenantDb,
	getTenantDb,
	marketingMessages,
	provisionTenantDb,
	smsInboundEvents,
} from '@repo/tenant-db'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncEnvFromProcess } from '../lib/secrets.ts'
import { mockSignature } from '../lib/sms-inbound-provider.ts'
import { smsInboundInternalRoutes } from '../routes/sms-webhook.ts'
import { setCustomerSubscription } from './marketing-audience.ts'
import { eraseSmsInboundEvents } from './sms-inbound.ts'
import {
	applyInboundSms,
	applyInboundSmsForOrg,
	joinOrganizationNames,
} from './sms-inbound.ts'
import { handleInboundSmsWebhook } from './sms-inbound-webhook.ts'
import { isInboundProvider } from '../lib/sms-inbound-provider.ts'
import { lookupActiveOrganizationById } from '../lib/origin.ts'
import {
	pruneSmsInboundEventsForOrg,
	replyOrganizationName,
	safeNormalizePhone,
} from './sms-inbound.ts'

const orgId = 'clw9x0a12000008l00test08'
const otherOrgId = 'clw9x0a12000008l00test09'
const TOKEN = 'inbound-test-token-123'
const PHONE = '+15555550123'

vi.mock('../lib/origin.ts', () => ({
	findActiveOrganizationById: vi.fn().mockResolvedValue({
		id: 'clw9x0a12000008l00test08',
		name: 'Corner Cafe',
		dataRegion: 'us',
	}),
	lookupActiveOrganizationById: vi.fn().mockResolvedValue({
		status: 'active',
		organization: { id: 'clw9x0a12000008l00test08', name: 'Corner Cafe' },
	}),
}))

describe('inbound text replies', () => {
	let tempDir: string
	let customerId: string

	async function seed(id: string, phone = PHONE) {
		await provisionTenantDb(id)
		const db = await getTenantDb(id)
		const [customer] = await db
			.insert(customers)
			.values({ name: 'Sam', phone, phoneVerified: true })
			.returning()
		const now = new Date()
		await setCustomerSubscription(db, {
			customerId: customer!.id,
			topic: 'marketing',
			channel: 'sms',
			subscribed: true,
			source: 'signup',
			now,
		})
		await db.insert(marketingMessages).values({
			customerId: customer!.id,
			channel: 'sms',
			status: 'Sent',
			sentAt: now,
		})
		return { db, customerId: customer!.id }
	}

	async function subscription(db: Awaited<ReturnType<typeof getTenantDb>>) {
		return db
			.select()
			.from(customerSubscriptions)
			.where(
				and(
					eq(customerSubscriptions.customerId, customerId),
					eq(customerSubscriptions.channel, 'sms'),
				),
			)
			.get()
	}

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-sms-in-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.TWILIO_AUTH_TOKEN = TOKEN
		process.env.SMS_INBOUND_ENABLED = 'true'
		process.env.NODE_ENV = 'test'
		process.env.TENANT_API_URL = 'http://localhost:3007'
		syncEnvFromProcess()
	})

	afterEach(async () => {
		await destroyTenantDb(orgId).catch(() => undefined)
		await destroyTenantDb(otherOrgId).catch(() => undefined)
		fs.rmSync(tempDir, { recursive: true, force: true })
		delete process.env.SMS_INBOUND_ENABLED
	})

	it('STOP opts the phone out of text consent and logs the event', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		const outcome = await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000001',
			from: PHONE,
			keyword: 'stop',
		})
		expect(outcome).toMatchObject({ status: 'applied', customers: 1 })
		const row = await subscription(seeded.db)
		expect(row?.unsubscribedAt).not.toBeNull()
		expect(row?.source).toBe('sms_reply')
		const events = await seeded.db.select().from(smsInboundEvents)
		expect(events).toHaveLength(1)
		expect(events[0]).toMatchObject({ keyword: 'stop' })
		// Only a hash: never the phone number.
		expect(JSON.stringify(events[0])).not.toContain('5555550123')
	})

	it('processes a retried message once', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		const input = {
			providerMessageId: 'SM0000002',
			from: PHONE,
			keyword: 'stop' as const,
		}
		await applyInboundSmsForOrg(orgId, input)
		expect(await applyInboundSmsForOrg(orgId, input)).toEqual({
			status: 'duplicate',
			organizationName: 'Corner Cafe',
			applied: true,
		})
		expect(await seeded.db.select().from(smsInboundEvents)).toHaveLength(1)
	})

	it('writes nothing for a phone this organization never texted', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await seeded.db.delete(marketingMessages)
		const outcome = await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000003',
			from: PHONE,
			keyword: 'stop',
		})
		expect(outcome).toEqual({ status: 'no_match' })
		expect((await subscription(seeded.db))?.unsubscribedAt).toBeNull()
		expect(await seeded.db.select().from(smsInboundEvents)).toHaveLength(0)
	})

	it('writes nothing for an unknown phone or an invalid sender', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000004',
				from: '+15555559999',
				keyword: 'stop',
			}),
		).toEqual({ status: 'no_match' })
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000005',
				from: 'abc',
				keyword: 'stop',
			}),
		).toEqual({ status: 'no_match' })
		expect(await seeded.db.select().from(smsInboundEvents)).toHaveLength(0)
	})

	it('START restores only what a STOP reply took away', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000006',
			from: PHONE,
			keyword: 'stop',
		})
		const started = await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000007',
			from: PHONE,
			keyword: 'start',
		})
		expect(started).toMatchObject({ status: 'applied' })
		expect((await subscription(seeded.db))?.unsubscribedAt).toBeNull()
		// A second START has nothing left to restore.
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000008',
				from: PHONE,
				keyword: 'start',
			}),
		).toEqual({ status: 'no_match' })
	})

	it('START does not undo an opt-out made another way', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'marketing',
			channel: 'sms',
			subscribed: false,
			source: 'profile',
		})
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000009',
				from: PHONE,
				keyword: 'start',
			}),
		).toEqual({ status: 'no_match' })
		expect((await subscription(seeded.db))?.unsubscribedAt).not.toBeNull()
	})

	it('STOP does not relabel an opt-out made another way, so START leaves it out', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'marketing',
			channel: 'sms',
			subscribed: false,
			source: 'profile',
		})
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000020',
			from: PHONE,
			keyword: 'stop',
		})
		expect((await subscription(seeded.db))?.source).toBe('profile')
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000021',
				from: PHONE,
				keyword: 'start',
			}),
		).toEqual({ status: 'no_match' })
		expect((await subscription(seeded.db))?.unsubscribedAt).not.toBeNull()
	})

	it('with mixed topics STOP then START restores only the topic STOP ended', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'product_updates',
			channel: 'sms',
			subscribed: true,
			source: 'signup',
		})
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'product_updates',
			channel: 'sms',
			subscribed: false,
			source: 'operator',
		})
		for (const [id, keyword] of [
			['SM0000022', 'stop'],
			['SM0000023', 'start'],
		] as const) {
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: id,
				from: PHONE,
				keyword,
			})
		}
		const rows = await seeded.db.select().from(customerSubscriptions)
		const byTopic = Object.fromEntries(rows.map((r) => [r.topic, r]))
		expect(byTopic.marketing?.unsubscribedAt).toBeNull()
		expect(byTopic.product_updates?.unsubscribedAt).not.toBeNull()
		expect(byTopic.product_updates?.source).toBe('operator')
	})

	it('a retry after a partial failure builds the complete confirmation', async () => {
		let fail = true
		const applied = new Set<string>()
		const fanOut = {
			orgIds: ['a', 'b'],
			applyToOrg: async (id: string) => {
				if (id === 'b' && fail) throw new Error('boom')
				if (applied.has(id))
					return {
						status: 'duplicate' as const,
						organizationName: id,
						applied: true,
					}
				applied.add(id)
				return {
					status: 'applied' as const,
					organizationName: id,
					customers: 1,
				}
			},
		}
		const input = {
			providerMessageId: 'SM0000024',
			from: PHONE,
			keyword: 'stop' as const,
		}
		expect((await applyInboundSms(fanOut, input)).failed).toBe(1)
		fail = false
		const retry = await applyInboundSms(fanOut, input)
		expect(retry.failed).toBe(0)
		expect(retry.reply).toMatch(/(a and b|b and a):/)
		// A further retry with everything done answers nothing new.
		expect((await applyInboundSms(fanOut, input)).reply).toBeNull()
	})

	it('never throws on a number the normaliser rejects', async () => {
		expect(safeNormalizePhone('+0000000')).toBeNull()
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000030',
				from: '+0000000',
				keyword: 'stop',
			}),
		).toEqual({ status: 'no_match' })
	})

	it('matches a sender written without the plus sign', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		const outcome = await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000031',
			from: PHONE.slice(1),
			keyword: 'stop',
		})
		expect(outcome).toMatchObject({ status: 'applied' })
	})

	it('cleans the organization name for a text body', () => {
		expect(replyOrganizationName('Cafe\n\u0007  Corner')).toBe('Cafe Corner')
		expect(replyOrganizationName('x'.repeat(100)).length).toBeLessThanOrEqual(
			40,
		)
	})

	it('does not fail the message for an organization that is gone', async () => {
		vi.mocked(lookupActiveOrganizationById).mockResolvedValueOnce({
			status: 'gone',
		})
		const result = await applyInboundSms(
			{
				orgIds: ['gone'],
				applyToOrg: async () => {
					throw new Error('no such database')
				},
			},
			{ providerMessageId: 'SM0000033', from: PHONE, keyword: 'stop' },
		)
		expect(result).toMatchObject({ failed: 0, skipped: 1 })
	})

	it('counts a failed organization lookup as a failure to retry', async () => {
		for (const arrange of [
			() =>
				vi
					.mocked(lookupActiveOrganizationById)
					.mockResolvedValueOnce({ status: 'error' }),
			() =>
				vi
					.mocked(lookupActiveOrganizationById)
					.mockRejectedValueOnce(new Error('timeout')),
		]) {
			arrange()
			const result = await applyInboundSms(
				{
					orgIds: ['x'],
					applyToOrg: async () => {
						throw new Error('db down')
					},
				},
				{ providerMessageId: 'SM0000034', from: PHONE, keyword: 'stop' },
			)
			expect(result).toMatchObject({ failed: 1, skipped: 0 })
		}
	})

	it('refuses the mock provider unless NODE_ENV is explicit', () => {
		expect(isInboundProvider('mock')).toBe(true)
		const saved = process.env.NODE_ENV
		delete process.env.NODE_ENV
		syncEnvFromProcess()
		try {
			expect(isInboundProvider('mock')).toBe(false)
		} finally {
			process.env.NODE_ENV = saved
			syncEnvFromProcess()
		}
	})

	it('STOP, then a profile opt-out, then START stays out', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000040',
			from: PHONE,
			keyword: 'stop',
		})
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'marketing',
			channel: 'sms',
			subscribed: false,
			source: 'profile',
		})
		expect((await subscription(seeded.db))?.source).toBe('profile')
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000041',
				from: PHONE,
				keyword: 'start',
			}),
		).toEqual({ status: 'no_match' })
		expect((await subscription(seeded.db))?.unsubscribedAt).not.toBeNull()
	})

	it('STOP, re-subscribe on the profile, then STOP again ends it again', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000042',
			from: PHONE,
			keyword: 'stop',
		})
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'marketing',
			channel: 'sms',
			subscribed: true,
			source: 'profile',
		})
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000043',
			from: PHONE,
			keyword: 'stop',
		})
		const row = await subscription(seeded.db)
		expect(row?.unsubscribedAt).not.toBeNull()
		expect(row?.source).toBe('sms_reply')
	})

	it('an opt-out between START reading and writing stays out', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000044',
			from: PHONE,
			keyword: 'stop',
		})
		// Simulated deterministically (a real interleaving needs two writers): rewrite the row as the profile would,
		// then run START's compare-and-set against the stale read.
		const stale = await subscription(seeded.db)
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'marketing',
			channel: 'sms',
			subscribed: false,
			source: 'profile',
			now: new Date(Date.now() + 1000),
		})
		const done = await seeded.db
			.update(customerSubscriptions)
			.set({ unsubscribedAt: null })
			.where(
				and(
					eq(customerSubscriptions.customerId, customerId),
					eq(customerSubscriptions.channel, 'sms'),
					eq(customerSubscriptions.source, 'sms_reply'),
					eq(customerSubscriptions.unsubscribedAt, stale!.unsubscribedAt!),
				),
			)
			.returning({ id: customerSubscriptions.id })
		expect(done).toHaveLength(0)
		expect((await subscription(seeded.db))?.unsubscribedAt).not.toBeNull()
	})

	it('does not match a keyword padded past a prefix cut-off', async () => {
		process.env.SMS_INBOUND_ENABLED = 'true'
		const body = new URLSearchParams({
			MessageSid: 'SM1000099',
			From: PHONE,
			Body: `START${' '.repeat(80)}do not subscribe me`,
		}).toString()
		const res = await handleInboundSmsWebhook(
			new Request('http://localhost:3007/webhooks/sms/mock', {
				method: 'POST',
				headers: { 'X-Mock-Signature': mockSignature(TOKEN, body) },
				body,
			}),
			'mock',
			async () => ({ orgIds: [], applyToOrg: applyInboundSmsForOrg }),
		)
		expect(await res.text()).not.toContain('<Message>')
	})

	it('the app rejects an unknown-length oversized webhook body before buffering', async () => {
		const { createTenantApiApp } = await import('../app.ts')
		const app = createTenantApiApp()
		const chunk = new TextEncoder().encode('x'.repeat(8 * 1024))
		const stream = new ReadableStream({
			start(controller) {
				for (let n = 0; n < 5; n++) controller.enqueue(chunk)
				controller.close()
			},
		})
		const res = await app.request('/webhooks/sms/mock', {
			method: 'POST',
			body: stream,
			// @ts-expect-error Node fetch needs duplex for a stream body
			duplex: 'half',
		})
		expect(res.status).toBe(413)
	})

	it('prunes old inbound events independently of replies', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await seeded.db.insert(smsInboundEvents).values({
			providerMessageId: 'SM-OLD-0001',
			phoneHash: 'x',
			keyword: 'stop',
			receivedAt: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000),
		})
		await pruneSmsInboundEventsForOrg(orgId)
		expect(await seeded.db.select().from(smsInboundEvents)).toHaveLength(0)
	})

	it('STOP matches a text still in flight, not one stuck for days', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await seeded.db
			.update(marketingMessages)
			.set({ status: 'Processing', sentAt: new Date() })
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000050',
				from: PHONE,
				keyword: 'stop',
			}),
		).toMatchObject({ status: 'applied' })
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'marketing',
			channel: 'sms',
			subscribed: true,
			source: 'profile',
		})
		await seeded.db.update(marketingMessages).set({
			status: 'Processing',
			sentAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
		})
		expect(
			await applyInboundSmsForOrg(orgId, {
				providerMessageId: 'SM0000051',
				from: PHONE,
				keyword: 'stop',
			}),
		).toEqual({ status: 'no_match' })
	})

	it('START that restores nothing is not applied but is remembered', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000052',
			from: PHONE,
			keyword: 'stop',
		})
		const before = (await seeded.db.select().from(smsInboundEvents)).length
		// Another opt-out takes the row after STOP: START finds nothing to restore.
		await setCustomerSubscription(seeded.db, {
			customerId,
			topic: 'marketing',
			channel: 'sms',
			subscribed: false,
			source: 'operator',
		})
		const outcome = await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000053',
			from: PHONE,
			keyword: 'start',
		})
		expect(outcome).toEqual({ status: 'no_match' })
		expect(await seeded.db.select().from(smsInboundEvents)).toHaveLength(
			before + 1,
		)
		expect((await subscription(seeded.db))?.unsubscribedAt).not.toBeNull()
	})

	it('a retried no-op START cannot undo a later STOP', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		const start = {
			providerMessageId: 'SM0000060',
			from: PHONE,
			keyword: 'start' as const,
		}
		// Nothing to restore yet: no-op, but remembered.
		expect(await applyInboundSmsForOrg(orgId, start)).toEqual({
			status: 'no_match',
		})
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000061',
			from: PHONE,
			keyword: 'stop',
		})
		const retry = await applyInboundSmsForOrg(orgId, start)
		expect(retry.status).toBe('duplicate')
		expect((await subscription(seeded.db))?.unsubscribedAt).not.toBeNull()
	})

	it('a retry confirmation leaves out an org whose first START changed nothing', async () => {
		const input = {
			providerMessageId: 'SM0000070',
			from: PHONE,
			keyword: 'start' as const,
		}
		let bFails = true
		const result = await applyInboundSms(
			{
				orgIds: ['a', 'b'],
				applyToOrg: async (id) => {
					if (id === 'a')
						return {
							status: 'duplicate',
							organizationName: 'A',
							applied: false,
						}
					if (bFails) throw new Error('boom')
					return { status: 'applied', organizationName: 'B', customers: 1 }
				},
			},
			input,
		)
		expect(result.failed).toBe(1)
		bFails = false
		const retry = await applyInboundSms(
			{
				orgIds: ['a', 'b'],
				applyToOrg: async (id) =>
					id === 'a'
						? { status: 'duplicate', organizationName: 'A', applied: false }
						: { status: 'applied', organizationName: 'B', customers: 1 },
			},
			input,
		)
		expect(retry.reply).toContain('B:')
		expect(retry.reply).not.toContain('A')
	})

	it('stores applied=false for a no-op START and a duplicate reports it', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		const start = {
			providerMessageId: 'SM0000071',
			from: PHONE,
			keyword: 'start' as const,
		}
		await applyInboundSmsForOrg(orgId, start)
		const [row] = await seeded.db.select().from(smsInboundEvents)
		expect(row?.applied).toBe(false)
		expect(await applyInboundSmsForOrg(orgId, start)).toMatchObject({
			status: 'duplicate',
			applied: false,
		})
	})

	it('HELP changes nothing but is recorded', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		const outcome = await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000010',
			from: PHONE,
			keyword: 'help',
		})
		expect(outcome).toMatchObject({ status: 'applied', customers: 0 })
		expect((await subscription(seeded.db))?.unsubscribedAt).toBeNull()
	})

	it('erasure removes the inbound events of a phone', async () => {
		const seeded = await seed(orgId)
		customerId = seeded.customerId
		await applyInboundSmsForOrg(orgId, {
			providerMessageId: 'SM0000011',
			from: PHONE,
			keyword: 'stop',
		})
		await eraseSmsInboundEvents(seeded.db, [PHONE])
		expect(await seeded.db.select().from(smsInboundEvents)).toHaveLength(0)
	})

	it('fans out across organizations and builds one reply', async () => {
		const result = await applyInboundSms(
			{
				orgIds: ['a', 'b', 'c'],
				applyToOrg: async (id) => {
					if (id === 'a')
						return { status: 'applied', organizationName: 'A', customers: 1 }
					if (id === 'b') return { status: 'no_match' }
					throw new Error('boom')
				},
			},
			{ providerMessageId: 'SM0000012', from: PHONE, keyword: 'stop' },
		)
		expect(result).toMatchObject({ matched: 1, failed: 1 })
		expect(result.reply).toContain('A:')
		expect(joinOrganizationNames(['A', 'B', 'C', 'D'])).toBe(
			'A, B, C and others',
		)
	})

	describe('webhook', () => {
		const url = 'http://localhost:3007/webhooks/sms/mock'

		function post(fields: Record<string, string>, signature?: string) {
			const body = new URLSearchParams(fields).toString()
			return handleInboundSmsWebhook(
				new Request(url, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/x-www-form-urlencoded',
						'X-Mock-Signature': signature ?? mockSignature(TOKEN, body),
					},
					body,
				}),
				'mock',
				async () => ({
					orgIds: [orgId],
					applyToOrg: applyInboundSmsForOrg,
				}),
			)
		}

		it('is 404 while the switch is off', async () => {
			delete process.env.SMS_INBOUND_ENABLED
			const res = await post({
				MessageSid: 'SM1000001',
				From: PHONE,
				Body: 'STOP',
			})
			expect(res.status).toBe(404)
		})

		it('rejects a forged signature before reading the message', async () => {
			const seeded = await seed(orgId)
			customerId = seeded.customerId
			const res = await post(
				{ MessageSid: 'SM1000002', From: PHONE, Body: 'STOP' },
				'deadbeef',
			)
			expect(res.status).toBe(401)
			expect((await subscription(seeded.db))?.unsubscribedAt).toBeNull()
		})

		it('rejects an oversized body', async () => {
			const res = await post({
				MessageSid: 'SM1000003',
				From: PHONE,
				Body: 'x'.repeat(20 * 1024),
			})
			expect(res.status).toBe(413)
		})

		it('applies STOP and answers with TwiML once, even on a retry', async () => {
			const seeded = await seed(orgId)
			customerId = seeded.customerId
			const fields = { MessageSid: 'SM1000004', From: PHONE, Body: ' stop ' }
			const first = await post(fields)
			expect(first.status).toBe(200)
			expect(await first.text()).toContain('Corner Cafe')
			expect((await subscription(seeded.db))?.unsubscribedAt).not.toBeNull()
			const retry = await post(fields)
			expect(retry.status).toBe(200)
			expect(await retry.text()).not.toContain('<Message>')
		})

		it('ignores a body that is not a keyword and a KSA number', async () => {
			const seeded = await seed(orgId)
			customerId = seeded.customerId
			const chat = await post({
				MessageSid: 'SM1000005',
				From: PHONE,
				Body: 'please stop',
			})
			expect(await chat.text()).not.toContain('<Message>')
			const ksa = await post({
				MessageSid: 'SM1000006',
				From: '+966500000000',
				Body: 'STOP',
			})
			expect(await ksa.text()).not.toContain('<Message>')
			expect((await subscription(seeded.db))?.unsubscribedAt).toBeNull()
		})

		it('is 404 on a KSA node', async () => {
			process.env.DATA_REGION = 'ksa'
			syncEnvFromProcess()
			const res = await post({
				MessageSid: 'SM1000007',
				From: PHONE,
				Body: 'STOP',
			})
			expect(res.status).toBe(404)
		})
	})

	describe('internal apply route', () => {
		const app = new Hono().route('/api/sms-inbound', smsInboundInternalRoutes)
		const body = {
			orgId,
			providerMessageId: 'SM2000001',
			from: PHONE,
			keyword: 'stop',
		}
		const call = (token: string | null, payload: unknown = body) =>
			app.request('/api/sms-inbound/apply', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...(token ? { Authorization: `Bearer ${token}` } : {}),
				},
				body: JSON.stringify(payload),
			})

		it('needs the internal token', async () => {
			process.env.INTERNAL_COMMAND_TOKEN = 'internal-token-1234567890'
			syncEnvFromProcess()
			expect((await call(null)).status).toBe(401)
			expect((await call('wrong-token-wrong-token')).status).toBe(401)
		})

		it('rejects unknown fields and applies with the token', async () => {
			process.env.INTERNAL_COMMAND_TOKEN = 'internal-token-1234567890'
			syncEnvFromProcess()
			const seeded = await seed(orgId)
			customerId = seeded.customerId
			expect(
				(await call('internal-token-1234567890', { ...body, extra: 1 })).status,
			).toBe(400)
			const ok = await call('internal-token-1234567890')
			expect(ok.status).toBe(200)
			expect(await ok.json()).toMatchObject({ status: 'applied' })
		})
	})
})
