import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createReportDefinition } from '@repo/reports'
import {
	REPORT_CSV_MAX_TOKEN_LENGTH,
	REPORT_CSV_TTL_MS,
	signReportCsvToken,
	verifyReportCsvToken,
	type ReportCsvPayload,
} from './report-csv-link.ts'

const definition = createReportDefinition({
	subject: 'customers',
	timeframe: { field: 'createdAt', preset: 'all_time' },
	groupBy: ['phoneVerified'],
	visualization: { chartStyle: 'table', measure: 'count' },
	settings: { title: 'Customers', notes: '', timezone: 'UTC' },
})

function payload(over: Partial<ReportCsvPayload> = {}): ReportCsvPayload {
	return {
		o: 'org_a',
		u: 'usr_1',
		exp: Date.now() + REPORT_CSV_TTL_MS - 1_000,
		spec: {
			req: {
				orgId: 'org_a',
				scheduleId: 'sch_1',
				runKey: '2026-11-27',
				now: '2026-11-27T14:00:00.000Z',
				timeZone: 'UTC',
				locale: 'en',
				organizationName: 'Acme',
				reportUrl: 'https://app.example.test/r',
				report: { kind: 'saved', title: 'Customers', definition },
			},
			grants: { subjects: ['customers'], scopeIds: null },
		},
		...over,
	}
}

const original = process.env.AUTH_HMAC_SECRET
beforeEach(() => {
	process.env.AUTH_HMAC_SECRET =
		'test-auth-hmac-secret-for-report-csv-links-32chars'
})
afterEach(() => {
	if (original === undefined) delete process.env.AUTH_HMAC_SECRET
	else process.env.AUTH_HMAC_SECRET = original
})

describe('report CSV link token', () => {
	it('round-trips a signed token', () => {
		const token = signReportCsvToken(payload())!
		expect(verifyReportCsvToken(token)).toMatchObject({
			o: 'org_a',
			u: 'usr_1',
		})
	})

	it('rejects a tampered payload or signature', () => {
		const token = signReportCsvToken(payload())!
		const [body, mac] = token.split('.')
		const forged = Buffer.from(
			JSON.stringify({ ...payload(), o: 'org_b' }),
		).toString('base64url')
		expect(verifyReportCsvToken(`${forged}.${mac}`)).toBeNull()
		expect(
			verifyReportCsvToken(`${body}.${mac!.replace(/.$/, 'x')}`),
		).toBeNull()
		expect(verifyReportCsvToken(`${body}.${mac}.extra`)).toBeNull()
		expect(verifyReportCsvToken('')).toBeNull()
	})

	it('rejects an expired token and one signed with an overlong lifetime', () => {
		expect(
			verifyReportCsvToken(
				signReportCsvToken(payload({ exp: Date.now() - 1 }))!,
			),
		).toBeNull()
		expect(
			verifyReportCsvToken(
				signReportCsvToken(
					payload({ exp: Date.now() + REPORT_CSV_TTL_MS * 2 }),
				)!,
			),
		).toBeNull()
	})

	it('fails closed when the signing secret changes', () => {
		const token = signReportCsvToken(payload())!
		process.env.AUTH_HMAC_SECRET = 'a-different-hmac-secret-of-enough-length-1'
		expect(verifyReportCsvToken(token)).toBeNull()
	})

	it('leaves the link out when the token would be too long', () => {
		const big = payload()
		big.spec.grants.subjects = Array.from({ length: 200 }, (_, i) =>
			`subject_${i}`.padEnd(64, 'x'),
		)
		expect(signReportCsvToken(big)).toBeNull()
		expect(REPORT_CSV_MAX_TOKEN_LENGTH).toBe(7_000)
	})
})
