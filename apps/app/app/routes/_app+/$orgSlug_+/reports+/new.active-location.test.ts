import { db, OrganizationLocation } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { setSelectedLocation } from '#app/utils/location/location-cookie.server.ts'
import { rememberedLocationKey } from '#app/utils/location/active-location.server.ts'
import {
	createAuthenticatedRequest,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { loader as indexLoader } from './_index.tsx'
import { loader as newLoader } from './new.tsx'

async function location(organizationId: string, name: string) {
	const [row] = await db
		.insert(OrganizationLocation)
		.values({
			organizationId,
			name,
			slug: `${name.toLowerCase()}-${crypto.randomUUID().slice(0, 6)}`,
		})
		.returning({ id: OrganizationLocation.id })
	return row!.id
}

type NewReport = {
	definition: {
		filters: { conditions: Array<{ field: string; value: string }> }
	}
}

async function open(
	path: string,
	organizationSlug: string,
	sessionCookie: string,
	remembered?: string,
	userId?: string,
) {
	let cookie = sessionCookie
	if (remembered && userId) {
		const set = await setSelectedLocation(
			new Request('http://localhost:3000/'),
			rememberedLocationKey(userId, organizationSlug),
			remembered,
		)
		cookie = `${sessionCookie}; ${set.split(';')[0]}`
	}
	return {
		request: createAuthenticatedRequest(
			`http://localhost:3000/${organizationSlug}/reports/${path}`,
			{},
			cookie,
		),
		params: { orgSlug: organizationSlug },
		context: {},
	}
}

describe('reports follow the active location (#226)', () => {
	it('a new report starts on the location the whole app follows, and nothing when it is all', async () => {
		const { organization, user, cookie } = await setupTestOrgWithUser('admin')
		await location(organization.id, 'Olaya')
		const harbor = await location(organization.id, 'Harbor')
		const template = 'template=channel-sales-by-hour'

		// Remembered choice: the second location.
		const args = await open(
			`new?${template}`,
			organization.slug,
			cookie,
			harbor,
			user.id,
		)
		const picked = (await newLoader(args as never)) as unknown as NewReport
		expect(picked.definition.filters.conditions).toContainEqual(
			expect.objectContaining({ field: 'location', value: 'Harbor' }),
		)

		// No remembered choice and no link: "All locations", no location filter.
		const none = (await newLoader(
			(await open(`new?${template}`, organization.slug, cookie)) as never,
		)) as unknown as NewReport
		expect(
			none.definition.filters.conditions.filter((c) => c.field === 'location'),
		).toEqual([])
	})

	it('a link location wins over the remembered one, and an id the member cannot see is dropped', async () => {
		const { organization, user, cookie } = await setupTestOrgWithUser('admin')
		const olaya = await location(organization.id, 'Olaya')
		const harbor = await location(organization.id, 'Harbor')
		const template = 'template=channel-sales-by-hour'
		const linked = (await newLoader(
			(await open(
				`new?${template}&location=${olaya}`,
				organization.slug,
				cookie,
				harbor,
				user.id,
			)) as never,
		)) as unknown as NewReport
		expect(linked.definition.filters.conditions).toContainEqual(
			expect.objectContaining({ field: 'location', value: 'Olaya' }),
		)
		const foreign = (await newLoader(
			(await open(
				`new?${template}&location=not-a-location`,
				organization.slug,
				cookie,
			)) as never,
		)) as unknown as NewReport
		expect(
			foreign.definition.filters.conditions.filter(
				(c) => c.field === 'location',
			),
		).toEqual([])

		// The Reports start page steers new reports the same way.
		const start = (await indexLoader(
			(await open('', organization.slug, cookie, harbor, user.id)) as never,
		)) as unknown as { location: string | null }
		expect(start.location).toBe(harbor)
	})
})
