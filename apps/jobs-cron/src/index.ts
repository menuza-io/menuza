import {
	CALENDAR_SYNC_JOB_PATH,
	CalendarSyncWorkflow,
	type CalendarSyncWorkflowParams,
} from './calendar-sync-workflow'
import {
	HERO_VIDEO_JOB_PATH,
	HeroVideoWorkflow,
	type HeroVideoWorkflowParams,
} from './hero-video-workflow'
import { MarketingJourneyWorkflow } from './marketing-journey-workflow'
import {
	MEDIA_RESTYLE_JOB_PATH,
	MediaRestyleWorkflow,
	type MediaRestyleWorkflowParams,
} from './media-restyle-workflow'
import {
	OCCASION_SCHEDULE_JOB_PATH,
	OccasionScheduleWorkflow,
	type OccasionScheduleWorkflowParams,
} from './occasion-schedule-workflow'
import {
	MENU_IMPORT_PATH,
	MenuImportWorkflow,
	type MenuImportWorkflowParams,
} from './menu-import-workflow'
import {
	MENU_SCHEDULE_JOB_PATH,
	MenuScheduleWorkflow,
	type MenuScheduleWorkflowParams,
} from './menu-schedule-workflow'
import {
	MENU_SYNC_JOB_PATH,
	MenuSyncWorkflow,
	type MenuSyncWorkflowParams,
} from './menu-sync-workflow'
import {
	OPERATOR_ALERTS_JOB_PATH,
	OperatorAlertsWorkflow,
	type OperatorAlertsWorkflowParams,
} from './operator-alerts-workflow'
import {
	PHOTO_QUALITY_JOB_PATH,
	PhotoQualityWorkflow,
	type PhotoQualityWorkflowParams,
} from './photo-quality-workflow'
import {
	SOCIAL_PUBLISH_PATH,
	SocialPostWorkflow,
	type SocialPostWorkflowParams,
} from './social-post-workflow'
import { StorageMigrationWorkflow } from './storage-migration-workflow'
import type { MarketingJourneyWorkflowParams } from './types'
import {
	WEBSITE_PUBLISH_PATH,
	WebsitePublishWorkflow,
	type WebsitePublishWorkflowParams,
} from './website-publish-workflow'
import {
	WebsiteImportWorkflow,
	type WebsiteImportWorkflowParams,
} from './website-import-workflow'

export interface Env {
	APP_BASE_URL: string
	INTERNAL_COMMAND_TOKEN: string
	TENANT_API_URL?: string
	TENANT_API_URL_KSA?: string
	STORAGE_MIGRATION_WORKFLOW: Workflow<{ migrationId: string }>
	MARKETING_JOURNEY_WORKFLOW: Workflow<MarketingJourneyWorkflowParams>
	SOCIAL_POST_WORKFLOW: Workflow<SocialPostWorkflowParams>
	WEBSITE_PUBLISH_WORKFLOW: Workflow<WebsitePublishWorkflowParams>
	WEBSITE_IMPORT_WORKFLOW: Workflow<WebsiteImportWorkflowParams>
	MENU_SCHEDULE_WORKFLOW: Workflow<MenuScheduleWorkflowParams>
	MENU_IMPORT_WORKFLOW: Workflow<MenuImportWorkflowParams>
	CALENDAR_SYNC_WORKFLOW: Workflow<CalendarSyncWorkflowParams>
	HERO_VIDEO_WORKFLOW: Workflow<HeroVideoWorkflowParams>
	OCCASION_SCHEDULE_WORKFLOW: Workflow<OccasionScheduleWorkflowParams>
	PHOTO_QUALITY_WORKFLOW: Workflow<PhotoQualityWorkflowParams>
	MEDIA_RESTYLE_WORKFLOW: Workflow<MediaRestyleWorkflowParams>
	OPERATOR_ALERTS_WORKFLOW: Workflow<OperatorAlertsWorkflowParams>
	MENU_SYNC_WORKFLOW: Workflow<MenuSyncWorkflowParams>
}

// The Workers free plan allows five cron triggers per Worker, so daily jobs
// share a trigger instead of each getting its own.
export const JOB_ROUTES: Record<string, readonly string[]> = {
	// Every 15 minutes: pending custom domains and nameserver moves become live
	// (and their operators are told), domain registrations progress, renewals and
	// their reminders run, email forwarding and sending domains are checked
	// (#139, #283, #183, #276, #103), and POS/delivery menu sync outbox rows drain (#74).
	// The App guards each task's own cadence.
	'*/15 * * * *': [
		'/resources/jobs/domain-status',
		// Batched form response emails that waited out a member's 10-minute
		// window (#142).
		'/resources/jobs/form-alerts',
		// POS and delivery menu/availability outbox sweep (#74).
		MENU_SYNC_JOB_PATH,
	],
	'0 2 * * *': [
		'/resources/jobs/audit-log-archival',
		'/resources/jobs/integration-log-prune',
		'/resources/jobs/menu-snapshot-prune',
		// Website versions of deleted pages after 30 days, and finished schedules (#85).
		'/resources/jobs/website-version-prune',
		// A/B tests past 60 days or at the visitor cap end (#338).
		'/resources/jobs/website-experiments',
	],
	'0 3 * * *': [
		'/resources/jobs/mcp-token-cleanup',
		'/resources/jobs/job-postings-expiry',
		'/resources/jobs/seat-reconcile',
		// Modules whose plan stopped including them go read only for 30 days and
		// then off (#127).
		'/resources/jobs/module-downgrades',
		// Season-paused locations whose date came resume, and owners are told 7
		// days before an automatic resume (#128).
		'/resources/jobs/season-resume',
		// Weekly per keyword; daily so new keywords get a baseline next day (#182).
		'/resources/jobs/seo-rank-check',
		// Daily Search Console fetch (#138).
		'/resources/jobs/search-console-sync',
		// Daily Google Business Profile performance metrics (#136).
		'/resources/jobs/gbp-metrics',
		// Daily branded customer app store health and developer account expiry
		// alerts (#156); the App reads each app's stores at most once a day.
		'/resources/jobs/customer-app-health',
		// Nightly full-menu sync for connected delivery platforms (#74).
		`${MENU_SYNC_JOB_PATH}?nightly=1`,
		// Daily check that delivery platform menus match Menuza (#144).
		'/resources/jobs/menu-check',
		// Daily payment account deadline reminders (#269) and dispute reminders (#187).
		'/resources/jobs/payment-account-check',
		// Setup reminders: the owner of an organization that stalled before going
		// live gets one email about the next step at 1, 3 and 7 days (#271).
		'/resources/jobs/setup-reminders',
	],
	'0 4 * * *': [
		'/resources/jobs/gdpr-erasure',
		'/resources/jobs/voice-retention',
		'/resources/jobs/staffing-outbox',
	],
	// form-submission-retention stays off this schedule. Turning it on deletes
	// submissions older than 365 days, including existing lead data, and needs
	// its own rollout (notice, per-org window, and a bounded first run).
}

// The hourly trigger fans out to the regional nodes: engagement sync and the
// staff tick. They are independent, so one failing never blocks the other.
const TENANT_HOURLY_CRON = '0 * * * *'

// Also hourly, but an App job: re-checks reservation payment sessions and
// refunds the regions still list as pending (the App is the only caller of the
// payment providers).
// Not exported: workerd requires every named export of a Worker entry module
// to be a handler or ExportedHandler, and a string constant fails startup.
const RESERVATION_PAYMENTS_RECONCILE_PATH =
	'/resources/jobs/reservation-payments-reconcile'
// Hourly App job: re-drives restaurant order provider refunds the regions
// still list as pending (executes unsent ones, reads back stale ones).
const RESTAURANT_ORDER_REFUNDS_RECONCILE_PATH =
	'/resources/jobs/restaurant-order-refunds-reconcile'
// Hourly App job: fetches the status of shipped print orders whose vendor
// webhook may have been missed.
const PRINT_SYNC_PATH = '/resources/jobs/print-sync'
// Hourly App job: scheduled report emails (#121), the monthly results email on
// the 2nd (#221) and the weekly accounting email (#189). Each runs when its own
// local time says so; the job is idempotent.
const REPORT_SCHEDULES_PATH = '/resources/jobs/report-schedules'
// Hourly App job: ends expired impersonation sessions and writes their END
// audit entries (a session lasts 15 minutes, so a daily sweep would be late).
const IMPERSONATION_CLEANUP_PATH = '/resources/jobs/impersonation-cleanup'
// Hourly App job: Google Business Profile sync sweep (outbox pushes, listing
// diffs, daily verification check, weekly order links, coalesced menu & photos).
const GBP_SYNC_PATH = '/resources/jobs/gbp-sync'
// Workflows sleep at most 365 days; a day of margin covers clock skew between
// the App and this Worker. A post due later is left to the hourly
// social-publish sweep (the App logs the refused wake-up and carries on).
const SOCIAL_POST_MAX_LEAD_MS = 364 * 24 * 60 * 60_000
// A scheduled website publish is at most 90 days ahead (#180), well inside the
// year a Workflow can sleep; the same margin applies.
const WEBSITE_PUBLISH_MAX_LEAD_MS = 364 * 24 * 60 * 60_000
// A scheduled menu changeover is at most 90 days ahead (#149).
const MENU_SCHEDULE_MAX_LEAD_MS = 90 * 24 * 60 * 60_000
// Quiet hours end within a day, so a wake-up is never further ahead than this.
const OPERATOR_ALERTS_MAX_LEAD_MS = 3 * 24 * 60 * 60_000
// Coalesced menu syncs and retries are at most hours ahead; cap at 3 days.
const MENU_SYNC_MAX_LEAD_MS = 3 * 24 * 60 * 60_000
// The marketing calendar's daily wake-up (#152) is at most two days ahead.
const OCCASION_SCHEDULE_MAX_LEAD_MS = 2 * 24 * 60 * 60_000
// A calendar is read every few hours (#319); a wake-up is never further ahead
// than a month, and the hourly sweep covers one that is refused.
const CALENDAR_SYNC_MAX_LEAD_MS = 30 * 24 * 60 * 60_000

async function safeCompareAsync(
	a: string | null | undefined,
	b: string | null | undefined,
): Promise<boolean> {
	if (!a || !b) return false

	const encoder = new TextEncoder()
	const hash = async (value: string) => {
		const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value))
		return new Uint8Array(digest)
	}

	const hashA = await hash(a)
	const hashB = await hash(b)
	if (hashA.length !== hashB.length) return false

	let result = 0
	for (let i = 0; i < hashA.length; i++) {
		result |= hashA[i]! ^ hashB[i]!
	}
	return result === 0
}

// Same markers as packages/security/src/insecure-secret.ts (this Worker does not
// depend on that package): the documented placeholder values must never
// authenticate a request. index.test.ts fails when the lists drift.
export const INSECURE_SECRET_MARKERS = [
	'your-jwt-secret',
	'do-not-use-in-prod',
	'change-me',
	'changeme',
	'super-duper-secret',
	'super-duper-s3cret',
	'super-duper-s3cr3t',
	'test-session-secret',
]

function isLocalUrl(value: string | undefined) {
	try {
		const { hostname } = new URL(value ?? '')
		return (
			hostname === 'localhost' ||
			hostname === '127.0.0.1' ||
			hostname === '[::1]' ||
			hostname.endsWith('.localhost') ||
			hostname.endsWith('.test')
		)
	} catch {
		return false
	}
}

async function requireInternalAuth(request: Request, env: Env) {
	// A missing or short secret must not make `Bearer undefined` a valid token.
	const configured = env.INTERNAL_COMMAND_TOKEN
	if (
		!configured ||
		configured.length < 16 ||
		// The documented dev token stays usable for `wrangler dev`, where the App
		// is on localhost; a deployed Worker must not accept a published value.
		(!isLocalUrl(env.APP_BASE_URL) &&
			INSECURE_SECRET_MARKERS.some((m) => configured.toLowerCase().includes(m)))
	) {
		return new Response('Unauthorized', { status: 401 })
	}
	const authHeader = request.headers.get('Authorization')
	const isAuthorized = await safeCompareAsync(
		authHeader,
		`Bearer ${env.INTERNAL_COMMAND_TOKEN}`,
	)
	if (!isAuthorized) {
		return new Response('Unauthorized', { status: 401 })
	}
	return null
}

/**
 * POSTs to every configured regional tenant-api node in parallel and fails if
 * any node fails. Shared by the hourly jobs that fan out to the regions.
 */
async function invokeTenantNodes(
	env: Env,
	options: { path: string; body: Record<string, unknown>; label: string },
) {
	const targets = [env.TENANT_API_URL, env.TENANT_API_URL_KSA].filter(
		(url): url is string => Boolean(url),
	)

	const results = await Promise.allSettled(
		targets.map(async (baseUrl) => {
			const response = await fetch(
				`${baseUrl.replace(/\/$/, '')}${options.path}`,
				{
					method: 'POST',
					headers: {
						Authorization: `Bearer ${env.INTERNAL_COMMAND_TOKEN}`,
						'Content-Type': 'application/json',
					},
					body: JSON.stringify(options.body),
				},
			)

			if (!response.ok) {
				const body = await response.text().catch(() => '')
				throw new Error(
					`${options.label} failed for ${baseUrl}: ${response.status} ${response.statusText}${body ? `\n${body}` : ''}`,
				)
			}

			const body = (await response.json()) as Record<string, unknown> | null

			// A fan-out route answers 200 even when individual organizations
			// failed inside it; the failure lives in the body. Treat a reported
			// failure the same as an HTTP error so the run (and the logs) surface
			// it instead of passing silently. Sources parked and till sales sent to
			// review for a missing upload fail the run that found them; the
			// standing totals (still waiting from earlier runs) are logged instead,
			// so one undecided item does not fail every later run and hide new
			// failures behind it.
			if (body && typeof body === 'object') {
				const reported = {
					success: body.success,
					errors: body.errors,
					outboxParked: body.outboxParked,
					outboxParkedTotal: body.outboxParkedTotal,
					uploadsMissing: body.uploadsMissing,
					uploadsMissingTotal: body.uploadsMissingTotal,
					orgsDeferred: body.orgsDeferred,
				}
				const positive = (value: unknown) =>
					typeof value === 'number' && value > 0
				if (
					reported.success === false ||
					positive(reported.errors) ||
					positive(reported.outboxParked) ||
					positive(reported.uploadsMissing)
				) {
					throw new Error(
						`${options.label} reported failures for ${baseUrl}: ${JSON.stringify(reported)}`,
					)
				}
				if (
					positive(reported.outboxParkedTotal) ||
					positive(reported.uploadsMissingTotal)
				) {
					console.warn(`${options.label}: items waiting for an operator`, {
						node: baseUrl.replace(/\/$/, ''),
						outboxParkedTotal: reported.outboxParkedTotal,
						uploadsMissingTotal: reported.uploadsMissingTotal,
					})
				}
			}

			return body
		}),
	)

	const failures = results.filter((result) => result.status === 'rejected')
	if (failures.length > 0) {
		throw new Error(
			failures
				.map((failure) =>
					failure.status === 'rejected' ? failure.reason : null,
				)
				.filter(Boolean)
				.join('\n'),
		)
	}

	return results
}

async function invokeTenantEngagementSync(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/marketing/sync-engagement',
		body: { lookbackHours: 48 },
		label: 'Tenant engagement sync',
	})
}

/**
 * The staff tick: reminders, alerts and automatic clock-outs for every
 * organization on each regional node. It rides this hourly trigger (the Worker
 * has no spare cron slot), so on its own it runs at hourly granularity. The US
 * Workers node also wakes per-organization Durable Object alarms, and the OCI
 * node runs an in-process interval, which make it sub-hourly where staff are
 * clocked in; this call is the safety net for both. Every task is idempotent.
 * The response is counts only.
 */
async function invokeTenantStaffTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/staff/tick',
		body: {},
		label: 'Tenant staff tick',
	})
}

/**
 * The reservations tick: due guest messages and reminders, expired holds and
 * requests, automatic no-shows and manager alerts for every organization on
 * each regional node. Like the staff tick it rides the hourly trigger as the
 * safety net for the Durable Object alarms (US) and the in-process interval
 * (OCI). Every task is idempotent. The response is counts only.
 */
async function invokeTenantReservationsTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/reservations/tick',
		body: {},
		label: 'Tenant reservations tick',
	})
}

/**
 * The loyalty tick: expired reward holds and till approvals, reconciliation
 * retries for queued purchases, till sales that never uploaded, and purges.
 * The hourly safety net for the Durable Object alarms and the OCI interval.
 */
async function invokeTenantLoyaltyTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/loyalty/tick',
		body: {},
		label: 'Tenant loyalty tick',
	})
}

/**
 * The gift card tick: releases timed holds on risky purchases, voids purchases
 * whose payment never started and sends the receipts and cards that are due.
 * The hourly safety net for the Durable Object alarms and the OCI interval.
 * Idempotent; the response is counts only.
 */
async function invokeTenantGiftCardsTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/gift-cards/tick',
		body: {},
		label: 'Tenant gift cards tick',
	})
}

/**
 * The inventory tick: low-stock digests, counts waiting for review, orders due
 * and price rises, each recorded once per organization and handed to the App
 * (retrying what the App could not take). The hourly cron does the daily
 * digests; the Durable Object alarm and the OCI interval retry sub-hourly.
 * Idempotent; the response is counts only.
 */
async function invokeTenantInventoryTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/inventory/tick',
		body: {},
		label: 'Tenant inventory tick',
	})
}

/**
 * The guest order messages tick: retries receipts and status messages whose
 * send failed. The hourly safety net for the Durable Object alarms (US) and the
 * in-process interval (OCI). Idempotent; the response is counts only.
 */
async function invokeTenantOrderMessagesTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/order-messages/tick',
		body: {},
		label: 'Tenant order messages tick',
	})
}

/**
 * The Auto Popular tick (#97): computes top-selling items per org once a day
 * from regional order counts and posts item IDs only to the US App.
 */
async function invokeTenantMenuPopularTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/menu/popular/tick',
		body: {},
		label: 'Tenant menu popular tick',
	})
}

/**
 * The guest photos tick (#148): purges rejected guest photo submissions and
 * their R2 objects older than 30 days on each regional node.
 */
async function invokeTenantGuestPhotosTick(env: Env) {
	return invokeTenantNodes(env, {
		path: '/api/guest-photos/tick',
		body: {},
		label: 'Tenant guest photos tick',
	})
}

async function invokeJob(env: Env, path: string) {
	const response = await fetch(
		`${env.APP_BASE_URL.replace(/\/$/, '')}${path}`,
		{
			method: 'POST',
			headers: {
				Authorization: `Bearer ${env.INTERNAL_COMMAND_TOKEN}`,
			},
		},
	)

	if (!response.ok) {
		const body = await response.text().catch(() => '')
		throw new Error(
			`Job ${path} failed: ${response.status} ${response.statusText}${body ? `\n${body}` : ''}`,
		)
	}

	return response.json()
}

export default {
	async fetch(request: Request, env: Env) {
		const url = new URL(request.url)
		const pathname = url.pathname

		if (pathname === '/api/health' || pathname === '/health') {
			return Response.json(
				{
					status: 'ok',
					timestamp: new Date().toISOString(),
					service: 'jobs-cron',
				},
				{
					status: 200,
					headers: {
						'Cache-Control': 'no-cache, no-store, must-revalidate',
						'Content-Type': 'application/json',
					},
				},
			)
		}

		// =========================================================================
		// 1. Storage Migration Workflow Endpoints
		// =========================================================================
		if (
			(pathname === '/workflows/storage-migration/start' ||
				pathname === '/api/workflows/storage-migration/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				migrationId?: string
			}
			if (!body.migrationId) {
				return Response.json(
					{ error: 'migrationId is required' },
					{ status: 400 },
				)
			}

			const instance = await env.STORAGE_MIGRATION_WORKFLOW.create({
				id: body.migrationId,
				params: { migrationId: body.migrationId },
			})

			return Response.json({ success: true, instanceId: instance.id })
		}

		// =========================================================================
		// 2. Marketing Journey Workflow: Start
		// POST /api/workflows/marketing-journey/start
		// POST /workflows/marketing-journey/start
		// =========================================================================
		if (
			(pathname === '/api/workflows/marketing-journey/start' ||
				pathname === '/workflows/marketing-journey/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as Partial<
				MarketingJourneyWorkflowParams & {
					tenantId?: string
					journeyGraph?: MarketingJourneyWorkflowParams['graph']
				}
			>

			const orgId = body.orgId || body.tenantId
			const journeyId = body.journeyId
			const customerId = body.customerId
			const graph = body.graph || body.journeyGraph

			if (!orgId || !journeyId || !customerId || !graph) {
				return Response.json(
					{
						error:
							'Missing required parameters: orgId, journeyId, customerId, and graph are required',
					},
					{ status: 400 },
				)
			}

			// The workflow sends INTERNAL_COMMAND_TOKEN to this URL, so it must be one
			// of the configured regional nodes, never an arbitrary caller-chosen host.
			if (body.tenantApiUrl) {
				const allowed = [env.TENANT_API_URL, env.TENANT_API_URL_KSA]
					.filter((u): u is string => Boolean(u))
					.map((u) => u.replace(/\/$/, ''))
				const requested = String(body.tenantApiUrl).replace(/\/$/, '')
				// Local development sets no regional URLs: the dispatchers default to
				// localhost, so a loopback target is accepted only when the App itself
				// is local too. A deployed Worker never sends the token to loopback.
				const localDevTarget =
					allowed.length === 0 &&
					isLocalUrl(env.APP_BASE_URL) &&
					isLocalUrl(requested)
				if (!localDevTarget && !allowed.includes(requested)) {
					return Response.json(
						{ error: 'tenantApiUrl is not a configured tenant-api node' },
						{ status: 400 },
					)
				}
			}

			const runId = body.runId || body.journeyInstanceId || crypto.randomUUID()
			const instanceId = `journey-${runId}`

			const workflowParams: MarketingJourneyWorkflowParams = {
				orgId,
				journeyId,
				runId,
				customerId,
				tenantApiUrl: body.tenantApiUrl,
				dataRegion: body.dataRegion,
				triggerEvent: body.triggerEvent,
				graph,
				triggerPayload: body.triggerPayload,
			}

			const instance = await env.MARKETING_JOURNEY_WORKFLOW.create({
				id: instanceId,
				params: workflowParams,
			})

			return Response.json({
				success: true,
				instanceId: instance.id,
				runId,
			})
		}

		// =========================================================================
		// Social Post Workflow: wake the App when a scheduled post is due
		// POST /workflows/social-post/start  { postId, runAt }
		// =========================================================================
		if (
			(pathname === '/workflows/social-post/start' ||
				pathname === '/api/workflows/social-post/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				postId?: unknown
				runAt?: unknown
			}
			const postId = typeof body.postId === 'string' ? body.postId : ''
			const runAt =
				typeof body.runAt === 'string' ? new Date(body.runAt) : new Date('')
			if (!/^[a-z0-9]{8,64}$/i.test(postId) || Number.isNaN(runAt.getTime())) {
				return Response.json(
					{ error: 'postId and runAt are required' },
					{ status: 400 },
				)
			}

			if (runAt.getTime() - Date.now() > SOCIAL_POST_MAX_LEAD_MS) {
				return Response.json(
					{ error: 'runAt is too far ahead to wait for' },
					{ status: 400 },
				)
			}

			// One instance per post and time: starting it twice is harmless.
			// A runAt already past publishes at once.
			const instanceId = `social-${postId}-${runAt.getTime()}`
			try {
				const instance = await env.SOCIAL_POST_WORKFLOW.create({
					id: instanceId,
					params: { postId, runAt: runAt.toISOString() },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start social post workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Website import (#140): POST /workflows/website-import/start { importId }
		// =========================================================================
		if (
			(pathname === '/workflows/website-import/start' ||
				pathname === '/api/workflows/website-import/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized
			const body = ((await request.json().catch(() => ({}))) || {}) as {
				importId?: unknown
			}
			const importId = typeof body.importId === 'string' ? body.importId : ''
			if (!/^[a-z0-9]{8,64}$/i.test(importId)) {
				return Response.json({ error: 'importId is required' }, { status: 400 })
			}
			const instanceId = `website-import-${importId}`
			try {
				const instance = await env.WEBSITE_IMPORT_WORKFLOW.create({
					id: instanceId,
					params: { importId },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start website import workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Website Publish Workflow: wake the App when a scheduled publish is due
		// POST /workflows/website-publish/start  { scheduleId, runAt }  (#180)
		// =========================================================================
		if (
			(pathname === '/workflows/website-publish/start' ||
				pathname === '/api/workflows/website-publish/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				scheduleId?: unknown
				runAt?: unknown
			}
			const scheduleId =
				typeof body.scheduleId === 'string' ? body.scheduleId : ''
			const runAt =
				typeof body.runAt === 'string' ? new Date(body.runAt) : new Date('')
			if (
				!/^[a-z0-9]{8,64}$/i.test(scheduleId) ||
				Number.isNaN(runAt.getTime())
			) {
				return Response.json(
					{ error: 'scheduleId and runAt are required' },
					{ status: 400 },
				)
			}
			if (runAt.getTime() - Date.now() > WEBSITE_PUBLISH_MAX_LEAD_MS) {
				return Response.json(
					{ error: 'runAt is too far ahead to wait for' },
					{ status: 400 },
				)
			}

			// One instance per schedule and time: starting it twice is harmless.
			const instanceId = `website-${scheduleId}-${runAt.getTime()}`
			try {
				const instance = await env.WEBSITE_PUBLISH_WORKFLOW.create({
					id: instanceId,
					params: { scheduleId, runAt: runAt.toISOString() },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start website publish workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Operator Alerts Workflow: wake the App when quiet hours end so held
		// alerts go out on time — POST /workflows/operator-alerts/start { runAt }
		// (#366)
		// =========================================================================
		if (
			(pathname === '/workflows/operator-alerts/start' ||
				pathname === '/api/workflows/operator-alerts/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				runAt?: unknown
			}
			const runAt =
				typeof body.runAt === 'string' ? new Date(body.runAt) : new Date('')
			if (Number.isNaN(runAt.getTime())) {
				return Response.json({ error: 'runAt is required' }, { status: 400 })
			}
			if (runAt.getTime() - Date.now() > OPERATOR_ALERTS_MAX_LEAD_MS) {
				return Response.json(
					{ error: 'runAt is too far ahead to wait for' },
					{ status: 400 },
				)
			}

			// One instance per quiet-hours end (to the minute): every alert held for
			// the same moment shares it, and the App sends each alert once.
			const instanceId = `operator-alerts-${Math.floor(runAt.getTime() / 60_000)}`
			try {
				const instance = await env.OPERATOR_ALERTS_WORKFLOW.create({
					id: instanceId,
					params: { runAt: runAt.toISOString() },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start operator alerts workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Menu Sync Workflow: wake the App when queued POS/delivery outbox rows are
		// due — POST /workflows/menu-sync/start { runAt } (#74)
		// =========================================================================
		if (
			(pathname === '/workflows/menu-sync/start' ||
				pathname === '/api/workflows/menu-sync/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				runAt?: unknown
			}
			const runAt =
				typeof body.runAt === 'string' ? new Date(body.runAt) : new Date('')
			if (Number.isNaN(runAt.getTime())) {
				return Response.json({ error: 'runAt is required' }, { status: 400 })
			}
			if (runAt.getTime() - Date.now() > MENU_SYNC_MAX_LEAD_MS) {
				return Response.json(
					{ error: 'runAt is too far ahead to wait for' },
					{ status: 400 },
				)
			}

			// Bucket per 15-second window so bursts of edits share one wake-up.
			const instanceId = `menu-sync-${Math.floor(runAt.getTime() / 15_000)}`
			try {
				const instance = await env.MENU_SYNC_WORKFLOW.create({
					id: instanceId,
					params: { runAt: runAt.toISOString() },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start menu sync workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Menu Schedule Workflow: wake the App when a scheduled menu changeover is
		// due — POST /workflows/menu-schedule/start { scheduleId, runAt } (#149)
		// =========================================================================
		if (
			(pathname === '/workflows/menu-schedule/start' ||
				pathname === '/api/workflows/menu-schedule/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				scheduleId?: unknown
				runAt?: unknown
			}
			const scheduleId =
				typeof body.scheduleId === 'string' ? body.scheduleId : ''
			const runAt =
				typeof body.runAt === 'string' ? new Date(body.runAt) : new Date('')
			if (
				!/^[a-z0-9]{8,64}$/i.test(scheduleId) ||
				Number.isNaN(runAt.getTime())
			) {
				return Response.json(
					{ error: 'scheduleId and runAt are required' },
					{ status: 400 },
				)
			}
			if (runAt.getTime() - Date.now() > MENU_SCHEDULE_MAX_LEAD_MS) {
				return Response.json(
					{ error: 'runAt is too far ahead to wait for' },
					{ status: 400 },
				)
			}

			const instanceId = `menu-${scheduleId}-${runAt.getTime()}`
			try {
				const instance = await env.MENU_SCHEDULE_WORKFLOW.create({
					id: instanceId,
					params: { scheduleId, runAt: runAt.toISOString() },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start menu schedule workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Hero video (#301): POST /workflows/hero-video/start { generationId }
		// =========================================================================
		if (
			(pathname === '/workflows/hero-video/start' ||
				pathname === '/api/workflows/hero-video/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				generationId?: unknown
			}
			const generationId =
				typeof body.generationId === 'string' ? body.generationId : ''
			if (!/^[a-z0-9]{8,64}$/i.test(generationId)) {
				return Response.json(
					{ error: 'generationId is required' },
					{ status: 400 },
				)
			}
			const instanceId = `hero-video-${generationId}`
			try {
				const instance = await env.HERO_VIDEO_WORKFLOW.create({
					id: instanceId,
					params: { generationId },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start hero video workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Photo quality (#145): POST /workflows/photo-quality/start { organizationId }
		// =========================================================================
		if (
			(pathname === '/workflows/photo-quality/start' ||
				pathname === '/api/workflows/photo-quality/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				organizationId?: unknown
			}
			const organizationId =
				typeof body.organizationId === 'string' ? body.organizationId : ''
			if (!/^[A-Za-z0-9_-]{8,64}$/.test(organizationId)) {
				return Response.json(
					{ error: 'organizationId is required' },
					{ status: 400 },
				)
			}
			// One instance per id and 10-minute window: a retry inside the window
			// joins the running instance, a later one can start a fresh pass.
			const instanceId = `photo-quality-${organizationId}-${Math.floor(Date.now() / 600_000)}`
			try {
				const instance = await env.PHOTO_QUALITY_WORKFLOW.create({
					id: instanceId,
					params: { organizationId },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start photo quality workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Menu restyle (#146): POST /workflows/media-restyle/start { runId }
		// =========================================================================
		if (
			(pathname === '/workflows/media-restyle/start' ||
				pathname === '/api/workflows/media-restyle/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				runId?: unknown
			}
			const runId = typeof body.runId === 'string' ? body.runId : ''
			if (!/^[A-Za-z0-9_-]{8,64}$/.test(runId)) {
				return Response.json({ error: 'runId is required' }, { status: 400 })
			}
			// One instance per id and 10-minute window: a retry inside the window
			// joins the running instance, a later one can start a fresh pass.
			const instanceId = `media-restyle-${runId}-${Math.floor(Date.now() / 600_000)}`
			try {
				const instance = await env.MEDIA_RESTYLE_WORKFLOW.create({
					id: instanceId,
					params: { runId },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start media restyle workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Calendar sync (#319): wake the App when a connected Google Calendar is
		// due — POST /workflows/calendar-sync/start { sourceId, runAt }
		// =========================================================================
		if (
			(pathname === '/workflows/calendar-sync/start' ||
				pathname === '/api/workflows/calendar-sync/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				sourceId?: unknown
				runAt?: unknown
			}
			const sourceId = typeof body.sourceId === 'string' ? body.sourceId : ''
			const runAt =
				typeof body.runAt === 'string' ? new Date(body.runAt) : new Date('')
			if (
				!/^[a-z0-9]{8,64}$/i.test(sourceId) ||
				Number.isNaN(runAt.getTime())
			) {
				return Response.json(
					{ error: 'sourceId and runAt are required' },
					{ status: 400 },
				)
			}
			if (runAt.getTime() - Date.now() > CALENDAR_SYNC_MAX_LEAD_MS) {
				return Response.json(
					{ error: 'runAt is too far ahead to wait for' },
					{ status: 400 },
				)
			}

			const instanceId = `calendar-${sourceId}-${runAt.getTime()}`
			try {
				const instance = await env.CALENDAR_SYNC_WORKFLOW.create({
					id: instanceId,
					params: { sourceId, runAt: runAt.toISOString() },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start calendar sync workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Marketing calendar Auto-schedule (#152): the App's daily wake-up —
		// POST /workflows/occasion-schedule/start { runAt }
		// =========================================================================
		if (
			(pathname === '/workflows/occasion-schedule/start' ||
				pathname === '/api/workflows/occasion-schedule/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				runAt?: unknown
			}
			const runAt =
				typeof body.runAt === 'string' ? new Date(body.runAt) : new Date('')
			if (Number.isNaN(runAt.getTime())) {
				return Response.json({ error: 'runAt is required' }, { status: 400 })
			}
			if (runAt.getTime() - Date.now() > OCCASION_SCHEDULE_MAX_LEAD_MS) {
				return Response.json(
					{ error: 'runAt is too far ahead to wait for' },
					{ status: 400 },
				)
			}
			// One instance per wake-up instant: a second start for the same one is
			// the same wake-up, not another.
			const instanceId = `occasions-${runAt.getTime()}`
			try {
				const instance = await env.OCCASION_SCHEDULE_WORKFLOW.create({
					id: instanceId,
					params: { runAt: runAt.toISOString() },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start occasion schedule workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// Menu import (#73): POST /workflows/menu-import/start { importId }
		// =========================================================================
		if (
			(pathname === '/workflows/menu-import/start' ||
				pathname === '/api/workflows/menu-import/start') &&
			request.method === 'POST'
		) {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const body = ((await request.json().catch(() => ({}))) || {}) as {
				importId?: unknown
			}
			const importId = typeof body.importId === 'string' ? body.importId : ''
			if (!/^[a-z0-9]{8,64}$/i.test(importId)) {
				return Response.json({ error: 'importId is required' }, { status: 400 })
			}
			const instanceId = `menu-import-${importId}`
			try {
				const instance = await env.MENU_IMPORT_WORKFLOW.create({
					id: instanceId,
					params: { importId },
				})
				return Response.json({ success: true, instanceId: instance.id })
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err)
				if (/already[ _]exists/i.test(message)) {
					return Response.json({ success: true, instanceId })
				}
				return Response.json(
					{ error: 'Failed to start menu import workflow', message },
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// 3. Marketing Journey Workflow: Cancel / Terminate
		// POST /api/workflows/marketing-journey/:instanceId/cancel
		// POST /workflows/marketing-journey/:instanceId/cancel
		// =========================================================================
		const cancelMatch = pathname.match(
			/^(?:\/api)?\/workflows\/marketing-journey\/([^/]+)\/cancel$/,
		)
		if (cancelMatch && request.method === 'POST') {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const instanceId = cancelMatch[1]
			if (!instanceId || instanceId === 'start') {
				return Response.json(
					{ error: 'Instance ID is required' },
					{ status: 400 },
				)
			}

			try {
				const instance = await env.MARKETING_JOURNEY_WORKFLOW.get(instanceId)
				await instance.terminate()
				return Response.json({
					success: true,
					instanceId,
					status: 'terminated',
				})
			} catch (err) {
				return Response.json(
					{
						error: 'Failed to terminate workflow instance',
						message: err instanceof Error ? err.message : String(err),
					},
					{ status: 500 },
				)
			}
		}

		// =========================================================================
		// 4. Marketing Journey Workflow: Status Query
		// GET /api/workflows/marketing-journey/:instanceId
		// GET /workflows/marketing-journey/:instanceId
		// =========================================================================
		const statusMatch = pathname.match(
			/^(?:\/api)?\/workflows\/marketing-journey\/([^/]+)$/,
		)
		if (statusMatch && request.method === 'GET') {
			const unauthorized = await requireInternalAuth(request, env)
			if (unauthorized) return unauthorized

			const instanceId = statusMatch[1]
			if (!instanceId || instanceId === 'start') {
				return new Response('Not Found', { status: 404 })
			}

			try {
				const instance = await env.MARKETING_JOURNEY_WORKFLOW.get(instanceId)
				const status = await instance.status()
				return Response.json({
					success: true,
					instanceId,
					status,
				})
			} catch (err) {
				return Response.json(
					{
						error: 'Failed to retrieve workflow status',
						message: err instanceof Error ? err.message : String(err),
					},
					{ status: 500 },
				)
			}
		}

		return new Response('Not Found', { status: 404 })
	},

	async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
		if (event.cron === TENANT_HOURLY_CRON) {
			for (const [name, run] of [
				['Tenant engagement sync', invokeTenantEngagementSync],
				['Tenant staff tick', invokeTenantStaffTick],
				['Tenant reservations tick', invokeTenantReservationsTick],
				['Tenant loyalty tick', invokeTenantLoyaltyTick],
				['Tenant gift cards tick', invokeTenantGiftCardsTick],
				[
					'Reservation payments reconcile',
					(jobEnv: Env) =>
						invokeJob(jobEnv, RESERVATION_PAYMENTS_RECONCILE_PATH),
				],
				[
					'Print order sync',
					(jobEnv: Env) => invokeJob(jobEnv, PRINT_SYNC_PATH),
				],
				[
					'Report emails',
					(jobEnv: Env) => invokeJob(jobEnv, REPORT_SCHEDULES_PATH),
				],
				// Scheduled social posts are woken on time by SocialPostWorkflow;
				// this sweep only catches a wake-up that could not be started.
				[
					'Social post sweep',
					(jobEnv: Env) => invokeJob(jobEnv, SOCIAL_PUBLISH_PATH),
				],
				[
					'Impersonation cleanup',
					(jobEnv: Env) => invokeJob(jobEnv, IMPERSONATION_CLEANUP_PATH),
				],
				['Tenant inventory tick', invokeTenantInventoryTick],
				['Tenant order messages tick', invokeTenantOrderMessagesTick],
				[
					'Restaurant order refunds reconcile',
					(jobEnv: Env) =>
						invokeJob(jobEnv, RESTAURANT_ORDER_REFUNDS_RECONCILE_PATH),
				],
				[
					'Google Business Profile sync sweep',
					(jobEnv: Env) => invokeJob(jobEnv, GBP_SYNC_PATH),
				],
				// Scheduled website publishes are woken on time by
				// WebsitePublishWorkflow; this sweep catches a wake-up that could not
				// be started and retries a publish that failed (#180).
				[
					'Website publish sweep',
					(jobEnv: Env) => invokeJob(jobEnv, WEBSITE_PUBLISH_PATH),
				],
				// Scheduled menu changeovers are woken on time by MenuScheduleWorkflow;
				// this hourly sweep catches a wake-up that could not be started (#149).
				[
					'Menu schedule sweep',
					(jobEnv: Env) => invokeJob(jobEnv, MENU_SCHEDULE_JOB_PATH),
				],
				// AI menu imports are woken on start by MenuImportWorkflow; this hourly
				// sweep resets stale applying rows and re-drives stale queued/running
				// imports (#73).
				[
					'Menu import sweep',
					(jobEnv: Env) => invokeJob(jobEnv, MENU_IMPORT_PATH),
				],
				['Tenant menu popular tick', invokeTenantMenuPopularTick],
				['Tenant guest photos tick', invokeTenantGuestPhotosTick],
				// Connected Google Calendars are woken on time by CalendarSyncWorkflow;
				// this hourly sweep reads the ones that are due and re-drives a wake-up
				// that could not be started (#319).
				[
					'Calendar sync sweep',
					(jobEnv: Env) => invokeJob(jobEnv, CALENDAR_SYNC_JOB_PATH),
				],
				// Hero videos are rendered on request by HeroVideoWorkflow; this hourly
				// sweep re-drives one that was never woken or went quiet (#301).
				[
					'Hero video sweep',
					(jobEnv: Env) => invokeJob(jobEnv, HERO_VIDEO_JOB_PATH),
				],
				// Photo scoring is woken per organization by PhotoQualityWorkflow; this
				// hourly sweep scores flagged organizations that were never woken and
				// resumes one that hit its daily limit (#145).
				[
					'Photo quality sweep',
					(jobEnv: Env) => invokeJob(jobEnv, PHOTO_QUALITY_JOB_PATH),
				],
				// Menu restyle runs are driven by MediaRestyleWorkflow; this hourly
				// sweep resumes paused runs whose time has come, kicks stuck ones and
				// prunes old drafts (#146).
				[
					'Media restyle sweep',
					(jobEnv: Env) => invokeJob(jobEnv, MEDIA_RESTYLE_JOB_PATH),
				],
				// Quiet hours end: OperatorAlertsWorkflow wakes the App on time; this
				// hourly sweep sends held alerts it missed, alerts about ordering paused
				// too long, reads push receipts (dead tokens removed) and prunes the
				// alert log (#106, #131, #366).
				[
					'Operator alerts sweep',
					(jobEnv: Env) => invokeJob(jobEnv, OPERATOR_ALERTS_JOB_PATH),
				],
				// The marketing calendar's Auto-schedule (#152) is woken once a day by
				// OccasionScheduleWorkflow; this hourly sweep runs it too (it is
				// idempotent, once per occasion and year) and restarts the next wake-up.
				[
					'Occasion schedule sweep',
					(jobEnv: Env) => invokeJob(jobEnv, OCCASION_SCHEDULE_JOB_PATH),
				],
			] as const) {
				ctx.waitUntil(
					run(env).catch((error) => {
						console.error(`${name} failed`, {
							cron: event.cron,
							error: error instanceof Error ? error.message : String(error),
						})
						throw error
					}),
				)
			}
			return
		}

		const paths = JOB_ROUTES[event.cron]
		if (!paths) {
			console.error('Unknown cron schedule', { cron: event.cron })
			return
		}

		for (const path of paths) {
			ctx.waitUntil(
				invokeJob(env, path).catch((error) => {
					console.error('Scheduled job failed', {
						cron: event.cron,
						path,
						error: error instanceof Error ? error.message : String(error),
					})
					throw error
				}),
			)
		}
	},
}

export {
	StorageMigrationWorkflow,
	MarketingJourneyWorkflow,
	SocialPostWorkflow,
	WebsitePublishWorkflow,
	WebsiteImportWorkflow,
	MenuScheduleWorkflow,
	MenuImportWorkflow,
	CalendarSyncWorkflow,
	HeroVideoWorkflow,
	OccasionScheduleWorkflow,
	PhotoQualityWorkflow,
	MediaRestyleWorkflow,
	OperatorAlertsWorkflow,
	MenuSyncWorkflow,
}
