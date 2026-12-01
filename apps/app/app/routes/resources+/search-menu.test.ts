import {
	db,
	OrganizationMenu,
	OrganizationMenuCategory,
	OrganizationMenuItem,
	OrganizationMenuModifierGroup,
	OrganizationMenuOption,
} from '@repo/database'
import { describe, expect, it } from 'vitest'
import {
	createAuthenticatedRequest,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { loader } from './search-menu.ts'

async function run(orgSlug: string, q: string, cookie?: string) {
	return loader({
		request: createAuthenticatedRequest(
			`http://localhost:3000/resources/search-menu?orgSlug=${orgSlug}&q=${encodeURIComponent(q)}`,
			{},
			cookie ?? '',
		),
		params: {},
		context: {} as never,
	} as never)
}

describe('GET /resources/search-menu (#225)', () => {
	it('finds dishes, categories, menus, option groups and options by name', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const org = organization.id
		await db.insert(OrganizationMenuItem).values([
			{ organizationId: org, displayName: 'Chicken burrito' },
			{
				organizationId: org,
				displayName: 'Plain rice',
				internalName: 'burrito side',
			},
			{ organizationId: org, displayName: 'Falafel' },
		] as never)
		await db
			.insert(OrganizationMenuCategory)
			.values({ organizationId: org, displayName: 'Burritos' } as never)
		await db
			.insert(OrganizationMenu)
			.values({ organizationId: org, displayName: 'Burrito bar' } as never)
		await db
			.insert(OrganizationMenuModifierGroup)
			.values({ organizationId: org, name: 'Burrito size' } as never)
		await db
			.insert(OrganizationMenuOption)
			.values({ organizationId: org, displayName: 'Burrito bowl' } as never)

		const response = await run(organization.slug, 'burrito', cookie)
		expect(response.status).toBe(200)
		const { groups } = (await response.json()) as {
			groups: Record<string, { total: number; items: Array<{ name: string }> }>
		}
		expect(groups.dishes!.items.map((row) => row.name).sort()).toEqual(
			['Chicken burrito', 'Plain rice'].sort(),
		)
		expect(groups.categories!.total).toBe(1)
		expect(groups.menus!.items[0]!.name).toBe('Burrito bar')
		expect(groups.optionGroups!.items[0]!.name).toBe('Burrito size')
		expect(groups.options!.items[0]!.name).toBe('Burrito bowl')
	})

	it('matches literally: % and _ are not wildcards', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		await db.insert(OrganizationMenuItem).values([
			{ organizationId: organization.id, displayName: '50% off bundle' },
			{ organizationId: organization.id, displayName: 'Fifty bundle' },
		] as never)
		const { groups } = (await (
			await run(organization.slug, '50%', cookie)
		).json()) as {
			groups: { dishes: { items: Array<{ name: string }> } }
		}
		expect(groups.dishes.items.map((row) => row.name)).toEqual([
			'50% off bundle',
		])
	})

	it("never returns another organization's records", async () => {
		const mine = await setupTestOrgWithUser('admin')
		const other = await setupTestOrgWithUser('admin')
		await db.insert(OrganizationMenuItem).values({
			organizationId: other.organization.id,
			displayName: 'Secret burrito',
		} as never)
		const { groups } = (await (
			await run(mine.organization.slug, 'burrito', mine.cookie)
		).json()) as {
			groups: { dishes: { total: number } }
		}
		expect(groups.dishes.total).toBe(0)
	})

	it('refuses a query under two characters and a signed-out request', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		expect((await run(organization.slug, 'b', cookie)).status).toBe(400)
		await expect(run(organization.slug, 'burrito')).rejects.toBeDefined()
	})
})
