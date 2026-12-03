import { type ModuleKey } from '@repo/common/modules'
import { db, eq, Organization, OrganizationModule } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { requireDiscountsAccess } from '#app/utils/discounts/access.server.ts'
import { requireInventoryAccess } from '#app/utils/inventory/access.server.ts'
import { requireLoyaltyAccess } from '#app/utils/loyalty/access.server.ts'
import { requirePrintShopAccess } from '#app/utils/print/access.server.ts'
import { requireQrOrderingAccess } from '#app/utils/qr/access.server.ts'
import { requireReservationsAccess } from '#app/utils/reservations/access.server.ts'
import { requireStaffingAccess } from '#app/utils/staffing/access.server.ts'
import {
	createAuthenticatedRequest,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import {
	grantsForModuleState,
	MODULE_READ_ONLY_ERROR,
	requireModuleWritable,
} from './guard.server.ts'

const DAY = 86_400_000

/** An organization whose plan ended, with the module still readable. */
async function readOnlyOrg(master: string) {
	const { organization, cookie } = await setupTestOrgWithUser('admin')
	await db
		.update(Organization)
		.set({
			createdAt: new Date(Date.now() - 400 * DAY),
			planModules: JSON.stringify([]),
			subscriptionStatus: 'canceled',
			stripeSubscriptionId: 'sub_gone',
		})
		.where(eq(Organization.id, organization.id))
	await db.insert(OrganizationModule).values({
		organizationId: organization.id,
		module: master,
		enabled: true,
		readOnlyUntil: new Date(Date.now() + 10 * DAY),
	})
	return { organization, cookie }
}

async function thrown(run: () => Promise<unknown>): Promise<Response | null> {
	try {
		await run()
		return null
	} catch (error) {
		return error instanceof Response ? error : null
	}
}

async function readOnlyBody(response: Response | null) {
	if (!response || response.status !== 403) return null
	try {
		const body = (await response.clone().json()) as { error?: string }
		return body.error ?? null
	} catch {
		return null
	}
}

describe('read-only modules refuse actions (#127)', () => {
	const guards: Array<{
		module: ModuleKey
		master: string
		call: (request: Request, slug: string) => Promise<unknown>
	}> = [
		{
			module: 'reservations',
			master: 'reservations.enabled',
			call: (request, slug) => requireReservationsAccess(request, slug),
		},
		{
			module: 'loyalty',
			master: 'loyalty.enabled',
			call: (request, slug) => requireLoyaltyAccess(request, slug),
		},
		{
			module: 'discounts',
			master: 'discounts.enabled',
			call: (request, slug) =>
				requireDiscountsAccess(request, slug, { write: true }),
		},
		{
			module: 'inventory',
			master: 'inventory.enabled',
			call: (request, slug) => requireInventoryAccess(request, slug),
		},
		{
			module: 'qr_ordering',
			master: 'qr_ordering.enabled',
			call: (request, slug) =>
				requireQrOrderingAccess(request, slug, { write: true }),
		},
		{
			module: 'print_shop',
			master: 'print_shop.enabled',
			call: (request, slug) =>
				requirePrintShopAccess(request, slug, { write: true }),
		},
		{
			module: 'staffing',
			master: 'staffing.enabled',
			call: (request, slug) =>
				requireStaffingAccess(request, slug, {
					feature: 'enabled',
					anyOf: ['read:staff:any'] as never,
				}),
		},
	]

	for (const guard of guards) {
		it(`${guard.module}: an action answers 403 module_read_only, a loader still works`, async () => {
			const { organization, cookie } = await readOnlyOrg(guard.master)
			const url = `http://localhost:3001/${organization.slug}/x`

			const post = await thrown(() =>
				guard.call(
					createAuthenticatedRequest(url, { method: 'POST' }, cookie),
					organization.slug,
				),
			)
			expect(await readOnlyBody(post)).toBe(MODULE_READ_ONLY_ERROR)

			// A loader (GET) is never refused for being read only: the module is
			// readable, so whatever it answers is not the read-only 403.
			const get = await thrown(() =>
				guard.call(
					createAuthenticatedRequest(url, { method: 'GET' }, cookie),
					organization.slug,
				),
			)
			expect(await readOnlyBody(get)).toBeNull()
		})
	}

	it('a module that is simply on is writable', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		await db.insert(OrganizationModule).values({
			organizationId: organization.id,
			module: 'loyalty.enabled',
			enabled: true,
		})
		await expect(
			requireModuleWritable(
				new Request('http://localhost/x', { method: 'POST' }),
				organization.id,
				'loyalty',
			),
		).resolves.toBeUndefined()
	})

	it('credentials for a read-only module carry read grants only', async () => {
		const { organization } = await readOnlyOrg('loyalty.enabled')
		const grants = [
			'read:loyalty:any',
			'update:loyalty:any',
			'read:loyalty_redemption:any',
		] as const
		expect(
			await grantsForModuleState(organization.id, 'loyalty', grants),
		).toEqual(['read:loyalty:any', 'read:loyalty_redemption:any'])
		const { organization: other } = await setupTestOrgWithUser('admin')
		expect(await grantsForModuleState(other.id, 'loyalty', grants)).toEqual([
			...grants,
		])
	})
})
