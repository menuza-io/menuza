import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __setMockLaunchStatus } from '#app/utils/env.server.ts'
import { resetPlanModuleCache } from '#app/utils/modules/plans.server.ts'
import type * as payments from '#app/utils/payments.server.ts'
import {
	createAuthenticatedRequest,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { loader } from './billing.tsx'

vi.mock('#app/utils/payments.server.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof payments>()
	return {
		...actual,
		getPlansAndPrices: vi.fn().mockResolvedValue({
			plans: {
				// Metadata is what decides: Plus adds Loyalty to Base.
				base: {
					id: 'prod_base',
					name: 'Base',
					metadata: { modules: 'print_shop' },
				},
				plus: {
					id: 'prod_plus',
					name: 'Plus',
					metadata: { modules: 'print_shop,loyalty' },
				},
			},
			prices: {
				base: {
					monthly: { id: 'price_base_m', unitAmount: 1000, currency: 'usd' },
					yearly: { id: 'price_base_y', unitAmount: 10000, currency: 'usd' },
				},
				plus: {
					monthly: { id: 'price_plus_m', unitAmount: 2000, currency: 'usd' },
					yearly: { id: 'price_plus_y', unitAmount: 20000, currency: 'usd' },
				},
			},
		}),
		getOrganizationInvoices: vi.fn().mockResolvedValue([]),
	}
})

async function load(path = '') {
	const { organization, cookie } = await setupTestOrgWithUser('admin')
	const url = `http://localhost:3001/${organization.slug}/settings/billing${path}`
	return (await loader({
		request: createAuthenticatedRequest(url, {}, cookie),
		params: { orgSlug: organization.slug },
		context: {},
	} as never)) as any
}

describe('billing page lists modules per plan (#127)', () => {
	beforeEach(() => {
		__setMockLaunchStatus('LAUNCHED')
		resetPlanModuleCache()
	})
	afterEach(() => __setMockLaunchStatus(null))

	it('plan cards and the comparison table come from the product metadata', async () => {
		const data = await load()
		expect(data.moduleBilling.planModules).toEqual({
			base: ['print_shop'],
			plus: ['loyalty', 'print_shop'],
		})
		const table = data.moduleBilling.comparison
		expect(table.plans.map((p: any) => p.slug)).toEqual(['base', 'plus'])
		expect(table.rows).toHaveLength(3)
		const staffing = table.rows.find((r: any) => r.key === 'staffing')
		expect(staffing.included).toEqual({ base: false, plus: false })
		const loyalty = table.rows.find((r: any) => r.key === 'loyalty')
		expect(loyalty.included).toEqual({ base: false, plus: true })
	})

	it('opens with the plan an Upgrade button chose selected', async () => {
		const data = await load('?plan=plus&module=loyalty')
		expect(data.moduleBilling.selectedPlan).toBe('plus')
		expect(data.moduleBilling.selectedModule).toBe('loyalty')
	})

	it('ignores a plan or module it does not know', async () => {
		const data = await load('?plan=enterprise&module=nonsense')
		expect(data.moduleBilling.selectedPlan).toBeNull()
		expect(data.moduleBilling.selectedModule).toBeNull()
	})
})
