import { type PlanModuleSet } from '@repo/common/modules'
import { db, eq, Organization, OrganizationModule } from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
	addOrganizationMember,
	createAuthenticatedRequest,
	createTestSession,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { action, loader } from './apps.tsx'

const plans = vi.hoisted(() => ({ sets: null as PlanModuleSet[] | null }))
vi.mock('#app/utils/modules/plans.server.ts', () => ({
	loadPlanModuleSets: async () => plans.sets,
	resetPlanModuleCache: () => {},
}))

const BASE: PlanModuleSet = {
	slug: 'base',
	name: 'Base',
	modules: ['discounts', 'qr_ordering'],
}
const PLUS: PlanModuleSet = {
	slug: 'plus',
	name: 'Plus',
	modules: [
		'reservations',
		'staffing',
		'inventory',
		'loyalty',
		'discounts',
		'qr_ordering',
		'print_shop',
	],
}

async function subscribe(organizationId: string, plan: PlanModuleSet) {
	await db
		.update(Organization)
		.set({
			createdAt: new Date(Date.now() - 400 * 86_400_000),
			planName: plan.name,
			planModules: JSON.stringify(plan.modules),
			subscriptionStatus: 'active',
			stripeSubscriptionId: `sub_${organizationId}`,
		})
		.where(eq(Organization.id, organizationId))
}

function args(
	organization: { slug: string },
	cookie: string,
	init: RequestInit = {},
) {
	const url = new URL(
		`http://localhost:3001/${organization.slug}/settings/apps`,
	)
	return {
		request: createAuthenticatedRequest(url.toString(), init, cookie),
		params: { orgSlug: organization.slug },
		context: new RouterContextProvider(),
		url,
		pattern: '/:orgSlug/settings/apps',
	} as never
}

function switchForm(flag: string, enabled: boolean) {
	return {
		method: 'POST',
		body: new URLSearchParams({
			intent: 'switch',
			flag,
			enabled: String(enabled),
		}),
	}
}

async function plain<T>(promise: Promise<T>) {
	const result = (await promise) as any
	// `data()` results carry the body under `data` and the status under `init`.
	return result && typeof result === 'object' && 'data' in result
		? { body: result.data, status: result.init?.status ?? 200 }
		: { body: result, status: 200 }
}

describe('Settings, Apps (#127)', () => {
	beforeEach(() => {
		plans.sets = [BASE, PLUS]
	})

	it('an admin turns on a module their plan includes, without Menuza support', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await subscribe(organization.id, PLUS)
		const before = (await loader(args(organization, cookie))) as any
		expect(before.canManage).toBe(true)
		expect(
			before.view.modules.find((m: any) => m.key === 'reservations'),
		).toMatchObject({ state: 'off', included: true, source: 'switched_off' })

		const result = await plain(
			action(
				args(organization, cookie, switchForm('reservations.enabled', true)),
			),
		)
		expect(result.status).toBe(200)
		expect(result.body).toMatchObject({ ok: true, enabled: true })

		const after = (await loader(args(organization, cookie))) as any
		expect(
			after.view.modules.find((m: any) => m.key === 'reservations'),
		).toMatchObject({ state: 'on', source: 'plan' })
	})

	it('a module not in the plan shows Upgrade naming the plan, and the server refuses the switch', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await subscribe(organization.id, BASE)
		const view = ((await loader(args(organization, cookie))) as any).view
		expect(view.modules.find((m: any) => m.key === 'loyalty')).toMatchObject({
			state: 'off',
			source: 'not_in_plan',
			upgradePlan: { slug: 'plus', name: 'Plus' },
		})
		const result = await plain(
			action(args(organization, cookie, switchForm('loyalty.enabled', true))),
		)
		expect(result.status).toBe(403)
		expect(result.body).toMatchObject({ error: 'not_in_plan' })
		const rows = await db
			.select()
			.from(OrganizationModule)
			.where(eq(OrganizationModule.organizationId, organization.id))
		expect(rows).toEqual([])
	})

	it('shows the date a module stops being readable after a downgrade', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await subscribe(organization.id, BASE)
		const until = new Date(Date.now() + 12 * 86_400_000)
		await db.insert(OrganizationModule).values({
			organizationId: organization.id,
			module: 'loyalty.enabled',
			enabled: true,
			readOnlyUntil: until,
		})
		const view = ((await loader(args(organization, cookie))) as any).view
		expect(view.modules.find((m: any) => m.key === 'loyalty')).toMatchObject({
			state: 'read_only',
			readOnlyUntil: until.toISOString(),
		})
	})

	it('a member without billing rights cannot switch a module or manage billing', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		await subscribe(organization.id, PLUS)
		const member = await createTestUser()
		await addOrganizationMember(member.id, organization.id, 'org_role_member')
		const { cookie } = await createTestSession(member.id)
		const data = (await loader(args(organization, cookie))) as any
		expect(data.canManage).toBe(false)
		expect(data.canManageBilling).toBe(false)
		await expect(
			action(
				args(organization, cookie, switchForm('reservations.enabled', true)),
			),
		).rejects.toMatchObject({ status: 403 })
		const rows = await db
			.select()
			.from(OrganizationModule)
			.where(eq(OrganizationModule.organizationId, organization.id))
		expect(rows).toEqual([])
	})

	it('lists every module and builds the comparison table from the plans', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await subscribe(organization.id, BASE)
		const data = (await loader(args(organization, cookie))) as any
		expect(data.view.modules.map((m: any) => m.key)).toHaveLength(7)
		expect(data.view.comparison.plans.map((p: any) => p.slug)).toEqual([
			'base',
			'plus',
		])
		expect(data.view.comparison.rows).toHaveLength(7)
	})

	it('shows no upgrade target and no table while the plans could not be read', async () => {
		plans.sets = null
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await subscribe(organization.id, BASE)
		const view = ((await loader(args(organization, cookie))) as any).view
		expect(view.planLoaded).toBe(false)
		expect(view.comparison).toBeNull()
		expect(view.locks).toEqual([])
		expect(view.modules.every((m: any) => m.upgradePlan === null)).toBe(true)
	})
})
