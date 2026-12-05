// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderStaff } from '#tests/staff-render.tsx'
import { TiersPanel } from './tiers-panel.tsx'

type Call = { method: string; url: string; body?: any }

const SILVER = {
	id: 't1',
	name: 'Silver',
	threshold: 100,
	multiplierBp: 15_000,
}

function stub(
	options: {
		tiers?: unknown[]
		months?: number | null
		failTiers?: boolean
		saveTiers?: (body: any) => Response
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
			if (url.endsWith('/tiers')) {
				if (method === 'PUT') {
					return (
						options.saveTiers?.(body) ??
						Response.json({
							tiers: [...body.tiers]
								.sort((a: any, b: any) => a.threshold - b.threshold)
								.map((tier: any, index: number) => ({
									id: `n${index}`,
									...tier,
								})),
						})
					)
				}
				if (options.failTiers) return new Response('{}', { status: 500 })
				return Response.json({ tiers: options.tiers ?? [SILVER] })
			}
			if (url.endsWith('/expiry')) {
				if (method === 'PUT') return Response.json({ expiry: body })
				return Response.json({ expiry: { months: options.months ?? null } })
			}
			return new Response('{}', { status: 404 })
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

const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT')

describe('TiersPanel', () => {
	it('shows the saved tiers with the multiplier as a decimal', async () => {
		stub()
		renderStaff(<TiersPanel {...props} />)
		expect(await screen.findByDisplayValue('Silver')).toBeTruthy()
		expect(screen.getByDisplayValue('100')).toBeTruthy()
		expect(screen.getByDisplayValue('1.5')).toBeTruthy()
	})

	it('saves tiers in basis points and shows what the server stored', async () => {
		const calls = stub({ tiers: [] })
		renderStaff(<TiersPanel {...props} />)
		await screen.findByText(/No tiers yet/)
		fireEvent.click(screen.getByRole('button', { name: 'Add tier' }))
		fireEvent.change(screen.getByLabelText(/Tier 1 name/), {
			target: { value: ' Gold ' },
		})
		fireEvent.change(screen.getByLabelText(/Lifetime points needed/), {
			target: { value: '500' },
		})
		fireEvent.change(screen.getByLabelText(/Earn multiplier/), {
			target: { value: '2.25' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save tiers' }))
		await waitFor(() => expect(puts(calls)).toHaveLength(1))
		expect(puts(calls)[0]?.body).toEqual({
			tiers: [{ name: 'Gold', threshold: 500, multiplierBp: 22_500 }],
		})
		// The form is rewritten from the saved answer (trimmed name).
		expect(await screen.findByDisplayValue('Gold')).toBeTruthy()
		expect(screen.getByDisplayValue('2.25')).toBeTruthy()
	})

	it('tells the page after a tier save and locks the inputs while saving', async () => {
		let release: () => void = () => {}
		const gate = new Promise<void>((resolve) => (release = resolve))
		const calls = stub({ tiers: [SILVER] })
		const base = globalThis.fetch
		vi.stubGlobal(
			'fetch',
			async (input: RequestInfo | URL, init?: RequestInit) => {
				if (init?.method === 'PUT' && String(input).endsWith('/tiers'))
					await gate
				return base(input, init)
			},
		)
		const onTiersChanged = vi.fn()
		renderStaff(<TiersPanel {...props} onTiersChanged={onTiersChanged} />)
		const name = (await screen.findByDisplayValue('Silver')) as HTMLInputElement
		fireEvent.click(screen.getByRole('button', { name: 'Save tiers' }))
		await waitFor(() => expect(name.disabled).toBe(true))
		expect(onTiersChanged).not.toHaveBeenCalled()
		release()
		await waitFor(() => expect(onTiersChanged).toHaveBeenCalledTimes(1))
		expect(puts(calls)).toHaveLength(1)
		await waitFor(() =>
			expect(
				(screen.getByDisplayValue('Silver') as HTMLInputElement).disabled,
			).toBe(false),
		)
	})

	it('marks each invalid field, focuses the first, and sends nothing', async () => {
		const calls = stub({ tiers: [] })
		renderStaff(<TiersPanel {...props} />)
		await screen.findByText(/No tiers yet/)
		fireEvent.click(screen.getByRole('button', { name: 'Add tier' }))
		fireEvent.change(screen.getByLabelText(/Lifetime points needed/), {
			target: { value: '1.5' },
		})
		fireEvent.change(screen.getByLabelText(/Earn multiplier/), {
			target: { value: '9' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save tiers' }))
		const name = await screen.findByLabelText(/Tier 1 name/)
		expect(name.getAttribute('aria-invalid')).toBe('true')
		expect(name.getAttribute('aria-describedby')).toMatch(/error/)
		expect(name).toHaveFocus()
		expect(
			screen
				.getByLabelText(/Lifetime points needed/)
				.getAttribute('aria-invalid'),
		).toBe('true')
		expect(
			screen.getByLabelText(/Earn multiplier/).getAttribute('aria-invalid'),
		).toBe('true')
		expect(puts(calls)).toHaveLength(0)
	})

	it('refuses a duplicate name or threshold', async () => {
		const calls = stub({
			tiers: [SILVER, { ...SILVER, id: 't2', name: 'Gold', threshold: 500 }],
		})
		renderStaff(<TiersPanel {...props} />)
		await screen.findByDisplayValue('Silver')
		fireEvent.change(screen.getByDisplayValue('Gold'), {
			target: { value: 'silver' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save tiers' }))
		await waitFor(() =>
			expect(
				screen.getByDisplayValue('silver').getAttribute('aria-invalid'),
			).toBe('true'),
		)
		expect(puts(calls)).toHaveLength(0)
	})

	it('allows at most four tiers and can remove one', async () => {
		stub({ tiers: [] })
		renderStaff(<TiersPanel {...props} />)
		await screen.findByText(/No tiers yet/)
		const add = screen.getByRole('button', { name: 'Add tier' })
		for (let i = 0; i < 4; i++) fireEvent.click(add)
		expect(screen.getAllByLabelText(/Tier \d name/)).toHaveLength(4)
		expect(add).toBeDisabled()
		fireEvent.click(screen.getAllByRole('button', { name: /Remove/ })[0]!)
		expect(screen.getAllByLabelText(/Tier \d name/)).toHaveLength(3)
		expect(add).toBeEnabled()
	})

	it('does not save while the saved tiers have not loaded', async () => {
		const calls = stub({ failTiers: true })
		renderStaff(<TiersPanel {...props} />)
		expect(await screen.findByText(/Tiers could not be loaded/)).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Save tiers' })).toBeDisabled()
		expect(screen.getByRole('button', { name: 'Add tier' })).toBeDisabled()
		expect(puts(calls)).toHaveLength(0)
	})

	it('shows a failed save and keeps the draft', async () => {
		stub({ saveTiers: () => new Response('{}', { status: 500 }) })
		renderStaff(<TiersPanel {...props} />)
		await screen.findByDisplayValue('Silver')
		fireEvent.change(screen.getByDisplayValue('Silver'), {
			target: { value: 'Bronze' },
		})
		fireEvent.click(screen.getByRole('button', { name: 'Save tiers' }))
		expect(await screen.findByText(/could not be saved/)).toBeTruthy()
		expect(screen.getByDisplayValue('Bronze')).toBeTruthy()
	})

	it('saves the expiry months, an empty field as off, and rejects a bad value', async () => {
		const calls = stub({ months: 12 })
		renderStaff(<TiersPanel {...props} />)
		const months = await screen.findByLabelText(/Months until points expire/)
		await waitFor(() => expect((months as HTMLInputElement).value).toBe('12'))
		fireEvent.change(months, { target: { value: '2' } })
		fireEvent.click(screen.getByRole('button', { name: 'Save expiry' }))
		await waitFor(() =>
			expect(months.getAttribute('aria-invalid')).toBe('true'),
		)
		expect(months).toHaveFocus()
		expect(puts(calls)).toHaveLength(0)
		fireEvent.change(months, { target: { value: '' } })
		fireEvent.click(screen.getByRole('button', { name: 'Save expiry' }))
		await waitFor(() => expect(puts(calls)).toHaveLength(1))
		expect(puts(calls)[0]?.body).toEqual({ months: null })
		expect(months.getAttribute('aria-invalid')).toBeNull()
		fireEvent.change(months, { target: { value: '6' } })
		fireEvent.click(screen.getByRole('button', { name: 'Save expiry' }))
		await waitFor(() => expect(puts(calls)).toHaveLength(2))
		expect(puts(calls)[1]?.body).toEqual({ months: 6 })
		await waitFor(() => expect((months as HTMLInputElement).value).toBe('6'))
	})

	it('is read-only without update rights', async () => {
		stub({ months: 6 })
		renderStaff(<TiersPanel {...props} canUpdate={false} />)
		expect(await screen.findByDisplayValue('Silver')).toBeDisabled()
		expect(screen.queryByRole('button', { name: 'Add tier' })).toBeNull()
		expect(screen.queryByRole('button', { name: 'Save tiers' })).toBeNull()
		expect(screen.queryByRole('button', { name: 'Save expiry' })).toBeNull()
	})
})
