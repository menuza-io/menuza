import { type PlanModuleSet } from '@repo/common/modules'
import { db, eq, Organization, OrganizationMenuItem } from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import {
	createAuthenticatedRequest,
	createTestSession,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { loader as locksLoader } from './module-locks.ts'
import { loader } from './module-preview.$kind.ts'

const plans = vi.hoisted(() => ({ sets: null as PlanModuleSet[] | null }))
vi.mock('#app/utils/modules/plans.server.ts', () => ({
	loadPlanModuleSets: async () => plans.sets,
	resetPlanModuleCache: () => {},
}))

function args(
	slug: string,
	cookie: string,
	path: string,
	params: Record<string, string>,
) {
	const url = new URL(`http://localhost:3001/${slug}/${path}`)
	return {
		request: createAuthenticatedRequest(url.toString(), {}, cookie),
		params: { orgSlug: slug, ...params },
		context: new RouterContextProvider(),
		url,
		pattern: '/:orgSlug/module-preview/:kind',
	} as never
}

describe('module preview route (#326)', () => {
	it('redirects to the current version, then serves a cached SVG of the restaurant’s own brand', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await db
			.update(Organization)
			.set({ name: 'Casa Bella' })
			.where(eq(Organization.id, organization.id))
		await db.insert(OrganizationMenuItem).values({
			organizationId: organization.id,
			displayName: 'Margherita',
		})
		const redirect = (await loader(
			args(organization.slug, cookie, 'module-preview/loyalty?lng=en', {
				kind: 'loyalty',
			}),
		)) as Response
		expect(redirect.status).toBe(302)
		const location = redirect.headers.get('Location')!
		expect(location).toMatch(/[?&]v=[0-9a-f]{16}/)
		expect(redirect.headers.get('Cache-Control')).toContain('no-store')

		const response = (await loader(
			args(
				organization.slug,
				cookie,
				location.slice(1 + organization.slug.length + 1),
				{
					kind: 'loyalty',
				},
			),
		)) as Response
		expect(response.status).toBe(200)
		expect(response.headers.get('Content-Type')).toContain('image/svg+xml')
		expect(response.headers.get('Cache-Control')).toContain('immutable')
		expect(response.headers.get('Content-Security-Policy')).toContain(
			"default-src 'none'",
		)
		const svg = await response.text()
		expect(svg).toContain('Casa Bella')
		expect(svg).toContain('data-kind="loyalty_wallet"')
	})

	it('answers 404 for a kind that is not a module or a preview', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await expect(
			loader(
				args(organization.slug, cookie, 'module-preview/nonsense', {
					kind: 'nonsense',
				}),
			),
		).rejects.toMatchObject({ status: 404 })
	})

	it('never shows one restaurant’s brand to another’s members', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		const stranger = await createTestUser()
		const { cookie } = await createTestSession(stranger.id)
		await expect(
			loader(
				args(organization.slug, cookie, 'module-preview/loyalty', {
					kind: 'loyalty',
				}),
			),
		).rejects.toBeInstanceOf(Response)
	})
})

describe('module locks route (#127)', () => {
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

	async function lockFor(
		plan: PlanModuleSet | null,
		sets: PlanModuleSet[] | null,
	) {
		plans.sets = sets
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await db
			.update(Organization)
			.set({
				createdAt: new Date(Date.now() - 400 * 86_400_000),
				planName: plan?.name ?? null,
				planModules: plan ? JSON.stringify(plan.modules) : null,
				subscriptionStatus: plan ? 'active' : null,
				stripeSubscriptionId: plan ? `sub_${organization.id}` : null,
			})
			.where(eq(Organization.id, organization.id))
		const response = (await locksLoader(
			args(organization.slug, cookie, 'module-locks', {}),
		)) as Response
		return response.json() as Promise<any>
	}

	it('locks the modules on the next plan up and names that plan', async () => {
		const body = await lockFor(BASE, [BASE, PLUS])
		expect(body.locks.map((l: any) => l.key)).toEqual([
			'reservations',
			'staffing',
			'inventory',
			'loyalty',
			'print_shop',
		])
		expect(body.locks[0]).toMatchObject({ planSlug: 'plus', planName: 'Plus' })
		expect(body.canManageBilling).toBe(true)
		expect(body.comparison.rows).toHaveLength(7)
	})

	it('shows no lock on the top plan or before the plans have loaded', async () => {
		expect((await lockFor(PLUS, [BASE, PLUS])).locks).toEqual([])
		expect((await lockFor(BASE, null)).locks).toEqual([])
	})
})
