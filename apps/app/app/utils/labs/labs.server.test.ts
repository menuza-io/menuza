import { auditService } from '@repo/audit'
import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	ConfigFlag,
	db,
	eq,
	FeatureDefinition,
	LabsOptIn,
	Organization,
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
import {
	addOrganizationMember,
	createTestOrganization,
	createTestUser,
} from '#tests/test-utils.ts'
import {
	listActiveLabsPreviews,
	listLabs,
	loadLabsOrganization,
	setLabsPreview,
} from './labs.server.ts'
import { previewForPath } from './preview-path.ts'

const FLAG = 'ordering.upsell_preview'
const PERSONAL = 'ui.dense_tables'

async function define(
	key: string,
	values: Partial<typeof FeatureDefinition.$inferInsert> = {},
) {
	await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, key))
	await db.insert(FeatureDefinition).values({
		key,
		title: `Preview ${key}`,
		description: 'Does a thing.',
		unfinished: 'Reports are missing.',
		labs: true,
		...values,
	})
}

async function setup() {
	const owner = await createTestUser()
	const organization = await createTestOrganization(owner.id, 'admin')
	const member = await createTestUser()
	await addOrganizationMember(member.id, organization.id, 'org_role_member')
	return {
		ownerId: owner.id,
		memberId: member.id,
		organizationId: organization.id,
		org: async () => (await loadLabsOrganization(organization.id))!,
	}
}

describe('Labs (#322)', () => {
	let log: MockInstance<typeof auditService.log>
	beforeEach(async () => {
		log = vi.spyOn(auditService, 'log').mockResolvedValue(undefined)
		for (const key of [FLAG, PERSONAL]) {
			await db.delete(ConfigFlag).where(eq(ConfigFlag.key, key))
			await define(key, {
				labsScope: key === PERSONAL ? 'member' : 'organization',
			})
		}
	})
	afterEach(() => log.mockRestore())

	it('an owner can turn an offered preview on and off', async () => {
		const s = await setup()
		const on = await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: FLAG,
			enabled: true,
			canManageOrganization: true,
		})
		expect(on).toEqual({ ok: true, flag: FLAG, enabled: true, changed: true })
		expect(
			await getFeatureFlag(FLAG, { organizationId: s.organizationId }),
		).toBe(true)

		const off = await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: FLAG,
			enabled: false,
			canManageOrganization: true,
		})
		expect(off).toMatchObject({ ok: true, enabled: false, changed: true })
		expect(
			await getFeatureFlag(FLAG, { organizationId: s.organizationId }),
		).not.toBe(true)
	})

	it('records who opted in, for the adoption view, and keeps the row when turned off', async () => {
		const s = await setup()
		await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: FLAG,
			enabled: true,
			canManageOrganization: true,
		})
		let rows = await db
			.select()
			.from(LabsOptIn)
			.where(eq(LabsOptIn.flagKey, FLAG))
		expect(rows.filter((r) => r.organizationId === s.organizationId)).toEqual([
			expect.objectContaining({ enabled: true, userId: null }),
		])
		await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: FLAG,
			enabled: false,
			canManageOrganization: true,
		})
		rows = await db.select().from(LabsOptIn).where(eq(LabsOptIn.flagKey, FLAG))
		expect(
			rows.find((r) => r.organizationId === s.organizationId)?.enabled,
		).toBe(false)
	})

	it('audits every real change and nothing else', async () => {
		const s = await setup()
		const args = {
			userId: s.ownerId,
			flag: FLAG,
			canManageOrganization: true,
		}
		await setLabsPreview({
			...args,
			organization: await s.org(),
			enabled: true,
		})
		await setLabsPreview({
			...args,
			organization: await s.org(),
			enabled: true,
		})
		await setLabsPreview({
			...args,
			organization: await s.org(),
			enabled: false,
		})
		expect(log).toHaveBeenCalledTimes(2)
		expect(log.mock.calls[0]![0]).toMatchObject({
			userId: s.ownerId,
			organizationId: s.organizationId,
			resourceType: 'labs_preview',
			resourceId: FLAG,
			metadata: { flag: FLAG, enabled: true, scope: 'organization' },
		})
	})

	it('a flag not marked for Labs cannot be changed from the App', async () => {
		const s = await setup()
		const unmarked = 'ordering.unmarked_feature'
		await define(unmarked, { labs: false })
		for (const flag of [unmarked, 'ordering.no_definition_at_all']) {
			const result = await setLabsPreview({
				organization: await s.org(),
				userId: s.ownerId,
				flag,
				enabled: true,
				canManageOrganization: true,
			})
			expect(result).toEqual({ ok: false, refusal: 'not_in_labs' })
			expect(
				await getFeatureFlag(flag, { organizationId: s.organizationId }),
			).not.toBe(true)
		}
		expect(
			await db.select().from(LabsOptIn).where(eq(LabsOptIn.flagKey, unmarked)),
		).toEqual([])
	})

	it('never changes payments, billing, residency or a module, even if one was marked', async () => {
		const s = await setup()
		for (const key of [
			'orders.payments',
			'billing.annual_discount',
			'tenant.data_region',
			'loyalty.enabled',
			'account.test',
		]) {
			await define(key)
			const result = await setLabsPreview({
				organization: await s.org(),
				userId: s.ownerId,
				flag: key,
				enabled: true,
				canManageOrganization: true,
			})
			expect(result).toEqual({ ok: false, refusal: 'not_in_labs' })
			expect(
				await db
					.select()
					.from(ConfigFlag)
					.where(eq(ConfigFlag.organizationId, s.organizationId)),
			).toEqual([])
		}
	})

	it('a whole-restaurant preview needs an owner or admin', async () => {
		const s = await setup()
		const result = await setLabsPreview({
			organization: await s.org(),
			userId: s.memberId,
			flag: FLAG,
			enabled: true,
			canManageOrganization: false,
		})
		expect(result).toEqual({ ok: false, refusal: 'forbidden' })
		expect(
			await getFeatureFlag(FLAG, { organizationId: s.organizationId }),
		).not.toBe(true)
	})

	it('a personal preview is for any member and only that member', async () => {
		const s = await setup()
		const result = await setLabsPreview({
			organization: await s.org(),
			userId: s.memberId,
			flag: PERSONAL,
			enabled: true,
			canManageOrganization: false,
		})
		expect(result.ok).toBe(true)
		expect(
			await getFeatureFlag(PERSONAL, {
				organizationId: s.organizationId,
				userId: s.memberId,
			}),
		).toBe(true)
		expect(
			await getFeatureFlag(PERSONAL, {
				organizationId: s.organizationId,
				userId: s.ownerId,
			}),
		).not.toBe(true)
		expect(
			await getFeatureFlag(PERSONAL, { organizationId: s.organizationId }),
		).not.toBe(true)
	})

	it('leaves a flag Menuza set alone', async () => {
		const s = await setup()
		await db.insert(ConfigFlag).values({
			key: FLAG,
			value: true,
			level: 'organization',
			organizationId: s.organizationId,
		})
		const off = await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: FLAG,
			enabled: false,
			canManageOrganization: true,
		})
		expect(off).toEqual({ ok: false, refusal: 'set_by_menuza' })
		expect(
			await getFeatureFlag(FLAG, { organizationId: s.organizationId }),
		).toBe(true)
		const items = await listLabs({
			organization: await s.org(),
			userId: s.ownerId,
			canManageOrganization: true,
		})
		expect(items.find((i) => i.key === FLAG)).toMatchObject({
			on: true,
			setByMenuza: true,
		})
	})

	it('offers a preview only inside the plans and regions Admin chose', async () => {
		const s = await setup()
		await define(FLAG, {
			labsPlans: JSON.stringify(['plus']),
			labsRegions: JSON.stringify(['ksa']),
		})
		const organization = await s.org()
		expect(
			(
				await listLabs({
					organization,
					userId: s.ownerId,
					canManageOrganization: true,
				})
			).map((i) => i.key),
		).not.toContain(FLAG)
		expect(
			await setLabsPreview({
				organization,
				userId: s.ownerId,
				flag: FLAG,
				enabled: true,
				canManageOrganization: true,
			}),
		).toEqual({ ok: false, refusal: 'not_in_labs' })
		// A trial counts as the top plan; the region still has to match.
		await db
			.update(Organization)
			.set({ dataRegion: 'ksa' })
			.where(eq(Organization.id, s.organizationId))
		const ksa = await s.org()
		expect(
			(
				await listLabs({
					organization: ksa,
					userId: s.ownerId,
					canManageOrganization: true,
				})
			).map((i) => i.key),
		).toContain(FLAG)
	})

	it('an opt-in stays visible and can be turned off after the plan or region stops offering it', async () => {
		const s = await setup()
		await define(FLAG, { labsRegions: JSON.stringify(['us']) })
		const organization = await s.org()
		await setLabsPreview({
			organization,
			userId: s.ownerId,
			flag: FLAG,
			enabled: true,
			canManageOrganization: true,
		})
		// The organization moves to a region the preview is not offered in.
		await db
			.update(Organization)
			.set({ dataRegion: 'ksa' })
			.where(eq(Organization.id, s.organizationId))
		const moved = await s.org()
		const items = await listLabs({
			organization: moved,
			userId: s.ownerId,
			canManageOrganization: true,
		})
		expect(items.find((i) => i.key === FLAG)).toMatchObject({ on: true })
		// Turning it on afresh stays refused; turning it off works.
		expect(
			await setLabsPreview({
				organization: moved,
				userId: s.ownerId,
				flag: FLAG,
				enabled: false,
				canManageOrganization: true,
			}),
		).toMatchObject({ ok: true })
		expect(
			(
				await listLabs({
					organization: moved,
					userId: s.ownerId,
					canManageOrganization: true,
				})
			).map((i) => i.key),
		).not.toContain(FLAG)
	})

	it('an old opt-in cannot turn off a flag once Admin removed the Labs marker', async () => {
		const s = await setup()
		const organization = await s.org()
		await setLabsPreview({
			organization,
			userId: s.ownerId,
			flag: FLAG,
			enabled: true,
			canManageOrganization: true,
		})
		await db
			.update(FeatureDefinition)
			.set({ labs: false, labsRegions: JSON.stringify(['xx']) })
			.where(eq(FeatureDefinition.key, FLAG))
		expect(
			await setLabsPreview({
				organization,
				userId: s.ownerId,
				flag: FLAG,
				enabled: false,
				canManageOrganization: true,
			}),
		).toEqual({ ok: false, refusal: 'not_in_labs' })
	})

	it('lists the state and what the member may switch', async () => {
		const s = await setup()
		await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: FLAG,
			enabled: true,
			canManageOrganization: true,
		})
		const asMember = await listLabs({
			organization: await s.org(),
			userId: s.memberId,
			canManageOrganization: false,
		})
		expect(asMember.find((i) => i.key === FLAG)).toMatchObject({
			on: true,
			canSwitch: false,
			scope: 'organization',
			unfinished: 'Reports are missing.',
		})
		expect(asMember.find((i) => i.key === PERSONAL)).toMatchObject({
			on: false,
			canSwitch: true,
			scope: 'member',
		})
	})

	it('a withdrawn preview shows its note only to organizations that had opted in, and cannot be turned on', async () => {
		const s = await setup()
		await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: FLAG,
			enabled: true,
			canManageOrganization: true,
		})
		await db
			.update(FeatureDefinition)
			.set({ labsWithdrawnAt: new Date(), labsWithdrawnNotice: 'We ended it.' })
			.where(eq(FeatureDefinition.key, FLAG))
		const items = await listLabs({
			organization: await s.org(),
			userId: s.ownerId,
			canManageOrganization: true,
		})
		expect(items.find((i) => i.key === FLAG)).toMatchObject({
			withdrawn: true,
			withdrawnNotice: 'We ended it.',
			canSwitch: false,
		})
		const stranger = await setup()
		expect(
			(
				await listLabs({
					organization: await stranger.org(),
					userId: stranger.ownerId,
					canManageOrganization: true,
				})
			).map((i) => i.key),
		).not.toContain(FLAG)
		expect(
			await setLabsPreview({
				organization: await s.org(),
				userId: s.ownerId,
				flag: FLAG,
				enabled: true,
				canManageOrganization: true,
			}),
		).toEqual({ ok: false, refusal: 'not_in_labs' })
	})
})

describe('Preview badge (#322)', () => {
	it('lists the active previews that say where they appear, and finds the page', async () => {
		const key = 'ordering.badge_preview'
		await define(key, {
			labsPath: 'staff/schedule',
			feedbackUrl: 'https://example.com/f',
		})
		const s = await setup()
		expect(
			await listActiveLabsPreviews({
				organizationId: s.organizationId,
				userId: s.ownerId,
			}),
		).toEqual([])
		await setLabsPreview({
			organization: await s.org(),
			userId: s.ownerId,
			flag: key,
			enabled: true,
			canManageOrganization: true,
		})
		const active = await listActiveLabsPreviews({
			organizationId: s.organizationId,
			userId: s.memberId,
		})
		expect(active).toEqual([
			{
				key,
				title: `Preview ${key}`,
				path: 'staff/schedule',
				feedbackUrl: 'https://example.com/f',
			},
		])
		expect(previewForPath(active, 'acme', '/acme/staff/schedule')?.key).toBe(
			key,
		)
		expect(
			previewForPath(active, 'acme', '/acme/staff/schedule/tasks')?.key,
		).toBe(key)
		expect(previewForPath(active, 'acme', '/acme/staff/roster')).toBeNull()
		expect(previewForPath(active, 'acme', '/acme/staff/scheduled')).toBeNull()
	})
})
