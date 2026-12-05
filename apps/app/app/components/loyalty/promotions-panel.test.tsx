// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderStaff } from '#tests/staff-render.tsx'
import {
	fromLocalInput,
	multiplierToBp,
	PromotionsPanel,
	toLocalInput,
} from './promotions-panel.tsx'

type Call = { method: string; url: string; body?: any }

const PROMO = {
	id: 'promo-12345678',
	name: 'Happy hour',
	kind: 'multiplier',
	value: 20000,
	startsAt: null,
	endsAt: null,
	enabled: true,
	maxPoints: null,
	createdAt: 1,
	updatedAt: 1,
}

function stub(
	options: {
		list?: () => Response
		save?: (method: string, body: any) => Response
		remove?: () => Response
	} = {},
) {
	const calls: Call[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input)
			const method = init?.method ?? 'GET'
			const body: any = init?.body ? JSON.parse(String(init.body)) : undefined
			calls.push({ method, url, body })
			if (method === 'DELETE') {
				return options.remove?.() ?? Response.json({ deleted: true })
			}
			if (method === 'POST' || method === 'PUT') {
				return (
					options.save?.(method, body) ??
					Response.json({ promotion: { ...PROMO, ...body } })
				)
			}
			return options.list?.() ?? Response.json({ promotions: [PROMO] })
		}),
	)
	return calls
}

const props = {
	request: (route: string, init?: RequestInit) =>
		fetch(`https://us.tenant.test/operator/loyalty${route}`, init),
	canUpdate: true,
	unitName: 'points',
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

const writes = (calls: Call[]) =>
	calls.filter((c) => ['POST', 'PUT', 'DELETE'].includes(c.method))

const empty = () => Response.json({ promotions: [] })

async function openAdd() {
	fireEvent.click(await screen.findByRole('button', { name: 'Add promotion' }))
	return screen.findByLabelText('Name')
}

describe('promotion helpers', () => {
	it('turns a typed multiplier into basis points and refuses anything else', () => {
		expect(multiplierToBp('2')).toBe(20000)
		expect(multiplierToBp('1.5x')).toBe(15000)
		expect(multiplierToBp('1.25')).toBe(12500)
		for (const bad of ['', 'abc', '1e3', '-2', '1.234', '100']) {
			expect(Number.isNaN(multiplierToBp(bad))).toBe(true)
		}
	})

	it('round-trips datetime-local text and flags invalid input', () => {
		const at = new Date(2026, 5, 1, 9, 30).getTime()
		expect(toLocalInput(at)).toBe('2026-06-01T09:30')
		expect(fromLocalInput('2026-06-01T09:30')).toBe(at)
		expect(fromLocalInput('')).toBeNull()
		expect(Number.isNaN(fromLocalInput('tomorrow'))).toBe(true)
		expect(toLocalInput(null)).toBe('')
	})
})

describe('PromotionsPanel', () => {
	it('lists promotions with their offer and state', async () => {
		stub()
		renderStaff(<PromotionsPanel {...props} />)
		expect(await screen.findByText('Happy hour')).toBeTruthy()
		expect(screen.getByText('2x')).toBeTruthy()
		expect(screen.getByText('Live')).toBeTruthy()
		expect(screen.getByText('Always')).toBeTruthy()
	})

	it('says so when the list cannot load, and offers a retry', async () => {
		stub({ list: () => new Response('{}', { status: 500 }) })
		renderStaff(<PromotionsPanel {...props} />)
		expect(await screen.findByText(/could not be loaded/)).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
	})

	it('shows field errors with aria and focus, and saves nothing', async () => {
		const calls = stub({ list: empty })
		renderStaff(<PromotionsPanel {...props} />)
		const name = await openAdd()
		fireEvent.click(screen.getByRole('button', { name: 'Save promotion' }))
		await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'))
		expect(name).toHaveFocus()
		fireEvent.change(name, { target: { value: 'Double' } })
		fireEvent.change(screen.getByLabelText('Multiplier'), {
			target: { value: '1' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save promotion' }))
		await waitFor(() =>
			expect(
				screen.getByLabelText('Multiplier').getAttribute('aria-invalid'),
			).toBe('true'),
		)
		expect(screen.getByLabelText('Multiplier')).toHaveFocus()
		expect(writes(calls)).toHaveLength(0)
	})

	it('creates a promotion with a client id and basis points', async () => {
		const calls = stub({ list: empty })
		renderStaff(<PromotionsPanel {...props} />)
		fireEvent.change(await openAdd(), { target: { value: ' Double ' } })
		fireEvent.change(screen.getByLabelText('Multiplier'), {
			target: { value: '2' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save promotion' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		const post = writes(calls)[0]!
		expect(post.method).toBe('POST')
		expect(post.body).toMatchObject({
			name: 'Double',
			kind: 'multiplier',
			value: 20000,
			startsAt: null,
			endsAt: null,
			enabled: true,
			maxPoints: null,
		})
		expect(post.body.id).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
	})

	it('deletes only after a confirming second click', async () => {
		const calls = stub()
		renderStaff(<PromotionsPanel {...props} />)
		fireEvent.click(
			await screen.findByRole('button', { name: 'Edit Happy hour' }),
		)
		expect(await screen.findByDisplayValue('Happy hour')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
		expect(writes(calls)).toHaveLength(0)
		fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]).toMatchObject({
			method: 'DELETE',
			url: expect.stringContaining('/promotions/promo-12345678'),
		})
	})

	it('names the time zone, announces the delete confirmation and ties date errors to the field', async () => {
		stub({ list: empty })
		renderStaff(<PromotionsPanel {...props} />)
		await openAdd()
		const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
		expect(
			screen.getByLabelText(new RegExp(`^Ends \\(${zone}\\)`)),
		).toBeTruthy()
		fireEvent.change(
			screen.getByLabelText(new RegExp(`^Starts \\(${zone}\\)`)),
			{
				target: { value: '2026-06-02T10:00' },
			},
		)
		fireEvent.change(screen.getByLabelText(new RegExp(`^Ends \\(${zone}\\)`)), {
			target: { value: '2026-06-01T10:00' },
		})
		fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'X' } })
		fireEvent.change(screen.getByLabelText('Multiplier'), {
			target: { value: '2' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save promotion' }))
		const ends = screen.getByLabelText(new RegExp(`^Ends \\(${zone}\\)`))
		await waitFor(() => expect(ends.getAttribute('aria-invalid')).toBe('true'))
		expect(ends.getAttribute('aria-describedby')).toMatch(/error/)
	})

	it('announces and resets the delete confirmation', async () => {
		stub()
		renderStaff(<PromotionsPanel {...props} />)
		fireEvent.click(
			await screen.findByRole('button', { name: 'Edit Happy hour' }),
		)
		const del = await screen.findByRole('button', { name: 'Delete' })
		fireEvent.click(del)
		expect(await screen.findByText(/Press Confirm delete/)).toBeTruthy()
		fireEvent.blur(screen.getByRole('button', { name: 'Confirm delete' }))
		expect(await screen.findByRole('button', { name: 'Delete' })).toBeTruthy()
		expect(screen.queryByText(/Press Confirm delete/)).toBeNull()
	})

	it('keeps the dialog open with a message when a save fails', async () => {
		stub({
			save: () => Response.json({ error: 'promotion_limit' }, { status: 409 }),
			list: empty,
		})
		renderStaff(<PromotionsPanel {...props} />)
		fireEvent.change(await openAdd(), { target: { value: 'Double' } })
		fireEvent.change(screen.getByLabelText('Multiplier'), {
			target: { value: '2' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save promotion' }))
		expect(await screen.findByText(/promotion list is full/)).toBeTruthy()
		expect(screen.getByDisplayValue('Double')).toBeTruthy()
	})

	it('is read only without update permission', async () => {
		stub()
		renderStaff(<PromotionsPanel {...props} canUpdate={false} />)
		await screen.findByText('Happy hour')
		expect(screen.queryByRole('button', { name: 'Add promotion' })).toBeNull()
		expect(screen.queryByRole('button', { name: 'Edit Happy hour' })).toBeNull()
	})
})

describe('PromotionsPanel server render', () => {
	it("names no zone on the server (it is not the visitor's), and the browser zone after mount", async () => {
		i18n.load('en', {})
		i18n.activate('en')
		const html = renderToString(
			<I18nProvider i18n={i18n}>
				<PromotionsPanel {...props} />
			</I18nProvider>,
		)
		const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
		expect(html).toContain('Times use your browser')
		expect(html).not.toContain(zone)
		stub()
		renderStaff(<PromotionsPanel {...props} />)
		expect(await screen.findByText(`(${zone})`)).toBeTruthy()
	})
})
