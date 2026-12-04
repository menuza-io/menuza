import { afterEach, describe, expect, it, vi } from 'vitest'
import { isReportEmailEnabled } from './report-email-switch.ts'

afterEach(() => {
	vi.unstubAllEnvs()
})

describe('REPORT_EMAIL_ENABLED kill switch', () => {
	it('is on when unset, empty or true', () => {
		vi.stubEnv('REPORT_EMAIL_ENABLED', '')
		expect(isReportEmailEnabled()).toBe(true)
		vi.stubEnv('REPORT_EMAIL_ENABLED', 'true')
		expect(isReportEmailEnabled()).toBe(true)
	})

	it.each(['false', 'FALSE', '0', 'off', 'no', 'disabled'])(
		'is off for %s, and takes effect without a restart',
		(value) => {
			vi.stubEnv('REPORT_EMAIL_ENABLED', 'true')
			expect(isReportEmailEnabled()).toBe(true)
			vi.stubEnv('REPORT_EMAIL_ENABLED', value)
			expect(isReportEmailEnabled()).toBe(false)
		},
	)

	it('is independent of the staff email switch', () => {
		vi.stubEnv('STAFFING_EMAIL_ENABLED', 'false')
		vi.stubEnv('REPORT_EMAIL_ENABLED', 'true')
		expect(isReportEmailEnabled()).toBe(true)
	})
})
