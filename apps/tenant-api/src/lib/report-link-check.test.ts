import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkReportLink } from './report-link-check.ts'

const request = { orgId: 'org_a', scheduleId: 'sch_1', userId: 'usr_1' }
const fetchMock = vi.fn()

beforeEach(() => {
	process.env.INTERNAL_COMMAND_TOKEN =
		'test-internal-command-token-for-reports-32chars'
	process.env.APP_URL = 'https://app.example.test'
	fetchMock.mockReset()
	vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
	vi.unstubAllGlobals()
})

function answer(body: unknown, status = 200) {
	fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }))
}

describe('checkReportLink', () => {
	it('sends ids only, with the internal token, and returns the current grants', async () => {
		answer({
			active: true,
			grants: { subjects: ['customers'], scopeIds: null },
		})
		await expect(checkReportLink(request)).resolves.toEqual({
			status: 'active',
			grants: { subjects: ['customers'], scopeIds: null },
		})
		const [url, init] = fetchMock.mock.calls[0]!
		expect(url).toBe('https://app.example.test/resources/report-link-check')
		expect(init.headers.Authorization).toMatch(/^Bearer test-internal/)
		expect(JSON.parse(init.body)).toEqual(request)
	})

	it('reports a revoked link', async () => {
		answer({ active: false })
		await expect(checkReportLink(request)).resolves.toEqual({
			status: 'revoked',
		})
	})

	it('fails closed on an error status, a bad shape, a redirect or a network error', async () => {
		answer(
			{ active: true, grants: { subjects: ['customers'], scopeIds: null } },
			500,
		)
		expect((await checkReportLink(request)).status).toBe('unavailable')
		answer({ active: true })
		expect((await checkReportLink(request)).status).toBe('unavailable')
		answer({ active: 'yes' })
		expect((await checkReportLink(request)).status).toBe('unavailable')
		fetchMock.mockResolvedValue(
			new Response(null, {
				status: 302,
				headers: { Location: 'https://evil.test' },
			}),
		)
		expect((await checkReportLink(request)).status).toBe('unavailable')
		fetchMock.mockRejectedValue(new Error('network'))
		expect((await checkReportLink(request)).status).toBe('unavailable')
	})

	it('is unavailable when the internal token is not configured', async () => {
		process.env.INTERNAL_COMMAND_TOKEN = ''
		expect((await checkReportLink(request)).status).toBe('unavailable')
		expect(fetchMock).not.toHaveBeenCalled()
	})
})
