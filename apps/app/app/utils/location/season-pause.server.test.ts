import { auditService } from '@repo/audit'
import { isLocationOpenForOrdering } from '@repo/common/location-availability'
import { seasonClosureFor } from '@repo/common/season-pause'
import {
	and,
	db,
	eq,
	Notification,
	Organization,
	OrganizationEvent,
	OrganizationLocation,
} from '@repo/database'
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
	type MockInstance,
} from 'vitest'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'

const spies = vi.hoisted(() => ({
	sync: vi.fn(async (..._args: [string, Date]) => true),
	purge: vi.fn(async () => undefined),
	contextChanged: vi.fn(async () => undefined),
	features: vi.fn(async () => ({ enabled: true })),
	mint: vi.fn(),
}))

vi.mock(
	'#app/utils/billing/location-billing.server.ts',
	async (importOriginal) => ({
		...(await importOriginal<Record<string, unknown>>()),
		syncLocationBilling: spies.sync,
	}),
)
vi.mock('#app/utils/sites/kv-cache.server.ts', () => ({
	purgeOrganizationSiteCache: spies.purge,
}))
vi.mock('#app/utils/reservations/access.server.ts', () => ({
	getReservationsFeatureState: spies.features,
	notifyReservationsContextChanged: spies.contextChanged,
}))
vi.mock('#app/utils/reservations/token.server.ts', () => ({
	mintReservationsToken: spies.mint,
}))

const { pauseSeason, resumeSeason, runSeasonResume, countFutureBookings } =
	await import('./season-pause.server.ts')
const { getOrganizationBillableLocationCount } =
	await import('#app/utils/billing/location-billing.server.ts')

const DAY = 86_400_000
const NOW = new Date('2027-01-10T17:00:00Z') // noon in New York
const sendEmail = vi.fn(async () => ({ status: 'sent' }) as never)
const deps = { sendEmail: sendEmail as never }

async function setup(locations = 2) {
	const owner = await createTestUser()
	const organization = await createTestOrganization(owner.id, 'admin')
	await db
		.update(Organization)
		.set({ billingModel: 'location' })
		.where(eq(Organization.id, organization.id))
	const ids: string[] = []
	for (let i = 0; i < locations; i++) {
		const [row] = await db
			.insert(OrganizationLocation)
			.values({
				organizationId: organization.id,
				name: `Place ${i}`,
				slug: `place-${i}-${Math.random().toString(36).slice(2, 7)}`,
				timezone: 'America/New_York',
				liveAt: new Date(NOW.getTime() - 30 * DAY),
			})
			.returning({ id: OrganizationLocation.id })
		ids.push(row!.id)
	}
	return {
		owner,
		ids,
		org: { id: organization.id, slug: organization.slug, dataRegion: 'us' },
	}
}

const noBookings = { countBookings: async () => 0 }

/** The emails this owner got (the job visits every paused location in the shared database). */
function mailsTo(email: string) {
	return (
		sendEmail.mock.calls as unknown as Array<[{ to: string; subject: string }]>
	)
		.map(([mail]) => mail)
		.filter((mail) => mail.to === email)
}

async function row(id: string) {
	const [found] = await db
		.select()
		.from(OrganizationLocation)
		.where(eq(OrganizationLocation.id, id))
	return found!
}

describe('pausing a location for the season (#128)', () => {
	let log: MockInstance<typeof auditService.log>
	beforeEach(() => {
		log = vi.spyOn(auditService, 'log').mockResolvedValue(undefined)
		for (const spy of Object.values(spies)) spy.mockClear?.()
		sendEmail.mockClear()
	})
	afterEach(() => log.mockRestore())

	it('pauses with a resume date: no orders, no bookings, not billed, everything else kept', async () => {
		const s = await setup()
		expect(await getOrganizationBillableLocationCount(s.org.id, NOW)).toBe(2)
		const result = await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[0]!,
				resumeDate: '2027-03-01',
				now: NOW,
			},
			noBookings,
		)
		expect(result).toEqual({ ok: true, resumesOn: '2027-03-01' })
		const saved = await row(s.ids[0]!)
		expect(saved.seasonPausedAt?.toISOString()).toBe(NOW.toISOString())
		expect(saved.seasonResumesAt?.toISOString()).toBe(
			'2027-03-01T05:00:00.000Z',
		)
		// Name, slug, hours and every other setting are untouched.
		expect(saved).toMatchObject({ name: 'Place 0', isActive: true })

		// Not billed.
		expect(await getOrganizationBillableLocationCount(s.org.id, NOW)).toBe(1)

		// Takes no orders: what the region and Sites read.
		const closure = seasonClosureFor(saved, 'America/New_York', NOW)
		expect(closure).toEqual({ from: '2027-01-10', until: '2027-03-01' })
		const open = [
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
			slots: [{ start: '09:00', end: '21:00' }],
		})) as never
		const availability = isLocationOpenForOrdering(
			{
				timezone: 'America/New_York',
				storeHours: open,
				onlineHours: open,
				seasonClosure: closure,
			},
			new Date('2027-02-01T17:00:00Z'),
		)
		expect(availability).toMatchObject({
			isOpen: false,
			reason: 'Closed for the season',
			seasonClosed: { resumesOn: '2027-03-01' },
		})

		// The side effects: quantity, public cache, region context, audit, Timeline.
		expect(spies.sync).toHaveBeenCalledWith(s.org.id, NOW)
		expect(spies.purge).toHaveBeenCalledWith(s.org.id, s.org.slug)
		expect(spies.contextChanged).toHaveBeenCalledWith(s.org.id, 'locations')
		expect(log.mock.calls[0]![0]).toMatchObject({
			action: 'location_season_paused',
			userId: s.owner.id,
			resourceId: s.ids[0],
			metadata: { locationId: s.ids[0], resumesOn: '2027-03-01' },
		})
		const events = await db
			.select()
			.from(OrganizationEvent)
			.where(
				and(
					eq(OrganizationEvent.organizationId, s.org.id),
					eq(OrganizationEvent.kind, 'location_season_paused'),
				),
			)
		expect(events).toHaveLength(1)
		expect(JSON.parse(events[0]!.payload)).toEqual({ resumesOn: '2027-03-01' })
	})

	it('"until I resume" pauses with no date', async () => {
		const s = await setup()
		const result = await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[0]!,
				resumeDate: null,
				now: NOW,
			},
			noBookings,
		)
		expect(result).toEqual({ ok: true, resumesOn: null })
		expect((await row(s.ids[0]!)).seasonResumesAt).toBeNull()
	})

	it('refuses to pause the only active location', async () => {
		const s = await setup(1)
		const result = await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[0]!,
				resumeDate: '2027-03-01',
				now: NOW,
			},
			noBookings,
		)
		expect(result).toEqual({ ok: false, error: 'last_active_location' })
		expect((await row(s.ids[0]!)).seasonPausedAt).toBeNull()
		expect(spies.sync).not.toHaveBeenCalled()
	})

	it('a paused or switched-off location no longer counts as active: the last one cannot be paused', async () => {
		const s = await setup(3)
		await db
			.update(OrganizationLocation)
			.set({ isActive: false })
			.where(eq(OrganizationLocation.id, s.ids[2]!))
		expect(
			(
				await pauseSeason(
					{
						organization: s.org,
						actorId: s.owner.id,
						locationId: s.ids[0]!,
						resumeDate: '2027-03-01',
						now: NOW,
					},
					noBookings,
				)
			).ok,
		).toBe(true)
		const second = await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[1]!,
				resumeDate: '2027-03-01',
				now: NOW,
			},
			noBookings,
		)
		expect(second).toEqual({ ok: false, error: 'last_active_location' })
	})

	it('refuses while bookings exist after the pause start, with the count only', async () => {
		const s = await setup()
		const countBookings = vi.fn(async (_input: unknown) => 3)
		const result = await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[0]!,
				resumeDate: '2027-03-01',
				now: NOW,
			},
			{ countBookings },
		)
		expect(result).toEqual({
			ok: false,
			error: 'future_bookings_exist',
			bookings: 3,
		})
		expect(countBookings).toHaveBeenCalledWith({
			organization: s.org,
			actorId: s.owner.id,
			locationId: s.ids[0],
			fromDate: '2027-01-10',
			untilDate: '2027-03-01',
		})
		expect((await row(s.ids[0]!)).seasonPausedAt).toBeNull()
	})

	it('an open-ended pause counts every booking from the start', async () => {
		const s = await setup()
		const countBookings = vi.fn(async (_input: unknown) => 0)
		await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[0]!,
				resumeDate: null,
				now: NOW,
			},
			{ countBookings },
		)
		expect(countBookings.mock.calls[0]![0]).toMatchObject({
			untilDate: null,
			fromDate: '2027-01-10',
		})
	})

	it('pauses nothing when the region cannot be asked', async () => {
		const s = await setup()
		const result = await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[0]!,
				resumeDate: '2027-03-01',
				now: NOW,
			},
			{ countBookings: async () => null },
		)
		expect(result).toEqual({ ok: false, error: 'bookings_check_unavailable' })
		expect((await row(s.ids[0]!)).seasonPausedAt).toBeNull()
	})

	it('needs at least 30 days and at most 9 months', async () => {
		const s = await setup()
		const attempt = (resumeDate: string | null) =>
			pauseSeason(
				{
					organization: s.org,
					actorId: s.owner.id,
					locationId: s.ids[0]!,
					resumeDate,
					now: NOW,
				},
				noBookings,
			)
		expect(await attempt('2027-02-08')).toEqual({
			ok: false,
			error: 'invalid_pause_length',
		})
		expect(await attempt('2027-10-11')).toEqual({
			ok: false,
			error: 'invalid_pause_length',
		})
		expect(await attempt('2027-03-01')).toMatchObject({ ok: true })
	})

	it('answers for a location that is not there or is switched off', async () => {
		const s = await setup()
		expect(
			await pauseSeason(
				{
					organization: s.org,
					actorId: s.owner.id,
					locationId: 'nope',
					resumeDate: null,
					now: NOW,
				},
				noBookings,
			),
		).toEqual({ ok: false, error: 'location_not_found' })
		await db
			.update(OrganizationLocation)
			.set({ isActive: false })
			.where(eq(OrganizationLocation.id, s.ids[0]!))
		expect(
			await pauseSeason(
				{
					organization: s.org,
					actorId: s.owner.id,
					locationId: s.ids[0]!,
					resumeDate: null,
					now: NOW,
				},
				noBookings,
			),
		).toEqual({ ok: false, error: 'location_inactive' })
	})

	it('another organization cannot pause this one’s location', async () => {
		const mine = await setup()
		const other = await setup()
		expect(
			await pauseSeason(
				{
					organization: other.org,
					actorId: other.owner.id,
					locationId: mine.ids[0]!,
					resumeDate: null,
					now: NOW,
				},
				noBookings,
			),
		).toEqual({ ok: false, error: 'location_not_found' })
	})

	it('two admins pausing at once pause once', async () => {
		const s = await setup(3)
		const go = () =>
			pauseSeason(
				{
					organization: s.org,
					actorId: s.owner.id,
					locationId: s.ids[0]!,
					resumeDate: '2027-03-01',
					now: NOW,
				},
				noBookings,
			)
		const results = await Promise.all([go(), go()])
		expect(results.filter((r) => r.ok)).toHaveLength(1)
		expect(results.filter((r) => !r.ok)).toEqual([
			{ ok: false, error: 'already_paused' },
		])
	})
})

describe('resuming a location (#128)', () => {
	beforeEach(() => {
		for (const spy of Object.values(spies)) spy.mockClear?.()
		sendEmail.mockClear()
	})

	async function paused(resumeDate: string | null, now = NOW) {
		const s = await setup()
		await pauseSeason(
			{
				organization: s.org,
				actorId: s.owner.id,
				locationId: s.ids[0]!,
				resumeDate,
				now,
			},
			noBookings,
		)
		spies.sync.mockClear()
		return s
	}

	it('resumes by hand: ordering, booking and billing come back, owners are told once', async () => {
		const s = await paused('2027-03-01')
		const result = await resumeSeason(
			{
				organization: s.org,
				locationId: s.ids[0]!,
				actorId: s.owner.id,
				automatic: false,
				now: new Date('2027-02-01T17:00:00Z'),
			},
			deps,
		)
		expect(result).toMatchObject({ ok: true })
		const saved = await row(s.ids[0]!)
		expect(saved.seasonPausedAt).toBeNull()
		expect(saved.seasonResumesAt).toBeNull()
		expect(seasonClosureFor(saved, 'America/New_York')).toBeNull()
		expect(await getOrganizationBillableLocationCount(s.org.id)).toBe(2)
		expect(spies.sync).toHaveBeenCalledTimes(1)
		expect(mailsTo(s.owner.email!)).toHaveLength(1)
		// A second resume does nothing.
		expect(
			await resumeSeason(
				{
					organization: s.org,
					locationId: s.ids[0]!,
					actorId: s.owner.id,
					automatic: false,
				},
				deps,
			),
		).toEqual({ ok: false, error: 'not_paused' })
		expect(mailsTo(s.owner.email!)).toHaveLength(1)
	})

	it('automatic resume restores ordering and billing on the date, and re-runs change nothing', async () => {
		const s = await paused('2027-03-01')
		const onTheDay = new Date('2027-03-01T08:00:00Z')
		const first = await runSeasonResume({ now: onTheDay }, deps)
		expect(first.resumed).toBeGreaterThanOrEqual(1)
		expect((await row(s.ids[0]!)).seasonPausedAt).toBeNull()
		expect(await getOrganizationBillableLocationCount(s.org.id, onTheDay)).toBe(
			2,
		)
		expect(spies.sync).toHaveBeenCalledWith(s.org.id, onTheDay)
		expect(mailsTo(s.owner.email!)).toHaveLength(1)
		const again = await runSeasonResume({ now: onTheDay }, deps)
		expect(again.resumed).toBe(0)
		expect(mailsTo(s.owner.email!)).toHaveLength(1)
	})

	it('emails the owners seven days before an automatic resume, once however often the job runs', async () => {
		const s = await paused('2027-03-01')
		const week = new Date('2027-02-22T10:00:00Z')
		const first = await runSeasonResume({ now: week }, deps)
		expect(first.noticed).toBeGreaterThanOrEqual(1)
		expect(mailsTo(s.owner.email!)).toHaveLength(1)
		expect(mailsTo(s.owner.email!)[0]!.subject).toContain('2027-03-01')
		const notices = await db
			.select()
			.from(Notification)
			.where(eq(Notification.organizationId, s.org.id))
		expect(
			notices.filter((n) => n.type === 'plan-season-resume-soon'),
		).toHaveLength(1)
		await runSeasonResume({ now: new Date('2027-02-23T10:00:00Z') }, deps)
		expect(mailsTo(s.owner.email!)).toHaveLength(1)
		// Still paused until the date.
		expect((await row(s.ids[0]!)).seasonPausedAt).not.toBeNull()
	})

	it('sends nothing earlier than seven days before', async () => {
		const s = await paused('2027-03-01')
		await runSeasonResume({ now: new Date('2027-02-10T10:00:00Z') }, deps)
		expect(mailsTo(s.owner.email!)).toHaveLength(0)
		expect((await row(s.ids[0]!)).seasonPausedAt).not.toBeNull()
	})

	it('an open-ended pause reopens by itself after nine months, with the same notice', async () => {
		const s = await paused(null)
		await runSeasonResume({ now: new Date('2027-10-05T10:00:00Z') }, deps)
		expect(mailsTo(s.owner.email!)).toHaveLength(1)
		expect((await row(s.ids[0]!)).seasonPausedAt).not.toBeNull()
		await runSeasonResume({ now: new Date('2027-10-11T10:00:00Z') }, deps)
		expect((await row(s.ids[0]!)).seasonPausedAt).toBeNull()
		expect(mailsTo(s.owner.email!)).toHaveLength(2)
	})

	it('several locations of one organization reopening together are one billing write', async () => {
		const s = await setup(3)
		for (const id of s.ids.slice(0, 2)) {
			await pauseSeason(
				{
					organization: s.org,
					actorId: s.owner.id,
					locationId: id,
					resumeDate: '2027-03-01',
					now: NOW,
				},
				noBookings,
			)
		}
		spies.sync.mockClear()
		const onTheDay = new Date('2027-03-01T08:00:00Z')
		await runSeasonResume({ now: onTheDay }, deps)
		for (const id of s.ids) expect((await row(id)).seasonPausedAt).toBeNull()
		const forOrg = spies.sync.mock.calls.filter(([id]) => id === s.org.id)
		expect(forOrg).toHaveLength(1)
	})

	it('reports a failed billing write in the job result', async () => {
		const s = await paused('2027-03-01')
		spies.sync.mockResolvedValueOnce(false)
		const result = await runSeasonResume(
			{ now: new Date('2027-03-01T08:00:00Z') },
			deps,
		)
		expect(result.billingFailed).toBeGreaterThanOrEqual(1)
		// The location is open again whatever the billing write did.
		expect((await row(s.ids[0]!)).seasonPausedAt).toBeNull()
	})

	it('does not even read a pause that is months from its end', async () => {
		const s = await paused('2027-09-01')
		const far = await runSeasonResume(
			{ now: new Date('2027-03-01T08:00:00Z') },
			deps,
		)
		expect(far.resumed + far.noticed).toBe(0)
		expect((await row(s.ids[0]!)).seasonPausedAt).not.toBeNull()
	})
})

describe('asking the region for bookings (#128)', () => {
	const org = { id: 'org_1', slug: 'acme', dataRegion: 'us' }
	const fetchMock = vi.fn()
	beforeEach(() => {
		fetchMock.mockReset()
		spies.features.mockReset().mockResolvedValue({ enabled: true })
		spies.mint.mockReset().mockResolvedValue({
			jwt: 'signed.jwt.value',
			tenantApiUrl: 'https://tenant.example',
		})
		vi.stubGlobal('fetch', fetchMock)
	})
	afterEach(() => vi.unstubAllGlobals())

	it('mints a read-only book token for the one location and reads a count', async () => {
		fetchMock.mockResolvedValue(Response.json({ ok: true, count: 4 }))
		const count = await countFutureBookings({
			organization: org,
			actorId: 'usr_1',
			locationId: 'loc_1',
			fromDate: '2027-01-10',
			untilDate: '2027-03-01',
		})
		expect(count).toBe(4)
		expect(spies.mint.mock.calls[0]![0]).toMatchObject({
			scope: 'book',
			grants: ['read:reservation:any'],
			locationIds: ['loc_1'],
			impersonated: false,
		})
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
		expect(url).toBe(
			'https://tenant.example/operator/reservations/book/upcoming-count?locationId=loc_1&from=2027-01-10&until=2027-03-01',
		)
		expect((init.headers as Record<string, string>).Authorization).toBe(
			'Bearer signed.jwt.value',
		)
	})

	it('counts nothing when reservations are off, and does not call the region', async () => {
		spies.features.mockResolvedValue({ enabled: false })
		expect(
			await countFutureBookings({
				organization: org,
				actorId: 'usr_1',
				locationId: 'loc_1',
				fromDate: '2027-01-10',
				untilDate: null,
			}),
		).toBe(0)
		expect(fetchMock).not.toHaveBeenCalled()
	})

	it('says "could not ask" when the region fails or answers badly', async () => {
		const ask = () =>
			countFutureBookings({
				organization: org,
				actorId: 'usr_1',
				locationId: 'loc_1',
				fromDate: '2027-01-10',
				untilDate: null,
			})
		fetchMock.mockResolvedValue(new Response('no', { status: 500 }))
		expect(await ask()).toBeNull()
		fetchMock.mockResolvedValue(Response.json({ count: 'many' }))
		expect(await ask()).toBeNull()
		fetchMock.mockRejectedValue(new Error('network'))
		expect(await ask()).toBeNull()
	})
})
