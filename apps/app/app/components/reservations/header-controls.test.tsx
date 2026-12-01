// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { reservationsHeaderShowsDate } from '#app/components/reservations/header-controls.tsx'

describe('reservationsHeaderShowsDate', () => {
	it.each([
		['/acme/reservations/today', true],
		['/acme/reservations/book', true],
		['/acme/reservations/timeline', true],
		['/acme/reservations/floor', true],
		['/acme/reservations/calendar', true],
		['/acme/reservations/overview', true],
		['/acme/reservations/waitlist', false],
		['/acme/reservations/experiences', false],
		['/acme/reservations/experiences/exp-1', false],
		['/acme/reservations/settings/policies', false],
	])('%s -> %s', (pathname, expected) => {
		expect(reservationsHeaderShowsDate(pathname, 'acme')).toBe(expected)
	})
})

describe('Reservations layout', () => {
	it('has no made-up service id in the layout', () => {
		const layout = readFileSync(
			path.resolve(
				import.meta.dirname,
				'../../routes/_app+/$orgSlug_+/reservations+/_layout.tsx',
			),
			'utf8',
		)
		expect(layout).not.toMatch(/lunch|brunch|reservations-service-select/)
	})
})
