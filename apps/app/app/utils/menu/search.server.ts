import {
	escapeLikePattern,
	type MenuSearchResponse,
	type MenuSearchRow,
	OPERATOR_SEARCH_PER_TYPE,
} from '@repo/common/operator-search'
import {
	and,
	count,
	db,
	desc,
	eq,
	OrganizationMenu,
	OrganizationMenuCategory,
	OrganizationMenuItem,
	OrganizationMenuModifierGroup,
	OrganizationMenuOption,
	sql,
} from '@repo/database'
import { type SQL } from 'drizzle-orm'
import { type SQLiteColumn } from 'drizzle-orm/sqlite-core'

type Group = { total: number; items: MenuSearchRow[] }

async function searchTable(
	table: {
		id: SQLiteColumn
		organizationId: SQLiteColumn
		updatedAt: SQLiteColumn
	},
	names: SQLiteColumn[],
	organizationId: string,
	like: string,
	nameOf: SQLiteColumn,
): Promise<Group> {
	const match: SQL = sql.join(
		names.map(
			(column) => sql`lower(coalesce(${column}, '')) LIKE ${like} ESCAPE '\\'`,
		),
		sql` OR `,
	)
	const where = and(eq(table.organizationId, organizationId), sql`(${match})`)
	const [rows, [counted]] = await Promise.all([
		db
			.select({ id: table.id, name: nameOf })
			.from(table as never)
			.where(where)
			.orderBy(desc(table.updatedAt))
			.limit(OPERATOR_SEARCH_PER_TYPE) as Promise<
			Array<{ id: string; name: string }>
		>,
		db
			.select({ n: count() })
			.from(table as never)
			.where(where) as Promise<Array<{ n: number }>>,
	])
	return {
		total: Number(counted?.n ?? 0),
		items: rows.map((row) => ({ id: row.id, name: row.name })),
	}
}

/**
 * Menu records matching the typed text (#225): dish, category, menu, option
 * group and option names (and their internal names), five per kind with the
 * full count. The menu is organization-wide and holds no guest data, so this
 * runs in the App; the caller has already checked the menu read grant.
 */
export async function searchMenuRecords(
	organizationId: string,
	query: string,
): Promise<MenuSearchResponse['groups']> {
	const like = `%${escapeLikePattern(query.trim().toLowerCase())}%`
	const [dishes, categories, menus, optionGroups, options] = await Promise.all([
		searchTable(
			OrganizationMenuItem,
			[OrganizationMenuItem.displayName, OrganizationMenuItem.internalName],
			organizationId,
			like,
			OrganizationMenuItem.displayName,
		),
		searchTable(
			OrganizationMenuCategory,
			[
				OrganizationMenuCategory.displayName,
				OrganizationMenuCategory.internalName,
			],
			organizationId,
			like,
			OrganizationMenuCategory.displayName,
		),
		searchTable(
			OrganizationMenu,
			[OrganizationMenu.displayName, OrganizationMenu.internalName],
			organizationId,
			like,
			OrganizationMenu.displayName,
		),
		searchTable(
			OrganizationMenuModifierGroup,
			[
				OrganizationMenuModifierGroup.name,
				OrganizationMenuModifierGroup.internalName,
			],
			organizationId,
			like,
			OrganizationMenuModifierGroup.name,
		),
		searchTable(
			OrganizationMenuOption,
			[OrganizationMenuOption.displayName, OrganizationMenuOption.internalName],
			organizationId,
			like,
			OrganizationMenuOption.displayName,
		),
	])
	return { dishes, categories, menus, optionGroups, options }
}
