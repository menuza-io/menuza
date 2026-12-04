import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createReportDefinition } from '@repo/reports'
import {
	customers,
	destroyTenantDb,
	getTenantDb,
	provisionTenantDb,
} from '@repo/tenant-db'
import { type PublishedOrganization } from '../lib/origin.ts'
import { resetRateLimits } from '../lib/rate-limit.ts'
import { sendTenantEmail } from '../lib/tenant-email.ts'
import {
	reportsInternalRoutes,
	reportsPublicRoutes,
} from './reports-internal.ts'

/**
 * Scheduled report emails in the region: the App's job posts a send request;
 * the region runs the report with the analytics route, emails each recipient
 * and answers a status. Email is mocked: nothing leaves the process.
 */

const ANALYTICS = 'test-reports-analytics-signing-secret-32chars!!'
const INTERNAL = 'test-internal-command-token-for-reports-32chars'
const HMAC = 'test-auth-hmac-secret-for-report-csv-links-32chars'
const ORG = 'org_report_send_a'
const ORG_B = 'org_report_send_b'
const KSA_ORG = 'org_report_send_ksa'

const orgs = vi.hoisted(() => new Map<string, PublishedOrganization>())
vi.mock('../lib/origin.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/origin.ts')>()),
	findActiveOrganizationById: vi.fn(async (id: string) => orgs.get(id) ?? null),
}))
const linkCheck = vi.hoisted(() => ({
	answer: null as null | (() => unknown),
	calls: [] as unknown[],
}))
vi.mock('../lib/report-link-check.ts', () => ({
	checkReportLink: vi.fn(async (request: unknown) => {
		linkCheck.calls.push(request)
		return linkCheck.answer!()
	}),
}))
vi.mock('../lib/tenant-email.ts', () => ({
	sendTenantEmail: vi.fn().mockResolvedValue({ status: 'success' }),
}))

const app = new Hono()
app.route('/internal/reports', reportsInternalRoutes)
app.route('/reports', reportsPublicRoutes)

const NOW = '2026-11-27T14:00:00.000Z'
const GRANTS = { subjects: ['customers'], scopeIds: null }

const customerReport = createReportDefinition({
	subject: 'customers',
	timeframe: { field: 'createdAt', preset: 'all_time' },
	groupBy: ['phoneVerified'],
	visualization: {
		chartStyle: 'table',
		measure: 'count',
		sortBy: 'label',
		hideCounts: false,
	},
	settings: { title: 'Customers by verification', notes: '', timezone: 'UTC' },
})

let dir: string
let seq = 0
async function addCustomer(orgId: string, verified: boolean) {
	seq += 1
	const db = await getTenantDb(orgId)
	await db.insert(customers).values({
		name: `Private Person ${seq}`,
		email: `private${seq}@example.com`,
		phone: `+1555000${String(seq).padStart(4, '0')}`,
		phoneVerified: verified,
		// Before the run's instant: a report is cut at that instant, not at today.
		createdAt: new Date('2026-11-20T12:00:00Z'),
	})
}

function request(over: Record<string, unknown> = {}) {
	return {
		orgId: ORG,
		scheduleId: 'sch_1',
		runKey: '2026-11-27',
		now: NOW,
		timeZone: 'America/Chicago',
		locale: 'en',
		organizationName: 'Acme Studio',
		reportUrl: 'https://app.example.test/acme/reports',
		report: {
			kind: 'saved',
			title: 'Customers by verification',
			definition: customerReport,
		},
		recipients: [
			{
				userId: 'usr_owner',
				email: 'owner@example.com',
				grants: GRANTS,
				unsubscribeUrl: 'https://app.example.test/unsub?t=abc',
			},
		],
		...over,
	}
}

async function post(body: unknown, token: string | null = INTERNAL) {
	return app.request('/internal/reports/send', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			...(token ? { Authorization: `Bearer ${token}` } : {}),
		},
		body: JSON.stringify(body),
	})
}

type SendResult = {
	results: Array<{ userId: string; status: string; reason?: string }>
}
const emailMock = vi.mocked(sendTenantEmail)

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'report-send-'))
	process.env.TENANT_DB_DIR = dir
	process.env.DATA_REGION = 'us'
	process.env.OPERATOR_ANALYTICS_TOKEN = ANALYTICS
	process.env.INTERNAL_COMMAND_TOKEN = INTERNAL
	process.env.AUTH_HMAC_SECRET = HMAC
	process.env.TENANT_API_URL = 'https://tenant.example.test'
	process.env.REPORT_EMAIL_ENABLED = 'true'
	emailMock.mockClear()
	emailMock.mockResolvedValue({ status: 'success' } as never)
	linkCheck.calls = []
	// The App says the link's recipient may still have it, with today's grants.
	linkCheck.answer = () => ({ status: 'active', grants: GRANTS })
	resetRateLimits()
	for (const [id, region] of [
		[ORG, 'us'],
		[ORG_B, 'us'],
		[KSA_ORG, 'ksa'],
	] as const) {
		orgs.set(id, {
			id,
			slug: id,
			customDomain: null,
			hasProvisionedDb: true,
			dataRegion: region,
			name: id,
		} as PublishedOrganization)
	}
	await provisionTenantDb(ORG)
	await provisionTenantDb(ORG_B)
	await addCustomer(ORG, true)
	await addCustomer(ORG, true)
	await addCustomer(ORG, false)
	// Another organization: 7 more customers that must never be counted.
	for (let i = 0; i < 7; i += 1) await addCustomer(ORG_B, true)
})

afterEach(async () => {
	for (const id of [ORG, ORG_B]) await destroyTenantDb(id).catch(() => {})
	rmSync(dir, { recursive: true, force: true })
	delete process.env.REPORT_EMAIL_ENABLED
})

describe('POST /internal/reports/send', () => {
	it('refuses a missing, wrong or operator-style token', async () => {
		expect((await post(request(), null)).status).toBe(401)
		expect(
			(await post(request(), 'wrong-token-wrong-token-wrong')).status,
		).toBe(401)
		expect((await post(request(), ANALYTICS)).status).toBe(401)
		expect(emailMock).not.toHaveBeenCalled()
	})

	it('answers 503 when the internal token is not configured', async () => {
		process.env.INTERNAL_COMMAND_TOKEN = ''
		const res = await post(request(), 'anything-at-all-anything')
		expect(res.status).toBe(503)
		expect(emailMock).not.toHaveBeenCalled()
	})

	it('runs the saved report for its own organization only, and emails the table with a CSV link and one-click unsubscribe', async () => {
		const res = await post(request())
		expect(res.status).toBe(200)
		expect(res.headers.get('cache-control')).toContain('no-store')
		expect(((await res.json()) as SendResult).results).toEqual([
			{ userId: 'usr_owner', status: 'sent' },
		])
		expect(emailMock).toHaveBeenCalledTimes(1)
		const sent = emailMock.mock.calls[0]![0]
		expect(sent.to).toBe('owner@example.com')
		expect(sent.subject).toContain('Customers by verification')
		// 2 verified and 1 not verified here; organization B's 7 never leak in.
		expect(sent.text).toMatch(/\| 2\b/)
		expect(sent.text).toMatch(/\| 1\b/)
		expect(sent.text).not.toMatch(/\| 7\b/)
		expect(sent.text).toContain('https://app.example.test/unsub?t=abc')
		expect(sent.extraHeaders).toMatchObject({
			'List-Unsubscribe': '<https://app.example.test/unsub?t=abc>',
			'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
		})
		// Aggregate rows only: no customer name, address or phone.
		expect(sent.html + sent.text).not.toMatch(
			/Private Person|private\d+@|\+1555000/,
		)

		// The CSV link rebuilds the same rows, after asking the App by ids only.
		const csvUrl =
			/https:\/\/tenant\.example\.test\/reports\/csv\/[^\s"]+/.exec(
				sent.text,
			)![0]
		const url = new URL(csvUrl)
		const csv = await app.request(`${url.pathname}${url.search}`)
		expect(csv.status).toBe(200)
		expect(csv.headers.get('content-type')).toContain('text/csv')
		expect(csv.headers.get('referrer-policy')).toBe('no-referrer')
		expect(csv.headers.get('cache-control')).toContain('no-store')
		expect(await csv.text()).toMatch(/Segment,Count/)
		expect(linkCheck.calls).toEqual([
			{ orgId: ORG, scheduleId: 'sch_1', userId: 'usr_owner' },
		])
	})

	it('skips a recipient whose grants do not cover the report subject, and still sends to the others', async () => {
		const res = await post(
			request({
				recipients: [
					{
						userId: 'usr_viewer',
						email: 'viewer@example.com',
						grants: { subjects: [], scopeIds: null },
						unsubscribeUrl: 'https://app.example.test/unsub?t=v',
					},
					{
						userId: 'usr_owner',
						email: 'owner@example.com',
						grants: GRANTS,
						unsubscribeUrl: 'https://app.example.test/unsub?t=o',
					},
				],
			}),
		)
		expect(((await res.json()) as SendResult).results).toEqual([
			{
				userId: 'usr_viewer',
				status: 'skipped_no_access',
				reason: 'no_access',
			},
			{ userId: 'usr_owner', status: 'sent' },
		])
		expect(emailMock).toHaveBeenCalledTimes(1)
		expect(emailMock.mock.calls[0]![0].to).toBe('owner@example.com')
	})

	it('ignores a subject this region does not know instead of granting it', async () => {
		const res = await post(
			request({
				recipients: [
					{
						userId: 'usr_x',
						email: 'x@example.com',
						grants: { subjects: ['not_a_subject', '*'], scopeIds: null },
						unsubscribeUrl: 'https://app.example.test/unsub?t=x',
					},
				],
			}),
		)
		expect(((await res.json()) as SendResult).results[0]).toMatchObject({
			status: 'skipped_no_access',
		})
		expect(emailMock).not.toHaveBeenCalled()
	})

	it('refuses a report that reads a personal field (nothing is sent)', async () => {
		const personal = createReportDefinition({
			subject: 'customers',
			timeframe: { field: 'createdAt', preset: 'all_time' },
			columns: ['name', 'phone'],
			visualization: { chartStyle: 'table', measure: 'count' },
			settings: { title: 'Customer list', notes: '', timezone: 'UTC' },
		})
		const res = await post(
			request({
				report: { kind: 'saved', title: 'Customer list', definition: personal },
			}),
		)
		expect(res.status).toBe(422)
		expect(await res.json()).toEqual({ error: 'report_has_personal_fields' })
		expect(emailMock).not.toHaveBeenCalled()
	})

	it('drops the send when the node kill switch is off, and reads it live', async () => {
		process.env.REPORT_EMAIL_ENABLED = 'false'
		const res = await post(request())
		expect(((await res.json()) as SendResult).results[0]).toMatchObject({
			status: 'dropped',
			reason: 'report_email_disabled',
		})
		expect(emailMock).not.toHaveBeenCalled()
		process.env.REPORT_EMAIL_ENABLED = 'true'
		expect(
			((await (await post(request())).json()) as SendResult).results[0],
		).toEqual({ userId: 'usr_owner', status: 'sent' })
	})

	it('records a failed send per recipient without stopping the others', async () => {
		emailMock.mockResolvedValueOnce({
			status: 'error',
			error: { message: 'smtp down for owner@example.com' },
		} as never)
		const res = await post(
			request({
				recipients: [
					{
						userId: 'usr_a',
						email: 'a@example.com',
						grants: GRANTS,
						unsubscribeUrl: 'https://app.example.test/unsub?t=a',
					},
					{
						userId: 'usr_b',
						email: 'b@example.com',
						grants: GRANTS,
						unsubscribeUrl: 'https://app.example.test/unsub?t=b',
					},
				],
			}),
		)
		const text = await res.text()
		expect(JSON.parse(text)).toEqual({
			results: [
				{ userId: 'usr_a', status: 'failed', reason: 'email_error' },
				{ userId: 'usr_b', status: 'sent' },
			],
		})
		// The provider's message never reaches the response.
		expect(text).not.toContain('smtp')
		expect(text).not.toContain('@example.com')
	})

	it('answers a thrown email error as a short code, not its message', async () => {
		emailMock.mockRejectedValueOnce(new Error('boom owner@example.com'))
		const res = await post(request())
		const text = await res.text()
		expect(JSON.parse(text).results[0]).toEqual({
			userId: 'usr_owner',
			status: 'failed',
			reason: 'email_error',
		})
		expect(text).not.toContain('boom')
	})

	it('renders Arabic for an Arabic request', async () => {
		await post(request({ locale: 'ar' }))
		const sent = emailMock.mock.calls[0]![0]
		expect(sent.html).toContain('dir="rtl"')
	})

	describe('payload validation', () => {
		it.each([
			['a body that is not JSON', 'nope'],
			['no recipients', request({ recipients: [] })],
			[
				'more than 20 recipients',
				request({
					recipients: Array.from({ length: 21 }, (_, i) => ({
						userId: `usr_${i}`,
						email: `u${i}@example.com`,
						grants: GRANTS,
						unsubscribeUrl: 'https://app.example.test/u',
					})),
				}),
			],
			['a bad run key', request({ runKey: 'yesterday' })],
			['a bad instant', request({ now: 'not-a-date' })],
			['an org id with a path in it', request({ orgId: '../etc/passwd' })],
			[
				'an unsupported report kind',
				request({ report: { kind: 'daily_summary', reviews: null } }),
			],
			[
				'a recipient with a bad address',
				request({
					recipients: [
						{
							userId: 'u',
							email: 'not-an-address',
							grants: GRANTS,
							unsubscribeUrl: 'https://app.example.test/u',
						},
					],
				}),
			],
		])('answers 400 for %s, with no detail echoed', async (_name, body) => {
			const res = await app.request('/internal/reports/send', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${INTERNAL}`,
				},
				body: typeof body === 'string' ? body : JSON.stringify(body),
			})
			expect(res.status).toBe(400)
			expect(await res.json()).toEqual({ error: 'invalid_request' })
			expect(emailMock).not.toHaveBeenCalled()
		})
	})

	describe('organization isolation', () => {
		it('answers 404 for an organization that is unknown or not provisioned', async () => {
			expect((await post(request({ orgId: 'org_unknown' }))).status).toBe(404)
			orgs.set(ORG, { ...orgs.get(ORG)!, hasProvisionedDb: false })
			expect((await post(request())).status).toBe(404)
			expect(emailMock).not.toHaveBeenCalled()
		})

		it('answers 409 for an organization that belongs to another region', async () => {
			const res = await post(request({ orgId: KSA_ORG }))
			expect(res.status).toBe(409)
			expect(await res.json()).toEqual({ error: 'region_mismatch' })
			expect(emailMock).not.toHaveBeenCalled()
		})

		it('counts only the requested organization (cross-organization)', async () => {
			await post(request({ orgId: ORG_B }))
			const sent = emailMock.mock.calls[0]![0]
			// Organization B has 7 verified customers and no unverified ones.
			expect(sent.text).toMatch(/\| 7\b/)
			expect(sent.text).not.toMatch(/\| 3\b/)
			expect(sent.text).not.toMatch(/\| 2\b/)
		})
	})
})

describe('GET /reports/csv/:orgId', () => {
	async function csvUrl() {
		await post(request())
		const sent = emailMock.mock.calls[0]![0]
		const url = new URL(
			/https:\/\/tenant\.example\.test\/reports\/csv\/[^\s"]+/.exec(
				sent.text,
			)![0],
		)
		return { path: url.pathname, token: url.searchParams.get('t')! }
	}

	it('answers 404 without leaking anything for a missing, forged or truncated token', async () => {
		const { path: p, token } = await csvUrl()
		for (const url of [
			p,
			`${p}?t=garbage`,
			`${p}?t=${token}x`,
			`${p}?t=${token.slice(0, -4)}`,
			`${p}?t=${token.split('.')[0]}.`,
		]) {
			const res = await app.request(url)
			expect(res.status, url).toBe(404)
			expect(await res.text()).toBe('Not found')
		}
	})

	it('does not serve a token on another organization (cross-organization)', async () => {
		const { token } = await csvUrl()
		const res = await app.request(
			`/reports/csv/${ORG_B}?t=${encodeURIComponent(token)}`,
		)
		expect(res.status).toBe(404)
	})

	it('answers 404 once the App says the link is revoked, and 503 when it cannot answer', async () => {
		const { path: p, token } = await csvUrl()
		const url = `${p}?t=${encodeURIComponent(token)}`
		linkCheck.answer = () => ({ status: 'revoked' })
		expect((await app.request(url)).status).toBe(404)
		linkCheck.answer = () => ({ status: 'unavailable' })
		const unavailable = await app.request(url)
		expect(unavailable.status).toBe(503)
		expect(unavailable.headers.get('retry-after')).toBe('60')
	})

	it('tells the recipient to try again, not 404, when the report run itself fails', async () => {
		const { path: p, token } = await csvUrl()
		const service = await import('../services/scheduled-report-service.ts')
		const spy = vi
			.spyOn(service, 'buildCsvRows')
			.mockResolvedValueOnce({ error: 'failed' })
		const res = await app.request(`${p}?t=${encodeURIComponent(token)}`)
		expect(res.status).toBe(503)
		expect(res.headers.get('retry-after')).toBe('60')
		spy.mockRestore()
	})

	it("uses the recipient's grants of that moment: a demoted recipient gets no rows", async () => {
		const { path: p, token } = await csvUrl()
		linkCheck.answer = () => ({
			status: 'active',
			grants: { subjects: [], scopeIds: null },
		})
		const res = await app.request(`${p}?t=${encodeURIComponent(token)}`)
		expect(res.status).toBe(404)
	})
})
