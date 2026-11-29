import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * One location for the whole app (#226): a module reads the shared choice
 * (`useActiveLocation()` in the browser, `loadActiveLocation()` in a loader)
 * and never keeps a location picker or a `?locationId=` state of its own.
 */
const APP = path.resolve(import.meta.dirname, '../..')
const read = (file: string) => readFileSync(path.join(APP, file), 'utf8')
const ORG = 'routes/_app+/$orgSlug_+'

describe('modules follow the one active location', () => {
	it.each([
		['reservations', `${ORG}/reservations+/_layout.tsx`, /useActiveLocation/],
		['inventory', `${ORG}/inventory+/_layout.tsx`, /useActiveLocation/],
		['orders', `${ORG}/orders.tsx`, /useActiveLocation/],
		[
			'order history',
			'components/orders/order-history-tab.tsx',
			/useActiveLocation/,
		],
		['report start', `${ORG}/reports+/_index.tsx`, /loadActiveLocation/],
		['new report', `${ORG}/reports+/new.tsx`, /loadActiveLocation/],
	])('%s reads the shared choice', (_name, file, pattern) => {
		expect(read(file)).toMatch(pattern)
	})

	it.each([
		`${ORG}/reservations+/_layout.tsx`,
		`${ORG}/inventory+/_layout.tsx`,
		'components/orders/order-history-tab.tsx',
		'components/inventory/inventory-chrome.tsx',
		'components/reservations/reservations-chrome.tsx',
	])('%s has no location picker or ?locationId= state of its own', (file) => {
		const source = read(file)
		expect(source).not.toMatch(/searchParams\.get\('locationId'\)/)
		expect(source).not.toMatch(/location-select/)
		expect(source).not.toMatch(/onLocationChange/)
	})

	it('pages that work on one place ask for one while "All locations" is chosen', () => {
		for (const file of [
			`${ORG}/reservations+/_layout.tsx`,
			`${ORG}/inventory+/_layout.tsx`,
		]) {
			const source = read(file)
			expect(source).toMatch(/pageNeedsOneLocation/)
			expect(source).toMatch(/<ChooseLocation \/>/)
		}
	})

	it('the old cookie-only selection route is gone', () => {
		expect(() => read('routes/resources+/location-selection.ts')).toThrow()
	})
})
