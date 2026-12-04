import { describe, expect, it } from 'vitest'

// The generic loyalty module talks about "events" and "sources", never about
// a business type. A vertical registers its own sources (orders, tabs, visits)
// with `registerLoyaltyEarnSource` and keeps its own words in its own files.
const FORBIDDEN = [
	/restaurant/i,
	/\blocations?\b/i,
	/\bmenus?\b/i,
	/\bdish(?:es)?\b/i,
	/\bfood\b/i,
	/\bkitchen\b/i,
	/\bdine-?in\b/i,
	/\bcaterin/i,
	/\bchef\b/i,
	/\bpos\b/i,
	/\bcoupons?\b/i,
]

const files = import.meta.glob<string>(
	[
		'./loyalty-*.ts',
		'../routes/operator-loyalty.ts',
		'../routes/loyalty.ts',
		'!./*.test.ts',
	],
	{ query: '?raw', import: 'default', eager: true },
)

describe('loyalty core vocabulary', () => {
	it('has no business-type words in the loyalty service files', () => {
		const entries = Object.entries(files)
		expect(entries.length).toBeGreaterThan(2)
		const hits: string[] = []
		for (const [name, text] of entries) {
			text.split('\n').forEach((line, index) => {
				for (const pattern of FORBIDDEN) {
					const match = pattern.exec(line)
					if (match) hits.push(`${name}:${index + 1}: "${match[0]}"`)
				}
			})
		}
		expect(hits).toEqual([])
	})
})
