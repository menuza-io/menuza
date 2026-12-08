import { getFeatureFlag } from '@repo/common/feature-flags'
import { getModuleResolution } from '@repo/common/modules-server'
import {
	db,
	eq,
	Organization,
	OrganizationEvent,
	OrganizationModule,
} from '@repo/database'
import type * as paymentsModule from '@repo/payments'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
	createFakeStripeProvider,
	createFakeStripeState,
} from '#tests/fake-stripe-provider.ts'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'

const stripe = vi.hoisted(() => ({
	state: null as null | ReturnType<typeof createFakeStripeState>,
}))

vi.mock('@repo/payments', async (importOriginal) => {
	const actual = await importOriginal<typeof paymentsModule>()
	const fake = await import('#tests/fake-stripe-provider.ts')
	stripe.state = fake.createFakeStripeState()
	return {
		...actual,
		createStripeProvider: () => fake.createFakeStripeProvider(stripe.state!),
	}
})

const { handleSubscriptionChange } =
	await import('#app/utils/payments.server.ts')
const { runModuleDowngrades } = await import('./downgrades.server.ts')

const DAY = 86_400_000
const state = () => stripe.state!
void createFakeStripeProvider
void createFakeStripeState

const PLUS = {
	id: 'prod_plus',
	name: 'Plus',
	description: null,
	metadata: {
		modules: 'staffing,loyalty,print_shop',
	},
}
const BASE = {
	id: 'prod_base',
	name: 'Base',
	description: null,
	metadata: { modules: 'print_shop' },
}

async function subscribedOrg(
	productId: 'prod_plus' | 'prod_base' = 'prod_plus',
) {
	const owner = await createTestUser()
	const org = await createTestOrganization(owner.id, 'admin')
	const customerId = `cus_${org.id}`
	const subscriptionId = `sub_${org.id}`
	state().subscriptions.set(subscriptionId, {
		id: subscriptionId,
		status: 'active',
		customerId,
		productId,
		priceId: 'price_1',
		quantity: 1,
		created: 1_700_000_000,
	})
	await db
		.update(Organization)
		.set({
			createdAt: new Date(Date.now() - 400 * DAY),
			stripeCustomerId: customerId,
			stripeSubscriptionId: subscriptionId,
			stripeProductId: productId,
			planName: productId === 'prod_plus' ? 'Plus' : 'Base',
			subscriptionStatus: 'active',
			planModules: JSON.stringify(
				productId === 'prod_plus'
					? PLUS.metadata.modules.split(',')
					: BASE.metadata.modules.split(','),
			),
		})
		.where(eq(Organization.id, org.id))
	return { org, customerId, subscriptionId }
}

async function switchOn(organizationId: string, module: string) {
	await db
		.insert(OrganizationModule)
		.values({ organizationId, module, enabled: true })
}

async function row(organizationId: string, module: string) {
	const [found] = await db
		.select()
		.from(OrganizationModule)
		.where(eq(OrganizationModule.organizationId, organizationId))
	return (
		(
			await db
				.select()
				.from(OrganizationModule)
				.where(eq(OrganizationModule.organizationId, organizationId))
		).find((r) => r.module === module) ?? found
	)
}

function webhook(customerId: string, subscriptionId: string) {
	return {
		id: subscriptionId,
		status: 'active',
		customer: customerId,
		items: [{ price: { id: 'price_1', product: 'x' } }],
	}
}

describe('plan changes and the read-only window (#127)', () => {
	beforeEach(() => {
		state().products = [PLUS, BASE]
		state().subscriptions.clear()
		state().updates.length = 0
		state().cancelled.length = 0
	})

	it('a downgrade starts a 30-day read-only window, keeps the data, and a replay changes nothing', async () => {
		const { org, customerId, subscriptionId } = await subscribedOrg('prod_plus')
		await switchOn(org.id, 'loyalty.enabled')
		expect(
			await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
		).toBe(true)

		state().subscriptions.get(subscriptionId)!.productId = 'prod_base'
		await handleSubscriptionChange(webhook(customerId, subscriptionId))

		const [updated] = await db
			.select({ planModules: Organization.planModules })
			.from(Organization)
			.where(eq(Organization.id, org.id))
		expect(JSON.parse(updated!.planModules!)).toEqual(['print_shop'])

		const started = await row(org.id, 'loyalty.enabled')
		expect(started?.enabled).toBe(true)
		const until = started!.readOnlyUntil!.getTime()
		expect(until - Date.now()).toBeGreaterThan(29.9 * DAY)
		expect(until - Date.now()).toBeLessThanOrEqual(30 * DAY)

		// Readable, but read only.
		expect(
			await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
		).toBe(true)
		expect((await getModuleResolution(org.id, 'loyalty')).state).toBe(
			'read_only',
		)

		// The same webhook again: same window, nothing else written.
		await handleSubscriptionChange(webhook(customerId, subscriptionId))
		expect(
			(await row(org.id, 'loyalty.enabled'))!.readOnlyUntil!.getTime(),
		).toBe(until)
		const events = await db
			.select()
			.from(OrganizationEvent)
			.where(eq(OrganizationEvent.organizationId, org.id))
		expect(
			events.filter(
				(e) => e.kind === 'module_changed' && e.payload.includes('read_only'),
			),
		).toHaveLength(1)
	})

	it('a module the new plan still includes keeps running', async () => {
		const { org, customerId, subscriptionId } = await subscribedOrg('prod_plus')
		await switchOn(org.id, 'print_shop.enabled')
		state().subscriptions.get(subscriptionId)!.productId = 'prod_base'
		await handleSubscriptionChange(webhook(customerId, subscriptionId))
		expect((await row(org.id, 'print_shop.enabled'))!.readOnlyUntil).toBeNull()
		expect((await getModuleResolution(org.id, 'print_shop')).state).toBe('on')
	})

	it('upgrading back clears the window', async () => {
		const { org, customerId, subscriptionId } = await subscribedOrg('prod_plus')
		await switchOn(org.id, 'loyalty.enabled')
		state().subscriptions.get(subscriptionId)!.productId = 'prod_base'
		await handleSubscriptionChange(webhook(customerId, subscriptionId))
		expect((await row(org.id, 'loyalty.enabled'))!.readOnlyUntil).not.toBeNull()
		state().subscriptions.get(subscriptionId)!.productId = 'prod_plus'
		await handleSubscriptionChange(webhook(customerId, subscriptionId))
		expect((await row(org.id, 'loyalty.enabled'))!.readOnlyUntil).toBeNull()
		expect((await getModuleResolution(org.id, 'loyalty')).state).toBe('on')
	})

	it('a plan that ends starts the window for every module', async () => {
		const { org, customerId, subscriptionId } = await subscribedOrg('prod_plus')
		await switchOn(org.id, 'loyalty.enabled')
		await switchOn(org.id, 'staffing.enabled')
		state().subscriptions.get(subscriptionId)!.status = 'canceled'
		await handleSubscriptionChange({
			...webhook(customerId, subscriptionId),
			status: 'canceled',
		})
		expect((await row(org.id, 'loyalty.enabled'))!.readOnlyUntil).not.toBeNull()
		expect(
			(await row(org.id, 'staffing.enabled'))!.readOnlyUntil,
		).not.toBeNull()
		expect((await getModuleResolution(org.id, 'staffing')).state).toBe(
			'read_only',
		)
	})
})

describe('the daily module job (#127)', () => {
	beforeEach(() => {
		state().products = [PLUS, BASE]
		state().subscriptions.clear()
	})

	it('switches a module off after its window, keeps the row, and a re-run changes nothing', async () => {
		const { org } = await subscribedOrg('prod_base')
		await db.insert(OrganizationModule).values({
			organizationId: org.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: new Date(Date.now() - 1000),
		})
		const first = await runModuleDowngrades({ products: [PLUS, BASE] })
		expect(first.switchedOff).toBeGreaterThanOrEqual(1)
		const after = await row(org.id, 'loyalty.enabled')
		expect(after).toMatchObject({ enabled: false, readOnlyUntil: null })
		expect(
			await getFeatureFlag('loyalty.enabled', { organizationId: org.id }),
		).not.toBe(true)
		const second = await runModuleDowngrades({ products: [PLUS, BASE] })
		expect(second.switchedOff).toBe(0)
		expect(await row(org.id, 'loyalty.enabled')).toMatchObject({
			enabled: false,
		})
	})

	it('leaves a module in its window alone', async () => {
		const { org } = await subscribedOrg('prod_base')
		const until = new Date(Date.now() + 5 * DAY)
		await db.insert(OrganizationModule).values({
			organizationId: org.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: until,
		})
		await runModuleDowngrades({ products: [PLUS, BASE] })
		expect(await row(org.id, 'loyalty.enabled')).toMatchObject({
			enabled: true,
		})
		expect(
			(await row(org.id, 'loyalty.enabled'))!.readOnlyUntil!.getTime(),
		).toBe(until.getTime())
	})

	it('starts a window for a module the plan does not include (a trial that ended)', async () => {
		const owner = await createTestUser()
		const org = await createTestOrganization(owner.id, 'admin')
		await db
			.update(Organization)
			.set({ createdAt: new Date(Date.now() - 30 * DAY) })
			.where(eq(Organization.id, org.id))
		await switchOn(org.id, 'staffing.enabled')
		const result = await runModuleDowngrades({ products: [PLUS, BASE] })
		expect(result.windowsStarted).toBeGreaterThanOrEqual(1)
		expect(
			(await row(org.id, 'staffing.enabled'))!.readOnlyUntil,
		).not.toBeNull()
		// A re-run keeps the same window.
		const until = (await row(
			org.id,
			'staffing.enabled',
		))!.readOnlyUntil!.getTime()
		await runModuleDowngrades({ products: [PLUS, BASE] })
		expect(
			(await row(org.id, 'staffing.enabled'))!.readOnlyUntil!.getTime(),
		).toBe(until)
	})

	it('never starts a window for an Admin override', async () => {
		const owner = await createTestUser()
		const org = await createTestOrganization(owner.id, 'admin')
		await db
			.update(Organization)
			.set({ createdAt: new Date(Date.now() - 30 * DAY) })
			.where(eq(Organization.id, org.id))
		await switchOn(org.id, 'staffing.enabled')
		const { ConfigFlag } = await import('@repo/database')
		await db.insert(ConfigFlag).values({
			key: 'staffing.enabled',
			value: true,
			level: 'organization',
			organizationId: org.id,
		})
		await runModuleDowngrades({ products: [PLUS, BASE] })
		expect((await row(org.id, 'staffing.enabled'))!.readOnlyUntil).toBeNull()
		expect(
			await getFeatureFlag('staffing.enabled', { organizationId: org.id }),
		).toBe(true)
	})

	it('fills the modules of a subscribed organization from the product metadata, starting no window', async () => {
		const { org } = await subscribedOrg('prod_plus')
		await db
			.update(Organization)
			.set({ planModules: null, planModulesSyncedAt: null })
			.where(eq(Organization.id, org.id))
		await switchOn(org.id, 'loyalty.enabled')
		const result = await runModuleDowngrades({ products: [PLUS, BASE] })
		expect(result.synced).toBeGreaterThanOrEqual(1)
		const [updated] = await db
			.select({ planModules: Organization.planModules })
			.from(Organization)
			.where(eq(Organization.id, org.id))
		expect(JSON.parse(updated!.planModules!)).toContain('loyalty')
		expect((await row(org.id, 'loyalty.enabled'))!.readOnlyUntil).toBeNull()
	})

	it('decides nothing about a subscribed organization when the provider is down', async () => {
		const { org } = await subscribedOrg('prod_plus')
		await db
			.update(Organization)
			.set({ planModules: null, planModulesSyncedAt: null })
			.where(eq(Organization.id, org.id))
		await switchOn(org.id, 'loyalty.enabled')
		await runModuleDowngrades({ products: null })
		expect((await row(org.id, 'loyalty.enabled'))!.readOnlyUntil).toBeNull()
		expect(await row(org.id, 'loyalty.enabled')).toMatchObject({
			enabled: true,
		})
	})

	it('reaches every organization when there are more rows than one page', async () => {
		const orgs: string[] = []
		for (let i = 0; i < 4; i++) {
			const owner = await createTestUser()
			const org = await createTestOrganization(owner.id, 'admin')
			await db
				.update(Organization)
				.set({ createdAt: new Date(Date.now() - 30 * DAY) })
				.where(eq(Organization.id, org.id))
			await switchOn(org.id, 'staffing.enabled')
			orgs.push(org.id)
		}
		await runModuleDowngrades({ products: [PLUS, BASE], pageSize: 1 })
		for (const id of orgs) {
			expect((await row(id, 'staffing.enabled'))!.readOnlyUntil).not.toBeNull()
		}
	})

	it('does not switch off a module that was switched back on after the job read it', async () => {
		const { org } = await subscribedOrg('prod_base')
		await db.insert(OrganizationModule).values({
			organizationId: org.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: new Date(Date.now() - DAY),
		})
		// The organization upgraded and switched it on again: no window any more.
		await db
			.update(OrganizationModule)
			.set({ readOnlyUntil: null })
			.where(eq(OrganizationModule.organizationId, org.id))
		const result = await runModuleDowngrades({ products: [PLUS, BASE] })
		expect(result.switchedOff).toBe(0)
		expect(await row(org.id, 'loyalty.enabled')).toMatchObject({
			enabled: true,
		})
	})

	it('does not switch off a module the plan includes again, even when the window already ended', async () => {
		// An upgrade writes planModules before it clears the window: the disable
		// must look at the plan in the same statement.
		const { org } = await subscribedOrg('prod_base')
		await db.insert(OrganizationModule).values({
			organizationId: org.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: new Date(Date.now() - DAY),
		})
		await db
			.update(Organization)
			.set({
				planModules: JSON.stringify(['print_shop', 'loyalty']),
				planModulesSyncedAt: new Date(),
			})
			.where(eq(Organization.id, org.id))
		const result = await runModuleDowngrades({
			products: [{ ...BASE, metadata: { modules: 'print_shop' } }],
		})
		expect(result.switchedOff).toBe(0)
		expect(await row(org.id, 'loyalty.enabled')).toMatchObject({
			enabled: true,
		})
	})

	it('does not finish a subscribed downgrade when the products could not be read', async () => {
		const { org } = await subscribedOrg('prod_base')
		await db.insert(OrganizationModule).values({
			organizationId: org.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: new Date(Date.now() - DAY),
		})
		const result = await runModuleDowngrades({ products: null })
		expect(result.switchedOff).toBe(0)
		expect(await row(org.id, 'loyalty.enabled')).toMatchObject({
			enabled: true,
		})
	})

	it('writes nothing for an organization a webhook moved to another product meanwhile', async () => {
		const { org } = await subscribedOrg('prod_plus')
		await switchOn(org.id, 'loyalty.enabled')
		const { recordOrganizationPlanModules } =
			await import('./plan-sync.server.ts')
		// The job read prod_plus, but the organization is on prod_base now.
		await db
			.update(Organization)
			.set({ stripeProductId: 'prod_base', planName: 'Base' })
			.where(eq(Organization.id, org.id))
		const changed = await recordOrganizationPlanModules({
			organizationId: org.id,
			modules: ['staffing', 'loyalty', 'print_shop'],
			expect: { stripeProductId: 'prod_plus' },
		})
		expect(changed).toBeNull()
		expect((await row(org.id, 'loyalty.enabled'))!.readOnlyUntil).toBeNull()
		const [updated] = await db
			.select({ planModules: Organization.planModules })
			.from(Organization)
			.where(eq(Organization.id, org.id))
		expect(JSON.parse(updated!.planModules!)).toEqual([
			'staffing',
			'loyalty',
			'print_shop',
		])
	})

	it('syncs an unknown cache only while it is still unknown', async () => {
		const { org } = await subscribedOrg('prod_plus')
		const { recordOrganizationPlanModules } =
			await import('./plan-sync.server.ts')
		const changed = await recordOrganizationPlanModules({
			organizationId: org.id,
			modules: ['print_shop'],
			expect: { onlyIfUnknown: true },
		})
		expect(changed).toBeNull()
	})

	it('reaches organizations behind the per-run cap on the next night', async () => {
		const ids: string[] = []
		for (let i = 0; i < 3; i++) {
			const { org } = await subscribedOrg('prod_plus')
			await db
				.update(Organization)
				.set({
					planModules: null,
					planModulesSyncedAt: new Date(Date.now() - (10 - i) * DAY),
				})
				.where(eq(Organization.id, org.id))
			ids.push(org.id)
		}
		// Oldest first: the one waiting longest is synced before newer ones.
		await runModuleDowngrades({ products: [PLUS, BASE], pageSize: 1 })
		for (const id of ids) {
			const [o] = await db
				.select({ planModules: Organization.planModules })
				.from(Organization)
				.where(eq(Organization.id, id))
			expect(o!.planModules).not.toBeNull()
		}
	})

	it('starts no window for a subscribed organization while the products are unreadable', async () => {
		const { org } = await subscribedOrg('prod_base')
		await switchOn(org.id, 'loyalty.enabled')
		await runModuleDowngrades({ products: null })
		expect((await row(org.id, 'loyalty.enabled'))!.readOnlyUntil).toBeNull()
	})

	it('finishes an ended trial even when skipped subscribed rows fill the pages', async () => {
		// More skipped rows than the old single read (ten pages of one row) held.
		for (let i = 0; i < 12; i++) {
			const { org } = await subscribedOrg('prod_base')
			await db.insert(OrganizationModule).values({
				organizationId: org.id,
				module: 'loyalty.enabled',
				enabled: true,
				readOnlyUntil: new Date(Date.now() - DAY),
			})
		}
		const owner = await createTestUser()
		const trial = await createTestOrganization(owner.id, 'admin')
		await db
			.update(Organization)
			.set({ createdAt: new Date(Date.now() - 400 * DAY) })
			.where(eq(Organization.id, trial.id))
		await db.insert(OrganizationModule).values({
			organizationId: trial.id,
			module: 'staffing.enabled',
			enabled: true,
			readOnlyUntil: new Date(Date.now() - DAY),
		})
		await runModuleDowngrades({ products: null, pageSize: 1 })
		expect(await row(trial.id, 'staffing.enabled')).toMatchObject({
			enabled: false,
		})
	})

	it('does not switch off a subscribed module its product, read in this run, includes', async () => {
		// The cache still excludes loyalty (the refresh has not reached this
		// organization), but Menuza added it to the product.
		const { org } = await subscribedOrg('prod_base')
		await db
			.update(Organization)
			.set({ planModulesSyncedAt: new Date() })
			.where(eq(Organization.id, org.id))
		await db.insert(OrganizationModule).values({
			organizationId: org.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: new Date(Date.now() - DAY),
		})
		const result = await runModuleDowngrades({
			products: [
				PLUS,
				{ ...BASE, metadata: { modules: 'print_shop,loyalty' } },
			],
		})
		expect(result.switchedOff).toBe(0)
		expect(await row(org.id, 'loyalty.enabled')).toMatchObject({
			enabled: true,
		})
	})

	it('initializes an unknown cache from the subscribed product id, not the plan name', async () => {
		const { syncPlanModulesIfUnknown } = await import('./org-plan.server.ts')
		const { org } = await subscribedOrg('prod_base')
		await db
			.update(Organization)
			.set({ planModules: null, planModulesSyncedAt: null })
			.where(eq(Organization.id, org.id))
		const facts = {
			id: org.id,
			planName: 'Base',
			planModules: null,
			stripeProductId: 'prod_base',
			stripeSubscriptionId: `sub_${org.id}`,
			subscriptionStatus: 'active',
		}
		// A catalog whose "Base" is another product leaves the cache unknown.
		await syncPlanModulesIfUnknown(facts, [
			{
				slug: 'base',
				name: 'Base',
				productId: 'prod_base_other',
				modules: ['staffing', 'loyalty', 'print_shop'],
			},
		])
		const [unknown] = await db
			.select({ planModules: Organization.planModules })
			.from(Organization)
			.where(eq(Organization.id, org.id))
		expect(unknown!.planModules).toBeNull()
		await syncPlanModulesIfUnknown(facts, [
			{
				slug: 'base',
				name: 'Base',
				productId: 'prod_base',
				modules: ['print_shop'],
			},
		])
		const [known] = await db
			.select({ planModules: Organization.planModules })
			.from(Organization)
			.where(eq(Organization.id, org.id))
		expect(JSON.parse(known!.planModules!)).toEqual(['print_shop'])
	})
})
