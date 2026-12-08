import { ConfigFlag, db, eq, FeatureDefinition } from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import {
	addOrganizationMember,
	createAuthenticatedRequest,
	createTestSession,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { action, loader } from './labs.tsx'

const FLAG = 'ordering.route_preview'

function args(slug: string, cookie: string, init: RequestInit = {}) {
	const url = new URL(`http://localhost:3001/${slug}/settings/labs`)
	return {
		request: createAuthenticatedRequest(url.toString(), init, cookie),
		params: { orgSlug: slug },
		context: new RouterContextProvider(),
		url,
		pattern: '/:orgSlug/settings/labs',
	} as never
}

const set = (flag: string, enabled: boolean) => ({
	method: 'POST',
	body: new URLSearchParams({ intent: 'set', flag, enabled: String(enabled) }),
})

async function offer(
	values: Partial<typeof FeatureDefinition.$inferInsert> = {},
) {
	await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, FLAG))
	await db.delete(ConfigFlag).where(eq(ConfigFlag.key, FLAG))
	await db.insert(FeatureDefinition).values({
		key: FLAG,
		title: 'Route preview',
		description: 'A preview.',
		labs: true,
		...values,
	})
}

describe('Settings, Labs route (#322)', () => {
	it('an owner turns an offered preview on and off from the page', async () => {
		await offer()
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const before = (await loader(args(organization.slug, cookie))) as any
		expect(before.items.find((i: any) => i.key === FLAG)).toMatchObject({
			on: false,
			canSwitch: true,
		})
		await action(args(organization.slug, cookie, set(FLAG, true)))
		const on = (await loader(args(organization.slug, cookie))) as any
		expect(on.items.find((i: any) => i.key === FLAG).on).toBe(true)
		await action(args(organization.slug, cookie, set(FLAG, false)))
		const off = (await loader(args(organization.slug, cookie))) as any
		expect(off.items.find((i: any) => i.key === FLAG).on).toBe(false)
	})

	it('answers 404 to a flag that is not marked for Labs, and writes nothing', async () => {
		await offer({ labs: false })
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const result = (await action(
			args(organization.slug, cookie, set(FLAG, true)),
		)) as any
		expect(result.init?.status).toBe(404)
		expect(
			await db.select().from(ConfigFlag).where(eq(ConfigFlag.key, FLAG)),
		).toEqual([])
	})

	it('answers 403 to a member switching a whole-restaurant preview', async () => {
		await offer()
		const { organization } = await setupTestOrgWithUser('admin')
		const member = await createTestUser()
		await addOrganizationMember(member.id, organization.id, 'org_role_member')
		const { cookie } = await createTestSession(member.id)
		const result = (await action(
			args(organization.slug, cookie, set(FLAG, true)),
		)) as any
		expect(result.init?.status).toBe(403)
		const page = (await loader(args(organization.slug, cookie))) as any
		expect(page.items.find((i: any) => i.key === FLAG).canSwitch).toBe(false)
	})

	it('a person who is not in the organization cannot read or change anything', async () => {
		await offer()
		const { organization } = await setupTestOrgWithUser('admin')
		const stranger = await createTestUser()
		const { cookie } = await createTestSession(stranger.id)
		await expect(
			loader(args(organization.slug, cookie)),
		).rejects.toBeInstanceOf(Response)
		await expect(
			action(args(organization.slug, cookie, set(FLAG, true))),
		).rejects.toBeInstanceOf(Response)
	})
})
