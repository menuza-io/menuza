import { LOYALTY_FLAG_KEY } from '@repo/common/loyalty'
import { MODULES } from '@repo/common/modules'
import { PRINT_SHOP_FLAG_KEYS } from '@repo/common/print-shop'
import { ConfigFlag, db, eq } from '@repo/database'
import { STAFFING_FLAG_KEYS } from '@repo/staffing'
import { describe, expect, it } from 'vitest'
import { loyaltyEnabled } from '#app/utils/loyalty/access.server.ts'
import { getPrintShopFeatures } from '#app/utils/print/access.server.ts'
import { getStaffingFeatureState } from '#app/utils/staffing/access.server.ts'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'

/** The flag keys each module's own package exports (the keys its guard reads). */
const PACKAGE_KEYS = {
	staffing: STAFFING_FLAG_KEYS,
	loyalty: { enabled: LOYALTY_FLAG_KEY },
	print_shop: PRINT_SHOP_FLAG_KEYS,
} as const

/** Each module's guard reads its features through one of these. */
const FEATURE_STATE = {
	staffing: getStaffingFeatureState,
	loyalty: async (organizationId: string) => ({
		enabled: await loyaltyEnabled(organizationId),
	}),
	print_shop: getPrintShopFeatures,
} as const

describe('the module registry matches the keys the guards read (#127)', () => {
	for (const module of MODULES) {
		it(`${module.key}: master and sub-feature flag keys are the package's own`, () => {
			const keys = PACKAGE_KEYS[module.key] as Record<string, string>
			expect(module.masterFlag).toBe(keys.enabled)
			// Every boolean child flag of the package is a registered sub-feature
			// and nothing else is: a flag added to a package must be registered.
			const children = Object.entries(keys)
				.filter(([name]) => name !== 'enabled')
				.map(([, key]) => key)
				.sort()
			expect(module.subFeatures.map((s) => s.flag).sort()).toEqual(children)
		})

		it(`${module.key}: the guard's feature reader follows an override on the registry key`, async () => {
			const owner = await createTestUser()
			const org = await createTestOrganization(owner.id, 'admin')
			const read = FEATURE_STATE[module.key] as (
				organizationId: string,
			) => Promise<{ enabled: boolean }>
			expect((await read(org.id)).enabled).toBe(false)
			await db.insert(ConfigFlag).values({
				key: module.masterFlag,
				value: true,
				level: 'organization',
				organizationId: org.id,
			})
			expect((await read(org.id)).enabled).toBe(true)
			await db
				.update(ConfigFlag)
				.set({ value: false })
				.where(eq(ConfigFlag.key, module.masterFlag))
			expect((await read(org.id)).enabled).toBe(false)
		})
	}
})
