import { ORG_PERMISSIONS } from '@repo/auth'
import { getFeatureFlag } from '@repo/common/feature-flags'
import { billingPeriod } from '@repo/common/marketing-allowance'
import {
	DEFAULT_EXTRA_MINUTE_MINOR,
	includedMinutesFor,
	PHONE_EXTRA_MINUTE_FLAG,
	PHONE_INCLUDED_MINUTES_FLAG,
	PHONE_USAGE_ALERT_TYPE,
	PHONE_USAGE_CAP_TYPE,
	PHONE_USAGE_PATH,
	phoneUsageReportSchema,
	summarizeUsage,
	type UsageDay,
	type UsageGuards,
	type UsageSettingsInput,
	type UsageSummary,
	usageThresholds,
} from '@repo/common/phone-usage'
import {
	and,
	db,
	eq,
	gte,
	lte,
	Notification,
	Organization,
	PhoneAgentUsageDaily,
	PhoneAgentUsageSettings,
	sql,
} from '@repo/database'
import { StaffingAlertEmail, sendEmail } from '@repo/email'
import { ENV } from 'varlock/env'
import { resolveAlertMembers } from '#app/utils/alerts/members.server.ts'
import { resolveRegionalTenantApiUrls } from '#app/utils/tenant-api.server.ts'
import { phoneAgentServerVertical } from './vertical.server.ts'

/**
 * Phone agent usage and what it will cost this month (#308), the App half.
 *
 * The region reports daily totals per location (counts and seconds, with ids
 * only); this rolls them up in the control plane (`PhoneAgentUsageDaily`)
 * against what the plan includes. Reading the region is throttled to once a
 * minute per organization, so a page, a spending check and an incoming call can
 * all ask without hammering it. The page, the spending alert and the cap all
 * read the same rollup.
 */

const SYNC_MIN_INTERVAL_MS = 60_000
const REGION_TIMEOUT_MS = 8_000
const DAY_MS = 86_400_000
/** 15 rows of 6 values stay under the 100 bound parameters of one D1 statement. */
const INSERT_CHUNK = 15

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export type PlanFacts = {
	planName: string | null
	locations: Array<{ id: string; name: string }>
	includedMinutes: number
	extraMinuteMinor: number
}

function numberFlag(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
		? value
		: null
}

/** The plan's minutes and the price of an extra one, with any Admin override. */
export async function loadPlanFacts(
	organizationId: string,
): Promise<PlanFacts> {
	const [[organization], scopes, perLocation, extra] = await Promise.all([
		db
			.select({ planName: Organization.planName })
			.from(Organization)
			.where(eq(Organization.id, organizationId))
			.limit(1),
		phoneAgentServerVertical.listScopes(organizationId),
		getFeatureFlag(PHONE_INCLUDED_MINUTES_FLAG, { organizationId }),
		getFeatureFlag(PHONE_EXTRA_MINUTE_FLAG, { organizationId }),
	])
	const planName = organization?.planName ?? null
	return {
		planName,
		locations: scopes.map(({ id, name }) => ({ id, name })),
		includedMinutes: includedMinutesFor({
			planName,
			locationCount: scopes.length,
			perLocationOverride: numberFlag(perLocation),
		}),
		extraMinuteMinor: numberFlag(extra) ?? DEFAULT_EXTRA_MINUTE_MINOR,
	}
}

export async function getUsageSettings(organizationId: string) {
	const [row] = await db
		.select()
		.from(PhoneAgentUsageSettings)
		.where(eq(PhoneAgentUsageSettings.organizationId, organizationId))
		.limit(1)
	return row ?? null
}

export function guardsOf(
	row: {
		alertPercent: number | null
		capEnabled: boolean
		capMinutes: number | null
	} | null,
): UsageGuards {
	return {
		alertPercent: row?.alertPercent ?? null,
		capEnabled: row?.capEnabled ?? false,
		capMinutes: row?.capMinutes ?? null,
	}
}

export type SyncResult = { ok: true; synced: boolean } | { ok: false }

/**
 * Reads this month's daily totals from the region and replaces the rollup for
 * those days. Throttled; `force` skips the wait. A region that cannot be
 * reached leaves the last rollup as it was.
 */
export async function syncPhoneUsage(
	organization: { id: string; dataRegion: string },
	options: { now?: number; force?: boolean } = {},
): Promise<SyncResult> {
	const now = options.now ?? Date.now()
	const settings = await getUsageSettings(organization.id)
	if (
		!options.force &&
		settings?.syncedAt &&
		now - settings.syncedAt.getTime() < SYNC_MIN_INTERVAL_MS
	) {
		return { ok: true, synced: false }
	}
	const period = billingPeriod(now)
	const from = dayOf(period.startsAt)
	const to = dayOf(now)
	let report
	try {
		const { tenantApiUrl } = resolveRegionalTenantApiUrls(
			organization.dataRegion,
		)
		const response = await fetch(`${tenantApiUrl}${PHONE_USAGE_PATH}`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${ENV.INTERNAL_COMMAND_TOKEN}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				orgId: organization.id,
				dataRegion: organization.dataRegion,
				from,
				to,
			}),
			signal: AbortSignal.timeout(REGION_TIMEOUT_MS),
		})
		if (!response.ok) return { ok: false }
		const parsed = phoneUsageReportSchema.safeParse(await response.json())
		if (!parsed.success) return { ok: false }
		report = parsed.data
	} catch {
		return { ok: false }
	}

	// Several calls of one location and day arrive as one row; fold any repeats.
	const folded = new Map<string, UsageDay>()
	for (const entry of report.days) {
		const key = `${entry.scopeId ?? ''}|${entry.day}`
		const existing = folded.get(key)
		if (existing) {
			existing.calls += entry.calls
			existing.seconds += entry.seconds
		} else {
			folded.set(key, {
				locationKey: entry.scopeId ?? '',
				day: entry.day,
				calls: entry.calls,
				seconds: entry.seconds,
			})
		}
	}
	const rows = [...folded.values()]
	const statements = [
		db
			.delete(PhoneAgentUsageDaily)
			.where(
				and(
					eq(PhoneAgentUsageDaily.organizationId, organization.id),
					gte(PhoneAgentUsageDaily.day, from),
					lte(PhoneAgentUsageDaily.day, to),
				),
			),
		...Array.from(
			{ length: Math.ceil(rows.length / INSERT_CHUNK) },
			(_, index) =>
				db.insert(PhoneAgentUsageDaily).values(
					rows
						.slice(index * INSERT_CHUNK, (index + 1) * INSERT_CHUNK)
						.map((row) => ({
							organizationId: organization.id,
							...row,
						})),
				),
		),
		db
			.insert(PhoneAgentUsageSettings)
			.values({ organizationId: organization.id, syncedAt: new Date(now) })
			.onConflictDoUpdate({
				target: PhoneAgentUsageSettings.organizationId,
				set: { syncedAt: new Date(now) },
			}),
	]
	await db.batch(
		statements as [(typeof statements)[number], ...typeof statements],
	)
	return { ok: true, synced: true }
}

async function periodDays(
	organizationId: string,
	periodStart: number,
	periodEnd: number,
): Promise<UsageDay[]> {
	return db
		.select({
			locationKey: PhoneAgentUsageDaily.locationKey,
			day: PhoneAgentUsageDaily.day,
			calls: PhoneAgentUsageDaily.calls,
			seconds: PhoneAgentUsageDaily.seconds,
		})
		.from(PhoneAgentUsageDaily)
		.where(
			and(
				eq(PhoneAgentUsageDaily.organizationId, organizationId),
				gte(PhoneAgentUsageDaily.day, dayOf(periodStart)),
				lte(PhoneAgentUsageDaily.day, dayOf(periodEnd - 1)),
			),
		)
}

export type UsageView = {
	summary: UsageSummary
	locationNames: Record<string, string>
	planName: string | null
	guards: UsageGuards
	/** When the region's totals were last read (epoch ms), or null. */
	syncedAt: number | null
}

/** The rollup for the month containing `now`, against the plan. */
export async function loadUsageView(
	organizationId: string,
	now: number = Date.now(),
): Promise<UsageView> {
	const period = billingPeriod(now)
	const [plan, days, settings] = await Promise.all([
		loadPlanFacts(organizationId),
		periodDays(organizationId, period.startsAt, period.resetsAt),
		getUsageSettings(organizationId),
	])
	return {
		summary: summarizeUsage({
			days,
			includedMinutes: plan.includedMinutes,
			extraMinuteMinor: plan.extraMinuteMinor,
			now,
		}),
		locationNames: Object.fromEntries(
			plan.locations.map((l) => [l.id, l.name]),
		),
		planName: plan.planName,
		guards: guardsOf(settings),
		syncedAt: settings?.syncedAt?.getTime() ?? null,
	}
}

export async function saveUsageSettings(
	organizationId: string,
	input: UsageSettingsInput,
) {
	const before = await getUsageSettings(organizationId)
	// A new line is a new promise: tell the owner again if it is reached.
	const alertChanged = (before?.alertPercent ?? null) !== input.alertPercent
	const capChanged =
		(before?.capEnabled ?? false) !== input.capEnabled ||
		(before?.capMinutes ?? null) !== input.capMinutes
	const values = {
		alertPercent: input.alertPercent,
		capEnabled: input.capEnabled,
		capMinutes: input.capEnabled ? input.capMinutes : null,
		...(alertChanged ? { alertedPeriod: null } : {}),
		...(capChanged ? { capNotifiedPeriod: null } : {}),
	}
	await db
		.insert(PhoneAgentUsageSettings)
		.values({ organizationId, ...values })
		.onConflictDoUpdate({
			target: PhoneAgentUsageSettings.organizationId,
			set: values,
		})
}

// ---------------------------------------------------------------------------
// The spending alert and the cap
// ---------------------------------------------------------------------------

type NoticeKind = 'alert' | 'cap'

const NOTICE_COPY: Record<NoticeKind, { subject: string; headline: string }> = {
	alert: {
		subject: 'Your phone agent has used most of its included minutes',
		headline: 'Phone agent usage alert',
	},
	cap: {
		subject: 'Your phone agent reached its limit: calls now go to staff',
		headline: 'Phone agent limit reached',
	},
}

/**
 * Claims this month's notice (one UPDATE that only the first caller wins), then
 * tells the people who manage billing: an in-app notice and an email each.
 */
async function sendNotice(input: {
	organizationId: string
	kind: NoticeKind
	periodKey: string
	detail: string
}): Promise<boolean> {
	const column =
		input.kind === 'alert'
			? PhoneAgentUsageSettings.alertedPeriod
			: PhoneAgentUsageSettings.capNotifiedPeriod
	const field = input.kind === 'alert' ? 'alertedPeriod' : 'capNotifiedPeriod'
	await db
		.insert(PhoneAgentUsageSettings)
		.values({ organizationId: input.organizationId })
		.onConflictDoNothing()
	const claimed = await db
		.update(PhoneAgentUsageSettings)
		.set({ [field]: input.periodKey })
		.where(
			and(
				eq(PhoneAgentUsageSettings.organizationId, input.organizationId),
				sql`(${column} is null or ${column} <> ${input.periodKey})`,
			),
		)
		.returning({ id: PhoneAgentUsageSettings.organizationId })
	if (claimed.length === 0) return false

	const [organization] = await db
		.select({ slug: Organization.slug })
		.from(Organization)
		.where(eq(Organization.id, input.organizationId))
		.limit(1)
	if (!organization) return true
	const members = await resolveAlertMembers({
		organizationId: input.organizationId,
		permission: ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
		locationId: null,
	})
	const type =
		input.kind === 'alert' ? PHONE_USAGE_ALERT_TYPE : PHONE_USAGE_CAP_TYPE
	const base = String(ENV.BASE_URL ?? '').replace(/\/$/, '')
	const copy = NOTICE_COPY[input.kind]
	for (const member of members) {
		const created = await db
			.insert(Notification)
			.values({
				userId: member.userId,
				organizationId: input.organizationId,
				type,
				entityId: input.periodKey,
				payload: JSON.stringify({
					orgSlug: organization.slug,
					kind: input.kind,
				}),
			})
			.onConflictDoNothing()
			.returning({ id: Notification.id })
		if (created.length === 0) continue
		try {
			await sendEmail({
				to: member.email,
				subject: copy.subject,
				react: StaffingAlertEmail({
					eyebrow: 'Phone agent',
					headline: copy.headline,
					detail: input.detail,
					actionLabel: 'See phone agent usage',
					actionUrl: `${base}/${organization.slug}/phone-agent/usage`,
					settingsNote: '',
				}),
			})
		} catch {
			console.error('Failed to send phone usage email')
		}
	}
	return true
}

export type UsageCheck = {
	capReached: boolean
	alertReached: boolean
	minutesUsed: number
	minutesIncluded: number
}

/**
 * Reads the region (throttled), works out where the organization stands and
 * tells the owner once a month when the alert line or the cap is reached. Used
 * by the Usage page, the daily job and every incoming call; it never throws, so
 * a failure never stops a call: the last rollup decides.
 */
export async function checkPhoneUsage(
	organization: { id: string; dataRegion: string },
	options: { now?: number; force?: boolean; guardedOnly?: boolean } = {},
): Promise<UsageCheck> {
	const now = options.now ?? Date.now()
	try {
		if (options.guardedOnly) {
			// An organization with no alert and no cap has nothing to check on a call.
			const guards = guardsOf(await getUsageSettings(organization.id))
			if (guards.alertPercent === null && !guards.capEnabled) {
				return {
					capReached: false,
					alertReached: false,
					minutesUsed: 0,
					minutesIncluded: 0,
				}
			}
		}
		await syncPhoneUsage(organization, options)
		const view = await loadUsageView(organization.id, now)
		const thresholds = usageThresholds({
			minutesUsed: view.summary.minutesUsed,
			minutesIncluded: view.summary.minutesIncluded,
			guards: view.guards,
		})
		const percent = view.guards.alertPercent
		if (thresholds.alertReached && percent !== null) {
			await sendNotice({
				organizationId: organization.id,
				kind: 'alert',
				periodKey: view.summary.periodKey,
				detail: `Your phone agent has used ${view.summary.minutesUsed} of the ${view.summary.minutesIncluded} minutes included this month (${percent}% line). Extra minutes are estimated at ${view.summary.extraMinuteMinor / 100} US dollars each.`,
			})
		}
		if (thresholds.capReached) {
			await sendNotice({
				organizationId: organization.id,
				kind: 'cap',
				periodKey: view.summary.periodKey,
				detail: `Your phone agent used ${view.summary.minutesUsed} minutes this month and reached the limit of ${thresholds.capLimitMinutes}. New calls are now sent to your staff instead of the agent until next month, or until you raise the limit.`,
			})
		}
		return {
			capReached: thresholds.capReached,
			alertReached: thresholds.alertReached,
			minutesUsed: view.summary.minutesUsed,
			minutesIncluded: view.summary.minutesIncluded,
		}
	} catch (error) {
		console.error('Phone usage check failed', {
			organizationId: organization.id,
			error: error instanceof Error ? error.message : String(error),
		})
		return {
			capReached: false,
			alertReached: false,
			minutesUsed: 0,
			minutesIncluded: 0,
		}
	}
}

/** Organizations that have asked for an alert or a cap: the ones the daily job checks. */
export async function listOrganizationsWithUsageGuards() {
	return db
		.select({ id: Organization.id, dataRegion: Organization.dataRegion })
		.from(PhoneAgentUsageSettings)
		.innerJoin(
			Organization,
			eq(Organization.id, PhoneAgentUsageSettings.organizationId),
		)
		.where(
			sql`(${PhoneAgentUsageSettings.alertPercent} is not null or ${PhoneAgentUsageSettings.capEnabled} = 1)`,
		)
}
