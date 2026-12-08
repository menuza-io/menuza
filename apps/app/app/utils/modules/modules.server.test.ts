import { getFeatureFlag } from '@repo/common/feature-flags'
import { MODULES } from '@repo/common/modules'
import {
	getModuleOverviews,
	getModuleResolution,
} from '@repo/common/modules-server'
import {
	ConfigFlag,
	db,
	eq,
	Organization,
	OrganizationModule,
} from '@repo/database'
import { beforeEach, describe, expect, it } from 'vitest'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'

const DAY = 86_400_000

type OrgState = {
	/** Days since sign-up (a manual trial runs for 14). */
	ageDays?: number
	planName?: string | null
	planModules?: string[] | null
	subscriptionStatus?: string | null
	subscribed?: boolean
}

async function makeOrg(state: OrgState = {}) {
	const owner = await createTestUser()
	const organization = await createTestOrganization(owner.id, 'admin')
	await db
		.update(Organization)
		.set({
			createdAt: new Date(Date.now() - (state.ageDays ?? 400) * DAY),
			planName: state.planName ?? null,
			planModules: state.planModules ? JSON.stringify(state.planModules) : null,
			subscriptionStatus: state.subscriptionStatus ?? null,
			stripeSubscriptionId: state.subscribed ? `sub_${organization.id}` : null,
		})
		.where(eq(Organization.id, organization.id))
	return organization
}

async function setRow(
	organizationId: string,
	module: string,
	row: { enabled: boolean; readOnlyUntil?: Date | null },
) {
	await db
		.insert(OrganizationModule)
		.values({
			organizationId,
			module,
			enabled: row.enabled,
			readOnlyUntil: row.readOnlyUntil ?? null,
		})
		.onConflictDoUpdate({
			target: [OrganizationModule.organizationId, OrganizationModule.module],
			set: { enabled: row.enabled, readOnlyUntil: row.readOnlyUntil ?? null },
		})
}

async function setOverride(
	organizationId: string | null,
	key: string,
	value: unknown,
) {
	await db.insert(ConfigFlag).values({
		key,
		value,
		level: organizationId ? 'organization' : 'system',
		organizationId,
	})
}

describe('module resolution through getFeatureFlag (#127)', () => {
	beforeEach(async () => {
		// Other suites share the database: drop system rows for these keys.
		for (const module of MODULES) {
			for (const key of [
				module.masterFlag,
				...module.subFeatures.map((s) => s.flag),
			]) {
				await db.delete(ConfigFlag).where(eq(ConfigFlag.key, key))
			}
		}
	})

	it('is off for an organization with no plan, no override and no switch', async () => {
		const org = await makeOrg()
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBeNull()
	})

	it('Admin override on turns the module on whatever the plan says', async () => {
		const org = await makeOrg()
		await setOverride(org.id, 'loyalty.enabled', true)
		expect(
			await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
		).toBe(true)
		expect((await getModuleResolution(org.id, 'loyalty')).source).toBe(
			'override_on',
		)
	})

	it('Admin override off wins even when the plan includes the module and the organization switched it on', async () => {
		const org = await makeOrg({
			planName: 'Plus',
			planModules: ['loyalty'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		await setRow(org.id, 'loyalty.enabled', { enabled: true })
		expect(
			await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
		).toBe(true)
		await setOverride(org.id, 'loyalty.enabled', false)
		expect(
			await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
		).toBe(false)
	})

	it('a system-level override applies to every organization, as it always did', async () => {
		const org = await makeOrg()
		await setOverride(null, 'print_shop.enabled', true)
		expect(
			await getFeatureFlag('print_shop.enabled', { organizationId: org.id }),
		).toBe(true)
	})

	it('the seeded system default (false) is not an override: the plan still turns the module on', async () => {
		const { ConfigFlag: Flag } = await import('@repo/database')
		await db.insert(Flag).values({
			key: 'staffing.enabled',
			value: false,
			level: 'system',
		})
		const org = await makeOrg({
			planName: 'Plus',
			planModules: ['staffing'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		await setRow(org.id, 'staffing.enabled', { enabled: true })
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBe(true)
		// An organization row set false is an explicit override and does win.
		await setOverride(org.id, 'staffing.enabled', false)
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBe(false)
	})

	it('plan includes the module and the organization switched it on: on', async () => {
		const org = await makeOrg({
			planName: 'Plus',
			planModules: ['staffing'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		await setRow(org.id, 'staffing.enabled', { enabled: true })
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBe(true)
	})

	it('plan includes the module but the organization has not switched it on: off', async () => {
		const org = await makeOrg({
			planName: 'Plus',
			planModules: ['staffing'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBeNull()
		await setRow(org.id, 'staffing.enabled', { enabled: false })
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBeNull()
	})

	it('the plan lacks the module: the organization switch alone does nothing', async () => {
		const org = await makeOrg({
			planName: 'Base',
			planModules: ['print_shop'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		await setRow(org.id, 'staffing.enabled', { enabled: true })
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBeNull()
		expect((await getModuleResolution(org.id, 'staffing')).source).toBe(
			'not_in_plan',
		)
	})

	it('a sub-feature needs its master, then follows the same rules', async () => {
		const org = await makeOrg({
			planName: 'Plus',
			planModules: ['staffing'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		await setRow(org.id, 'staffing.timeclock', { enabled: true })
		expect(
			await getFeatureFlag('staffing.timeclock', {
				organizationId: org.id,
			}),
		).toBeNull()
		await setRow(org.id, 'staffing.enabled', { enabled: true })
		expect(
			await getFeatureFlag('staffing.timeclock', {
				organizationId: org.id,
			}),
		).toBe(true)
		expect(
			await getFeatureFlag('staffing.scheduling', { organizationId: org.id }),
		).toBeNull()
	})

	it('a master forced off for one user turns its sub-features off for that user only', async () => {
		const org = await makeOrg({
			planName: 'Plus',
			planModules: ['staffing'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		await setRow(org.id, 'staffing.enabled', { enabled: true })
		await setRow(org.id, 'staffing.timeclock', { enabled: true })
		const blocked = await createTestUser()
		const other = await createTestUser()
		await db.insert(ConfigFlag).values({
			key: 'staffing.enabled',
			value: false,
			level: 'user',
			userId: blocked.id,
		})
		expect(
			await getFeatureFlag('staffing.timeclock', {
				organizationId: org.id,
				userId: blocked.id,
			}),
		).not.toBe(true)
		expect(
			await getFeatureFlag('staffing.timeclock', {
				organizationId: org.id,
				userId: other.id,
			}),
		).toBe(true)
	})

	it('an Admin override on a sub-feature is returned as set', async () => {
		const org = await makeOrg()
		await setOverride(org.id, 'staffing.hiring', true)
		expect(
			await getFeatureFlag('staffing.hiring', { organizationId: org.id }),
		).toBe(true)
	})

	it('only a literal true counts: a set value that is not true is off and blocks the plan', async () => {
		const org = await makeOrg({
			planName: 'Plus',
			planModules: ['loyalty'],
			subscribed: true,
			subscriptionStatus: 'active',
		})
		await setRow(org.id, 'loyalty.enabled', { enabled: true })
		await setOverride(org.id, 'loyalty.enabled', 'true')
		const value = await getFeatureFlag('loyalty.enabled', {
			organizationId: org.id,
		})
		expect(value).not.toBe(true)
		expect((await getModuleResolution(org.id, 'loyalty')).state).toBe('off')
	})

	describe('trials', () => {
		it('a manual trial can turn on any module of the trial plan', async () => {
			const org = await makeOrg({ ageDays: 3 })
			await setRow(org.id, 'print_shop.enabled', { enabled: true })
			expect(
				await getFeatureFlag('print_shop.enabled', { organizationId: org.id }),
			).toBe(true)
		})

		it('the manual trial ends with the trial days', async () => {
			const org = await makeOrg({ ageDays: 20 })
			await setRow(org.id, 'print_shop.enabled', { enabled: true })
			expect(
				await getFeatureFlag('print_shop.enabled', { organizationId: org.id }),
			).toBeNull()
		})

		it('a trialing subscription uses the modules of the plan being trialled', async () => {
			const org = await makeOrg({
				planName: 'Base',
				planModules: ['print_shop'],
				subscribed: true,
				subscriptionStatus: 'trialing',
			})
			await setRow(org.id, 'print_shop.enabled', { enabled: true })
			await setRow(org.id, 'staffing.enabled', { enabled: true })
			expect(
				await getFeatureFlag('print_shop.enabled', { organizationId: org.id }),
			).toBe(true)
			expect(
				await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
			).toBeNull()
		})
	})

	describe('billing states', () => {
		it('past due keeps the modules on through dunning', async () => {
			const org = await makeOrg({
				planName: 'Plus',
				planModules: ['loyalty'],
				subscribed: true,
				subscriptionStatus: 'past_due',
			})
			await setRow(org.id, 'loyalty.enabled', { enabled: true })
			expect(
				await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
			).toBe(true)
		})

		it('a canceled plan includes nothing, and a window keeps the module readable', async () => {
			const org = await makeOrg({
				planName: null,
				planModules: [],
				subscribed: true,
				subscriptionStatus: 'canceled',
			})
			await setRow(org.id, 'loyalty.enabled', {
				enabled: true,
				readOnlyUntil: new Date(Date.now() + 10 * DAY),
			})
			expect(
				await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
			).toBe(true)
			const resolution = await getModuleResolution(org.id, 'loyalty')
			expect(resolution.state).toBe('read_only')
		})

		it('after the window the module is off, and the row (the data) is still there', async () => {
			const org = await makeOrg({
				planModules: [],
				subscribed: true,
				subscriptionStatus: 'canceled',
			})
			await setRow(org.id, 'loyalty.enabled', {
				enabled: true,
				readOnlyUntil: new Date(Date.now() - 1000),
			})
			expect(
				await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
			).toBeNull()
			const rows = await db
				.select()
				.from(OrganizationModule)
				.where(eq(OrganizationModule.organizationId, org.id))
			expect(rows).toHaveLength(1)
		})

		it('a subscription never synced includes no paid module (and starts no window from a guess)', async () => {
			const org = await makeOrg({
				planName: 'Plus',
				planModules: null,
				subscribed: true,
				subscriptionStatus: 'active',
			})
			await setRow(org.id, 'loyalty.enabled', { enabled: true })
			expect(
				await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
			).toBeNull()
		})
	})

	describe('grandfathered organizations', () => {
		it('an organization whose flag is on today keeps it with no plan at all', async () => {
			const org = await makeOrg()
			await setOverride(org.id, 'staffing.enabled', true)
			await setOverride(org.id, 'staffing.scheduling', true)
			await setRow(org.id, 'staffing.enabled', { enabled: true })
			expect(
				await getFeatureFlag('staffing.enabled', {
					organizationId: org.id,
				}),
			).toBe(true)
			expect(
				await getFeatureFlag('staffing.scheduling', { organizationId: org.id }),
			).toBe(true)
			const { modules } = await getModuleOverviews(org.id)
			expect(modules.find((m) => m.key === 'staffing')!.resolution.source).toBe(
				'override_on',
			)
		})

		it('is unchanged for keys that are not modules', async () => {
			const org = await makeOrg()
			await setOverride(org.id, 'ordering.upsell', true)
			expect(
				await getFeatureFlag('ordering.upsell', { organizationId: org.id }),
			).toBe(true)
			// No organization: the module resolver is not involved at all.
			expect(await getFeatureFlag('loyalty.enabled', {})).toBeNull()
		})
	})
})
