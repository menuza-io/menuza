import {
	getCatalog,
	isReportRunError,
	personalFieldsUsed,
	reportToRows,
	type ReportDefinition,
	type ReportResult,
} from '@repo/reports'
import { type EmailLocale, renderTableEmail } from '@repo/reports/email'
import {
	type ReportGrants,
	type ReportRunSpec,
	type ReportSendRequest,
	type ReportSendResponse,
} from '@repo/reports/send-contract'
import {
	mintOperatorAnalyticsToken,
	RESTRICTED_REPORT_SUBJECTS,
	type RestrictedReportSubject,
} from '@repo/reports/token'
import { consentBaseUrl, listUnsubscribeHeaders } from '../lib/email-consent.ts'
import {
	REPORT_CSV_TTL_MS,
	signReportCsvToken,
} from '../lib/report-csv-link.ts'
import { isReportEmailEnabled } from '../lib/report-email-switch.ts'
import { getOperatorAnalyticsToken } from '../lib/secrets.ts'
import { sendTenantEmail } from '../lib/tenant-email.ts'
import { analyticsRoutes } from '../routes/analytics.ts'

/**
 * Runs and emails a scheduled report in the organization's own region. The
 * App's hourly job decides what is due and who may receive it; this runs the
 * definition with the SAME route as `POST /analytics/query` (in-process, with
 * a short-lived token carrying exactly the recipient's grants, so every
 * subject, field and scope check of that route applies again), renders the
 * email and sends it with `sendTenantEmail`. Nothing regional goes back to the
 * App: a status per recipient, with a short machine code at most.
 *
 * - A recipient whose grants do not cover the report is `skipped_no_access`,
 *   whatever the App said (the query route enforces them again).
 * - A definition that reads a personal field is refused before anything runs.
 * - The CSV is a signed link to this node (the sender has no attachments).
 * - Errors and logs carry ids and short codes only: never a figure, a name or
 *   an address.
 */

type RunOutcome =
	| { ok: true; result: ReportResult }
	| { ok: false; kind: 'no_access' | 'failed'; reason: string }

function restrictedSubjects(grants: ReportGrants): RestrictedReportSubject[] {
	const known = new Set<string>(RESTRICTED_REPORT_SUBJECTS)
	// An id this region does not know is dropped, never passed on.
	return grants.subjects.filter((subject): subject is RestrictedReportSubject =>
		known.has(subject),
	)
}

export async function runReportInRegion(input: {
	orgId: string
	definition: ReportDefinition
	grants: ReportGrants
	timeZone: string
	asOf: Date
}): Promise<RunOutcome> {
	const signingSecret = getOperatorAnalyticsToken()
	if (!signingSecret) {
		return { ok: false, kind: 'failed', reason: 'reports_not_configured' }
	}
	const minted = await mintOperatorAnalyticsToken({
		signingSecret,
		userId: 'scheduled-report',
		orgId: input.orgId,
		role: 'operator',
		subjects: restrictedSubjects(input.grants),
		scopeIds: input.grants.scopeIds,
	})
	const response = await analyticsRoutes.request('/query', {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${minted.token}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			definition: input.definition,
			timeZone: input.timeZone,
			asOf: input.asOf.toISOString(),
		}),
	})
	if (response.status === 403) {
		return { ok: false, kind: 'no_access', reason: 'forbidden_subject' }
	}
	const body = (await response.json().catch(() => null)) as
		ReportResult | { error?: string } | null
	if (!response.ok || !body || isReportRunError(body as never)) {
		const code =
			body && typeof (body as { error?: unknown }).error === 'string'
				? (body as { error: string }).error
				: `status_${response.status}`
		return { ok: false, kind: 'failed', reason: code.slice(0, 80) }
	}
	return { ok: true, result: body as ReportResult }
}

type Built =
	| { kind: 'no_access' }
	| { kind: 'failed'; reason: string }
	| {
			kind: 'table'
			title: string
			subtitle: string | null
			rows: string[][]
	  }

/** The run's local date (`YYYY-MM-DD`) as a long date in the recipient's language. */
function runDateText(runKey: string, locale: EmailLocale) {
	const [y, m, d] = runKey.split('-').map(Number) as [number, number, number]
	return new Intl.DateTimeFormat(locale, {
		dateStyle: 'full',
		timeZone: 'UTC',
	}).format(new Date(Date.UTC(y, m - 1, d)))
}

/** What one recipient's email holds: the report's rows, cut with that recipient's grants. */
export async function buildForGrants(
	req: ReportRunSpec,
	grants: ReportGrants,
): Promise<Built> {
	const locale = req.locale as EmailLocale
	const run = await runReportInRegion({
		orgId: req.orgId,
		definition: req.report.definition,
		grants,
		timeZone: req.timeZone,
		asOf: new Date(req.now),
	})
	if (!run.ok) {
		return run.kind === 'no_access'
			? { kind: 'no_access' }
			: { kind: 'failed', reason: run.reason }
	}
	return {
		kind: 'table',
		title: req.report.title,
		subtitle: runDateText(req.runKey, locale),
		rows: reportToRows(req.report.definition, run.result),
	}
}

/** The CSV a download link rebuilds: the same rows the email was made from. */
export async function buildCsvRows(
	req: ReportRunSpec,
	grants: ReportGrants,
): Promise<string[][] | { error: 'no_access' | 'failed' }> {
	const built = await buildForGrants(req, grants)
	if (built.kind === 'table') return built.rows
	return { error: built.kind === 'no_access' ? 'no_access' : 'failed' }
}

function grantsKey(grants: ReportGrants) {
	return JSON.stringify([
		[...grants.subjects].sort(),
		grants.scopeIds && [...grants.scopeIds].sort(),
	])
}

export class ReportHasPersonalFieldsError extends Error {
	constructor() {
		super('report_has_personal_fields')
	}
}

/**
 * Runs the request for every recipient and emails each one. Throws
 * `ReportHasPersonalFieldsError` (nothing is sent) for a definition that reads
 * a personal field.
 */
export async function sendScheduledReport(
	req: ReportSendRequest,
): Promise<ReportSendResponse> {
	const personal = personalFieldsUsed(
		getCatalog('organization'),
		req.report.definition,
	)
	if (personal.length > 0) throw new ReportHasPersonalFieldsError()
	if (!isReportEmailEnabled()) {
		return {
			results: req.recipients.map((r) => ({
				userId: r.userId,
				status: 'dropped' as const,
				reason: 'report_email_disabled',
			})),
		}
	}
	const { recipients: ignoredRecipients, ...runSpec } = req
	const base = consentBaseUrl()
	const locale = req.locale as EmailLocale
	const built = new Map<string, Promise<Built>>()
	const results: ReportSendResponse['results'] = []
	for (const recipient of req.recipients) {
		const key = grantsKey(recipient.grants)
		let promise = built.get(key)
		if (!promise) {
			promise = buildForGrants(runSpec, recipient.grants).catch((): Built => ({
				kind: 'failed',
				reason: 'run_error',
			}))
			built.set(key, promise)
		}
		const content = await promise
		if (content.kind === 'no_access') {
			results.push({
				userId: recipient.userId,
				status: 'skipped_no_access',
				reason: 'no_access',
			})
			continue
		}
		if (content.kind === 'failed') {
			results.push({
				userId: recipient.userId,
				status: 'failed',
				reason: content.reason,
			})
			continue
		}
		// The CSV link needs this node's trusted public origin; without one the
		// email still goes, with the report in the body and no link.
		let csvUrl: string | null = null
		if (base) {
			const token = signReportCsvToken({
				o: req.orgId,
				u: recipient.userId,
				exp: Date.now() + REPORT_CSV_TTL_MS,
				spec: { req: runSpec, grants: recipient.grants },
			})
			if (token) {
				csvUrl = `${base}/reports/csv/${encodeURIComponent(req.orgId)}?t=${encodeURIComponent(token)}`
			} else {
				// Ids only, so a large definition does not lose the link unnoticed.
				console.warn('Report CSV link left out: token too long', {
					orgId: req.orgId,
					scheduleId: req.scheduleId,
				})
			}
		}
		const rendered = renderTableEmail({
			locale,
			organizationName: req.organizationName,
			title: content.title,
			subtitle: content.subtitle,
			rows: content.rows,
			reportUrl: req.reportUrl,
			csvUrl,
			unsubscribeUrl: recipient.unsubscribeUrl,
		})
		try {
			const sent = await sendTenantEmail({
				to: recipient.email,
				subject: rendered.subject,
				html: rendered.html,
				text: rendered.text,
				capture: { orgId: req.orgId, messageKind: 'report_schedule' },
				extraHeaders: listUnsubscribeHeaders(recipient.unsubscribeUrl),
			})
			results.push(
				sent.status === 'error'
					? {
							userId: recipient.userId,
							status: 'failed',
							reason: 'email_error',
						}
					: { userId: recipient.userId, status: 'sent' },
			)
		} catch {
			results.push({
				userId: recipient.userId,
				status: 'failed',
				reason: 'email_error',
			})
		}
	}
	return { results }
}
