import { type PlanModuleSet } from '@repo/common/modules'
import {
	ConfigFlag,
	db,
	eq,
	FeatureDefinition,
	FeatureRequest,
	Organization,
} from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
	addOrganizationMember,
	createAuthenticatedRequest,
	createTestSession,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { action, loader } from './features.$featureKey.tsx'
import { loader as locksLoader } from './module-locks.ts'

const plans = vi.hoisted(() => ({ sets: null as PlanModuleSet[] | null }))
vi.mock('#app/utils/modules/plans.server.ts', () => ({
	loadPlanModuleSets: async () => plans.sets,
	resetPlanModuleCache: () => {},
}))

const KEY = 'ordering.catering_portal'
const BASE: PlanModuleSet = {
	slug: 'base',
	name: 'Base',
	modules: ['print_shop'],
}
const PLUS: PlanModuleSet = {
	slug: 'plus',
	name: 'Plus',
	modules: ['print_shop', 'loyalty'],
}

async function define(
	values: Partial<typeof FeatureDefinition.$inferInsert> = {},
) {
	await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, KEY))
	await db.insert(FeatureDefinition).values({
		key: KEY,
		title: 'Catering portal',
		description: 'Let guests plan a party order online.',
		announced: true,
		...values,
	})
}

function args(
	slug: string,
	cookie: string,
	key: string,
	init: RequestInit = {},
) {
	const url = new URL(`http://localhost:3001/${slug}/features/${key}`)
	return {
		request: createAuthenticatedRequest(url.toString(), init, cookie),
		params: { orgSlug: slug, featureKey: key },
		context: new RouterContextProvider(),
		url,
		pattern: '/:orgSlug/features/:featureKey',
	} as never
}

const form = (intent: string) => ({
	method: 'POST',
	body: new URLSearchParams({ intent }),
})

async function requests(organizationId: string) {
	return db
		.select()
		.from(FeatureRequest)
		.where(eq(FeatureRequest.organizationId, organizationId))
}

describe('feature request page (#323)', () => {
	beforeEach(async () => {
		plans.sets = [BASE, PLUS]
		await db.delete(ConfigFlag).where(eq(ConfigFlag.key, KEY))
	})

	it('an announced feature that is not open shows the page and records a request', async () => {
		await define()
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const page = (await loader(args(organization.slug, cookie, KEY))) as any
		expect(page.view).toMatchObject({
			key: KEY,
			title: 'Catering portal',
			reason: 'rollout',
			requested: false,
		})
		await action(args(organization.slug, cookie, KEY, form('request')))
		expect(await requests(organization.id)).toHaveLength(1)
		const after = (await loader(args(organization.slug, cookie, KEY))) as any
		expect(after.view.requested).toBe(true)
	})

	it('one request per organization per feature, and asking does not grant access', async () => {
		await define()
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await action(args(organization.slug, cookie, KEY, form('request')))
		await action(args(organization.slug, cookie, KEY, form('request')))
		expect(await requests(organization.id)).toHaveLength(1)
		const { getFeatureFlag } = await import('@repo/common/feature-flags')
		expect(
			await getFeatureFlag(KEY, { organizationId: organization.id }),
		).not.toBe(true)
	})

	it('a request can be withdrawn', async () => {
		await define()
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await action(args(organization.slug, cookie, KEY, form('request')))
		await action(args(organization.slug, cookie, KEY, form('withdraw')))
		expect(await requests(organization.id)).toHaveLength(0)
	})

	it('only the member who asked, or an admin, can withdraw a request', async () => {
		await define()
		const { organization, cookie: ownerCookie } =
			await setupTestOrgWithUser('admin')
		const asker = await createTestUser()
		const other = await createTestUser()
		await addOrganizationMember(asker.id, organization.id, 'org_role_member')
		await addOrganizationMember(other.id, organization.id, 'org_role_member')
		const askerCookie = (await createTestSession(asker.id)).cookie
		const otherCookie = (await createTestSession(other.id)).cookie
		await action(args(organization.slug, askerCookie, KEY, form('request')))
		const refused = (await action(
			args(organization.slug, otherCookie, KEY, form('withdraw')),
		)) as any
		// The page only offers Withdraw to the asker and to people who manage settings.
		const asView = async (cookie: string) =>
			((await loader(args(organization.slug, cookie, KEY))) as any).view
		expect((await asView(askerCookie)).canWithdraw).toBe(true)
		expect((await asView(otherCookie)).canWithdraw).toBe(false)
		expect((await asView(ownerCookie)).canWithdraw).toBe(true)
		expect(refused.init?.status).toBe(403)
		expect(await requests(organization.id)).toHaveLength(1)
		await action(args(organization.slug, ownerCookie, KEY, form('withdraw')))
		expect(await requests(organization.id)).toHaveLength(0)
	})

	it('an unannounced feature has no page and cannot be asked for', async () => {
		await define({ announced: false })
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await expect(
			loader(args(organization.slug, cookie, KEY)),
		).rejects.toMatchObject({
			status: 404,
		})
		await expect(
			action(args(organization.slug, cookie, KEY, form('request'))),
		).rejects.toMatchObject({ status: 404 })
		expect(await requests(organization.id)).toHaveLength(0)
	})

	it('a key with no definition at all is invisible too', async () => {
		await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, KEY))
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await expect(
			loader(args(organization.slug, cookie, KEY)),
		).rejects.toMatchObject({
			status: 404,
		})
	})

	it('has no page once the feature is open for the organization', async () => {
		await define()
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await db.insert(ConfigFlag).values({
			key: KEY,
			value: true,
			level: 'organization',
			organizationId: organization.id,
		})
		await expect(
			loader(args(organization.slug, cookie, KEY)),
		).rejects.toMatchObject({
			status: 404,
		})
	})

	it('a region page shows only to organizations in that region', async () => {
		await define({
			announcedReason: 'region',
			announcedRegions: JSON.stringify(['ksa']),
		})
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await expect(
			loader(args(organization.slug, cookie, KEY)),
		).rejects.toMatchObject({
			status: 404,
		})
		await db
			.update(Organization)
			.set({ dataRegion: 'ksa' })
			.where(eq(Organization.id, organization.id))
		const page = (await loader(args(organization.slug, cookie, KEY))) as any
		expect(page.view.reason).toBe('region')
	})

	it('when the plan is the reason it says Upgrade, naming the plan', async () => {
		await define({ announcedReason: 'plan', moduleKey: 'loyalty' })
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await db
			.update(Organization)
			.set({
				createdAt: new Date(Date.now() - 400 * 86_400_000),
				planName: 'Base',
				planModules: JSON.stringify(['print_shop']),
				subscriptionStatus: 'active',
				stripeSubscriptionId: 'sub_1',
			})
			.where(eq(Organization.id, organization.id))
		const page = (await loader(args(organization.slug, cookie, KEY))) as any
		expect(page.view.upgradePlan).toEqual({ slug: 'plus', name: 'Plus' })
		expect(page.view.previewKind).toBe('loyalty_wallet')
		expect(page.canManageBilling).toBe(true)
	})

	it('a member without billing rights is not offered the Upgrade button', async () => {
		await define({ announcedReason: 'plan', moduleKey: 'loyalty' })
		const { organization } = await setupTestOrgWithUser('admin')
		const member = await createTestUser()
		await addOrganizationMember(member.id, organization.id, 'org_role_member')
		const { cookie } = await createTestSession(member.id)
		const page = (await loader(args(organization.slug, cookie, KEY))) as any
		expect(page.canManageBilling).toBe(false)
	})

	it('the menu lists announced features that are not open, and nothing unannounced', async () => {
		await define()
		await db
			.delete(FeatureDefinition)
			.where(eq(FeatureDefinition.key, 'quiet.feature'))
		await db.insert(FeatureDefinition).values({
			key: 'quiet.feature',
			title: 'Secret work',
			announced: false,
		})
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const response = (await locksLoader(
			args(organization.slug, cookie, KEY),
		)) as Response
		const body = (await response.json()) as any
		expect(body.announced).toEqual([{ key: KEY, title: 'Catering portal' }])
	})
})
