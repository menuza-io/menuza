import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Data residency of the command menu's search (#225): orders and guests are
 * searched browser-direct in the region. The App only mints the token and
 * serves menu records; it never receives guest search text.
 */
const APP = path.resolve(import.meta.dirname, '..')
const read = (file: string) => readFileSync(path.join(APP, file), 'utf8')

describe('guest search text never reaches the US App', () => {
	it('the token route takes no search text', () => {
		const source = read('routes/_app+/$orgSlug_+/search-token.ts')
		expect(source).not.toMatch(/searchParams/)
		expect(source).not.toMatch(/\bq\b/)
	})

	it('the client sends text only to the menu search and the region, and keeps contact details away from the App', () => {
		const source = read('hooks/use-command-search.ts')
		// The only same-origin request that carries the text is the menu search...
		expect(source.match(/fetch\(/g)).toHaveLength(1)
		expect(source).toMatch(/\/resources\/search-menu/)
		// ...and it is skipped for phone- and email-like text.
		expect(source).toMatch(/isContactLikeQuery\(text\)/)
		expect(source).toMatch(/sendsToApp/)
		// Orders and guests go through the regional client (`/operator/search`).
		expect(source).toMatch(/useOperatorClient/)
		expect(source).toMatch(/'search-token'/)
	})

	it('the old notes search route (the only other command-menu endpoint) is gone', () => {
		expect(() => read('routes/resources+/search-notes.tsx')).toThrow()
		expect(read('components/command-menu.tsx')).not.toMatch(/search-notes/)
	})

	it('"Show all" hands the text over in the fragment, never the query string', () => {
		const source = read('components/command-menu-results.tsx')
		expect(source).toMatch(/#q=\$\{encodeURIComponent/)
		expect(source).not.toMatch(/\?q=\$\{/)
	})
})
