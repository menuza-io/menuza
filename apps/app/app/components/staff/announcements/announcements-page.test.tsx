// @vitest-environment jsdom

import {
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StaffClientProvider } from '#app/components/staff/staff-client-provider.tsx'
import { renderStaff } from '#tests/staff-render.tsx'
import { AnnouncementsPage } from './announcements-page.tsx'

type Call = { method: string; url: string; body?: any }

const NOW = Date.UTC(2026, 2, 4, 18)
const view = (overrides: Record<string, unknown> = {}) => ({
	id: 'a1',
	title: 'New menu tomorrow',
	body: 'Read the specials card.',
	audience: 'everyone',
	audienceId: null,
	startsAt: NOW - 3_600_000,
	expiresAt: NOW + 2 * 86_400_000,
	createdAt: NOW - 3_600_000,
	withdrawnAt: null,
	state: 'live',
	recipients: 3,
	read: 1,
	...overrides,
})

function stub(options: { grants?: string[]; items?: unknown[] } = {}) {
	const calls: Call[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input)
			const method = init?.method ?? 'GET'
			if (url.includes('/staff/token')) {
				return Response.json({
					jwt: 'jwt',
					tenantApiUrl: 'https://us.tenant.test',
					scope: 'staff',
					grants: options.grants ?? ['read:staff:any', 'update:staff:any'],
					expiresAt: Date.now() + 600_000,
				})
			}
			calls.push({
				method,
				url,
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
			})
			if (url.includes('/announcements/a1/withdraw')) {
				return Response.json({
					announcement: view({ state: 'withdrawn', withdrawnAt: NOW }),
				})
			}
			if (url.includes('/announcements/a1')) {
				return Response.json({
					announcement: view(),
					recipients: [
						{
							staffId: 's2',
							firstName: 'Omar',
							lastName: 'Saleh',
							readAt: null,
							source: null,
						},
						{
							staffId: 's1',
							firstName: 'Rana',
							lastName: 'Khalid',
							readAt: NOW,
							source: 'schedule',
						},
					],
				})
			}
			if (url.includes('/announcements') && method === 'POST') {
				return Response.json({ announcement: view() }, { status: 201 })
			}
			if (url.includes('/announcements')) {
				return Response.json({ announcements: options.items ?? [view()] })
			}
			if (url.includes('/positions')) {
				return Response.json({
					positions: [
						{
							id: 'p1',
							name: 'Cook',
							nameAr: null,
							area: null,
							colorKey: 'neutral',
							tipEligible: false,
							archivedAt: null,
						},
					],
				})
			}
			return Response.json({})
		}),
	)
	return calls
}

function page() {
	return renderStaff(
		<StaffClientProvider orgSlug="acme">
			<AnnouncementsPage
				orgSlug="acme"
				scopes={[{ id: 'loc-1', name: 'Downtown' }]}
			/>
		</StaffClientProvider>,
	)
}

/** The page reloads its list after a change; let that finish before cleanup. */
async function settleReload(calls: Call[], after: (call: Call) => boolean) {
	await waitFor(() => {
		const index = calls.findIndex(after)
		expect(index).toBeGreaterThanOrEqual(0)
		expect(
			calls
				.slice(index + 1)
				.some((c) => c.method === 'GET' && c.url.includes('/announcements?')),
		).toBe(true)
	})
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

describe('announcements for managers', () => {
	it('lists what is showing, with how many read it', async () => {
		stub()
		page()
		expect(await screen.findByText('New menu tomorrow')).toBeTruthy()
		expect(screen.getByText('Everyone')).toBeTruthy()
		expect(screen.getByText('Showing')).toBeTruthy()
		expect(screen.getByText(/1 of 3 have read it/)).toBeTruthy()
	})

	it('opens an announcement from a real button, reachable by keyboard', async () => {
		stub()
		page()
		const open = await screen.findByRole('button', {
			name: 'New menu tomorrow',
		})
		open.focus()
		expect(open).toHaveFocus()
		fireEvent.click(open)
		expect(await screen.findByRole('dialog')).toBeTruthy()
	})

	it('shows who read it and who has not, and takes it down', async () => {
		const calls = stub()
		page()
		fireEvent.click(await screen.findByText('New menu tomorrow'))
		const dialog = await screen.findByRole('dialog')
		expect(await within(dialog).findByText('Omar Saleh')).toBeTruthy()
		expect(within(dialog).getByText('Rana Khalid')).toBeTruthy()
		expect(within(dialog).getByText('Not yet')).toBeTruthy()
		expect(within(dialog).getByText(/1 of 3 have read it/)).toBeTruthy()
		fireEvent.click(
			within(dialog).getByRole('button', { name: 'Take it down' }),
		)
		await waitFor(() =>
			expect(
				calls.some(
					(c) =>
						c.method === 'POST' && c.url.endsWith('/announcements/a1/withdraw'),
				),
			).toBe(true),
		)
		await settleReload(
			calls,
			(c) => c.method === 'POST' && c.url.endsWith('/withdraw'),
		)
	})

	it('writes one for everyone with an expiry date, as plain text', async () => {
		const calls = stub()
		page()
		fireEvent.click(
			await screen.findByRole('button', { name: 'New announcement' }),
		)
		const dialog = await screen.findByRole('dialog')
		const send = within(dialog).getByRole('button', {
			name: 'Send',
		}) as HTMLButtonElement
		expect(send).toBeDisabled()
		fireEvent.change(within(dialog).getByLabelText('Title'), {
			target: { value: 'Health inspection Friday' },
		})
		fireEvent.change(within(dialog).getByLabelText('Message'), {
			target: { value: '<b>Label everything</b>' },
		})
		fireEvent.change(within(dialog).getByLabelText('Stops showing after'), {
			target: {
				value: new Date(Date.now() + 30 * 86_400_000).toLocaleDateString(
					'en-CA',
				),
			},
		})
		expect(send).toBeEnabled()
		fireEvent.click(send)
		await waitFor(() =>
			expect(
				calls.some(
					(c) => c.method === 'POST' && c.url.endsWith('/announcements'),
				),
			).toBe(true),
		)
		const post = calls.find((c) => c.method === 'POST')!
		expect(post.body).toMatchObject({
			title: 'Health inspection Friday',
			body: '<b>Label everything</b>',
			audience: 'everyone',
		})
		expect(post.body.audienceId).toBeUndefined()
		expect(typeof post.body.expiresAt).toBe('number')
		await settleReload(calls, (c) => c.method === 'POST')
	})

	it('does not allow an expiry further out than the server accepts', async () => {
		stub()
		page()
		fireEvent.click(
			await screen.findByRole('button', { name: 'New announcement' }),
		)
		const dialog = await screen.findByRole('dialog')
		fireEvent.change(within(dialog).getByLabelText('Title'), {
			target: { value: 'Far away' },
		})
		fireEvent.change(within(dialog).getByLabelText('Message'), {
			target: { value: 'Words' },
		})
		fireEvent.change(within(dialog).getByLabelText('Stops showing after'), {
			target: { value: '2999-01-01' },
		})
		expect(within(dialog).getByRole('button', { name: 'Send' })).toBeDisabled()
	})

	it('says so, with a retry, when an announcement cannot be loaded', async () => {
		stub()
		const original = globalThis.fetch
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				if (String(input).includes('/announcements/a1')) {
					return Response.json({ error: 'not_found' }, { status: 404 })
				}
				return original(input, init)
			}),
		)
		page()
		fireEvent.click(await screen.findByText('New menu tomorrow'))
		const dialog = await screen.findByRole('dialog')
		expect(
			await within(dialog).findByText('We could not load this announcement.'),
		).toBeTruthy()
		expect(
			within(dialog).getByRole('button', { name: 'Try again' }),
		).toBeTruthy()
	})

	it('shows an access failure instead of the empty state when no token can be minted', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({ error: 'staffing_off' }, { status: 403 }),
			),
		)
		page()
		expect(
			await screen.findByText(/You cannot open announcements right now/),
		).toBeTruthy()
		expect(screen.queryByText('No announcements')).toBeNull()
	})

	it('offers no way to write without the roster grant', async () => {
		stub({ grants: ['read:staff:any'] })
		page()
		await screen.findByText('New menu tomorrow')
		expect(
			screen.queryByRole('button', { name: 'New announcement' }),
		).toBeNull()
	})

	it('says so when there is nothing yet', async () => {
		const calls = stub({ items: [] })
		page()
		expect(await screen.findByText('No announcements')).toBeTruthy()
		await waitFor(() =>
			expect(calls.some((c) => c.url.includes('/positions'))).toBe(true),
		)
	})
})
