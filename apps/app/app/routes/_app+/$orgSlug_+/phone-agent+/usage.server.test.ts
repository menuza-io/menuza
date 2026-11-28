import { beforeEach, describe, expect, it, vi } from 'vitest'
import { action, loader } from './usage.server.ts'

const mocks = vi.hoisted(() => ({
	requirePhoneAgentAccess: vi.fn(),
	checkPhoneUsage: vi.fn(),
	loadUsageView: vi.fn(),
	saveUsageSettings: vi.fn(),
	audit: vi.fn(),
}))

vi.mock('#app/utils/phone-agent/access.server.ts', () => ({
	requirePhoneAgentAccess: mocks.requirePhoneAgentAccess,
}))
vi.mock('#app/utils/phone-agent/usage.server.ts', () => ({
	checkPhoneUsage: mocks.checkPhoneUsage,
	loadUsageView: mocks.loadUsageView,
	saveUsageSettings: mocks.saveUsageSettings,
}))
vi.mock('@repo/audit', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	auditService: { log: mocks.audit },
}))

const view = {
	summary: {
		periodKey: '2026-11',
		final: false,
		calls: 4,
		minutesUsed: 12,
		minutesIncluded: 100,
		minutesExtra: 0,
		extraMinuteMinor: 15,
		estimatedCostMinor: 0,
		currency: 'USD',
		projectedMinutes: 24,
		projectedExtraMinutes: 0,
		projectedCostMinor: 0,
		percentUsed: 0.12,
		locations: [],
		daily: [],
		resetsAt: 0,
	},
	locationNames: {},
	planName: 'basic',
	guards: { alertPercent: null, capEnabled: false, capMinutes: null },
	syncedAt: null,
}

function load() {
	return loader({
		request: new Request('http://localhost/acme/phone-agent/usage'),
		params: { orgSlug: 'acme' },
		context: {},
	} as never)
}

function act(body: unknown) {
	return action({
		request: new Request('http://localhost/acme/phone-agent/usage', {
			method: 'POST',
			body: JSON.stringify(body),
		}),
		params: { orgSlug: 'acme' },
		context: {},
	} as never)
}

describe('phone agent usage page (#308)', () => {
	beforeEach(() => {
		vi.clearAllMocks()
		mocks.requirePhoneAgentAccess.mockResolvedValue({
			orgId: 'org_1',
			userId: 'user_1',
			dataRegion: 'us',
		})
		mocks.loadUsageView.mockResolvedValue(view)
	})

	it('needs the billing permission, to read and to change', async () => {
		mocks.requirePhoneAgentAccess.mockRejectedValue(
			new Response('Forbidden', { status: 403 }),
		)
		await expect(load()).rejects.toMatchObject({ status: 403 })
		await expect(
			act({
				intent: 'save-usage-settings',
				settings: { alertPercent: 80, capEnabled: false, capMinutes: null },
			}),
		).rejects.toMatchObject({ status: 403 })
		expect(mocks.requirePhoneAgentAccess).toHaveBeenCalledWith(
			expect.any(Request),
			'acme',
			'update:settings:any',
		)
		expect(mocks.loadUsageView).not.toHaveBeenCalled()
		expect(mocks.saveUsageSettings).not.toHaveBeenCalled()
	})

	it('reads the region before it shows the figures, and shows counts only', async () => {
		const result = await load()
		expect(mocks.checkPhoneUsage).toHaveBeenCalledWith({
			id: 'org_1',
			dataRegion: 'us',
		})
		const body = JSON.stringify(result)
		expect(body).toContain('"minutesUsed":12')
		// No caller data can be on this page: the view has none to give.
		expect(body).not.toMatch(/callerPhone|transcript|summary":"/)
	})

	it('does not break on a plan that includes nothing (an infinite share is not JSON)', async () => {
		mocks.loadUsageView.mockResolvedValue({
			...view,
			summary: { ...view.summary, minutesIncluded: 0, percentUsed: Infinity },
		})
		const result = (await load()) as {
			data: { summary: { percentUsed: unknown } }
		}
		expect(result.data.summary.percentUsed).toBeNull()
	})

	it('saves the alert and cap and records who chose them', async () => {
		const settings = { alertPercent: 80, capEnabled: true, capMinutes: 250 }
		expect(await act({ intent: 'save-usage-settings', settings })).toEqual({
			ok: true,
		})
		expect(mocks.saveUsageSettings).toHaveBeenCalledWith('org_1', settings)
		expect(mocks.audit).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: 'user_1',
				organizationId: 'org_1',
				metadata: settings,
			}),
		)
	})

	it('refuses settings that do not make sense', async () => {
		for (const settings of [
			{ alertPercent: 33, capEnabled: false, capMinutes: null },
			{ alertPercent: 80, capEnabled: true, capMinutes: 0 },
			{ alertPercent: 80, capEnabled: 'yes', capMinutes: null },
		]) {
			expect(await act({ intent: 'save-usage-settings', settings })).toEqual({
				ok: false,
				error: 'invalid_request',
			})
		}
		expect(await act({ intent: 'other' })).toEqual({
			ok: false,
			error: 'invalid_request',
		})
		expect(mocks.saveUsageSettings).not.toHaveBeenCalled()
	})
})
