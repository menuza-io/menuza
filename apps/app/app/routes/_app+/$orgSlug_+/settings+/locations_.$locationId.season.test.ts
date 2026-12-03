import { db, eq, OrganizationLocation } from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import {
	addOrganizationMember,
	createAuthenticatedRequest,
	createTestSession,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { action, loader } from './locations_.$locationId.season.ts'

const DAY = 86_400_000
const dateIn = (days: number) =>
	new Date(Date.now() + days * DAY).toISOString().slice(0, 10)

async function addLocation(organizationId: string, name: string) {
	const [row] = await db
		.insert(OrganizationLocation)
		.values({
			organizationId,
			name,
			slug: `s-${Math.random().toString(36).slice(2, 8)}`,
			timezone: 'UTC',
			liveAt: new Date(Date.now() - 20 * DAY),
		})
		.returning({ id: OrganizationLocation.id })
	return row!.id
}

function args(
	slug: string,
	locationId: string,
	cookie: string,
	init: RequestInit = {},
) {
	const url = new URL(
		`http://localhost:3001/${slug}/settings/locations/${locationId}/season`,
	)
	return {
		request: createAuthenticatedRequest(url.toString(), init, cookie),
		params: { orgSlug: slug, locationId },
		context: new RouterContextProvider(),
		url,
		pattern: '/:orgSlug/settings/locations/:locationId/season',
	} as never
}

const post = (fields: Record<string, string>) => ({
	method: 'POST',
	body: new URLSearchParams(fields),
})

describe('pause season route (#128)', () => {
	it('an owner pauses a location and resumes it, and the state follows', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const first = await addLocation(organization.id, 'Beach')
		await addLocation(organization.id, 'Town')
		const before = (await (
			await loader(args(organization.slug, first, cookie))
		).json()) as any
		expect(before).toMatchObject({ paused: false, canChange: true })

		const paused = (await action(
			args(
				organization.slug,
				first,
				cookie,
				post({ intent: 'pause', resumeDate: dateIn(45) }),
			),
		)) as Response
		expect(paused.status).toBe(200)
		expect(await paused.json()).toMatchObject({
			ok: true,
			paused: true,
			resumesOn: dateIn(45),
		})

		const resumed = (await action(
			args(organization.slug, first, cookie, post({ intent: 'resume' })),
		)) as Response
		expect(resumed.status).toBe(200)
		expect(await resumed.json()).toMatchObject({ ok: true, paused: false })
		const [row] = await db
			.select()
			.from(OrganizationLocation)
			.where(eq(OrganizationLocation.id, first))
		expect(row?.seasonPausedAt).toBeNull()
	})

	it('refuses the last active location and a bad length, with a code', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const only = await addLocation(organization.id, 'Only')
		const last = (await action(
			args(
				organization.slug,
				only,
				cookie,
				post({ intent: 'pause', resumeDate: dateIn(60) }),
			),
		)) as Response
		expect(last.status).toBe(409)
		expect(await last.json()).toMatchObject({ error: 'last_active_location' })

		const other = await addLocation(organization.id, 'Other')
		const short = (await action(
			args(
				organization.slug,
				other,
				cookie,
				post({ intent: 'pause', resumeDate: dateIn(10) }),
			),
		)) as Response
		expect(short.status).toBe(422)
		expect(await short.json()).toMatchObject({ error: 'invalid_pause_length' })
		const long = (await action(
			args(
				organization.slug,
				other,
				cookie,
				post({ intent: 'pause', resumeDate: dateIn(400) }),
			),
		)) as Response
		expect(long.status).toBe(422)
	})

	it('"until I resume" pauses with no date', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const a = await addLocation(organization.id, 'A')
		await addLocation(organization.id, 'B')
		const result = (await action(
			args(
				organization.slug,
				a,
				cookie,
				post({ intent: 'pause', resumeDate: '' }),
			),
		)) as Response
		expect(await result.json()).toMatchObject({
			ok: true,
			paused: true,
			resumesOn: null,
		})
	})

	it('needs the owner: a member cannot pause or resume', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		const a = await addLocation(organization.id, 'A')
		await addLocation(organization.id, 'B')
		const member = await createTestUser()
		await addOrganizationMember(member.id, organization.id, 'org_role_member')
		const { cookie } = await createTestSession(member.id)
		await expect(
			action(
				args(
					organization.slug,
					a,
					cookie,
					post({ intent: 'pause', resumeDate: dateIn(60) }),
				),
			),
		).rejects.toMatchObject({ status: 403 })
		const [row] = await db
			.select()
			.from(OrganizationLocation)
			.where(eq(OrganizationLocation.id, a))
		expect(row?.seasonPausedAt).toBeNull()
	})

	it('answers 404 for a location of another organization', async () => {
		const mine = await setupTestOrgWithUser('admin')
		const theirs = await setupTestOrgWithUser('admin')
		const theirLocation = await addLocation(theirs.organization.id, 'Theirs')
		await addLocation(mine.organization.id, 'Mine')
		const result = (await action(
			args(
				mine.organization.slug,
				theirLocation,
				mine.cookie,
				post({ intent: 'pause', resumeDate: dateIn(60) }),
			),
		)) as Response
		expect(result.status).toBe(404)
	})

	it('rejects a malformed request', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const a = await addLocation(organization.id, 'A')
		const result = (await action(
			args(
				organization.slug,
				a,
				cookie,
				post({ intent: 'pause', resumeDate: 'tomorrow' }),
			),
		)) as Response
		expect(result.status).toBe(400)
	})
})
