import {
	addCalendarMonths,
	computeExpiry,
	LOYALTY_EXPIRY_NOTICE_DAYS,
	type ExpiryResult,
	type LoyaltyUnitLabel,
} from '@repo/common/loyalty'
import {
	customerPushDevices,
	getTenantDb,
	loyaltyAccounts,
	loyaltyExpiryNotices,
	loyaltyLedger,
	runTenantTransaction,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm'
import { isLoyaltyEnabled } from '../lib/loyalty-flag.ts'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'
import { sendCustomerPush } from './customer-push.ts'
import { emitPointsExpiring } from './loyalty-journeys.ts'
import {
	postToLedger,
	readProgram,
	Refusal,
	withRaceRetry,
} from './loyalty-service.ts'
import {
	cursorAfter,
	cursorFor,
	readExpiryCursor,
	readExpirySetting,
	writeExpiryCursor,
} from './loyalty-tiers-service.ts'

/**
 * Points expiry (slice 5), run from the regional tick (the same hourly
 * fan-out as the staff tick and birthday journeys). One pass per customer:
 *
 * 1. Inside one transaction, re-read the program, the balance and the ledger,
 *    work out with `computeExpiry` (first in, first out) which points are past
 *    their date, and post one negative `expire` row. The idempotency key is
 *    `expire:<customer>:<dueThrough>` (the newest expiry date among the lots
 *    that lapsed), so a second run, a retry or two overlapping ticks can never
 *    expire the same period twice; and since the `expire` row itself uses up
 *    the oldest lots, a re-run finds nothing due anyway.
 * 2. Send an advance notice (30 days, then 7 days) through the existing
 *    customer push, once per stage and expiry date (`loyalty_expiry_notices`
 *    claims it before sending).
 *
 * The ledger stays append-only: expiry only ever adds rows. Nothing here
 * leaves the regional node: the only message out is the push, which carries a
 * title, a short text with a count and a date, and a site path.
 */

const PAGE = 200
/** Customers one pass handles; a larger organization continues next tick from a stored cursor. */
const MAX_CUSTOMERS_PER_RUN = 500
/**
 * The candidate query only has to find a superset of the customers with lots
 * near their date; `computeExpiry` decides. Month arithmetic clamps the day
 * (31 January + 1 month), so the earn-time bound gets a few days of slack.
 */
const PREFILTER_SLACK_DAYS = 4
const DAY_MS = 24 * 60 * 60 * 1000
const SYSTEM_ACTOR = 'system'
const NOTICE_PATH = '/profile/rewards'

export type ExpiryRun = {
	customers: number
	expiredPoints: number
	expiredCustomers: number
	notices: number
}

const EMPTY: ExpiryRun & { next: null } = {
	next: null,
	customers: 0,
	expiredPoints: 0,
	expiredCustomers: 0,
	notices: 0,
}

/** Ledger facts `computeExpiry` needs for one customer, newest state. */
async function readExpiry(
	tx: Pick<TenantDatabase, 'select'>,
	customerId: string,
	setting: { months: number; enabledAt: number | null },
	now: number,
): Promise<ExpiryResult & { balance: number }> {
	const [account] = await tx
		.select({ balance: loyaltyAccounts.balance })
		.from(loyaltyAccounts)
		.where(eq(loyaltyAccounts.customerId, customerId))
		.limit(1)
	const balance = account?.balance ?? 0
	const entries = await tx
		.select({
			id: loyaltyLedger.id,
			type: loyaltyLedger.type,
			points: loyaltyLedger.points,
			createdAt: loyaltyLedger.createdAt,
		})
		.from(loyaltyLedger)
		.where(eq(loyaltyLedger.customerId, customerId))
		.orderBy(asc(loyaltyLedger.createdAt), asc(loyaltyLedger.id))
	return {
		...computeExpiry({
			months: setting.months,
			enabledAt: setting.enabledAt,
			entries,
			balance,
			now,
		}),
		balance,
	}
}

/** What a customer's wallet shows: the same calculation, read only. */
export async function readWalletExpiry(
	db: Pick<TenantDatabase, 'select'>,
	customerId: string,
	now: number,
) {
	const setting = await readExpirySetting(db)
	if (setting.months === null) return null
	const result = await readExpiry(
		db,
		customerId,
		{ months: setting.months, enabledAt: setting.enabledAt },
		now,
	)
	return {
		months: setting.months,
		nextExpiryAt: result.nextExpiryAt,
		nextExpiryPoints: result.nextExpiryPoints,
		expiringWithin30d: result.expiringWithin30d,
	}
}

/**
 * Expires what is due for one customer. Everything is re-read inside each
 * transaction attempt: the program (expiry may have been switched off, or the
 * program paused, since the candidate list was read), the balance and the
 * ledger. Returns the points expired and the state left afterwards.
 */
export async function expireCustomer(
	db: TenantDatabase,
	customerId: string,
	now: number,
): Promise<{ expired: number; after: ExpiryResult | null }> {
	try {
		return await withRaceRetry(() =>
			retryOnSqliteBusy(() =>
				runTenantTransaction(db, async (tx) => {
					const program = await readProgram(tx)
					const setting = await readExpirySetting(tx)
					if (
						program.status !== 'active' ||
						setting.months === null ||
						!Number.isSafeInteger(setting.months)
					) {
						return { expired: 0, after: null }
					}
					const before = await readExpiry(
						tx,
						customerId,
						{ months: setting.months, enabledAt: setting.enabledAt },
						now,
					)
					if (
						before.expiredDue <= 0 ||
						before.dueThrough === null ||
						!Number.isSafeInteger(before.expiredDue)
					) {
						return { expired: 0, after: before }
					}
					const key = `expire:${customerId}:${before.dueThrough}`
					const [done] = await tx
						.select({ id: loyaltyLedger.id })
						.from(loyaltyLedger)
						.where(eq(loyaltyLedger.idempotencyKey, key))
						.limit(1)
					if (done) return { expired: 0, after: before }
					await postToLedger(tx, {
						customerId,
						type: 'expire',
						points: -before.expiredDue,
						sourceRef: String(before.dueThrough),
						idempotencyKey: key,
						actor: SYSTEM_ACTOR,
						now,
					})
					const after = await readExpiry(
						tx,
						customerId,
						{ months: setting.months, enabledAt: setting.enabledAt },
						now,
					)
					return { expired: before.expiredDue, after }
				}),
			),
		)
	} catch (error) {
		// The debit is checked inside the same statement; a refusal means the
		// balance moved under us. Nothing was written: try again next tick.
		if (error instanceof Refusal) return { expired: 0, after: null }
		throw error
	}
}

const NOTICE_TEXT = {
	en: {
		points: 'Your points expire soon',
		stars: 'Your stars expire soon',
		body: (n: number, unit: string, date: string) =>
			`${n} ${unit} expire on ${date}. Use them in Rewards.`,
		unit: { points: 'points', stars: 'stars' },
	},
	ar: {
		points: 'ستنتهي صلاحية نقاطك قريبًا',
		stars: 'ستنتهي صلاحية نجومك قريبًا',
		body: (n: number, unit: string, date: string) =>
			`تنتهي صلاحية ${n} ${unit} في ${date}. استخدمها في المكافآت.`,
		unit: { points: 'نقطة', stars: 'نجمة' },
	},
} as const

function formatDay(atMs: number, locale: string, timeZone: string): string {
	try {
		return new Intl.DateTimeFormat(locale, {
			dateStyle: 'medium',
			timeZone,
		}).format(new Date(atMs))
	} catch {
		return new Intl.DateTimeFormat('en', {
			dateStyle: 'medium',
			timeZone: 'UTC',
		}).format(new Date(atMs))
	}
}

/** Claims, sends and (when nothing was delivered) releases one notice. */
async function sendExpiryNotice(
	db: TenantDatabase,
	input: {
		customerId: string
		stage: 7 | 30
		expiresAt: number
		points: number
		unitLabel: LoyaltyUnitLabel
		timeZone: string
		now: number
	},
): Promise<boolean> {
	const noticeKey = `${input.stage}d:${input.expiresAt}`
	// Newest device first: its locale is the one the customer uses now. With no
	// device there is nothing to send, so skip before claiming (no write churn).
	const [device] = await db
		.select({ locale: customerPushDevices.locale })
		.from(customerPushDevices)
		.where(eq(customerPushDevices.customerId, input.customerId))
		.orderBy(desc(customerPushDevices.lastSeenAt))
		.limit(1)
	if (!device) return false
	const claimed = await db
		.insert(loyaltyExpiryNotices)
		.values({
			customerId: input.customerId,
			noticeKey,
			createdAt: input.now,
		})
		.onConflictDoNothing()
		.returning({ key: loyaltyExpiryNotices.noticeKey })
	if (claimed.length === 0) return false
	const release = () =>
		db
			.delete(loyaltyExpiryNotices)
			.where(
				and(
					eq(loyaltyExpiryNotices.customerId, input.customerId),
					eq(loyaltyExpiryNotices.noticeKey, noticeKey),
				),
			)
	try {
		const locale = device.locale
		const text = locale.toLowerCase().startsWith('ar')
			? NOTICE_TEXT.ar
			: NOTICE_TEXT.en
		const result = await sendCustomerPush(db, input.customerId, {
			kind: 'service',
			title: text[input.unitLabel],
			body: text.body(
				input.points,
				text.unit[input.unitLabel],
				formatDay(input.expiresAt, locale, input.timeZone),
			),
			path: NOTICE_PATH,
			messageId: `expiry-${input.stage}d-${input.expiresAt}`,
		})
		// Delivered only if the provider accepted at least one ticket.
		if (result.status === 'sent' && result.accepted > 0) return true
		// Not delivered (no device yet, pushes switched off): leave it unclaimed
		// so a later tick can still tell the customer.
		await release()
		return false
	} catch {
		await release()
		return false
	}
}

/**
 * One expiry pass for a database: expire what is due, then send the advance
 * notices. Safe to run twice: see the header.
 */
export async function runLoyaltyExpiry(
	db: TenantDatabase,
	options: {
		now?: number
		after?: string
		limit?: number
		/** Starts `loyalty_points_expiring` journeys (the tick passes it). */
		onExpiring?: (input: {
			customerId: string
			expiresAt: number
			stage: number
		}) => Promise<unknown>
	} = {},
): Promise<ExpiryRun & { next: string | null }> {
	const now = options.now ?? Date.now()
	const program = await readProgram(db)
	const setting = await readExpirySetting(db)
	if (
		program.status !== 'active' ||
		setting.months === null ||
		!Number.isSafeInteger(setting.months)
	) {
		return EMPTY
	}
	const months = setting.months
	// Credits earned after this instant cannot be due or within the longest
	// notice window yet.
	const edge = addCalendarMonths(
		now + (LOYALTY_EXPIRY_NOTICE_DAYS[0] + PREFILTER_SLACK_DAYS) * DAY_MS,
		-months,
	)
	const limit = options.limit ?? MAX_CUSTOMERS_PER_RUN
	const run: ExpiryRun & { next: string | null } = { ...EMPTY, next: null }
	let after = options.after ?? ''
	for (;;) {
		const page = await db
			.select({ customerId: loyaltyAccounts.customerId })
			.from(loyaltyAccounts)
			.where(
				and(
					gt(loyaltyAccounts.customerId, after),
					gt(loyaltyAccounts.balance, 0),
					sql`EXISTS (SELECT 1 FROM ${loyaltyLedger} WHERE ${loyaltyLedger.customerId} = ${loyaltyAccounts.customerId} AND ${loyaltyLedger.points} > 0 AND ${loyaltyLedger.createdAt} <= ${edge})`,
				),
			)
			.orderBy(asc(loyaltyAccounts.customerId))
			.limit(Math.min(PAGE, limit - run.customers))
		if (page.length === 0) break
		for (const { customerId } of page) {
			run.customers += 1
			let state: Awaited<ReturnType<typeof expireCustomer>>
			try {
				state = await expireCustomer(db, customerId, now)
			} catch {
				// One customer's failure must not hide the rest; the next tick retries.
				continue
			}
			if (state.expired > 0) {
				run.expiredPoints += state.expired
				run.expiredCustomers += 1
			}
			const left = state.after
			if (!left || left.nextExpiryAt === null) continue
			const stage =
				left.expiringWithin7d > 0 ? 7 : left.expiringWithin30d > 0 ? 30 : null
			if (stage === null) continue
			await options
				.onExpiring?.({ customerId, expiresAt: left.nextExpiryAt, stage })
				.catch((error) => {
					console.error('Expiring journey hook failed', {
						error: error instanceof Error ? error.name : 'unknown',
					})
				})
			const sent = await sendExpiryNotice(db, {
				customerId,
				stage,
				expiresAt: left.nextExpiryAt,
				// The count is what lapses on the date shown (the earliest lot date).
				points: left.nextExpiryPoints,
				unitLabel: program.unitLabel,
				timeZone: program.timeZone,
				now,
			})
			if (sent) run.notices += 1
		}
		after = page[page.length - 1]!.customerId
		if (run.customers >= limit) {
			run.next = after
			break
		}
	}
	return run
}

/** At most one pass an hour per organization, even when the tick runs every 5 minutes. */
const MIN_INTERVAL_MS = 55 * 60 * 1000
const lastRun = new Map<string, number>()
const running = new Set<string>()

export function resetLoyaltyTickThrottle() {
	lastRun.clear()
	running.clear()
}

/**
 * The regional tick's entry point. Nothing runs unless `loyalty.enabled` is on
 * for the organization (asked of the App, cached, fail closed: unknown counts
 * as off). Never throws: a failure here must not hold up the other tick work.
 */
export async function runLoyaltyTickForOrg(
	orgId: string,
	options: {
		db?: TenantDatabase
		now?: number
		throttle?: boolean
		limit?: number
	} = {},
): Promise<ExpiryRun & { next: string | null }> {
	try {
		const now = options.now ?? Date.now()
		if (options.throttle !== false) {
			const last = lastRun.get(orgId)
			if (last !== undefined && now - last < MIN_INTERVAL_MS) return EMPTY
		}
		if ((await isLoyaltyEnabled(orgId, now)) !== true) return EMPTY
		const db = options.db ?? (await getTenantDb(orgId))
		// One pass per organization at a time in this process.
		if (running.has(orgId)) return EMPTY
		running.add(orgId)
		try {
			const startedAt = await readExpiryCursor(db)
			const result = await runLoyaltyExpiry(db, {
				now,
				after: cursorAfter(startedAt),
				limit: options.limit,
				onExpiring: (input) => emitPointsExpiring(db, orgId, { ...input, now }),
			})
			// A pass cut short by the cap continues next tick (no hour of waiting);
			// only a finished sweep that also won the cursor write starts the
			// hourly throttle. The cursor is stored with the program, so a restart
			// resumes the sweep. Still inside the guard: nothing else can run
			// between the pass and its bookkeeping.
			const won = await writeExpiryCursor(
				db,
				cursorFor(startedAt, result.next),
				startedAt,
			)
			if (won && !result.next && options.throttle !== false) {
				lastRun.set(orgId, now)
			}
			return result
		} finally {
			running.delete(orgId)
		}
	} catch (error) {
		console.error(
			'Loyalty tick failed',
			error instanceof Error ? error.name : 'unknown',
		)
		return EMPTY
	}
}
