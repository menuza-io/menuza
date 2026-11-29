import { db, OrganizationLocation } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { setMemberLocationScope } from '#app/utils/staffing/restaurant/location-scope.server.ts'
import {
	addOrganizationMember,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import {
	loadActiveLocation,
	rememberedLocationKey,
	resolveActiveLocationState,
} from './active-location.server.ts'
import { setSelectedLocation } from './location-cookie.server.ts'

async function createLocation(organizationId: string) {
	const slug = `loc-${crypto.randomUUID().slice(0, 8)}`
	const [row] = await db
		.insert(OrganizationLocation)
		.values({ organizationId, name: slug, slug })
		.returning({ id: OrganizationLocation.id })
	return row!.id
}

function req(search = '', cookie?: string) {
	return new Request(`https://app.test/acme/orders${search}`, {
		headers: cookie ? { Cookie: cookie } : {},
	})
}

async function setup() {
	const { organization, user } = await setupTestOrgWithUser('admin')
	const [a, b, c] = [
		await createLocation(organization.id),
		await createLocation(organization.id),
		await createLocation(organization.id),
	]
	return { organization, owner: user, a, b, c }
}

describe('active location (#226)', () => {
	it('adopts a link location for a member who may see it and asks to remember it', async () => {
		const { organization, owner, b } = await setup()
		const state = await loadActiveLocation({
			request: req(`?location=${b}`),
			userId: owner.id,
			organizationId: organization.id,
			orgSlug: organization.slug,
		})
		expect(state.activeLocationId).toBe(b)
		expect(state.activeLocationIds).toEqual([b])
		expect(state.rememberCookie).toContain('selected-location')
	})

	it('a copied link opens on the same location for another member who may see it', async () => {
		const { organization, b } = await setup()
		const other = await createTestUser()
		await addOrganizationMember(other.id, organization.id)
		const state = await loadActiveLocation({
			request: req(`?location=${b}`),
			userId: other.id,
			organizationId: organization.id,
			orgSlug: organization.slug,
		})
		expect(state.activeLocationId).toBe(b)
	})

	it('a location-scoped member cannot select a location outside their scope by editing the URL', async () => {
		const { organization, a, b, c } = await setup()
		const scoped = await createTestUser()
		await addOrganizationMember(scoped.id, organization.id)
		const saved = await setMemberLocationScope({
			organizationId: organization.id,
			userId: scoped.id,
			value: { scope: 'selected', locationIds: [a, b], tagIds: [] },
		})
		expect(saved.ok).toBe(true)
		const state = await loadActiveLocation({
			request: req(`?location=${c}`),
			userId: scoped.id,
			organizationId: organization.id,
			orgSlug: organization.slug,
		})
		// Dropped silently: back to "All", which is only their own set.
		expect(state.activeLocationId).toBe('all')
		expect(state.activeLocationIds.sort()).toEqual([a, b].sort())
		expect(state.visibleLocations.map((l) => l.id).sort()).toEqual(
			[a, b].sort(),
		)
		expect(state.rememberCookie).toBeNull()
	})

	it('a member limited to one location always has that location active, with no choice to make', async () => {
		const { organization, a, c } = await setup()
		const scoped = await createTestUser()
		await addOrganizationMember(scoped.id, organization.id)
		await setMemberLocationScope({
			organizationId: organization.id,
			userId: scoped.id,
			value: { scope: 'selected', locationIds: [a], tagIds: [] },
		})
		const state = await loadActiveLocation({
			request: req(`?location=${c}`),
			userId: scoped.id,
			organizationId: organization.id,
			orgSlug: organization.slug,
		})
		expect(state.visibleLocations).toHaveLength(1)
		expect(state.activeLocationId).toBe(a)
		expect(state.rememberCookie).toBeNull()
	})

	it('reads the remembered choice for this member only, and drops it when it is no longer visible', async () => {
		const { organization, owner, b } = await setup()
		const cookie = await setSelectedLocation(
			req(),
			rememberedLocationKey(owner.id, organization.slug),
			b,
		)
		const mine = await loadActiveLocation({
			request: req('', cookie),
			userId: owner.id,
			organizationId: organization.id,
			orgSlug: organization.slug,
		})
		expect(mine.activeLocationId).toBe(b)
		expect(mine.rememberCookie).toBeNull()

		// The same browser cookie means nothing for another member.
		const other = await createTestUser()
		await addOrganizationMember(other.id, organization.id)
		const theirs = await loadActiveLocation({
			request: req('', cookie),
			userId: other.id,
			organizationId: organization.id,
			orgSlug: organization.slug,
		})
		expect(theirs.activeLocationId).toBe('all')
	})

	it('an organization with no locations is "all" with nothing to choose', async () => {
		const { organization, user } = await setupTestOrgWithUser('admin')
		const state = await resolveActiveLocationState({
			request: req('?location=nope'),
			userId: user.id,
			organizationId: organization.id,
			orgSlug: organization.slug,
			locations: [],
		})
		expect(state.activeLocationId).toBe('all')
		expect(state.visibleLocations).toEqual([])
	})
})
