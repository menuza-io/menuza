import { describe, expect, it } from 'vitest'
import {
	ALL_LOCATIONS,
	locationSwitcherMode,
	locationSwitchTarget,
	pageNeedsOneLocation,
	readRequestedLocation,
	resolveActiveLocation,
	shouldRememberLocation,
	showLocationSwitcher,
	withActiveLocation,
} from './active-location.ts'

const THREE = ['loc_a', 'loc_b', 'loc_c']

describe('resolveActiveLocation', () => {
	it('adopts a link location the member may see', () => {
		expect(
			resolveActiveLocation({ visibleIds: THREE, requested: 'loc_b' }),
		).toEqual({
			activeLocationId: 'loc_b',
			activeLocationIds: ['loc_b'],
			source: 'link',
		})
	})

	it('drops a link location outside the visible set silently', () => {
		const resolved = resolveActiveLocation({
			visibleIds: ['loc_a', 'loc_b'],
			requested: 'loc_c',
			remembered: null,
		})
		expect(resolved.activeLocationId).toBe(ALL_LOCATIONS)
		// "All" for a scoped member is only their own set.
		expect(resolved.activeLocationIds).toEqual(['loc_a', 'loc_b'])
	})

	it('falls back to the remembered choice when the link choice is refused', () => {
		const resolved = resolveActiveLocation({
			visibleIds: THREE,
			requested: 'someone-elses-location',
			remembered: 'loc_c',
		})
		expect(resolved).toMatchObject({
			activeLocationId: 'loc_c',
			source: 'remembered',
		})
	})

	it('ignores a remembered location that is no longer visible', () => {
		expect(
			resolveActiveLocation({
				visibleIds: ['loc_a', 'loc_b'],
				remembered: 'loc_c',
			}).activeLocationId,
		).toBe(ALL_LOCATIONS)
	})

	it('lets an explicit all override the remembered location', () => {
		expect(
			resolveActiveLocation({
				visibleIds: THREE,
				requested: ALL_LOCATIONS,
				remembered: 'loc_b',
			}).activeLocationId,
		).toBe(ALL_LOCATIONS)
	})

	it('makes the only visible location the active one, whatever the link says', () => {
		expect(
			resolveActiveLocation({
				visibleIds: ['loc_a'],
				requested: 'loc_z',
				remembered: ALL_LOCATIONS,
			}),
		).toEqual({
			activeLocationId: 'loc_a',
			activeLocationIds: ['loc_a'],
			source: 'default',
		})
	})

	it('is all with an empty set for an organization without locations', () => {
		expect(
			resolveActiveLocation({ visibleIds: [], requested: 'loc_a' }),
		).toEqual({
			activeLocationId: ALL_LOCATIONS,
			activeLocationIds: [],
			source: 'default',
		})
	})
})

describe('readRequestedLocation', () => {
	it('reads ?location= first, then the legacy ?locationId=', () => {
		expect(
			readRequestedLocation(new URLSearchParams('location=a&locationId=b')),
		).toBe('a')
		expect(readRequestedLocation(new URLSearchParams('locationId=b'))).toBe('b')
		expect(readRequestedLocation(new URLSearchParams(''))).toBeNull()
	})

	it('refuses blank and over-long values', () => {
		expect(
			readRequestedLocation(new URLSearchParams('location=%20')),
		).toBeNull()
		expect(
			readRequestedLocation(new URLSearchParams(`location=${'x'.repeat(101)}`)),
		).toBeNull()
	})
})

describe('switcher visibility', () => {
	it('shows only with two or more visible locations', () => {
		expect(showLocationSwitcher(0)).toBe(false)
		expect(showLocationSwitcher(1)).toBe(false)
		expect(showLocationSwitcher(2)).toBe(true)
	})

	it('lists up to five and searches beyond', () => {
		expect(locationSwitcherMode(5)).toBe('list')
		expect(locationSwitcherMode(6)).toBe('dialog')
	})
})

describe('shouldRememberLocation', () => {
	const link = resolveActiveLocation({ visibleIds: THREE, requested: 'loc_b' })
	it('writes a new link choice', () => {
		expect(shouldRememberLocation(link, null, 3)).toBe(true)
		expect(shouldRememberLocation(link, 'loc_b', 3)).toBe(false)
	})
	it('never writes for a single location or a remembered read', () => {
		expect(shouldRememberLocation(link, null, 1)).toBe(false)
		const remembered = resolveActiveLocation({
			visibleIds: THREE,
			remembered: 'loc_a',
		})
		expect(shouldRememberLocation(remembered, 'loc_a', 3)).toBe(false)
	})
	it('remembers an explicit all', () => {
		const all = resolveActiveLocation({
			visibleIds: THREE,
			requested: ALL_LOCATIONS,
			remembered: 'loc_a',
		})
		expect(shouldRememberLocation(all, 'loc_a', 3)).toBe(true)
	})
})

describe('locationSwitchTarget', () => {
	const base = { orgSlug: 'acme', locationId: 'loc_b' }

	it('keeps the current page and its other parameters', () => {
		expect(
			locationSwitchTarget({
				...base,
				pathname: '/acme/reservations/calendar',
				search: '?month=2026-11&locationId=loc_a',
			}),
		).toBe('/acme/reservations/calendar?month=2026-11&location=loc_b')
	})

	it('goes to the first page when the current one belongs to one place', () => {
		expect(
			locationSwitchTarget({
				...base,
				pathname: '/acme/orders/ord_123',
				search: '?foo=1',
			}),
		).toBe('/acme/orders?location=loc_b')
		expect(
			locationSwitchTarget({
				...base,
				pathname: '/acme/inventory/counts/cnt_1/review',
				search: '',
			}),
		).toBe('/acme/inventory/counts?location=loc_b')
	})

	it('keeps sibling pages of a detail route', () => {
		expect(
			locationSwitchTarget({
				...base,
				pathname: '/acme/orders/problems',
				search: '',
			}),
		).toBe('/acme/orders/problems?location=loc_b')
		expect(
			locationSwitchTarget({
				...base,
				pathname: '/acme/inventory/counts/variance',
				search: '',
			}),
		).toBe('/acme/inventory/counts/variance?location=loc_b')
	})

	it('drops paging parameters and trailing slashes', () => {
		expect(
			locationSwitchTarget({
				...base,
				pathname: '/acme/orders/',
				search: '?cursor=abc&status=ready',
			}),
		).toBe('/acme/orders?status=ready&location=loc_b')
	})
})

describe('withActiveLocation', () => {
	it('adds the location to an in-app link and keeps hash and query', () => {
		expect(withActiveLocation('/acme/orders?x=1#top', 'loc_a')).toBe(
			'/acme/orders?x=1&location=loc_a#top',
		)
	})
	it('leaves all, absolute and already-located links alone', () => {
		expect(withActiveLocation('/acme/orders', ALL_LOCATIONS)).toBe(
			'/acme/orders',
		)
		expect(withActiveLocation('https://x.test/a', 'loc_a')).toBe(
			'https://x.test/a',
		)
		expect(withActiveLocation('/a?location=loc_z', 'loc_a')).toBe(
			'/a?location=loc_z',
		)
	})
})

describe('pageNeedsOneLocation', () => {
	const base = {
		orgSlug: 'acme',
		visibleCount: 3,
		activeLocationId: ALL_LOCATIONS,
	}

	it('asks for a location on one-place pages while all is chosen', () => {
		expect(
			pageNeedsOneLocation({
				...base,
				module: 'inventory',
				pathname: '/acme/inventory/counts',
			}),
		).toBe(true)
		expect(
			pageNeedsOneLocation({
				...base,
				module: 'reservations',
				pathname: '/acme/reservations/floor',
			}),
		).toBe(true)
	})

	it('leaves organization-wide pages alone', () => {
		expect(
			pageNeedsOneLocation({
				...base,
				module: 'reservations',
				pathname: '/acme/reservations/guests/g1',
			}),
		).toBe(false)
		expect(
			pageNeedsOneLocation({
				...base,
				module: 'inventory',
				pathname: '/acme/inventory/purchasing/suppliers/s1',
			}),
		).toBe(false)
	})

	it('never asks once a location is chosen or when there is one place', () => {
		expect(
			pageNeedsOneLocation({
				...base,
				activeLocationId: 'loc_a',
				module: 'inventory',
				pathname: '/acme/inventory/stock',
			}),
		).toBe(false)
		expect(
			pageNeedsOneLocation({
				...base,
				visibleCount: 1,
				module: 'inventory',
				pathname: '/acme/inventory/stock',
			}),
		).toBe(false)
	})
})
