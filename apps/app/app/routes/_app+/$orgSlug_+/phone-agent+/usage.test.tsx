// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./usage.server.ts', () => ({
	loader: () => null,
	action: () => null,
}))

const base = {
	periodKey: '2026-11',
	final: false,
	calls: 14,
	minutesUsed: 118,
	minutesIncluded: 100,
	minutesExtra: 18,
	extraMinuteMinor: 15,
	estimatedCostMinor: 270,
	currency: 'USD',
	projectedMinutes: 236,
	projectedExtraMinutes: 136,
	projectedCostMinor: 2040,
	percentUsed: 1.18,
	locations: [
		{ locationKey: 'loc_a', calls: 9, minutes: 80 },
		{ locationKey: '', calls: 5, minutes: 38 },
	],
	daily: [
		{ day: '2026-11-01', calls: 4, minutes: 40 },
		{ day: '2026-11-02', calls: 10, minutes: 78 },
	],
	resetsAt: Date.UTC(2026, 11, 1),
}

async function renderPage(
	overrides: {
		summary?: Partial<typeof base>
		guards?: {
			alertPercent: number | null
			capEnabled: boolean
			capMinutes: number | null
		}
		actionResult?: unknown
	} = {},
) {
	vi.resetModules()
	const { default: Page } = await import('./usage.tsx')
	// What the server holds: a save changes it, and the page then reads it back.
	let guards = overrides.guards ?? {
		alertPercent: null as number | null,
		capEnabled: false,
		capMinutes: null as number | null,
	}
	const action = vi
		.fn()
		.mockImplementation(async (body: { settings: typeof guards }) => {
			guards = body.settings
			return overrides.actionResult ?? { ok: true }
		})
	const router = createMemoryRouter(
		[
			{
				path: '/:orgSlug/phone-agent/usage',
				Component: Page,
				loader: () => ({
					summary: { ...base, ...overrides.summary },
					locationNames: { loc_a: 'Downtown' },
					planName: 'basic',
					guards,
					syncedAt: null,
					regionSupported: true,
				}),
				action: async ({ request }) => action(await request.json()),
				HydrateFallback: () => null,
			},
		],
		{ initialEntries: ['/acme/phone-agent/usage'] },
	)
	render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	)
	await screen.findByText('Minutes used')
	return { action }
}

describe('Usage page (#308)', () => {
	beforeEach(() => {
		i18n.loadAndActivate({ locale: 'en', messages: {} })
	})
	afterEach(() => cleanup())

	it('shows minutes used, included and extra, with an estimated cost', async () => {
		await renderPage()
		expect(screen.getByText('118')).toBeTruthy()
		expect(screen.getByText('Extra minutes')).toBeTruthy()
		expect(screen.getByText('18')).toBeTruthy()
		expect(screen.getByText('Extra usage cost (estimated)')).toBeTruthy()
		expect(screen.getByText('$2.70')).toBeTruthy()
		expect(screen.getByText(/14 calls, 100 included/)).toBeTruthy()
	})

	it('labels the figures as an estimate until the month closes, and says when it closes', async () => {
		await renderPage()
		expect(screen.getByText('Estimated')).toBeTruthy()
		expect(screen.getByText(/estimates until the month closes/)).toBeTruthy()
		expect(screen.getByText('Projected month end')).toBeTruthy()
		expect(screen.getByText('236')).toBeTruthy()
	})

	it('is final once the month is closed, with no projection', async () => {
		cleanup()
		await renderPage({ summary: { final: true } })
		expect(screen.getByText('Final')).toBeTruthy()
		expect(screen.queryByText('Estimated')).toBeNull()
		expect(screen.queryByText('Projected month end')).toBeNull()
		expect(screen.getByText('Extra usage cost')).toBeTruthy()
	})

	it('lists the locations and the days, with no caller or transcript anywhere', async () => {
		await renderPage()
		const rows = screen
			.getAllByTestId('usage-location')
			.map((row) => row.textContent)
		expect(rows[0]).toContain('Downtown')
		expect(rows[0]).toContain('80 minutes, 9 calls')
		expect(rows[1]).toContain('Not tied to a location')
		expect(
			screen.getByRole('img', {
				name: 'Minutes of phone agent use per day this month',
			}),
		).toBeTruthy()
		const text = document.body.textContent ?? ''
		expect(text).not.toMatch(/\+1|transcript|caller/i)
	})

	it('saves a spending alert and a cap', async () => {
		const user = userEvent.setup()
		const { action } = await renderPage()
		const save = screen.getByRole('button', { name: 'Save' })
		expect(save).toBeDisabled()
		await user.click(screen.getByLabelText('Spending alert'))
		await user.click(
			await screen.findByRole('option', {
				name: /Tell me at 80% of my included minutes/,
			}),
		)
		await user.click(
			screen.getByRole('switch', {
				name: 'Stop answering with AI at my limit',
			}),
		)
		await user.type(screen.getByLabelText('Limit in minutes per month'), '150')
		await user.click(save)
		await waitFor(() =>
			expect(action).toHaveBeenCalledWith({
				intent: 'save-usage-settings',
				settings: { alertPercent: 80, capEnabled: true, capMinutes: 150 },
			}),
		)
		expect(await screen.findByText('Saved')).toBeTruthy()
	})

	it('shows the saved cap, and does not save a limit that is not a whole number', async () => {
		const user = userEvent.setup()
		await renderPage({
			guards: { alertPercent: 90, capEnabled: true, capMinutes: 200 },
		})
		const limit = screen.getByLabelText('Limit in minutes per month')
		expect(limit).toHaveValue(200)
		await user.clear(limit)
		await user.type(limit, '0')
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
	})
})
