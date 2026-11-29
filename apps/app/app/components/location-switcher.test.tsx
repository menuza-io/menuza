// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { SidebarProvider } from '@repo/ui/sidebar'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChooseLocation, LocationSwitcher } from './location-switcher.tsx'

type RootData = {
	locations: Array<{
		id: string
		name: string
		slug: string
		isDefault: boolean
		isActive: boolean
	}>
	activeLocationId: string
	activeLocationIds: string[]
	userOrganizations: {
		currentOrganization: { organization: { slug: string } }
	}
}

let rootData: RootData

function makeRoot(count: number, active = 'all'): RootData {
	const locations = Array.from({ length: count }, (_, index) => ({
		id: `loc_${index + 1}`,
		name: `Branch ${index + 1}`,
		slug: `branch-${index + 1}`,
		isDefault: index === 0,
		isActive: true,
	}))
	return {
		locations,
		activeLocationId: active,
		activeLocationIds: active === 'all' ? locations.map((l) => l.id) : [active],
		userOrganizations: {
			currentOrganization: { organization: { slug: 'acme' } },
		},
	}
}

vi.mock('react-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouteLoaderData: () => rootData,
}))

beforeEach(() => {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	)
	Element.prototype.scrollIntoView = vi.fn()
	window.matchMedia =
		window.matchMedia ||
		((query: string) =>
			({
				matches: false,
				media: query,
				addEventListener() {},
				removeEventListener() {},
				addListener() {},
				removeListener() {},
				dispatchEvent: () => false,
				onchange: null,
			}) as MediaQueryList)
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

function Where() {
	const { pathname, search } = useLocation()
	return <p data-testid="where">{`${pathname}${search}`}</p>
}

function renderSwitcher(
	ui: React.ReactElement,
	route = '/acme/reservations/calendar?month=2026-11',
) {
	i18n.load('en', {})
	i18n.activate('en')
	const router = createMemoryRouter(
		[
			{
				path: '*',
				element: (
					<SidebarProvider>
						{ui}
						<Where />
					</SidebarProvider>
				),
			},
		],
		{ initialEntries: [route] },
	)
	render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	)
	return router
}

describe('LocationSwitcher', () => {
	it('renders nothing for an organization with one location', () => {
		rootData = makeRoot(1, 'loc_1')
		renderSwitcher(<LocationSwitcher />)
		expect(screen.queryByTestId('location-switcher')).toBeNull()
	})

	it('shows a plain list for five locations and keeps the page when choosing one', async () => {
		rootData = makeRoot(5)
		const user = userEvent.setup()
		const router = renderSwitcher(<LocationSwitcher />)
		await user.click(screen.getByTestId('location-switcher'))
		expect(
			await screen.findByRole('menuitem', { name: /All locations/ }),
		).toBeTruthy()
		await user.click(screen.getByRole('menuitem', { name: /Branch 3/ }))
		expect(router.state.location.pathname).toBe('/acme/reservations/calendar')
		expect(router.state.location.search).toBe('?month=2026-11&location=loc_3')
	})

	it('opens a searchable dialog beyond five locations', async () => {
		rootData = makeRoot(7)
		const user = userEvent.setup()
		const router = renderSwitcher(<LocationSwitcher />)
		await user.click(screen.getByTestId('location-switcher'))
		const input = await screen.findByRole('combobox')
		await user.type(input, 'Branch 6')
		const listbox = screen.getByRole('listbox')
		expect(within(listbox).queryByText('Branch 2')).toBeNull()
		await user.click(within(listbox).getByText('Branch 6'))
		expect(router.state.location.search).toContain('location=loc_6')
	})

	it('goes to the first page of the module when the current page belongs to one place', async () => {
		rootData = makeRoot(3)
		const user = userEvent.setup()
		const router = renderSwitcher(
			<LocationSwitcher />,
			'/acme/orders/ord_9?x=1',
		)
		await user.click(screen.getByTestId('location-switcher'))
		await user.click(await screen.findByRole('menuitem', { name: /Branch 2/ }))
		expect(router.state.location.pathname).toBe('/acme/orders')
		expect(router.state.location.search).toBe('?location=loc_2')
	})
})

describe('ChooseLocation', () => {
	it('lists the locations and chooses one in a tap', async () => {
		rootData = makeRoot(3)
		const user = userEvent.setup()
		const router = renderSwitcher(<ChooseLocation />, '/acme/inventory/counts')
		await user.click(screen.getByRole('button', { name: /Branch 2/ }))
		expect(router.state.location.search).toBe('?location=loc_2')
	})
})
