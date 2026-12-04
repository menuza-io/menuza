import { and, db, eq, ReportScheduleRecipient } from '@repo/database'
import {
	signReportUnsubscribeToken,
	verifyReportUnsubscribeToken,
	type ReportUnsubscribeTarget,
} from '@repo/reports/unsubscribe-token'
import { ENV } from 'varlock/env'
import { readLiveEnv } from '#app/utils/env.server.ts'

/**
 * The key of the unsubscribe links: `REPORT_UNSUBSCRIBE_SECRET`, else the
 * session secret (the token's own purpose string keeps the derived key apart).
 * Links in sent emails never expire, so a deployment sets the dedicated one
 * and a session secret rotation then leaves them working.
 */
function secret(): string {
	const dedicated = readLiveEnv('REPORT_UNSUBSCRIBE_SECRET')
	return dedicated.length >= 16 ? dedicated : String(ENV.SESSION_SECRET ?? '')
}

/** The signed one-click link in a report email; it needs no login. */
export function reportUnsubscribeUrl(target: ReportUnsubscribeTarget): string {
	const base = readLiveEnv('BASE_URL').replace(/\/$/u, '')
	const token = signReportUnsubscribeToken(target, secret())
	return `${base}/resources/report-unsubscribe?token=${encodeURIComponent(token)}`
}

/**
 * Whether a token is one this app signed and can act on (nothing is changed).
 * Only schedule links are handled here; the token format also names monthly
 * and setup emails, which this app does not send.
 */
export function isValidReportUnsubscribeToken(token: string): boolean {
	return verifyReportUnsubscribeToken(token, secret())?.kind === 'schedule'
}

export type UnsubscribeResult = { ok: true } | { ok: false }

/**
 * Switches one recipient's scheduled report email off from a signed token (the
 * link in the email, or a mail client's one-click POST). Idempotent. A forged
 * or edited token changes nothing.
 */
export async function applyReportUnsubscribe(
	token: string,
	now = new Date(),
): Promise<UnsubscribeResult> {
	const target = verifyReportUnsubscribeToken(token, secret())
	if (target?.kind !== 'schedule') return { ok: false }
	await db
		.update(ReportScheduleRecipient)
		.set({ unsubscribedAt: now })
		.where(
			and(
				eq(ReportScheduleRecipient.scheduleId, target.scheduleId),
				eq(ReportScheduleRecipient.userId, target.userId),
			),
		)
	return { ok: true }
}
