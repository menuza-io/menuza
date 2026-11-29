import { describe, expect, it } from 'vitest'
import { fillTemplate } from './fill-template.ts'

describe('fillTemplate', () => {
	it('replaces named placeholders and leaves unknown ones alone', () => {
		expect(fillTemplate('Only {count} left', { count: 3 })).toBe('Only 3 left')
		expect(
			fillTemplate('Only {count} left in {category}', {
				count: 2,
				category: 'Loaves',
			}),
		).toBe('Only 2 left in Loaves')
		expect(fillTemplate('{a} {b}', { a: 'x' })).toBe('x {b}')
	})
})
