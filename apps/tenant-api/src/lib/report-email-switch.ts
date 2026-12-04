import { ENV } from 'varlock/env'
import { isEmailSwitchOn } from '@repo/staffing'
import { syncEnvFromProcess } from './secrets.ts'

/**
 * Node kill switch for scheduled report emails:
 * `REPORT_EMAIL_ENABLED=false` (also `0`, `off`, `no`, `disabled`) drops sends
 * on this node; they are not held, so switching it back on sends no backlog.
 * Unset or `true` is on. It exists because an organization flag cannot recall
 * an email. The live environment is read on every call so the switch works
 * without a restart.
 */
export function isReportEmailEnabled(): boolean {
	syncEnvFromProcess()
	const live =
		typeof process !== 'undefined' && process.env
			? process.env.REPORT_EMAIL_ENABLED
			: (ENV as { REPORT_EMAIL_ENABLED?: unknown }).REPORT_EMAIL_ENABLED
	return isEmailSwitchOn(live)
}
