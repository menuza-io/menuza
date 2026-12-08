import { randomUUID } from 'node:crypto'
import {
	ConfigFlag,
	db,
	eq,
	FeatureDefinition,
	FeatureRequest,
	LabsOptIn,
	Organization,
	User,
} from '@repo/database'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	deleteDefinition,
	listDefinitions,
	loadAdoption,
	loadDemand,
	saveDefinition,
	testOrganizationIds,
	withdrawPreview,
} from './feature-definitions.server.ts'

const KEY = 'ordering.admin_preview'
const orgIds: string[] = []
const userIds: string[] = []

afterEach(async () => {
	for (const id of orgIds.splice(0)) {
		await db.delete(Organization).where(eq(Organization.id, id))
	}
	for (const id of userIds.splice(0)) {
		await db.delete(User).where(eq(User.id, id))
	}
	await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, KEY))
})

beforeEach(async () => {
	await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, KEY))
	await db.delete(ConfigFlag).where(eq(ConfigFlag.key, KEY))
})

async function org(values: Partial<typeof Organization.$inferInsert> = {}) {
	const id = randomUUID()
	await db.insert(Organization).values({
		id,
		name: `Org ${id.slice(0, 6)}`,
		slug: `org-${id.slice(0, 8)}`,
		...values,
	})
	orgIds.push(id)
	return id
}

async function user() {
	const id = randomUUID()
	await db.insert(User).values({
		id,
		username: `u-${id.slice(0, 8)}`,
		email: `${id}@example.com`,
		name: 'Someone',
	})
	userIds.push(id)
	return id
}

const base = { key: KEY, title: 'Admin preview' }

describe('saving markers (#322, #323)', () => {
	it('saves a Labs preview with its plans, regions and scope', async () => {
		const result = await saveDefinition({
			...base,
			labs: true,
			labsScope: 'member',
			labsPlans: ['plus', 'bogus'],
			labsRegions: ['us', 'mars'],
			description: 'Does a thing',
			feedbackUrl: 'https://example.com/feedback',
			labsPath: '/staff/schedule/',
		})
		expect(result).toEqual({ ok: true })
		const [saved] = (await listDefinitions()).filter((d) => d.key === KEY)
		expect(saved).toMatchObject({
			labs: true,
			labsScope: 'member',
			labsPlansList: ['plus'],
			labsRegionsList: ['us'],
			labsPath: 'staff/schedule',
		})
	})

	it('refuses to offer payments, billing, residency or a module in Labs', async () => {
		for (const key of [
			'orders.payments',
			'billing.annual_discount',
			'tenant.data_region',
			'loyalty.enabled',
			'account.test',
		]) {
			const result = await saveDefinition({ key, title: 'x', labs: true })
			expect(result).toEqual({
				ok: false,
				refusal: 'labs_not_allowed',
				field: 'key',
			})
		}
		expect(
			(await listDefinitions()).filter(
				(d) => d.key === 'billing.annual_discount',
			),
		).toEqual([])
	})

	it('can still announce such a flag on a request page (that is not self-service)', async () => {
		const key = 'orders.payments'
		try {
			const result = await saveDefinition({
				key,
				title: 'Deposits',
				announced: true,
				announcedReason: 'plan',
			})
			expect(result.ok).toBe(true)
		} finally {
			await deleteDefinition(key)
		}
	})

	it('refuses an unsafe feedback link and an unknown scope or reason', async () => {
		expect(
			await saveDefinition({
				...base,
				labs: true,
				feedbackUrl: 'javascript:alert(1)',
			}),
		).toMatchObject({ ok: false, refusal: 'bad_feedback_url' })
		expect(
			await saveDefinition({ ...base, labsScope: 'everyone' }),
		).toMatchObject({ ok: false, refusal: 'invalid' })
		expect(
			await saveDefinition({ ...base, announcedReason: 'because' }),
		).toMatchObject({ ok: false, refusal: 'invalid' })
	})

	it('updates an existing flag in place', async () => {
		await saveDefinition({ ...base, announced: true })
		await saveDefinition({ ...base, title: 'Renamed', announced: false })
		const found = (await listDefinitions()).filter((d) => d.key === KEY)
		expect(found).toHaveLength(1)
		expect(found[0]).toMatchObject({ title: 'Renamed', announced: false })
	})
})

describe('demand (#323)', () => {
	it('counts organizations that asked, by plan and region, and leaves test organizations out', async () => {
		await saveDefinition({ ...base, announced: true })
		const real = await org({ planName: 'Base', dataRegion: 'us' })
		const ksa = await org({ planName: 'Plus', dataRegion: 'ksa' })
		const test = await org({ planName: 'Plus', dataRegion: 'us' })
		await db.insert(ConfigFlag).values({
			key: 'account.test',
			value: true,
			level: 'organization',
			organizationId: test,
		})
		for (const organizationId of [real, ksa, test]) {
			await db
				.insert(FeatureRequest)
				.values({ organizationId, featureKey: KEY })
		}
		await db
			.update(FeatureRequest)
			.set({ notifiedAt: new Date() })
			.where(eq(FeatureRequest.organizationId, ksa))
		expect(await testOrganizationIds()).toContain(test)
		const [row] = (await loadDemand()).filter((d) => d.featureKey === KEY)
		expect(row).toMatchObject({ asked: 2, notified: 1, title: 'Admin preview' })
		expect(row!.byPlan.sort((a, b) => a.plan.localeCompare(b.plan))).toEqual([
			{ plan: 'Base', count: 1 },
			{ plan: 'Plus', count: 1 },
		])
		expect(
			row!.byRegion.sort((a, b) => a.region.localeCompare(b.region)),
		).toEqual([
			{ region: 'ksa', count: 1 },
			{ region: 'us', count: 1 },
		])
		await db.delete(ConfigFlag).where(eq(ConfigFlag.organizationId, test))
	})
})

describe('adoption and withdrawal (#322)', () => {
	async function optIn(organizationId: string, userId: string | null = null) {
		await db.insert(ConfigFlag).values({
			key: KEY,
			value: true,
			level: userId ? 'user' : 'organization',
			organizationId,
			userId,
		})
		await db.insert(LabsOptIn).values({
			organizationId,
			userId,
			flagKey: KEY,
			enabled: true,
		})
	}

	it('shows which organizations opted in, test organizations left out', async () => {
		await saveDefinition({ ...base, labs: true })
		const a = await org({ name: 'Alpha' })
		const b = await org({ name: 'Beta' })
		const test = await org({ name: 'Gamma' })
		await db.insert(ConfigFlag).values({
			key: 'account.test',
			value: true,
			level: 'organization',
			organizationId: test,
		})
		await optIn(a)
		await optIn(b)
		await optIn(test)
		const [row] = (await loadAdoption()).filter((r) => r.flagKey === KEY)
		expect(row!.organizations.map((o) => o.name)).toEqual(['Alpha', 'Beta'])
		await db.delete(ConfigFlag).where(eq(ConfigFlag.organizationId, test))
	})

	it('withdrawing turns it off for everyone who opted in, keeps their rows, and says who to tell', async () => {
		await saveDefinition({ ...base, labs: true })
		const a = await org()
		const b = await org()
		const person = await user()
		await optIn(a)
		await optIn(b, person)
		const { organizationIds } = await withdrawPreview(KEY, 'We ended it.')
		expect(organizationIds.sort()).toEqual([a, b].sort())
		expect(
			await db.select().from(ConfigFlag).where(eq(ConfigFlag.key, KEY)),
		).toEqual([])
		const optIns = await db
			.select()
			.from(LabsOptIn)
			.where(eq(LabsOptIn.flagKey, KEY))
		expect(optIns.every((row) => row.enabled === false)).toBe(true)
		expect(optIns).toHaveLength(2)
		const [definition] = (await listDefinitions()).filter((d) => d.key === KEY)
		expect(definition).toMatchObject({
			labsWithdrawnNotice: 'We ended it.',
		})
		expect(definition!.labsWithdrawnAt).not.toBeNull()
	})

	it('saving a withdrawn preview keeps it ended unless it is offered again', async () => {
		await saveDefinition({ ...base, labs: true })
		await withdrawPreview(KEY, 'We ended it.')
		await saveDefinition({ ...base, labs: true, description: 'New text' })
		let [definition] = (await listDefinitions()).filter((d) => d.key === KEY)
		expect(definition!.labsWithdrawnAt).not.toBeNull()
		await saveDefinition({ ...base, labs: true, reoffer: true })
		;[definition] = (await listDefinitions()).filter((d) => d.key === KEY)
		expect(definition!.labsWithdrawnAt).toBeNull()
		expect(definition!.labsWithdrawnNotice).toBeNull()
	})
})
