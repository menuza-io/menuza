import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	and,
	ConfigFlag,
	db,
	eq,
	ne,
	Notification,
	Organization,
	OrganizationEvent,
	OrganizationLocation,
} from '@repo/database'
import type * as paymentsModule from '@repo/payments'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type FakeStripeState } from '#tests/fake-stripe-provider.ts'
import {
	createAuthenticatedRequest,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'

const stripe = vi.hoisted(() => ({
	state: null as null | FakeStripeState,
}))
const mail = vi.hoisted(() => ({
	sent: [] as Array<{ to: string; subject: string }>,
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
vi.mock('@repo/email', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>()
	return {
		...actual,
		sendEmail: vi.fn(async (input: { to: string; subject: string }) => {
			mail.sent.push({ to: input.to, subject: input.subject })
			return { status: 'sent' }
		}),
	}
})

const payments = await import('./payments.server.ts')
const billing = await import('./billing/location-billing.server.ts')

const state = () => stripe.state!
const DAY = 86_400_000

async function perLocationOrg(options: { liveLocations: number }) {
	const { organization, user, cookie } = await setupTestOrgWithUser('admin')
	const subscriptionId = `sub_${organization.id}`
	state().subscriptions.set(subscriptionId, {
		id: subscriptionId,
		status: 'active',
		customerId: `cus_${organization.id}`,
		productId: 'prod_plus',
		priceId: 'price_plus_month',
		quantity: Math.max(1, options.liveLocations),
		created: 1_700_000_000,
	})
	await db
		.update(Organization)
		.set({
			stripeCustomerId: `cus_${organization.id}`,
			stripeSubscriptionId: subscriptionId,
			subscriptionStatus: 'active',
			billingModel: 'location',
		})
		.where(eq(Organization.id, organization.id))
	const ids: string[] = []
	for (let i = 0; i < options.liveLocations; i++) {
		ids.push(
			await addLocation(organization.id, { live: true, name: `Live ${i}` }),
		)
	}
	return { organization, user, cookie, subscriptionId, ids }
}

async function addLocation(
	organizationId: string,
	options: { live: boolean; name?: string },
) {
	const [location] = await db
		.insert(OrganizationLocation)
		.values({
			organizationId,
			name: options.name ?? 'Place',
			slug: `loc-${Math.random().toString(36).slice(2, 8)}`,
			liveAt: options.live ? new Date(Date.now() - 10 * DAY) : null,
		})
		.returning({ id: OrganizationLocation.id })
	return location!.id
}

const qty = (subscriptionId: string) =>
	state().subscriptions.get(subscriptionId)!.quantity

describe('billing per live location (#128)', () => {
	beforeEach(() => {
		state().subscriptions.clear()
		state().updates.length = 0
		state().checkouts.length = 0
		mail.sent.length = 0
	})

	it('counts only active, launched, not paused locations, and never fewer than one', async () => {
		const org = await perLocationOrg({ liveLocations: 2 })
		await addLocation(org.organization.id, { live: false, name: 'Not yet' })
		const [off] = org.ids
		await db
			.update(OrganizationLocation)
			.set({ isActive: false })
			.where(eq(OrganizationLocation.id, off!))
		expect(
			await billing.getOrganizationBillableLocationCount(org.organization.id),
		).toBe(1)
		const none = await perLocationOrg({ liveLocations: 0 })
		expect(
			await billing.getOrganizationBillableLocationCount(none.organization.id),
		).toBe(0)
		expect(
			(await payments.getOrganizationBillableQuantity(none.organization.id))
				.quantity,
		).toBe(1)
	})

	it('launching a second location changes the quantity to 2, prorated', async () => {
		const org = await perLocationOrg({ liveLocations: 1 })
		expect(qty(org.subscriptionId)).toBe(1)
		await addLocation(org.organization.id, { live: true, name: 'Second' })
		await billing.syncLocationBilling(org.organization.id)
		expect(qty(org.subscriptionId)).toBe(2)
		expect(state().updates).toEqual([
			{
				subscriptionId: org.subscriptionId,
				quantity: 2,
				prorationBehavior: 'create_prorations',
			},
		])
	})

	it('several launches found together are one change', async () => {
		const org = await perLocationOrg({ liveLocations: 1 })
		await addLocation(org.organization.id, { live: true, name: 'B' })
		await addLocation(org.organization.id, { live: true, name: 'C' })
		await billing.syncLocationBilling(org.organization.id)
		expect(qty(org.subscriptionId)).toBe(3)
		expect(state().updates).toHaveLength(1)
	})

	it('a retried webhook or job run never changes the quantity twice', async () => {
		const org = await perLocationOrg({ liveLocations: 1 })
		await addLocation(org.organization.id, { live: true, name: 'Second' })
		await billing.syncLocationBilling(org.organization.id)
		expect(state().updates).toHaveLength(1)
		// The daily run visits every subscribed organization: leave only this one
		// (the others in this file belong to earlier tests).
		await db
			.update(Organization)
			.set({ stripeSubscriptionId: null })
			.where(ne(Organization.id, org.organization.id))
		// The same event replayed, a second sync, two daily runs.
		await billing.syncLocationBilling(org.organization.id)
		await payments.updateSeatQuantity(org.organization.id)
		const first = await payments.reconcileBillableQuantity()
		const second = await payments.reconcileBillableQuantity()
		expect(first.updated).toBe(0)
		expect(second.updated).toBe(0)
		expect(state().updates).toHaveLength(1)
		expect(qty(org.subscriptionId)).toBe(2)
	})

	it('concurrent changes settle on the real count each time, with one write', async () => {
		const org = await perLocationOrg({ liveLocations: 1 })
		await addLocation(org.organization.id, { live: true, name: 'B' })
		await Promise.all([
			billing.syncLocationBilling(org.organization.id),
			billing.syncLocationBilling(org.organization.id),
			payments.updateSeatQuantity(org.organization.id),
		])
		expect(qty(org.subscriptionId)).toBe(2)
		expect(state().updates).toHaveLength(1)
		// Another location pauses while a launch lands: the real count wins.
		await addLocation(org.organization.id, { live: true, name: 'C' })
		await db
			.update(OrganizationLocation)
			.set({
				seasonPausedAt: new Date(Date.now() - DAY),
				seasonResumesAt: null,
			})
			.where(eq(OrganizationLocation.id, org.ids[0]!))
		await Promise.all([
			billing.syncLocationBilling(org.organization.id),
			billing.syncLocationBilling(org.organization.id),
		])
		expect(qty(org.subscriptionId)).toBe(2)
	})

	it('a season-paused location is not billed, and is again from the resume date', async () => {
		const org = await perLocationOrg({ liveLocations: 2 })
		await db
			.update(OrganizationLocation)
			.set({
				seasonPausedAt: new Date(Date.now() - DAY),
				seasonResumesAt: new Date(Date.now() + 40 * DAY),
			})
			.where(eq(OrganizationLocation.id, org.ids[0]!))
		await billing.syncLocationBilling(org.organization.id)
		expect(qty(org.subscriptionId)).toBe(1)
		// The date comes: billed again without anyone doing anything.
		await db
			.update(OrganizationLocation)
			.set({ seasonResumesAt: new Date(Date.now() - 1000) })
			.where(eq(OrganizationLocation.id, org.ids[0]!))
		await billing.syncLocationBilling(org.organization.id)
		expect(qty(org.subscriptionId)).toBe(2)
	})

	it('tells the owners once when billing changes, with counts and no amount', async () => {
		const org = await perLocationOrg({ liveLocations: 1 })
		await addLocation(org.organization.id, { live: true, name: 'Second' })
		await billing.syncLocationBilling(org.organization.id)
		await billing.syncLocationBilling(org.organization.id)
		const events = await db
			.select()
			.from(OrganizationEvent)
			.where(
				and(
					eq(OrganizationEvent.organizationId, org.organization.id),
					eq(OrganizationEvent.kind, 'billing_quantity_changed'),
				),
			)
		expect(events).toHaveLength(1)
		expect(JSON.parse(events[0]!.payload)).toEqual({
			model: 'location',
			previousQuantity: 1,
			quantity: 2,
		})
		const notices = await db
			.select()
			.from(Notification)
			.where(eq(Notification.organizationId, org.organization.id))
		expect(
			notices.filter((n) => n.type === 'plan-billing-changed'),
		).toHaveLength(1)
		expect(mail.sent).toHaveLength(1)
		expect(mail.sent[0]!.subject).toBe('Your billed locations changed')
		expect(JSON.stringify(mail.sent)).not.toMatch(/\$|card|amount/i)
	})

	it('leaves a seat subscription alone: location changes never touch it', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		const subscriptionId = `sub_${organization.id}`
		state().subscriptions.set(subscriptionId, {
			id: subscriptionId,
			status: 'active',
			customerId: 'cus_seat',
			productId: 'prod_plus',
			priceId: 'price_plus_month',
			quantity: 1,
			created: 1,
		})
		await db
			.update(Organization)
			.set({
				stripeSubscriptionId: subscriptionId,
				subscriptionStatus: 'active',
			})
			.where(eq(Organization.id, organization.id))
		await addLocation(organization.id, { live: true })
		await addLocation(organization.id, { live: true })
		await billing.syncLocationBilling(organization.id)
		expect(state().updates).toEqual([])
		expect(qty(subscriptionId)).toBe(1)
		expect(
			(await payments.getOrganizationBillableQuantity(organization.id)).model,
		).toBe('seat')
	})
})

describe('the pricing model of a new subscription (#128)', () => {
	beforeEach(async () => {
		state().subscriptions.clear()
		state().checkouts.length = 0
		await db
			.delete(ConfigFlag)
			.where(
				and(
					eq(ConfigFlag.key, 'billing.per_location'),
					eq(ConfigFlag.level, 'system'),
				),
			)
	})

	async function checkout(organizationId: string, cookie: string) {
		const [organization] = await db
			.select()
			.from(Organization)
			.where(eq(Organization.id, organizationId))
		const request = createAuthenticatedRequest(
			`http://localhost:3001/${organization!.slug}/settings/billing`,
			{ method: 'POST' },
			cookie,
		)
		try {
			await payments.createCheckoutSession(request, {
				organization: organization!,
				priceId: 'price_plus_month',
				from: 'checkout',
			})
		} catch (error) {
			if (!(error instanceof Response)) throw error
		}
		const [after] = await db
			.select({ billingModel: Organization.billingModel })
			.from(Organization)
			.where(eq(Organization.id, organizationId))
		return after!.billingModel
	}

	it('is off by default: a new subscription is priced by members, as it always was', async () => {
		expect(await getFeatureFlag('billing.per_location', {})).toBeNull()
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await addLocation(organization.id, { live: true })
		expect(await checkout(organization.id, cookie)).toBe('seat')
		expect(state().checkouts.at(-1)?.quantity).toBe(1)
	})

	it('with the flag on, a new subscription is priced per live location', async () => {
		await db.insert(ConfigFlag).values({
			key: 'billing.per_location',
			value: true,
			level: 'system',
		})
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await addLocation(organization.id, { live: true })
		await addLocation(organization.id, { live: true })
		await addLocation(organization.id, { live: false })
		expect(await checkout(organization.id, cookie)).toBe('location')
		expect(state().checkouts.at(-1)?.quantity).toBe(2)
	})

	it('a flag set to anything but true does not switch the model', async () => {
		await db.insert(ConfigFlag).values({
			key: 'billing.per_location',
			value: 'true',
			level: 'system',
		})
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		expect(await checkout(organization.id, cookie)).toBe('seat')
	})

	it('an existing seat subscription is never moved when the flag is turned on', async () => {
		await db.insert(ConfigFlag).values({
			key: 'billing.per_location',
			value: true,
			level: 'system',
		})
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const subscriptionId = `sub_${organization.id}`
		state().subscriptions.set(subscriptionId, {
			id: subscriptionId,
			status: 'active',
			customerId: 'cus_old',
			productId: 'prod_base',
			priceId: 'price_base_month',
			quantity: 1,
			created: 1,
		})
		state().products = [
			{ id: 'prod_base', name: 'Base', description: null },
			{ id: 'prod_plus', name: 'Plus', description: null },
		]
		await db
			.update(Organization)
			.set({
				stripeCustomerId: 'cus_old',
				stripeSubscriptionId: subscriptionId,
				subscriptionStatus: 'active',
			})
			.where(eq(Organization.id, organization.id))
		// A plan switch goes through the upgrade path and keeps its model.
		expect(await checkout(organization.id, cookie)).toBe('seat')
		expect(state().checkouts).toEqual([])
	})
})
