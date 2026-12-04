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
import { TimeOffPage } from './time-off-page.tsx'

type Call = { method: string; url: string; body?: any }

const request = {
	id: 'r1',
	kind: 'cover',
	shiftId: 'sh1',
	scopeId: 'loc-1',
	localDate: '2026-03-03',
	requesterStaffId: 's1',
	targetStaffId: 's2',
	targetShiftId: null,
	note: null,
	status: 'pending',
	source: 'staff',
	decidedBy: null,
	decidedAt: null,
	decisionNote: null,
	createdAt: 1,
}

const breach = {
	staffId: 's2',
	shiftId: 'sh1',
	kind: 'daily',
	date: '2026-03-03',
	capMinutes: 480,
	scheduledMinutes: 720,
}

function stub() {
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
					scope: 'schedule',
					grants: [
						'read:schedule:any',
						'update:schedule:any',
						'read:staff:any',
					],
					expiresAt: Date.now() + 600_000,
				})
			}
			const body: any = init?.body ? JSON.parse(String(init.body)) : undefined
			calls.push({ method, url, body })
			if (url.includes('/requests/r1/decision')) {
				if (!body.capReason) {
					return Response.json(
						{ error: 'hour_caps_exceeded', breaches: [breach], total: 1 },
						{ status: 409 },
					)
				}
				return Response.json({
					request: { ...request, status: 'approved' },
					shifts: [],
				})
			}
			if (url.includes('/requests')) return Response.json([request])
			if (url.includes('/time-off')) return Response.json([])
			return Response.json({ staff: [], total: 0 })
		}),
	)
	return calls
}

afterEach(() => {
	cleanup()
	vi.unstubAllGlobals()
})

describe('approving a swap, cover or drop', () => {
	it('asks why when it takes someone over an hour limit, then approves with the reason', async () => {
		const calls = stub()
		renderStaff(
			<StaffClientProvider orgSlug="acme">
				<TimeOffPage scopes={[{ id: 'loc-1', name: 'Downtown' }]} />
			</StaffClientProvider>,
		)
		fireEvent.click(await screen.findByRole('button', { name: /^Approve$/ }))
		const dialog = await screen.findByRole('dialog')
		expect(
			await within(dialog).findByText('1 person would go over an hour limit'),
		).toBeTruthy()
		const anyway = within(dialog).getByRole('button', {
			name: 'Approve anyway',
		}) as HTMLButtonElement
		expect(anyway).toBeDisabled()
		fireEvent.change(within(dialog).getByLabelText('Why go ahead?'), {
			target: { value: 'Nobody else is free' },
		})
		fireEvent.click(anyway)
		await waitFor(() =>
			expect(
				calls.filter((c) => c.url.includes('/requests/r1/decision')),
			).toHaveLength(2),
		)
		const sent = calls.filter((c) => c.url.includes('/requests/r1/decision'))
		expect(sent[0]!.body).toEqual({ decision: 'approve' })
		expect(sent[1]!.body).toEqual({
			decision: 'approve',
			capReason: 'Nobody else is free',
		})
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
	})
})
