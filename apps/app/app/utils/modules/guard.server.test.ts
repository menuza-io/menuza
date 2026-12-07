import { type ModuleKey } from '@repo/common/modules'
import { db, eq, Organization, OrganizationModule } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { requireDiscountsAccess } from '#app/utils/discounts/access.server.ts'
import { mintDiscountToken } from '#app/utils/discounts/token.server.ts'
import { requireInventoryAccess } from '#app/utils/inventory/access.server.ts'
import { mintInventoryToken } from '#app/utils/inventory/token.server.ts'
import { requireLoyaltyAccess } from '#app/utils/loyalty/access.server.ts'
import { mintLoyaltyToken } from '#app/utils/loyalty/token.server.ts'
import { requirePrintShopAccess } from '#app/utils/print/access.server.ts'
import { requireQrOrderingAccess } from '#app/utils/qr/access.server.ts'
import { requireReservationsAccess } from '#app/utils/reservations/access.server.ts'
import { mintReservationsToken } from '#app/utils/reservations/token.server.ts'
import { requireStaffingAccess } from '#app/utils/staffing/access.server.ts'
import { mintStaffingToken } from '#app/utils/staffing/token.server.ts'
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
				requireQrOrderingAccess(request, slug, {
					write: request.method !== 'GET',
				}),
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

describe('every token mint honours the read-only window (#127)', () => {
	const base = {
		userId: 'user_test',
		dataRegion: 'us',
		impersonated: false,
	}

	/** The grants a mint signed, or `refused` when it had nothing to sign. */
	async function signed(run: () => Promise<{ grants: readonly string[] }>) {
		try {
			return (await run()).grants
		} catch (error) {
			if (error instanceof Response && error.status === 403) return 'refused'
			throw error
		}
	}

	function cases(organizationId: string) {
		return [
			{
				name: 'discounts',
				mint: () =>
					mintDiscountToken({
						...base,
						organizationId,
						held: ['read:discount:any', 'update:discount:any'],
						locationIds: null,
					}),
			},
			{
				name: 'staffing',
				mint: () =>
					mintStaffingToken({
						...base,
						organizationId,
						scope: 'staff',
						grants: ['read:staff:any', 'update:staff:any'],
						scopeIds: null,
					}),
			},
			{
				name: 'inventory (web and mobile mint)',
				mint: () =>
					mintInventoryToken({
						...base,
						organizationId,
						scope: 'write',
						grants: ['read:inventory:any', 'update:inventory:any'],
						locationIds: null,
						features: {
							enabled: true,
							purchasing: true,
							recipes: true,
							prep: true,
							transfers: true,
						} as never,
					}),
			},
			{
				name: 'loyalty',
				mint: () =>
					mintLoyaltyToken({
						...base,
						organizationId,
						scope: 'setup',
						grants: ['read:loyalty:any', 'update:loyalty_program:any'],
						locationIds: null,
						features: {
							enabled: true,
							redemption: true,
							referrals: false,
						} as never,
					}),
			},
			{
				name: 'reservations',
				mint: () =>
					mintReservationsToken({
						...base,
						organizationId,
						scope: 'setup',
						grants: ['read:reservation:any', 'update:reservation:any'],
						locationIds: null,
						features: { enabled: true } as never,
					}),
			},
		]
	}

	const MODULE_OF: Record<string, [ModuleKey, string]> = {
		discounts: ['discounts', 'discounts.enabled'],
		staffing: ['staffing', 'staffing.enabled'],
		'inventory (web and mobile mint)': ['inventory', 'inventory.enabled'],
		loyalty: ['loyalty', 'loyalty.enabled'],
		reservations: ['reservations', 'reservations.enabled'],
	}

	for (const name of Object.keys(MODULE_OF)) {
		it(`${name}: no write grant is signed while the module is read only`, async () => {
			const [, master] = MODULE_OF[name]!
			const { organization } = await readOnlyOrg(master)
			const mint = cases(organization.id).find((c) => c.name === name)!.mint
			const result = await signed(mint)
			if (result !== 'refused') {
				expect(result.length).toBeGreaterThan(0)
				for (const grant of result) expect(grant.startsWith('read:')).toBe(true)
			}
		})
	}

	it('a module that is on still signs its write grants', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		const result = await signed(
			cases(organization.id).find((c) => c.name.startsWith('inventory'))!.mint,
		)
		expect(result).toContain('update:inventory:any')
	})

	it('qr ordering: a write credential is refused while read only, on a GET too', async () => {
		const { organization, cookie } = await readOnlyOrg('qr_ordering.enabled')
		const url = `http://localhost:3001/${organization.slug}/qr-token?write=1`
		const refused = await thrown(() =>
			requireQrOrderingAccess(
				createAuthenticatedRequest(url, { method: 'GET' }, cookie),
				organization.slug,
				{ write: true },
			),
		)
		expect(await readOnlyBody(refused)).toBe(MODULE_READ_ONLY_ERROR)
		const read = await thrown(() =>
			requireQrOrderingAccess(
				createAuthenticatedRequest(url, { method: 'GET' }, cookie),
				organization.slug,
			),
		)
		expect(await readOnlyBody(read)).toBeNull()
	})
})
