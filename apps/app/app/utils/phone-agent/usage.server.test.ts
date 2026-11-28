import { faker } from '@faker-js/faker'
import {
	PHONE_EXTRA_MINUTE_FLAG,
	PHONE_INCLUDED_MINUTES_FLAG,
	PHONE_USAGE_ALERT_TYPE,
	PHONE_USAGE_CAP_TYPE,
} from '@repo/common/phone-usage'
import {
	ConfigFlag,
	db,
	eq,
	Notification,
	Organization,
	OrganizationLocation,
	PhoneAgent,
	PhoneAgentNumber,
	PhoneAgentUsageDaily,
	PhoneAgentUsageSettings,
	PlatformPhoneNumber,
} from '@repo/database'
import { sendEmail } from '@repo/email'
import {
	DEFAULT_PHONE_AGENT_SETTINGS,
	type PhoneAgentPassthrough,
} from '@repo/phone-agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import { getPhoneAgent } from './phone-agent.server.ts'
import { buildRuntimeConfig, USAGE_CAP_ERROR } from './runtime-config.server.ts'
import {
	checkPhoneUsage,
	loadPlanFacts,
	loadUsageView,
	saveUsageSettings,
	syncPhoneUsage,
} from './usage.server.ts'

vi.mock('@repo/email', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	sendEmail: vi.fn().mockResolvedValue({ status: 'success' }),
}))

const NOV_15 = Date.UTC(2026, 10, 15, 12, 0, 0)
const DEC_02 = Date.UTC(2026, 11, 2, 12, 0, 0)

type Row = {
	day: string
	scopeId: string | null
	calls: number
	seconds: number
}

describe('phone agent usage (#308)', () => {
	let regionRows: Row[]
	let regionStatus: number
	let requests: Array<{
		url: string
		body: Record<string, unknown>
		auth: string | null
	}>
	let fetchSpy: ReturnType<typeof vi.spyOn>

	beforeEach(() => {
		regionRows = []
		regionStatus = 200
		requests = []
		vi.mocked(sendEmail).mockClear()
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(
				async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input)
					if (!url.endsWith('/api/voice/usage')) {
						throw new Error(`Unexpected fetch ${url}`)
					}
					requests.push({
						url,
						body: JSON.parse(String(init?.body)) as Record<string, unknown>,
						auth: new Headers(init?.headers).get('Authorization'),
					})
					return regionStatus === 200
						? Response.json({ days: regionRows })
						: new Response('down', { status: regionStatus })
				},
			)
	})
	afterEach(() => fetchSpy.mockRestore())

	async function setup(
		options: { plan?: string | null; locations?: number } = {},
	) {
		const { organization, user } = await setupTestOrgWithUser('admin')
		await db
			.update(Organization)
			.set({
				dataRegion: 'us',
				planName: options.plan === undefined ? 'growth' : options.plan,
			})
			.where(eq(Organization.id, organization.id))
		const locations: Array<{ id: string; phone: string }> = []
		for (let index = 0; index < (options.locations ?? 1); index++) {
			const phone = `+14155${faker.string.numeric(6)}`
			const [location] = await db
				.insert(OrganizationLocation)
				.values({
					organizationId: organization.id,
					name: `Place ${index + 1}`,
					slug: `place-${index}-${faker.string.alphanumeric(6).toLowerCase()}`,
					phone,
					isDefault: index === 0,
				})
				.returning()
			locations.push({ id: location!.id, phone })
		}
		await getPhoneAgent(organization.id)
		await db
			.update(PhoneAgent)
			.set({
				settings: JSON.stringify({
					...DEFAULT_PHONE_AGENT_SETTINGS,
					enabled: true,
					autoEscalate: false,
				}),
			})
			.where(eq(PhoneAgent.organizationId, organization.id))
		return { org: { id: organization.id, dataRegion: 'us' }, user, locations }
	}

	describe('the rollup', () => {
		it('reads the month from the region with the internal token and rolls it up against the plan', async () => {
			const { org, locations } = await setup({ plan: 'growth', locations: 2 })
			regionRows = [
				{
					day: '2026-11-01',
					scopeId: locations[0]!.id,
					calls: 3,
					seconds: 600,
				},
				{ day: '2026-11-02', scopeId: locations[0]!.id, calls: 1, seconds: 61 },
				{ day: '2026-11-02', scopeId: locations[1]!.id, calls: 2, seconds: 90 },
			]
			expect(await syncPhoneUsage(org, { now: NOV_15 })).toEqual({
				ok: true,
				synced: true,
			})
			expect(requests).toHaveLength(1)
			expect(requests[0]).toMatchObject({
				auth: expect.stringMatching(/^Bearer .{16,}/),
				body: {
					orgId: org.id,
					dataRegion: 'us',
					from: '2026-11-01',
					to: '2026-11-15',
				},
			})

			const view = await loadUsageView(org.id, NOV_15)
			// Growth includes 300 minutes a location, pooled: two locations, 600.
			expect(view.summary).toMatchObject({
				periodKey: '2026-11',
				final: false,
				calls: 6,
				minutesUsed: 12 + 2,
				minutesIncluded: 600,
				minutesExtra: 0,
				estimatedCostMinor: 0,
			})
			expect(view.summary.locations).toEqual([
				{ locationKey: locations[0]!.id, calls: 4, minutes: 12 },
				{ locationKey: locations[1]!.id, calls: 2, minutes: 2 },
			])
			expect(view.locationNames[locations[0]!.id]).toBe('Place 1')
		})

		it('shows extra minutes and an estimated cost, and uses an Admin override of the plan', async () => {
			const { org, locations } = await setup({ plan: 'free' })
			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 20,
					seconds: 60 * 50,
				},
			]
			await syncPhoneUsage(org, { now: NOV_15 })
			let view = await loadUsageView(org.id, NOV_15)
			// Free includes 30 a location: 50 minutes is 20 extra at the default 15 cents.
			expect(view.summary).toMatchObject({
				minutesUsed: 50,
				minutesIncluded: 30,
				minutesExtra: 20,
				estimatedCostMinor: 300,
			})
			await db.insert(ConfigFlag).values([
				{
					key: PHONE_INCLUDED_MINUTES_FLAG,
					value: 45,
					level: 'organization',
					organizationId: org.id,
				},
				{
					key: PHONE_EXTRA_MINUTE_FLAG,
					value: 10,
					level: 'organization',
					organizationId: org.id,
				},
			])
			view = await loadUsageView(org.id, NOV_15)
			expect(view.summary).toMatchObject({
				minutesIncluded: 45,
				minutesExtra: 5,
				extraMinuteMinor: 10,
				estimatedCostMinor: 50,
			})
			expect((await loadPlanFacts(org.id)).includedMinutes).toBe(45)
		})

		it('replaces the days it reads, keeps older months, and folds repeated rows', async () => {
			const { org, locations } = await setup()
			await db.insert(PhoneAgentUsageDaily).values({
				organizationId: org.id,
				locationKey: locations[0]!.id,
				day: '2026-10-31',
				calls: 9,
				seconds: 9000,
			})
			regionRows = [
				{ day: '2026-11-02', scopeId: locations[0]!.id, calls: 1, seconds: 60 },
				{ day: '2026-11-02', scopeId: locations[0]!.id, calls: 1, seconds: 60 },
			]
			await syncPhoneUsage(org, { now: NOV_15, force: true })
			regionRows = [
				{
					day: '2026-11-02',
					scopeId: locations[0]!.id,
					calls: 5,
					seconds: 300,
				},
			]
			await syncPhoneUsage(org, { now: NOV_15, force: true })
			const rows = await db
				.select()
				.from(PhoneAgentUsageDaily)
				.where(eq(PhoneAgentUsageDaily.organizationId, org.id))
			expect(
				rows.map((row) => [row.day, row.calls, row.seconds]).sort(),
			).toEqual([
				['2026-10-31', 9, 9000],
				['2026-11-02', 5, 300],
			])
		})

		it('reads the region at most once a minute, and keeps the last rollup when it cannot', async () => {
			const { org, locations } = await setup()
			regionRows = [
				{
					day: '2026-11-02',
					scopeId: locations[0]!.id,
					calls: 1,
					seconds: 120,
				},
			]
			await syncPhoneUsage(org, { now: NOV_15 })
			expect(await syncPhoneUsage(org, { now: NOV_15 + 30_000 })).toEqual({
				ok: true,
				synced: false,
			})
			expect(requests).toHaveLength(1)
			regionStatus = 500
			expect(await syncPhoneUsage(org, { now: NOV_15 + 90_000 })).toEqual({
				ok: false,
			})
			expect((await loadUsageView(org.id, NOV_15)).summary.minutesUsed).toBe(2)
		})

		it('refuses a report that carries more than counts', async () => {
			const { org, locations } = await setup()
			regionRows = [
				{
					day: '2026-11-02',
					scopeId: locations[0]!.id,
					calls: 1,
					seconds: 60,
					callerPhone: '+12125551234',
				},
			] as unknown as Row[]
			expect(await syncPhoneUsage(org, { now: NOV_15, force: true })).toEqual({
				ok: false,
			})
			expect(
				await db
					.select()
					.from(PhoneAgentUsageDaily)
					.where(eq(PhoneAgentUsageDaily.organizationId, org.id)),
			).toEqual([])
		})

		it('turns final when the month closes', async () => {
			const { org, locations } = await setup()
			regionRows = [
				{
					day: '2026-11-20',
					scopeId: locations[0]!.id,
					calls: 2,
					seconds: 600,
				},
			]
			await syncPhoneUsage(org, { now: NOV_15, force: true })
			expect((await loadUsageView(org.id, NOV_15)).summary.final).toBe(false)
			// Early December looks at December: November is no longer "this month".
			const december = await loadUsageView(org.id, DEC_02)
			expect(december.summary.periodKey).toBe('2026-12')
			expect(december.summary.minutesUsed).toBe(0)
		})
	})

	describe('the spending alert', () => {
		async function members(orgId: string, type: string) {
			return db
				.select()
				.from(Notification)
				.where(eq(Notification.organizationId, orgId))
				.then((rows) => rows.filter((row) => row.type === type))
		}

		it('fires at the chosen share of the included minutes, once a month, and tells the billing people', async () => {
			const { org, user, locations } = await setup({ plan: 'basic' })
			// Basic includes 100 minutes: the 80% line is 80.
			await saveUsageSettings(org.id, {
				alertPercent: 80,
				capEnabled: false,
				capMinutes: null,
			})

			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 10,
					seconds: 60 * 79,
				},
			]
			let check = await checkPhoneUsage(org, { now: NOV_15, force: true })
			expect(check).toMatchObject({ alertReached: false, minutesUsed: 79 })
			expect(await members(org.id, PHONE_USAGE_ALERT_TYPE)).toHaveLength(0)
			expect(sendEmail).not.toHaveBeenCalled()

			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 10,
					seconds: 60 * 80,
				},
			]
			check = await checkPhoneUsage(org, { now: NOV_15 + 120_000, force: true })
			expect(check).toMatchObject({
				alertReached: true,
				minutesUsed: 80,
				minutesIncluded: 100,
			})
			const notices = await members(org.id, PHONE_USAGE_ALERT_TYPE)
			expect(notices.map((row) => row.userId)).toEqual([user.id])
			expect(notices[0]).toMatchObject({ entityId: '2026-11' })
			// Numbers only: no caller, no location name, no transcript.
			expect(JSON.parse(notices[0]!.payload)).toEqual({
				orgSlug: expect.any(String),
				kind: 'alert',
			})
			expect(sendEmail).toHaveBeenCalledTimes(1)

			// Past the line again the same month: nobody is told twice.
			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 10,
					seconds: 60 * 95,
				},
			]
			await checkPhoneUsage(org, { now: NOV_15 + 240_000, force: true })
			expect(await members(org.id, PHONE_USAGE_ALERT_TYPE)).toHaveLength(1)
			expect(sendEmail).toHaveBeenCalledTimes(1)

			// A new month is a new alert.
			regionRows = [
				{
					day: '2026-12-01',
					scopeId: locations[0]!.id,
					calls: 10,
					seconds: 60 * 85,
				},
			]
			await checkPhoneUsage(org, { now: DEC_02, force: true })
			expect(
				(await members(org.id, PHONE_USAGE_ALERT_TYPE))
					.map((row) => row.entityId)
					.sort(),
			).toEqual(['2026-11', '2026-12'])
		})

		it('says nothing when no alert was asked for, and a new line is a new promise', async () => {
			const { org, locations } = await setup({ plan: 'basic' })
			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 10,
					seconds: 60 * 150,
				},
			]
			await checkPhoneUsage(org, { now: NOV_15, force: true })
			expect(await members(org.id, PHONE_USAGE_ALERT_TYPE)).toHaveLength(0)

			await saveUsageSettings(org.id, {
				alertPercent: 50,
				capEnabled: false,
				capMinutes: null,
			})
			await checkPhoneUsage(org, { now: NOV_15 + 120_000, force: true })
			expect(await members(org.id, PHONE_USAGE_ALERT_TYPE)).toHaveLength(1)
			// Changing the line re-arms it for the month: the owner chose a new one.
			await saveUsageSettings(org.id, {
				alertPercent: 100,
				capEnabled: false,
				capMinutes: null,
			})
			const [settings] = await db
				.select()
				.from(PhoneAgentUsageSettings)
				.where(eq(PhoneAgentUsageSettings.organizationId, org.id))
			expect(settings!.alertedPeriod).toBeNull()
		})

		it('never reads the region for an organization that asked for neither, when a call checks', async () => {
			const { org } = await setup()
			const check = await checkPhoneUsage(org, {
				now: NOV_15,
				guardedOnly: true,
			})
			expect(check).toEqual({
				capReached: false,
				alertReached: false,
				minutesUsed: 0,
				minutesIncluded: 0,
			})
			expect(fetchSpy).not.toHaveBeenCalled()
		})

		it('never throws: a failing check answers "not reached" so a call is never stopped by it', async () => {
			const { org } = await setup()
			await saveUsageSettings(org.id, {
				alertPercent: null,
				capEnabled: true,
				capMinutes: null,
			})
			fetchSpy.mockRejectedValue(new Error('network'))
			const error = vi.spyOn(console, 'error').mockImplementation(() => {})
			const check = await checkPhoneUsage(org, { now: NOV_15, force: true })
			expect(check.capReached).toBe(false)
			error.mockRestore()
		})
	})

	describe('the cap', () => {
		async function withNumber(orgId: string, locationId: string) {
			const [platformNumber] = await db
				.insert(PlatformPhoneNumber)
				.values({
					e164: `+14155${faker.string.numeric(6)}`,
					assignedOrganizationId: orgId,
					assignedAt: new Date(),
				})
				.returning()
			await db.insert(PhoneAgentNumber).values({
				organizationId: orgId,
				scopeId: locationId,
				platformNumberId: platformNumber!.id,
				e164: platformNumber!.e164,
				mode: 'dedicated',
				isActive: true,
				verifiedAt: new Date(),
			})
			return platformNumber!.e164
		}

		it('answers with the agent while under the limit, and sends calls to staff beyond it', async () => {
			const { org, locations } = await setup({ plan: 'basic' })
			const staff = `+14155${faker.string.numeric(6)}`
			await db
				.update(PhoneAgent)
				.set({
					settings: JSON.stringify({
						...DEFAULT_PHONE_AGENT_SETTINGS,
						enabled: true,
						autoEscalate: true,
						escalationPhone: staff,
					}),
				})
				.where(eq(PhoneAgent.organizationId, org.id))
			await db
				.update(OrganizationLocation)
				.set({ phone: null })
				.where(eq(OrganizationLocation.id, locations[0]!.id))
			const calledNumber = await withNumber(org.id, locations[0]!.id)
			await saveUsageSettings(org.id, {
				alertPercent: null,
				capEnabled: true,
				capMinutes: null,
			})

			// 99 of 100 included minutes: the agent still answers.
			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 9,
					seconds: 60 * 99,
				},
			]
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(NOV_15)
			try {
				const under = await buildRuntimeConfig({ kind: 'number', calledNumber })
				expect(under.ok).toBe(true)

				// At the limit: the call goes to the staff number, and the owner is told.
				regionRows = [
					{
						day: '2026-11-03',
						scopeId: locations[0]!.id,
						calls: 9,
						seconds: 60 * 100,
					},
				]
				vi.setSystemTime(NOV_15 + 5 * 60_000)
				const over = await buildRuntimeConfig({ kind: 'number', calledNumber })
				expect(over).toMatchObject({
					ok: false,
					status: 409,
					error: USAGE_CAP_ERROR,
				})
				if (over.ok) return
				const passthrough = over.passthrough as PhoneAgentPassthrough
				expect(passthrough.passthrough).toBe(true)
				expect(passthrough.phone).toBe(staff)
				expect(await members(org.id, PHONE_USAGE_CAP_TYPE)).toHaveLength(1)
			} finally {
				vi.useRealTimers()
			}
		})

		it('a cap that is off never stops a call, however much was used', async () => {
			const { org, locations } = await setup({ plan: 'basic' })
			const calledNumber = await withNumber(org.id, locations[0]!.id)
			await saveUsageSettings(org.id, {
				alertPercent: 80,
				capEnabled: false,
				capMinutes: null,
			})
			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 90,
					seconds: 60 * 900,
				},
			]
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(NOV_15)
			try {
				expect(
					(await buildRuntimeConfig({ kind: 'number', calledNumber })).ok,
				).toBe(true)
			} finally {
				vi.useRealTimers()
			}
		})

		it("uses the owner's own limit instead of the plan's when one is set", async () => {
			const { org, locations } = await setup({ plan: 'basic' })
			await saveUsageSettings(org.id, {
				alertPercent: null,
				capEnabled: true,
				capMinutes: 150,
			})
			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 9,
					seconds: 60 * 120,
				},
			]
			expect(
				(await checkPhoneUsage(org, { now: NOV_15, force: true })).capReached,
			).toBe(false)
			regionRows = [
				{
					day: '2026-11-03',
					scopeId: locations[0]!.id,
					calls: 9,
					seconds: 60 * 150,
				},
			]
			expect(
				(await checkPhoneUsage(org, { now: NOV_15 + 120_000, force: true }))
					.capReached,
			).toBe(true)
		})

		async function members(orgId: string, type: string) {
			return (
				await db
					.select()
					.from(Notification)
					.where(eq(Notification.organizationId, orgId))
			).filter((row) => row.type === type)
		}
	})
})
