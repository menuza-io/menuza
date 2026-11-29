import { describe, expect, it } from 'vitest'
import {
	escapeLikePattern,
	highlightParts,
	isContactLikeQuery,
	isSearchableQuery,
	menuRecordPath,
	parseRecents,
	pushRecent,
	summarizeOrderDishes,
} from './operator-search.ts'

describe('summarizeOrderDishes', () => {
	it('names the first two dishes and counts the rest', () => {
		expect(
			summarizeOrderDishes([
				{ itemName: 'Chicken burrito' },
				{ name: 'Quesadilla' },
				{ itemName: 'Nachos' },
				{ itemName: '  ' },
				{ itemName: 'Horchata' },
			]),
		).toEqual({ dishes: ['Chicken burrito', 'Quesadilla'], moreDishes: 2 })
	})
	it('reads nothing from a malformed lines value', () => {
		expect(summarizeOrderDishes(null)).toEqual({ dishes: [], moreDishes: 0 })
		expect(summarizeOrderDishes('x')).toEqual({ dishes: [], moreDishes: 0 })
	})
})

describe('query rules', () => {
	it('starts at two characters, trimmed', () => {
		expect(isSearchableQuery('a')).toBe(false)
		expect(isSearchableQuery(' a ')).toBe(false)
		expect(isSearchableQuery('ab')).toBe(true)
	})
	it('treats emails and phone numbers as contact details', () => {
		expect(isContactLikeQuery('vera@example.com')).toBe(true)
		expect(isContactLikeQuery('+1 (415) 555-0101')).toBe(true)
		expect(isContactLikeQuery('5550')).toBe(true)
		expect(isContactLikeQuery('Chicken burrito')).toBe(false)
		expect(isContactLikeQuery('burrito 2')).toBe(false)
		expect(isContactLikeQuery('')).toBe(false)
	})
	it('escapes LIKE wildcards so a query is literal', () => {
		expect(escapeLikePattern('50%_off\\')).toBe('50\\%\\_off\\\\')
	})
})

describe('highlightParts', () => {
	it('splits around case-insensitive matches and rejoins to the original', () => {
		const parts = highlightParts('Chicken Burrito, chicken wrap', 'chick')
		expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual([
			'Chick',
			'chick',
		])
		expect(parts.map((p) => p.text).join('')).toBe(
			'Chicken Burrito, chicken wrap',
		)
	})
	it('matches literally, never as a pattern', () => {
		expect(highlightParts('a.b', '.').filter((p) => p.match)).toHaveLength(1)
		expect(highlightParts('abc', '.*')).toEqual([{ text: 'abc', match: false }])
	})
})

describe('recent entries', () => {
	const entry = (id: string) => ({
		kind: 'order' as const,
		id,
		label: id,
		href: `/a/orders/${id}`,
	})
	it('puts the newest first, drops its older copy and caps the list', () => {
		let list = [] as ReturnType<typeof parseRecents>
		for (let i = 0; i < 12; i += 1) list = pushRecent(list, entry(`o${i}`))
		expect(list).toHaveLength(8)
		expect(list[0]!.id).toBe('o11')
		list = pushRecent(list, entry('o5'))
		expect(list[0]!.id).toBe('o5')
		expect(list.filter((item) => item.id === 'o5')).toHaveLength(1)
	})
	it('drops malformed stored entries and off-site links', () => {
		const raw = JSON.stringify([
			entry('ok'),
			{ kind: 'order', id: 'x', label: 'x', href: 'https://evil.test' },
			{ kind: 'order', id: 'y', label: 'y', href: '//evil.test' },
			{ nope: true },
		])
		expect(parseRecents(raw).map((item) => item.id)).toEqual(['ok'])
		expect(parseRecents('not json')).toEqual([])
		expect(parseRecents(null)).toEqual([])
	})
})

describe('menuRecordPath', () => {
	it('points each kind at its editor', () => {
		expect(menuRecordPath('dishes', 'it 1')).toBe('/menu/items/it%201')
		expect(menuRecordPath('optionGroups', 'g')).toBe('/menu/modifiers/g')
	})
})
