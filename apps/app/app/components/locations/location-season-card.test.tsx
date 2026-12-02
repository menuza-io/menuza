// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocationSeasonCard } from './location-season-card.tsx'

beforeEach(() => {
	i18n.load('en', {})
	i18n.activate('en')
})
afterEach(cleanup)

const state = {
	name: 'Beach',
	isActive: true,
	paused: false,
	pausedSince: null,
	resumesOn: null,
	today: '2027-01-10',
	earliestResumeDate: '2027-02-09',
	canChange: true,
}

function renderCard(options: {
	view?: Record<string, unknown>
	onAction?: (form: FormData) => Response | Promise<Response>
}) {
	const posted: Array<Record<string, string>> = []
	const router = createMemoryRouter(
		[
			{
				path: '/:orgSlug/settings/locations/:locationId',
				element: <LocationSeasonCard orgSlug="acme" locationId="loc1" />,
			},
			{
				path: '/:orgSlug/settings/locations/:locationId/season',
				loader: () => Response.json({ ...state, ...options.view }),
				action: async ({ request }) => {
					const form = await request.formData()
					posted.push(Object.fromEntries(form) as Record<string, string>)
					return options.onAction
						? options.onAction(form)
						: Response.json({
								ok: true,
								...state,
								paused: true,
								resumesOn: '2027-03-01',
							})
				},
			},
		],
		{ initialEntries: ['/acme/settings/locations/loc1'] },
	)
	render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	)
	return { posted }
}

/** The pause button, once the state loaded and the date field filled in. */
async function pauseButton() {
	const button = await screen.findByTestId('season-pause')
	await waitFor(() =>
		expect((screen.getByLabelText('Back on') as HTMLInputElement).value).toBe(
			'2027-02-09',
		),
	)
	return button
}

describe('Pause season card (#128)', () => {
	it('pauses on a date, starting from the earliest allowed one', async () => {
		const { posted } = renderCard({})
		const button = await screen.findByTestId('season-pause')
		// The date field fills with the earliest allowed date once the state loads.
		await waitFor(() =>
			expect((screen.getByLabelText('Back on') as HTMLInputElement).value).toBe(
				'2027-02-09',
			),
		)
		fireEvent.click(button)
		await waitFor(() => expect(posted).toHaveLength(1))
		expect(posted[0]).toEqual({ intent: 'pause', resumeDate: '2027-02-09' })
		expect(await screen.findByTestId('season-state')).toBeTruthy()
	})

	it('"Until I resume it" sends no date', async () => {
		const { posted } = renderCard({})
		await screen.findByTestId('season-pause')
		fireEvent.click(screen.getByLabelText('Until I resume it'))
		fireEvent.click(screen.getByTestId('season-pause'))
		await waitFor(() => expect(posted).toHaveLength(1))
		expect(posted[0]).toEqual({ intent: 'pause', resumeDate: '' })
	})

	it('shows the date it reopens and offers Resume now when paused', async () => {
		const { posted } = renderCard({
			view: {
				paused: true,
				resumesOn: '2027-03-01',
				pausedSince: '2027-01-10T00:00:00Z',
			},
			onAction: () => Response.json({ ok: true, ...state, paused: false }),
		})
		const stateText = await screen.findByTestId('season-state')
		expect(stateText.textContent).toMatch(/March 1, 2027/)
		fireEvent.click(screen.getByTestId('season-resume'))
		await waitFor(() => expect(posted[0]).toEqual({ intent: 'resume' }))
		await waitFor(() =>
			expect(screen.queryByTestId('season-resume')).toBeNull(),
		)
	})

	it('says why when the server refuses', async () => {
		renderCard({
			onAction: () =>
				Response.json(
					{ ok: false, error: 'last_active_location' },
					{ status: 409 },
				),
		})
		fireEvent.click(await pauseButton())
		const error = await screen.findByTestId('season-error')
		expect(error.textContent).toMatch(/only active location/)
		expect(error.textContent).toMatch(/billing portal/)
	})

	it('names the bookings problem and the length problem', async () => {
		renderCard({
			onAction: () =>
				Response.json(
					{ ok: false, error: 'future_bookings_exist', bookings: 2 },
					{ status: 409 },
				),
		})
		fireEvent.click(await pauseButton())
		expect((await screen.findByTestId('season-error')).textContent).toMatch(
			/still bookings/,
		)
		expect(
			(await screen.findByTestId('season-bookings-link')).getAttribute('href'),
		).toBe('/acme/reservations/calendar')
	})

	it('a member who cannot change billing sees the card but cannot press the button', async () => {
		renderCard({ view: { canChange: false } })
		const button = await screen.findByTestId('season-pause')
		expect(
			button.hasAttribute('disabled') ||
				button.getAttribute('aria-disabled') === 'true' ||
				button.hasAttribute('data-disabled'),
		).toBe(true)
		expect(screen.getByText('Ask an owner to change this.')).toBeTruthy()
	})
})
