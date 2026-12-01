// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import {
	cleanup,
	render,
	screen,
	waitFor,
	within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandMenu } from './command-menu.tsx'

const REGION = 'https://region.test'

const rootData = {
	activeLocationId: 'all',
	userOrganizations: {
		currentOrganization: {
			organization: { id: 'org_1', slug: 'acme' },
			organizationRole: { id: 'org_role_admin', permissions: [] },
		},
	},
}

vi.mock('react-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useRouteLoaderData: () => rootData,
}))

type Handler = (
	url: URL,
	init: RequestInit | undefined,
) => Response | Promise<Response>
let handlers: { token: Handler; region: Handler; menu: Handler }
let calls: Array<{ url: string; init?: RequestInit }>

const order = {
	id: 'ord_1',
	number: 'A-101',
	status: 'completed',
	fulfillment: 'pickup',
	createdAt: 1_700_000_000_000,
	currency: 'USD',
	totalCents: 2400,
	contactName: 'Vera Signed',
	locationId: 'loc_a',
	isTest: false,
	dishes: ['Chicken burrito', 'Quesadilla'],
	moreDishes: 2,
}
const guest = {
	key: 'c_cus_v',
	name: 'Vera Signed',
	phone: '+14155550101',
	email: 'vera@example.com',
	orderCount: 3,
	lastOrderAt: 1_700_000_000_000,
}
const emptyMenu = () => ({
	groups: Object.fromEntries(
		['dishes', 'categories', 'menus', 'optionGroups', 'options'].map((kind) => [
			kind,
			{ total: 0, items: [] },
		]),
	),
})

beforeEach(() => {
	calls = []
	handlers = {
		token: () => Response.json({ jwt: 'jwt.test', tenantApiUrl: REGION }),
		region: () =>
			Response.json({
				ok: true,
				results: {
					orders: { total: 1, items: [order] },
					guests: { total: 1, items: [guest] },
				},
			}),
		menu: () => Response.json(emptyMenu()),
	}
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(
				typeof input === 'string' || input instanceof URL
					? input.toString()
					: input.url,
				'https://app.test',
			)
			calls.push({ url: url.toString(), init })
			if (url.pathname === '/acme/search-token')
				return handlers.token(url, init)
			if (url.origin === REGION) return handlers.region(url, init)
			if (url.pathname === '/resources/search-menu')
				return handlers.menu(url, init)
			return Response.json({})
		}),
	)
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	)
	Element.prototype.scrollIntoView = vi.fn()
	window.localStorage.clear()
})

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

function renderMenu() {
	i18n.load('en', {})
	i18n.activate('en')
	const router = createMemoryRouter(
		[
			{
				path: '*',
				element: <CommandMenu open onOpenChange={() => {}} />,
			},
			{ path: '/api/onboarding/complete-step', action: () => null },
		],
		{ initialEntries: ['/acme'] },
	)
	render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	)
	return router
}

const regionCalls = () => calls.filter((call) => call.url.startsWith(REGION))
const menuCalls = () =>
	calls.filter((call) => call.url.includes('/resources/search-menu'))

describe('command menu record search (#225)', () => {
	it("a guest's phone finds the guest and their recent orders, and the text never reaches the App", async () => {
		const user = userEvent.setup()
		renderMenu()
		await user.type(await screen.findByRole('combobox'), '5550101')

		const guests = await screen.findByTestId('search-group-guests')
		expect(within(guests).getByRole('option', { name: /Vera Signed/ })).toBeTruthy()
		expect(within(guests).getByText(/3 orders/)).toBeTruthy()
		const orders = screen.getByTestId('search-group-orders')
		expect(within(orders).getByText('#A-101')).toBeTruthy()
		// The dishes sit on the order row, "+2" for the rest.
		expect(within(orders).getByText(/\+2/)).toBeTruthy()

		// The region got the text, with the member's own token.
		const region = regionCalls()
		expect(region.length).toBeGreaterThan(0)
		expect(region[0]!.url).toContain('/operator/search?q=5550101')
		expect(new Headers(region[0]!.init?.headers).get('Authorization')).toBe(
			'Bearer jwt.test',
		)
		// The App never saw it: no same-origin request carries the typed text
		// (phone-like text is not even sent to its menu search).
		expect(menuCalls()).toHaveLength(0)
		for (const call of calls.filter((c) => !c.url.startsWith(REGION))) {
			expect(call.url).not.toContain('5550101')
			expect(String(call.init?.body ?? '')).not.toContain('5550101')
		}
	})

	it('a typed email is also kept away from the App', async () => {
		const user = userEvent.setup()
		renderMenu()
		await user.type(await screen.findByRole('combobox'), 'vera@example.com')
		await screen.findByTestId('search-group-guests')
		expect(menuCalls()).toHaveLength(0)
	})

	it('a dish name opens the dish editor', async () => {
		handlers.menu = () =>
			Response.json({
				groups: {
					...emptyMenu().groups,
					dishes: {
						total: 1,
						items: [{ id: 'it_9', name: 'Chicken burrito' }],
					},
				},
			})
		handlers.region = () =>
			Response.json({
				ok: true,
				results: {
					orders: { total: 0, items: [] },
					guests: { total: 0, items: [] },
				},
			})
		const user = userEvent.setup()
		const router = renderMenu()
		await user.type(await screen.findByRole('combobox'), 'burrito')

		const dishes = await screen.findByTestId('search-group-dishes')
		await user.click(
			within(dishes).getByRole('option', { name: /Chicken burrito/ }),
		)
		expect(router.state.location.pathname).toBe('/acme/menu/items/it_9')
	})

	it('shows no guest group to a member without the customer grant', async () => {
		handlers.region = () =>
			Response.json({
				ok: true,
				results: { orders: { total: 1, items: [order] } },
			})
		const user = userEvent.setup()
		renderMenu()
		await user.type(await screen.findByRole('combobox'), 'vera')
		await screen.findByTestId('search-group-orders')
		expect(screen.queryByTestId('search-group-guests')).toBeNull()
		expect(screen.queryByText('Guests')).toBeNull()
	})

	it('shows no regional group at all when the member has neither grant', async () => {
		handlers.token = () => new Response('Forbidden', { status: 403 })
		const user = userEvent.setup()
		renderMenu()
		await user.type(await screen.findByRole('combobox'), 'burrito')
		await waitFor(() => expect(menuCalls().length).toBeGreaterThan(0))
		expect(screen.queryByTestId('search-group-orders')).toBeNull()
		expect(screen.queryByTestId('search-group-guests')).toBeNull()
		expect(screen.queryByText("Couldn't search right now")).toBeNull()
	})

	it('keeps menu results and says "Couldn\'t search right now" when the region is unreachable', async () => {
		handlers.region = () => {
			throw new TypeError('Failed to fetch')
		}
		handlers.menu = () =>
			Response.json({
				groups: {
					...emptyMenu().groups,
					dishes: {
						total: 1,
						items: [{ id: 'it_9', name: 'Chicken burrito' }],
					},
				},
			})
		const user = userEvent.setup()
		renderMenu()
		await user.type(await screen.findByRole('combobox'), 'burrito')

		await screen.findByTestId('search-group-dishes')
		const errors = await screen.findAllByTestId('search-group-error')
		expect(errors).toHaveLength(2)
	})

	it('starts at two characters, debounces and cancels the previous request', async () => {
		const signals: AbortSignal[] = []
		handlers.menu = (_url, init) => {
			signals.push(init!.signal!)
			return new Promise<Response>((resolve, reject) => {
				init!.signal!.addEventListener('abort', () =>
					reject(new DOMException('aborted', 'AbortError')),
				)
				void resolve
			})
		}
		const user = userEvent.setup({ delay: null })
		renderMenu()
		const input = await screen.findByRole('combobox')

		await user.type(input, 'b')
		await new Promise((resolve) => setTimeout(resolve, 400))
		expect(menuCalls()).toHaveLength(0)

		await user.type(input, 'ur')
		await waitFor(() => expect(menuCalls()).toHaveLength(1), { timeout: 2000 })
		expect(menuCalls()[0]!.url).toContain('q=bur')

		await user.type(input, 'rito')
		await waitFor(() => expect(menuCalls()).toHaveLength(2), { timeout: 2000 })
		// Fast typing sent once per pause, never once per key.
		expect(menuCalls()[1]!.url).toContain('q=burrito')
		// The older request was cancelled when the text changed.
		expect(signals[0]!.aborted).toBe(true)
	})

	it('groups by type with a count chip that filters the list, and offers show more', async () => {
		handlers.region = () =>
			Response.json({
				ok: true,
				results: {
					orders: { total: 12, items: [order] },
					guests: { total: 1, items: [guest] },
				},
			})
		handlers.menu = () =>
			Response.json({
				groups: {
					...emptyMenu().groups,
					dishes: {
						total: 1,
						items: [{ id: 'it_9', name: 'Chicken burrito' }],
					},
				},
			})
		const user = userEvent.setup()
		const router = renderMenu()
		await user.type(await screen.findByRole('combobox'), 'vera')

		const chips = await screen.findByTestId('search-chips')
		expect(
			within(chips).getByRole('button', { name: /Orders 12/ }),
		).toBeTruthy()
		expect(within(chips).getByRole('button', { name: /Guests 1/ })).toBeTruthy()
		expect(within(chips).getByRole('button', { name: /Dishes 1/ })).toBeTruthy()

		await user.click(within(chips).getByRole('button', { name: /Guests 1/ }))
		expect(screen.getByTestId('search-group-guests')).toBeTruthy()
		expect(screen.queryByTestId('search-group-orders')).toBeNull()
		expect(screen.queryByTestId('search-group-dishes')).toBeNull()

		await user.click(within(chips).getByRole('button', { name: /Guests 1/ }))
		await user.click(await screen.findByText('Show all 12 orders'))
		// The text rides in the fragment, which never reaches the server.
		expect(router.state.location.pathname).toBe('/acme/orders')
		expect(router.state.location.search).toBe('?tab=history')
		expect(router.state.location.hash).toBe('#q=vera')
	})

	it('bolds the matching text', async () => {
		const user = userEvent.setup()
		renderMenu()
		await user.type(await screen.findByRole('combobox'), 'vera')
		const guests = await screen.findByTestId('search-group-guests')
		const bold = guests.querySelector('strong')
		expect(bold?.textContent?.toLowerCase()).toBe('vera')
	})

	it('shows recently opened records when the box is empty', async () => {
		const user = userEvent.setup()
		renderMenu()
		await user.type(await screen.findByRole('combobox'), 'vera')
		const guests = await screen.findByTestId('search-group-guests')
		await user.click(
			within(guests).getByRole('option', { name: /Vera Signed/ }),
		)

		cleanup()
		renderMenu()
		await screen.findByRole('combobox')
		const recent = await screen.findByTestId('recent-group')
		expect(within(recent).getByText('Vera Signed')).toBeTruthy()
	})

	it('narrows the regional search to the active location', async () => {
		rootData.activeLocationId = 'loc_a'
		try {
			const user = userEvent.setup()
			renderMenu()
			await user.type(await screen.findByRole('combobox'), 'vera')
			await screen.findByTestId('search-group-guests')
			expect(regionCalls()[0]!.url).toContain('locationId=loc_a')
		} finally {
			rootData.activeLocationId = 'all'
		}
	})
})
