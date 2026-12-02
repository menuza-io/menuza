// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, render, screen } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	BillingLocationsCard,
	type BillingLocationsView,
} from './billing-locations-card.tsx'

beforeEach(() => {
	i18n.load('en', {})
	i18n.activate('en')
})
afterEach(cleanup)

function renderCard(view: BillingLocationsView) {
	const router = createMemoryRouter(
		[{ path: '/', element: <BillingLocationsCard view={view} /> }],
		{ initialEntries: ['/'] },
	)
	return render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	)
}

const view: BillingLocationsView = {
	orgSlug: 'acme',
	billed: 2,
	unitAmountMinor: 4999,
	currency: 'USD',
	locations: [
		{ id: 'a', name: 'Downtown', state: 'active', resumesAt: null },
		{ id: 'b', name: 'Harbor', state: 'active', resumesAt: null },
		{
			id: 'c',
			name: 'Beach',
			state: 'paused',
			resumesAt: '2027-03-01T05:00:00.000Z',
		},
		{ id: 'd', name: 'Airport', state: 'not_launched', resumesAt: null },
	],
}

describe('Billing locations card (#128)', () => {
	it('lists each location with its state and its monthly amount through the money formatter', () => {
		renderCard(view)
		const row = (id: string) =>
			document.querySelector(`[data-location="${id}"]`) as HTMLElement
		expect(row('a').textContent).toContain('$49.99 / month')
		expect(row('a').dataset.state).toBe('active')
		expect(row('c').textContent).toContain('Paused for the season')
		expect(row('c').textContent).toContain('Not billed')
		expect(row('c').textContent).not.toContain('$')
		expect(row('d').textContent).toContain('Not live yet: free')
		expect(row('d').dataset.state).toBe('not_launched')
		expect(screen.getByTestId('billing-locations-total').textContent).toContain(
			'$99.98',
		)
	})

	it('shows no amount when the price has no single per-location amount', () => {
		renderCard({ ...view, unitAmountMinor: null, currency: null })
		expect(document.body.textContent).not.toContain('$')
		expect(screen.getByTestId('billing-locations-total').textContent).toContain(
			'Billed for 2 location(s).',
		)
	})

	it('links each location to its settings', () => {
		renderCard(view)
		const link = screen.getByRole('link', { name: 'Downtown' })
		expect(link.getAttribute('href')).toBe('/acme/settings/locations/a')
	})
})
