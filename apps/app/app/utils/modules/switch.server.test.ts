import { auditService } from '@repo/audit'
import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	ConfigFlag,
	db,
	eq,
	Organization,
	OrganizationEvent,
	OrganizationModule,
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
import { setModuleEnabled } from './switch.server.ts'

const DAY = 86_400_000

async function org(planModules: string[] | null, ageDays = 400) {
	const owner = await createTestUser()
	const organization = await createTestOrganization(owner.id, 'admin')
	await db
		.update(Organization)
		.set({
			createdAt: new Date(Date.now() - ageDays * DAY),
			planName: planModules ? 'Plus' : null,
			planModules: planModules ? JSON.stringify(planModules) : null,
			subscriptionStatus: planModules ? 'active' : null,
			stripeSubscriptionId: planModules ? `sub_${organization.id}` : null,
		})
		.where(eq(Organization.id, organization.id))
	return { organization, actorId: owner.id }
}

async function rows(organizationId: string) {
	return db
		.select()
		.from(OrganizationModule)
		.where(eq(OrganizationModule.organizationId, organizationId))
}

describe('switching a module (#127)', () => {
	let log: MockInstance<typeof auditService.log>
	beforeEach(() => {
		log = vi.spyOn(auditService, 'log').mockResolvedValue(undefined)
	})
	afterEach(() => log.mockRestore())

	it('an admin turns on a module the plan includes, without support', async () => {
		const { organization, actorId } = await org(['staffing'])
		const result = await setModuleEnabled({
			organizationId: organization.id,
			flag: 'staffing.enabled',
			enabled: true,
			actorId,
		})
		expect(result).toEqual({
			ok: true,
			flag: 'staffing.enabled',
			enabled: true,
			changed: true,
		})
		expect(
			await getFeatureFlag('staffing.enabled', {
				organizationId: organization.id,
			}),
		).toBe(true)
		const [row] = await rows(organization.id)
		expect(row).toMatchObject({
			module: 'staffing.enabled',
			enabled: true,
			enabledBy: actorId,
		})
	})

	it('audits every change, with the module and the person, never more', async () => {
		const { organization, actorId } = await org(['loyalty'])
		await setModuleEnabled({
			organizationId: organization.id,
			flag: 'loyalty.enabled',
			enabled: true,
			actorId,
		})
		expect(log).toHaveBeenCalledTimes(1)
		expect(log.mock.calls[0]![0]).toMatchObject({
			userId: actorId,
			organizationId: organization.id,
			resourceType: 'organization_module',
			resourceId: 'loyalty.enabled',
			metadata: { module: 'loyalty', flag: 'loyalty.enabled', enabled: true },
		})
		// Switching to the state it is already in changes and audits nothing.
		await setModuleEnabled({
			organizationId: organization.id,
			flag: 'loyalty.enabled',
			enabled: true,
			actorId,
		})
		expect(log).toHaveBeenCalledTimes(1)
		await setModuleEnabled({
			organizationId: organization.id,
			flag: 'loyalty.enabled',
			enabled: false,
			actorId,
		})
		expect(log).toHaveBeenCalledTimes(2)
		const events = await db
			.select()
			.from(OrganizationEvent)
			.where(eq(OrganizationEvent.organizationId, organization.id))
		expect(events.filter((e) => e.kind === 'module_changed')).toHaveLength(2)
	})

	it('a module not in the plan cannot be switched on: the server refuses and writes nothing', async () => {
		const { organization, actorId } = await org(['print_shop'])
		const result = await setModuleEnabled({
			organizationId: organization.id,
			flag: 'staffing.enabled',
			enabled: true,
			actorId,
		})
		expect(result).toEqual({ ok: false, refusal: 'not_in_plan' })
		expect(await rows(organization.id)).toEqual([])
		expect(log).not.toHaveBeenCalled()
	})

	it('a restaurant with no plan and no trial cannot turn anything on', async () => {
		const { organization, actorId } = await org(null, 60)
		expect(
			await setModuleEnabled({
				organizationId: organization.id,
				flag: 'staffing.enabled',
				enabled: true,
				actorId,
			}),
		).toEqual({ ok: false, refusal: 'not_in_plan' })
	})

	it('during a trial every module of the trial plan can be turned on', async () => {
		const { organization, actorId } = await org(null, 2)
		const result = await setModuleEnabled({
			organizationId: organization.id,
			flag: 'print_shop.enabled',
			enabled: true,
			actorId,
		})
		expect(result.ok).toBe(true)
	})

	it('Admin override wins: the App cannot change a module Menuza set', async () => {
		const { organization, actorId } = await org(['loyalty'])
		await db.insert(ConfigFlag).values({
			key: 'loyalty.enabled',
			value: false,
			level: 'organization',
			organizationId: organization.id,
		})
		expect(
			await setModuleEnabled({
				organizationId: organization.id,
				flag: 'loyalty.enabled',
				enabled: true,
				actorId,
			}),
		).toEqual({ ok: false, refusal: 'set_by_menuza' })
		expect(
			await setModuleEnabled({
				organizationId: organization.id,
				flag: 'loyalty.enabled',
				enabled: false,
				actorId,
			}),
		).toEqual({ ok: false, refusal: 'set_by_menuza' })
	})

	it('a sub-feature needs its module on first', async () => {
		const { organization, actorId } = await org(['staffing'])
		expect(
			await setModuleEnabled({
				organizationId: organization.id,
				flag: 'staffing.timeclock',
				enabled: true,
				actorId,
			}),
		).toEqual({ ok: false, refusal: 'master_required' })
		await setModuleEnabled({
			organizationId: organization.id,
			flag: 'staffing.enabled',
			enabled: true,
			actorId,
		})
		const result = await setModuleEnabled({
			organizationId: organization.id,
			flag: 'staffing.timeclock',
			enabled: true,
			actorId,
		})
		expect(result.ok).toBe(true)
		expect(
			await getFeatureFlag('staffing.timeclock', {
				organizationId: organization.id,
			}),
		).toBe(true)
	})

	it('refuses a flag that is not a registered module flag', async () => {
		const { organization, actorId } = await org(['staffing'])
		for (const flag of [
			'ordering.upsell',
			'billing.annual_discount',
			'staffing.some_number',
			'account.test',
		]) {
			expect(
				await setModuleEnabled({
					organizationId: organization.id,
					flag,
					enabled: true,
					actorId,
				}),
			).toEqual({ ok: false, refusal: 'unknown_module' })
		}
		expect(await rows(organization.id)).toEqual([])
	})

	it('in the read-only window a module can only be turned off, and turning off keeps the data', async () => {
		const { organization, actorId } = await org([])
		await db.insert(OrganizationModule).values({
			organizationId: organization.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: new Date(Date.now() + 10 * DAY),
		})
		expect(
			await setModuleEnabled({
				organizationId: organization.id,
				flag: 'loyalty.enabled',
				enabled: true,
				actorId,
			}),
		).toEqual({ ok: false, refusal: 'module_read_only' })
		const off = await setModuleEnabled({
			organizationId: organization.id,
			flag: 'loyalty.enabled',
			enabled: false,
			actorId,
		})
		expect(off.ok).toBe(true)
		const [row] = await rows(organization.id)
		expect(row).toMatchObject({ enabled: false, readOnlyUntil: null })
	})
})
