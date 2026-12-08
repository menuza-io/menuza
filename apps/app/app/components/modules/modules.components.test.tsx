// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import {
	buildComparisonTable,
	MODULE_KEYS,
	type PlanModuleSet,
} from '@repo/common/modules'
import { SidebarProvider } from '@repo/ui/sidebar'
import {
	cleanup,
	fireEvent,
	render,
	screen,
} from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type ModuleCardView } from '#app/utils/modules/apps-view.server.ts'
import { ModuleCard } from './module-card.tsx'
import { ModuleLocks } from './module-locks.tsx'
import { PlanComparisonTable } from './plan-comparison-table.tsx'
import { UpgradeSheet } from './upgrade-sheet.tsx'

beforeEach(() => {
	i18n.load('en', {})
	i18n.activate('en')
	// jsdom has no matchMedia; the sidebar provider asks for one.
	window.matchMedia ??= ((query: string) => ({
		matches: false,
		media: query,
		addEventListener: () => {},
		removeEventListener: () => {},
		addListener: () => {},
		removeListener: () => {},
		onchange: null,
		dispatchEvent: () => false,
	})) as never
})
afterEach(cleanup)

const BASE: PlanModuleSet = {
	slug: 'base',
	name: 'Base',
	modules: ['discounts', 'qr_ordering'],
}
const PLUS: PlanModuleSet = {
	slug: 'plus',
	name: 'Plus',
	modules: [...MODULE_KEYS],
}

function view(overrides: Partial<ModuleCardView> = {}): ModuleCardView {
	return {
		key: 'loyalty',
		state: 'off',
		source: 'switched_off',
		readOnlyUntil: null,
		included: true,
		upgradePlan: null,
		subFeatures: [],
		...overrides,
	}
}

function renderWithRouter(
	element: React.ReactNode,
	path = '/acme/settings/apps',
) {
	const router = createMemoryRouter([{ path: '/:orgSlug/*', element }], {
		initialEntries: [path],
	})
	return render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	)
}

const noop = () => {}

/** Base UI marks a disabled switch with data and aria attributes. */
function isDisabled(element: HTMLElement) {
	return (
		element.hasAttribute('disabled') ||
		element.hasAttribute('data-disabled') ||
		element.getAttribute('aria-disabled') === 'true'
	)
}

describe('ModuleCard (#127)', () => {
	it('an in-plan module has a switch an admin can use', () => {
		const calls: Array<[string, boolean]> = []
		renderWithRouter(
			<ModuleCard
				orgSlug="acme"
				view={view()}
				canManage
				canManageBilling
				onToggle={(flag, enabled) => calls.push([flag, enabled])}
				pendingFlag={null}
				error={null}
			/>,
		)
		const toggle = screen.getByTestId('switch-loyalty')
		expect(isDisabled(toggle)).toBe(false)
		fireEvent.click(toggle)
		expect(calls).toEqual([['loyalty.enabled', true]])
	})

	it('a module not in the plan shows Upgrade naming the plan and opening billing with it selected', () => {
		renderWithRouter(
			<ModuleCard
				orgSlug="acme"
				view={view({
					source: 'not_in_plan',
					included: false,
					upgradePlan: { slug: 'plus', name: 'Plus' },
				})}
				canManage
				canManageBilling
				onToggle={noop}
				pendingFlag={null}
				error={null}
			/>,
		)
		const upgrade = screen.getByTestId('upgrade-loyalty')
		expect(upgrade.textContent).toContain('Plus')
		expect(upgrade.getAttribute('href')).toBe(
			'/acme/settings/billing?plan=plus&module=loyalty',
		)
		expect(screen.queryByTestId('switch-loyalty')).toBeNull()
	})

	it('a member without billing rights sees no upgrade button, only "Ask an owner to upgrade"', () => {
		renderWithRouter(
			<ModuleCard
				orgSlug="acme"
				view={view({
					source: 'not_in_plan',
					included: false,
					upgradePlan: { slug: 'plus', name: 'Plus' },
				})}
				canManage={false}
				canManageBilling={false}
				onToggle={noop}
				pendingFlag={null}
				error={null}
			/>,
		)
		expect(screen.queryByTestId('upgrade-loyalty')).toBeNull()
		expect(screen.queryByRole('link', { name: /upgrade/i })).toBeNull()
		expect(screen.getByTestId('ask-owner-loyalty').textContent).toBe(
			'Ask an owner to upgrade',
		)
	})

	it('shows "Set by Menuza" and locks the switch when Admin forced it', () => {
		renderWithRouter(
			<ModuleCard
				orgSlug="acme"
				view={view({ state: 'on', source: 'override_on' })}
				canManage
				canManageBilling
				onToggle={noop}
				pendingFlag={null}
				error={null}
			/>,
		)
		expect(screen.getByText('Set by Menuza')).toBeTruthy()
		expect(isDisabled(screen.getByTestId('switch-loyalty'))).toBe(true)
	})

	it('shows the date a read-only module switches off', () => {
		renderWithRouter(
			<ModuleCard
				orgSlug="acme"
				view={view({
					state: 'read_only',
					source: 'read_only',
					included: false,
					readOnlyUntil: '2027-01-15T00:00:00.000Z',
				})}
				canManage
				canManageBilling
				onToggle={noop}
				pendingFlag={null}
				error={null}
			/>,
		)
		const note = screen.getByTestId('read-only-note')
		expect(note.textContent).toMatch(/2027/)
		expect(note.textContent).toMatch(/Nothing is deleted/)
	})

	it('sub-features appear under a module that is on', () => {
		renderWithRouter(
			<ModuleCard
				orgSlug="acme"
				view={view({
					key: 'reservations',
					state: 'on',
					source: 'plan',
					subFeatures: [
						{
							flag: 'reservations.waitlist',
							state: 'off',
							source: 'switched_off',
						},
						{ flag: 'reservations.online', state: 'on', source: 'plan' },
					],
				})}
				canManage
				canManageBilling
				onToggle={noop}
				pendingFlag={null}
				error={null}
			/>,
		)
		expect(screen.getByTestId('switch-reservations.waitlist')).toBeTruthy()
		expect(screen.getByText('Waitlist')).toBeTruthy()
	})
})

describe('PlanComparisonTable (#127)', () => {
	it('lists every module as a row and every plan as a column', () => {
		renderWithRouter(
			<PlanComparisonTable
				table={buildComparisonTable([BASE, PLUS])}
				currentSlug="base"
			/>,
		)
		const table = screen.getByTestId('plan-comparison-table')
		const rows = table.querySelectorAll('tbody tr')
		expect(rows).toHaveLength(MODULE_KEYS.length)
		expect(table.querySelectorAll('thead th')).toHaveLength(3)
		const loyalty = table.querySelector('tr[data-module="loyalty"]')!
		const cells = loyalty.querySelectorAll('td[data-included]')
		expect([...cells].map((c) => c.getAttribute('data-included'))).toEqual([
			'false',
			'true',
		])
		expect(screen.getByText('Your plan')).toBeTruthy()
	})
})

describe('UpgradeSheet (#127)', () => {
	const common = {
		orgSlug: 'acme',
		module: {
			key: 'loyalty' as const,
			planSlug: 'plus' as const,
			planName: 'Plus',
		},
		comparison: buildComparisonTable([BASE, PLUS]),
		currentSlug: 'base' as const,
		onClose: noop,
	}

	it('opens billing with the plan selected for a member who can manage billing', () => {
		renderWithRouter(<UpgradeSheet {...common} canManageBilling />)
		expect(screen.getByTestId('upgrade-button').getAttribute('href')).toBe(
			'/acme/settings/billing?plan=plus&module=loyalty',
		)
		expect(screen.getByTestId('plan-comparison-table')).toBeTruthy()
	})

	it('shows "Ask an owner to upgrade" and no button to a member who cannot', () => {
		renderWithRouter(<UpgradeSheet {...common} canManageBilling={false} />)
		expect(screen.queryByTestId('upgrade-button')).toBeNull()
		expect(screen.getByTestId('ask-an-owner')).toBeTruthy()
	})

	it('renders the preview slot', () => {
		renderWithRouter(
			<UpgradeSheet
				{...common}
				canManageBilling
				preview={<div data-testid="slot" />}
			/>,
		)
		expect(screen.getByTestId('slot')).toBeTruthy()
	})
})

describe('ModuleLocks (#127)', () => {
	function renderLocks(payload: unknown) {
		const router = createMemoryRouter(
			[
				{
					path: '/:orgSlug/module-locks',
					loader: () => Response.json(payload),
				},
				{
					path: '/:orgSlug/*',
					element: (
						<SidebarProvider>
							<ModuleLocks orgSlug="acme" />
						</SidebarProvider>
					),
				},
			],
			{ initialEntries: ['/acme/orders'] },
		)
		return render(
			<I18nProvider i18n={i18n}>
				<RouterProvider router={router} />
			</I18nProvider>,
		)
	}

	it('shows a lock only once the plan has loaded, and opens one upgrade sheet', async () => {
		renderLocks({
			locks: [
				{
					key: 'loyalty',
					label: 'Loyalty rewards',
					planSlug: 'plus',
					planName: 'Plus',
				},
			],
			comparison: buildComparisonTable([BASE, PLUS]),
			currentSlug: 'base',
			canManageBilling: false,
		})
		// Nothing before the plan arrives.
		expect(screen.queryByTestId('module-locks')).toBeNull()
		const lock = await screen.findByTestId('lock-loyalty')
		expect(screen.getByText('Not on your plan')).toBeTruthy()
		fireEvent.click(lock)
		expect(await screen.findByTestId('ask-an-owner')).toBeTruthy()
		expect(screen.queryByTestId('upgrade-button')).toBeNull()
	})

	it('shows nothing when the plan has nothing locked', async () => {
		renderLocks({
			locks: [],
			comparison: null,
			currentSlug: 'plus',
			canManageBilling: true,
		})
		await new Promise((resolve) => setTimeout(resolve, 50))
		expect(screen.queryByTestId('module-locks')).toBeNull()
	})
})
