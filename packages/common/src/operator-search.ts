import { z } from 'zod'

/**
 * The command menu's record search (#225): the wire contract of tenant-api
 * `GET /operator/search`, shared by the region (which builds the answer), the
 * App's browser client (which validates it) and the tests. Pure: no I/O.
 *
 * Orders and guests are searched in the region only, with the member's own
 * short-lived `search` token, so what a person types never reaches the US App.
 * Menu records are searched in the App (`/resources/search-menu`): they hold
 * no guest data.
 */

export const OPERATOR_SEARCH_TYPES = ['orders', 'guests'] as const
export type OperatorSearchType = (typeof OPERATOR_SEARCH_TYPES)[number]

/** The query starts at 2 characters and is capped; the server refuses less. */
export const OPERATOR_SEARCH_MIN_QUERY = 2
export const OPERATOR_SEARCH_MAX_QUERY = 120
/** The first page of a group; "Show more" asks for the full list on the page. */
export const OPERATOR_SEARCH_PER_TYPE = 5

const group = <T extends z.ZodType>(row: T) =>
	z.object({ total: z.number().int().min(0), items: z.array(row) })

export const operatorSearchOrderSchema = z.object({
	id: z.string(),
	number: z.string(),
	status: z.string(),
	fulfillment: z.string(),
	createdAt: z.number(),
	currency: z.string(),
	totalCents: z.number(),
	contactName: z.string(),
	locationId: z.string(),
	isTest: z.boolean(),
	/** The first dishes by name, and how many more are on the order. */
	dishes: z.array(z.string()),
	moreDishes: z.number().int().min(0),
})
export type OperatorSearchOrder = z.infer<typeof operatorSearchOrderSchema>

export const operatorSearchGuestSchema = z.object({
	key: z.string(),
	name: z.string(),
	phone: z.string().nullable(),
	email: z.string().nullable(),
	orderCount: z.number().int().min(0),
	lastOrderAt: z.number().nullable(),
})
export type OperatorSearchGuest = z.infer<typeof operatorSearchGuestSchema>

export const operatorSearchResponseSchema = z.object({
	ok: z.literal(true),
	results: z.object({
		orders: group(operatorSearchOrderSchema).optional(),
		guests: group(operatorSearchGuestSchema).optional(),
	}),
})
export type OperatorSearchResponse = z.infer<
	typeof operatorSearchResponseSchema
>

/** How many dish names a result row lists before "+N". */
export const OPERATOR_SEARCH_DISH_NAMES = 2

/**
 * "Chicken burrito, Quesadilla +2": the first dish names of an order's lines
 * and how many more dishes (by line, not by quantity) it holds. Reads the
 * stored line shape defensively; a line with no name is skipped.
 */
export function summarizeOrderDishes(lines: unknown): {
	dishes: string[]
	moreDishes: number
} {
	if (!Array.isArray(lines)) return { dishes: [], moreDishes: 0 }
	const names: string[] = []
	for (const line of lines as Array<Record<string, unknown>>) {
		const name = String(line?.itemName ?? line?.name ?? '').trim()
		if (name) names.push(name)
	}
	return {
		dishes: names.slice(0, OPERATOR_SEARCH_DISH_NAMES),
		moreDishes: Math.max(names.length - OPERATOR_SEARCH_DISH_NAMES, 0),
	}
}

/** Whether a query is long enough to search (trimmed). */
export function isSearchableQuery(query: string): boolean {
	return query.trim().length >= OPERATOR_SEARCH_MIN_QUERY
}

/**
 * Menu records (dishes, categories, menus, option groups and options), found
 * in the App: the menu is organization-wide and holds no guest data. A row is
 * a name and an id; the editor link is built from the kind.
 */
export const MENU_SEARCH_KINDS = [
	'dishes',
	'categories',
	'menus',
	'optionGroups',
	'options',
] as const
export type MenuSearchKind = (typeof MENU_SEARCH_KINDS)[number]

export const menuSearchRowSchema = z.object({
	id: z.string(),
	name: z.string(),
})
export type MenuSearchRow = z.infer<typeof menuSearchRowSchema>

export const menuSearchResponseSchema = z.object({
	groups: z.object({
		dishes: group(menuSearchRowSchema),
		categories: group(menuSearchRowSchema),
		menus: group(menuSearchRowSchema),
		optionGroups: group(menuSearchRowSchema),
		options: group(menuSearchRowSchema),
	}),
})
export type MenuSearchResponse = z.infer<typeof menuSearchResponseSchema>

/** The editor path (after `/:orgSlug`) of a menu record. */
export function menuRecordPath(kind: MenuSearchKind, id: string): string {
	const segment = {
		dishes: 'items',
		categories: 'categories',
		menus: 'menus',
		optionGroups: 'modifiers',
		options: 'options',
	}[kind]
	return `/menu/${segment}/${encodeURIComponent(id)}`
}

/** Escapes `%`, `_` and `\` so a typed query matches literally in a LIKE. */
export function escapeLikePattern(value: string): string {
	return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/**
 * Whether typed text looks like a guest's contact detail (an email address or
 * a phone number). Such text is only ever sent to the regional node: the
 * command menu never hands it to the App's menu search (#225).
 */
export function isContactLikeQuery(query: string): boolean {
	const text = query.trim()
	if (!text) return false
	if (text.includes('@')) return true
	const digits = text.replace(/\D/g, '')
	return digits.length >= 3 && /^[+\d\s().-]+$/.test(text)
}

/**
 * Splits text around the (case-insensitive) matches of a query so a row can
 * bold them. Matching is literal, never a pattern. Parts alternate
 * plain/match in order and always rejoin to the original text.
 */
export function highlightParts(
	text: string,
	query: string,
): Array<{ text: string; match: boolean }> {
	const needle = query.trim().toLowerCase()
	if (!needle || !text) return [{ text, match: false }]
	const parts: Array<{ text: string; match: boolean }> = []
	const lower = text.toLowerCase()
	let from = 0
	while (from < text.length) {
		const at = lower.indexOf(needle, from)
		if (at === -1) break
		if (at > from) parts.push({ text: text.slice(from, at), match: false })
		parts.push({ text: text.slice(at, at + needle.length), match: true })
		from = at + needle.length
	}
	if (from < text.length) parts.push({ text: text.slice(from), match: false })
	return parts.length > 0 ? parts : [{ text, match: false }]
}

/** One entry of the empty-box list: a command or a record the person opened. */
export type RecentEntry = {
	kind:
		| 'command'
		| 'order'
		| 'guest'
		| 'dishes'
		| 'categories'
		| 'menus'
		| 'optionGroups'
		| 'options'
	/** Stable id: the command's URL, or the record's id/key. */
	id: string
	label: string
	href: string
}

export const RECENT_LIMIT = 8

/** Puts an entry first, drops its older copy and keeps the newest few. */
export function pushRecent(
	list: readonly RecentEntry[],
	entry: RecentEntry,
): RecentEntry[] {
	return [
		entry,
		...list.filter(
			(item) => !(item.kind === entry.kind && item.id === entry.id),
		),
	].slice(0, RECENT_LIMIT)
}

/** Reads a stored list defensively: anything malformed is dropped. */
export function parseRecents(raw: string | null): RecentEntry[] {
	if (!raw) return []
	try {
		const value = JSON.parse(raw) as unknown
		if (!Array.isArray(value)) return []
		return value
			.filter(
				(item): item is RecentEntry =>
					!!item &&
					typeof item === 'object' &&
					typeof (item as RecentEntry).id === 'string' &&
					typeof (item as RecentEntry).label === 'string' &&
					typeof (item as RecentEntry).href === 'string' &&
					(item as RecentEntry).href.startsWith('/') &&
					!(item as RecentEntry).href.startsWith('//'),
			)
			.slice(0, RECENT_LIMIT)
	} catch {
		return []
	}
}
