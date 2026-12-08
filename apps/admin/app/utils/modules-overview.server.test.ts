import { randomUUID } from 'node:crypto'
import {
	ConfigFlag,
	db,
	eq,
	Organization,
	OrganizationModule,
} from '@repo/database'
import { afterEach, describe, expect, it } from 'vitest'
import { loadOrganizationModules } from './modules-overview.server.ts'

const orgIds: string[] = []
afterEach(async () => {
	for (const id of orgIds.splice(0)) {
		await db.delete(Organization).where(eq(Organization.id, id))
	}
})

async function makeOrg(values: Partial<typeof Organization.$inferInsert> = {}) {
	const id = randomUUID()
	const [org] = await db
		.insert(Organization)
		.values({
			id,
			name: `Org ${id.slice(0, 6)}`,
			slug: `org-${id.slice(0, 8)}`,
			createdAt: new Date(Date.now() - 400 * 86_400_000),
			...values,
		})
		.returning()
	orgIds.push(id)
	return org!
}

describe('Admin organization modules (#127)', () => {
	it('shows where each module comes from: Menuza, the plan, a window, or nowhere', async () => {
		const org = await makeOrg({
			planName: 'Plus',
			planModules: JSON.stringify(['reservations', 'discounts', 'qr_ordering']),
			subscriptionStatus: 'active',
			stripeSubscriptionId: 'sub_x',
		})
		await db.insert(ConfigFlag).values([
			{
				key: 'loyalty.enabled',
				value: true,
				level: 'organization',
				organizationId: org.id,
			},
			{
				key: 'discounts.enabled',
				value: false,
				level: 'organization',
				organizationId: org.id,
			},
			{
				key: 'reservations.voice',
				value: true,
				level: 'organization',
				organizationId: org.id,
			},
		])
		const until = new Date(Date.now() + 9 * 86_400_000)
		await db.insert(OrganizationModule).values([
			{ organizationId: org.id, module: 'reservations.enabled', enabled: true },
			{ organizationId: org.id, module: 'qr_ordering.enabled', enabled: true },
			{
				organizationId: org.id,
				module: 'staffing.enabled',
				enabled: true,
				readOnlyUntil: until,
			},
		])
		const view = await loadOrganizationModules(org.id)
		const by = Object.fromEntries(view.modules.map((m) => [m.key, m]))
		expect(by.loyalty).toMatchObject({ state: 'on', source: 'override_on' })
		// Admin override off wins over a plan that includes the module.
		expect(by.discounts).toMatchObject({ state: 'off', source: 'override_off' })
		expect(by.reservations).toMatchObject({ state: 'on', source: 'plan' })
		expect(by.reservations!.subFeaturesSetByMenuza).toEqual(['Phone bookings'])
		expect(by.qr_ordering).toMatchObject({ state: 'on', source: 'plan' })
		expect(by.staffing).toMatchObject({
			state: 'read_only',
			source: 'read_only',
			readOnlyUntil: until.toISOString(),
		})
		expect(by.inventory).toMatchObject({ state: 'off', source: 'not_in_plan' })
		expect(view.modules).toHaveLength(7)
	})

	it('says when the restaurant is on a trial', async () => {
		const org = await makeOrg({ createdAt: new Date() })
		expect((await loadOrganizationModules(org.id)).trialing).toBe(true)
	})
})
