import { faker } from '@faker-js/faker'
import { AuditAction, auditService } from '@repo/audit'
import { UNSTARTED_CALL_FLAG } from '@repo/common/order-calls'
import {
	ConfigFlag,
	db,
	eq,
	inArray,
	OrderAttentionCall,
	Organization,
	OrganizationLocation,
} from '@repo/database'
import { ENV } from 'varlock/env'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decideOrderCall } from '#app/utils/orders/unstarted-call.server.ts'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import { action } from './orders.call-events.ts'

const NOON_UTC = Date.UTC(2026, 10, 25, 17, 0, 0)
const flagIds: string[] = []

function send(
	body: unknown,
	token: string | null = ENV.INTERNAL_COMMAND_TOKEN,
) {
	return action({
		request: new Request('http://localhost:3001/resources/orders/call-events', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(token ? { Authorization: `Bearer ${token}` } : {}),
			},
			body: JSON.stringify(body),
		}),
		params: {},
		context: {},
	} as never)
}

async function setup(
	settings: Record<string, unknown> | null = {
		enabled: true,
		phone: null,
		waitMinutes: 5,
	},
	extra: Partial<typeof OrganizationLocation.$inferInsert> = {},
	flag = true,
) {
	const { organization } = await setupTestOrgWithUser('admin')
	await db
		.update(Organization)
		.set({ dataRegion: 'us' })
		.where(eq(Organization.id, organization.id))
	const [location] = await db
		.insert(OrganizationLocation)
		.values({
			organizationId: organization.id,
			name: 'Main',
			slug: `main-${faker.string.alphanumeric(6).toLowerCase()}`,
			phone: '+14155550100',
			timezone: 'America/New_York',
			isDefault: true,
			unstartedOrderCall: settings ? JSON.stringify(settings) : null,
			...extra,
		})
		.returning()
	if (flag) {
		const [row] = await db
			.insert(ConfigFlag)
			.values({
				key: UNSTARTED_CALL_FLAG,
				value: true,
				level: 'organization',
				organizationId: organization.id,
			})
			.returning({ id: ConfigFlag.id })
		flagIds.push(row!.id)
	}
	return { org: organization, location: location! }
}

const stillNew = (
	org: { id: string },
	location: { id: string },
	overrides: Record<string, unknown> = {},
) => ({
	kind: 'order_still_new',
	orgId: org.id,
	locationId: location.id,
	orderId: `ord_${faker.string.alphanumeric(8)}`,
	orderNumber: 'A-1042',
	fulfillment: 'pickup',
	scheduledForMs: null,
	shouldHaveStartedAtMs: NOON_UTC - 6 * 60_000,
	attempt: 1,
	callRef: faker.string.alphanumeric(24),
	...overrides,
})

describe('POST /resources/orders/call-events (#258)', () => {
	beforeEach(() => {
		delete process.env.ORDER_UNSTARTED_CALL_ENABLED
		vi.spyOn(auditService, 'log').mockResolvedValue(undefined)
	})
	afterEach(async () => {
		vi.restoreAllMocks()
		delete process.env.ORDER_UNSTARTED_CALL_ENABLED
		if (flagIds.length) {
			await db
				.delete(ConfigFlag)
				.where(inArray(ConfigFlag.id, flagIds.splice(0)))
		}
	})

	it('refuses a request without the internal token and one with a bad body', async () => {
		const { org, location } = await setup()
		expect((await send(stillNew(org, location), null)).status).toBe(401)
		expect((await send(stillNew(org, location), 'wrong-token')).status).toBe(
			401,
		)
		const strict = await send({ ...stillNew(org, location), guestName: 'Sam' })
		expect(strict.status).toBe(400)
		const notJson = await action({
			request: new Request('http://localhost:3001/x', {
				method: 'POST',
				headers: { Authorization: `Bearer ${ENV.INTERNAL_COMMAND_TOKEN}` },
				body: 'nope',
			}),
			params: {},
			context: {},
		} as never)
		expect(notJson.status).toBe(400)
	})

	it('allows the call with the location phone and logs it with no guest data', async () => {
		const { org, location } = await setup()
		const event = stillNew(org, location)
		const res = await send(event)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			allowed: true,
			phone: '+14155550100',
			language: expect.stringMatching(/^(en|ar)$/),
		})
		const [row] = await db
			.select()
			.from(OrderAttentionCall)
			.where(eq(OrderAttentionCall.callRef, event.callRef))
		expect(row).toMatchObject({
			organizationId: org.id,
			orderNumber: 'A-1042',
			attempt: 1,
			status: 'requested',
			test: false,
		})
		const entry = vi
			.mocked(auditService.log)
			.mock.calls.map(([input]) => input)
			.find((input) => input.action === AuditAction.ORDER_UNSTARTED_CALL_EVENT)
		expect(entry).toBeTruthy()
		expect(entry!.details).not.toContain('A-1042')
		expect(entry!.metadata).toMatchObject({ orderNumber: 'A-1042' })
		expect(JSON.stringify(entry)).not.toMatch(/guest|customer|\+1415/i)
	})

	it('rings the number typed in the setting before the location phone', async () => {
		const { org, location } = await setup({
			enabled: true,
			phone: '+16505550123',
			waitMinutes: 5,
		})
		const res = await send(stillNew(org, location))
		expect(await res.json()).toMatchObject({
			allowed: true,
			phone: '+16505550123',
		})
	})

	it.each([
		['the setting is off', { enabled: false, phone: null, waitMinutes: 5 }],
		['there is no setting', null],
	])('says no when %s', async (_name, settings) => {
		const { org, location } = await setup(settings as never)
		const res = await send(stillNew(org, location))
		expect(await res.json()).toEqual({ allowed: false, reason: 'disabled' })
		const logged = await db
			.select()
			.from(OrderAttentionCall)
			.where(eq(OrderAttentionCall.organizationId, org.id))
		expect(logged).toHaveLength(0)
	})

	it('says no while the feature flag is off or the kill switch is on', async () => {
		const off = await setup(undefined, {}, false)
		expect(await (await send(stillNew(off.org, off.location))).json()).toEqual({
			allowed: false,
			reason: 'disabled',
		})
		const { org, location } = await setup()
		process.env.ORDER_UNSTARTED_CALL_ENABLED = 'false'
		expect(await (await send(stillNew(org, location))).json()).toEqual({
			allowed: false,
			reason: 'disabled',
		})
	})

	it('says no with no number, for a paused location and for a KSA organization', async () => {
		const noNumber = await setup(undefined, { phone: null })
		expect(
			await (await send(stillNew(noNumber.org, noNumber.location))).json(),
		).toEqual({ allowed: false, reason: 'no_number' })

		const paused = await setup(undefined, {
			orderingPausedAt: new Date(Date.now() - 60_000),
			orderingPausedUntil: null,
		})
		expect(
			await (await send(stillNew(paused.org, paused.location))).json(),
		).toEqual({ allowed: false, reason: 'paused' })

		const ksa = await setup()
		await db
			.update(Organization)
			.set({ dataRegion: 'ksa' })
			.where(eq(Organization.id, ksa.org.id))
		expect(await (await send(stillNew(ksa.org, ksa.location))).json()).toEqual({
			allowed: false,
			reason: 'unsupported_region',
		})
	})

	it('says no outside opening hours plus half an hour, yes inside that margin', async () => {
		// Open every day 09:00-10:00 New York time (EST, UTC-5 in late November).
		const hours = JSON.stringify(
			[
				'monday',
				'tuesday',
				'wednesday',
				'thursday',
				'friday',
				'saturday',
				'sunday',
			].map((day) => ({
				day,
				isOpen: true,
				slots: [{ start: '09:00', end: '10:00' }],
			})),
		)
		const { org, location } = await setup(undefined, { storeHours: hours })
		const event = stillNew(org, location) as never
		const at = (hour: number, minute: number) =>
			Date.UTC(2026, 10, 25, hour + 5, minute)
		expect(await decideOrderCall(event, at(12, 0))).toEqual({
			allowed: false,
			reason: 'outside_hours',
		})
		expect(await decideOrderCall(event, at(10, 20))).toMatchObject({
			allowed: true,
		})
		expect(await decideOrderCall(event, at(10, 40))).toEqual({
			allowed: false,
			reason: 'outside_hours',
		})
	})

	it('caps the calls a location places in an hour at six', async () => {
		const { org, location } = await setup()
		for (let index = 0; index < 6; index++) {
			const body = (await (await send(stillNew(org, location))).json()) as {
				allowed: boolean
			}
			expect(body.allowed).toBe(true)
		}
		expect(await (await send(stillNew(org, location))).json()).toEqual({
			allowed: false,
			reason: 'capped',
		})
	})

	it('never lets a rush of orders past the hourly cap, and a retried call keeps its slot', async () => {
		const { org, location } = await setup()
		const events = Array.from({ length: 12 }, () => stillNew(org, location))
		const answers = await Promise.all(
			events.map(async (event) => {
				const res = await send(event)
				return (await res.json()) as { allowed: boolean }
			}),
		)
		expect(answers.filter((answer) => answer.allowed)).toHaveLength(6)
		const rows = await db
			.select()
			.from(OrderAttentionCall)
			.where(eq(OrderAttentionCall.locationId, location.id))
		expect(rows).toHaveLength(6)
		// The same call asked again is answered, not counted twice.
		const granted = events.find((_event, index) => answers[index]!.allowed)!
		expect(
			((await (await send(granted)).json()) as { allowed: boolean }).allowed,
		).toBe(true)
		expect(
			await db
				.select()
				.from(OrderAttentionCall)
				.where(eq(OrderAttentionCall.locationId, location.id)),
		).toHaveLength(6)
	})

	it('records how a call went, and a later no-answer never undoes a confirmation', async () => {
		const { org, location } = await setup()
		const event = stillNew(org, location)
		await send(event)
		const status = (state: string, atMs: number) => ({
			kind: 'order_call_status',
			orgId: org.id,
			locationId: location.id,
			orderId: event.orderId,
			orderNumber: event.orderNumber,
			attempt: 1,
			callRef: event.callRef,
			status: state,
			atMs,
		})
		const confirmed = await send(status('confirmed', NOON_UTC))
		expect(await confirmed.json()).toEqual({ ok: true, recorded: true })
		const late = await send(status('unanswered', NOON_UTC + 30_000))
		expect(await late.json()).toEqual({ ok: true, recorded: false })
		const [row] = await db
			.select()
			.from(OrderAttentionCall)
			.where(eq(OrderAttentionCall.callRef, event.callRef))
		expect(row!.status).toBe('confirmed')
		expect(row!.confirmedAt?.getTime()).toBe(NOON_UTC)
	})
})
