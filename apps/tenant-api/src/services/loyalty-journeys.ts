import { type LoyaltyJourneyTrigger } from '@repo/common/loyalty'
import {
	getTenantDb,
	journeyRuns,
	loyaltyAccounts,
	loyaltyLedger,
	loyaltyReferrals,
	loyaltyRedemptions,
	loyaltyTiers,
	marketingJourneys,
	marketingTriggerEmissions,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, asc, eq, gt, gte, inArray, isNotNull, ne, sql } from 'drizzle-orm'
import { isLoyaltyEnabled } from '../lib/loyalty-flag.ts'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'
import { evaluateAndSpawnTriggers } from './journey-service.ts'
import {
	claimEmission,
	settleEmission,
	TRIGGER_BATCH,
} from './trigger-emissions.ts'

/**
 * Loyalty journey triggers (slice 7). Each is found by reading what the
 * loyalty tables already hold, so no earn, redeem or referral code path is
 * touched and a missed tick only delays a journey:
 *
 * - `loyalty_welcome_paid`: a `welcome` ledger row.
 * - `loyalty_reward_redeemed`: a redemption that was confirmed.
 * - `loyalty_referral_credited`: a credited referral (the referrer starts it).
 * - `loyalty_tier_reached`: the customer's lifetime earned crossed into a tier
 *   (computed, like the wallet: there is no stored tier).
 * - `loyalty_points_expiring`: raised by the expiry pass for a lot about to
 *   lapse (see `emitPointsExpiring`).
 *
 * A journey only hears about events from its own publication on (never older
 * than `LOOKBACK_MS`), so turning one on never replays history. Once per
 * `(customer, trigger, event, journey)`: the emission ref is `<event>:<journey>`.
 * Only ids reach the run context: no name, balance or tier label.
 * Flag-gated by `loyalty.enabled` (fail closed) and never throws.
 */

const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000
const PAGE = 200

type Journey = { id: string; since: number }
type Candidate = { customerId: string; ref: string; context: object }
type Finder = (
	db: TenantDatabase,
	journey: Journey,
	after: string,
) => Promise<{ rows: Candidate[]; last: string | null }>

export type LoyaltyJourneyRun = { started: number }

/** True when `ref:<journey>` was already fired for this customer (a subquery, not an id list). */
function notFired(
	trigger: LoyaltyJourneyTrigger,
	customerId: unknown,
	eventId: unknown,
	journeyId: string,
) {
	return sql`NOT EXISTS (SELECT 1 FROM ${marketingTriggerEmissions} e WHERE e.customer_id = ${customerId} AND e.trigger = ${trigger} AND e.status = 'fired' AND e.ref = ${eventId} || ':' || ${journeyId})`
}

const finders: Record<
	Exclude<
		LoyaltyJourneyTrigger,
		'loyalty_points_expiring' | 'loyalty_tier_reached'
	>,
	Finder
> = {
	loyalty_welcome_paid: async (db, journey, after) => {
		const rows = await db
			.select({ id: loyaltyLedger.id, customerId: loyaltyLedger.customerId })
			.from(loyaltyLedger)
			.where(
				and(
					eq(loyaltyLedger.type, 'welcome'),
					gte(loyaltyLedger.createdAt, journey.since),
					gt(loyaltyLedger.id, after),
					notFired(
						'loyalty_welcome_paid',
						loyaltyLedger.customerId,
						loyaltyLedger.id,
						journey.id,
					),
				),
			)
			.orderBy(asc(loyaltyLedger.id))
			.limit(PAGE)
		return {
			rows: rows.map((r) => ({
				customerId: r.customerId,
				ref: r.id,
				context: { ledgerId: r.id },
			})),
			last: rows.at(-1)?.id ?? null,
		}
	},
	loyalty_reward_redeemed: async (db, journey, after) => {
		const rows = await db
			.select({
				id: loyaltyRedemptions.id,
				customerId: loyaltyRedemptions.customerId,
				rewardId: loyaltyRedemptions.rewardId,
			})
			.from(loyaltyRedemptions)
			.where(
				and(
					eq(loyaltyRedemptions.state, 'confirmed'),
					gte(loyaltyRedemptions.decidedAt, journey.since),
					gt(loyaltyRedemptions.id, after),
					notFired(
						'loyalty_reward_redeemed',
						loyaltyRedemptions.customerId,
						loyaltyRedemptions.id,
						journey.id,
					),
				),
			)
			.orderBy(asc(loyaltyRedemptions.id))
			.limit(PAGE)
		return {
			rows: rows.map((r) => ({
				customerId: r.customerId,
				ref: r.id,
				context: { redemptionId: r.id, rewardId: r.rewardId },
			})),
			last: rows.at(-1)?.id ?? null,
		}
	},
	loyalty_referral_credited: async (db, journey, after) => {
		const rows = await db
			.select({
				id: loyaltyReferrals.id,
				customerId: loyaltyReferrals.referrerCustomerId,
			})
			.from(loyaltyReferrals)
			.where(
				and(
					eq(loyaltyReferrals.status, 'credited'),
					// the trigger is about being paid; a friend-only bonus is not
					gt(loyaltyReferrals.referrerPoints, 0),
					gte(loyaltyReferrals.creditedAt, journey.since),
					gt(loyaltyReferrals.id, after),
					notFired(
						'loyalty_referral_credited',
						loyaltyReferrals.referrerCustomerId,
						loyaltyReferrals.id,
						journey.id,
					),
				),
			)
			.orderBy(asc(loyaltyReferrals.id))
			.limit(PAGE)
		return {
			rows: rows.map((r) => ({
				customerId: r.customerId,
				ref: r.id,
				context: { referralId: r.id },
			})),
			last: rows.at(-1)?.id ?? null,
		}
	},
}

/**
 * Ledger types that raise `lifetime_earned` (every positive row except the
 * return of a cancelled hold, see `postToLedger`).
 */
const NON_LIFETIME_TYPES = ['redeem_release']

/**
 * Accounts that crossed at least one tier threshold since the journey began
 * and have not been started for every crossed tier. One statement decides it
 * (lifetime and the earnings since are read together, and customers already in
 * their tier, or already started, are never returned), so a pass converges
 * however many accounts exist. The ref is the tier id: a customer enters once
 * per tier crossed, and a jump over several thresholds starts each of them.
 */
const findTierReached: Finder = async (db, journey, after) => {
	const tiers = await db
		.select({ id: loyaltyTiers.id, threshold: loyaltyTiers.threshold })
		.from(loyaltyTiers)
		.orderBy(asc(loyaltyTiers.threshold), asc(loyaltyTiers.id))
	if (tiers.length === 0) return { rows: [], last: null }
	const nonLifetime = sql.join(
		NON_LIFETIME_TYPES.map((type) => sql`${type}`),
		sql`, `,
	)
	const recent = sql<number>`COALESCE((SELECT SUM(l.points) FROM ${loyaltyLedger} l WHERE l.customer_id = ${loyaltyAccounts.customerId} AND l.points > 0 AND l.type NOT IN (${nonLifetime}) AND l.created_at >= ${journey.since}), 0)`
	const accounts = await db
		.select({
			customerId: loyaltyAccounts.customerId,
			lifetime: loyaltyAccounts.lifetimeEarned,
			recent,
		})
		.from(loyaltyAccounts)
		.where(
			and(
				gt(loyaltyAccounts.customerId, after),
				gte(loyaltyAccounts.updatedAt, journey.since),
				sql`EXISTS (SELECT 1 FROM ${loyaltyTiers} t WHERE t.threshold <= ${loyaltyAccounts.lifetimeEarned} AND t.threshold > ${loyaltyAccounts.lifetimeEarned} - ${recent} AND NOT EXISTS (SELECT 1 FROM ${marketingTriggerEmissions} e WHERE e.customer_id = ${loyaltyAccounts.customerId} AND e.trigger = 'loyalty_tier_reached' AND e.status = 'fired' AND e.ref = t.id || ':' || ${journey.id}))`,
			),
		)
		.orderBy(asc(loyaltyAccounts.customerId))
		.limit(PAGE)
	const rows: Candidate[] = []
	for (const account of accounts) {
		const before = account.lifetime - Number(account.recent)
		for (const tier of tiers) {
			if (tier.threshold > before && tier.threshold <= account.lifetime) {
				rows.push({
					customerId: account.customerId,
					ref: tier.id,
					context: { tierId: tier.id },
				})
			}
		}
	}
	return { rows, last: accounts.at(-1)?.customerId ?? null }
}

async function activeJourneys(
	db: TenantDatabase,
	trigger: LoyaltyJourneyTrigger,
	now: number,
): Promise<Journey[]> {
	const rows = await db
		.select({
			id: marketingJourneys.id,
			publishedAt: marketingJourneys.publishedAt,
			createdAt: marketingJourneys.createdAt,
		})
		.from(marketingJourneys)
		.where(
			and(
				eq(marketingJourneys.status, 'active'),
				eq(marketingJourneys.triggerType, trigger),
			),
		)
	return rows.map((row) => {
		const began = (row.publishedAt ?? row.createdAt)?.getTime() ?? now
		return { id: row.id, since: Math.max(began, now - LOOKBACK_MS) }
	})
}

/** A run already accepted for this exact event (a retaken claim must not start a second). */
async function runExists(
	db: TenantDatabase,
	trigger: LoyaltyJourneyTrigger,
	journeyId: string,
	candidate: Candidate,
): Promise<boolean> {
	const runs = await db
		.select({
			contextData: journeyRuns.contextData,
			status: journeyRuns.status,
			errorMessage: journeyRuns.errorMessage,
			instanceId: journeyRuns.workflowInstanceId,
		})
		.from(journeyRuns)
		.where(
			and(
				eq(journeyRuns.journeyId, journeyId),
				eq(journeyRuns.customerId, candidate.customerId),
				eq(journeyRuns.triggerEvent, trigger),
			),
		)
	return runs.some((run) => {
		// A run the worker never accepted (no instance id and an error or failed,
		// whether or not the refusal was marked yet) is retried by design, like birthdays. One it accepted counts even if it
		// failed later: a failed journey is not re-sent automatically.
		if (!run.instanceId && (run.status === 'failed' || run.errorMessage)) {
			return false
		}
		try {
			let value: unknown = run.contextData
			if (typeof value === 'string') value = JSON.parse(value)
			if (typeof value === 'string') value = JSON.parse(value)
			return (
				!!value &&
				typeof value === 'object' &&
				(value as { event?: unknown }).event === candidate.ref
			)
		} catch {
			return false
		}
	})
}

/**
 * Starts one journey for one customer under a claim, and settles the claim:
 * fired when a run started, released when nothing did or the dispatch threw
 * (a stale claim is retaken a few times at most, see `trigger-emissions`).
 * `claimed` tells the caller an attempt was made (it counts toward the batch
 * even when the worker refuses); `started` that a run is under way.
 */
async function startOne(
	db: TenantDatabase,
	orgId: string,
	trigger: LoyaltyJourneyTrigger,
	journeyId: string,
	candidate: Candidate,
	now: number,
): Promise<{ claimed: boolean; started: boolean }> {
	const emission = {
		customerId: candidate.customerId,
		trigger,
		ref: `${candidate.ref}:${journeyId}`,
	}
	const claimedAt = Math.max(now, Date.now())
	if (!(await claimEmission(db, emission, claimedAt))) {
		return { claimed: false, started: false }
	}
	const fire = async () => {
		try {
			await retryOnSqliteBusy(() =>
				settleEmission(db, emission, true, claimedAt),
			)
		} catch (error) {
			// The run is under way: leave the claim, never abort the pass. The
			// retake finds the run (`runExists`) and does not dispatch again.
			console.error('Loyalty journey claim could not be settled', {
				orgId,
				trigger,
				error: error instanceof Error ? error.name : 'unknown',
			})
		}
	}
	try {
		if (await runExists(db, trigger, journeyId, candidate)) {
			await fire()
			return { claimed: true, started: false }
		}
	} catch {
		await settleEmission(db, emission, false, claimedAt).catch(() => {})
		return { claimed: true, started: false }
	}
	let result: Awaited<ReturnType<typeof evaluateAndSpawnTriggers>>
	try {
		result = await evaluateAndSpawnTriggers(
			orgId,
			trigger,
			candidate.customerId,
			undefined,
			{
				...(candidate.context as Record<string, unknown>),
				event: candidate.ref,
			},
			{ journeyId },
		)
	} catch (error) {
		console.error('Loyalty journey could not start', {
			orgId,
			trigger,
			error: error instanceof Error ? error.name : 'unknown',
		})
		await settleEmission(db, emission, false, claimedAt).catch(() => {})
		return { claimed: true, started: false }
	}
	if (result.runs.length === 0) {
		await settleEmission(db, emission, false, claimedAt).catch(() => {})
		return { claimed: true, started: false }
	}
	const runIds = result.runs.map((run) => run.runId)
	const failed = await db
		.select({ id: journeyRuns.id })
		.from(journeyRuns)
		.where(
			and(
				// bounded: the runs this call just created
				inArray(journeyRuns.id, runIds),
				eq(journeyRuns.status, 'running'),
				isNotNull(journeyRuns.errorMessage),
			),
		)
	if (failed.length > 0) {
		// A refused dispatch: close the run as failed and leave the claim pending
		// so it is retaken once stale.
		await db
			.update(journeyRuns)
			.set({ status: 'failed', updatedAt: new Date() })
			.where(
				// bounded: one journey is started per call, so one run
				inArray(
					journeyRuns.id,
					failed.map((run) => run.id),
				),
			)
		return { claimed: true, started: false }
	}
	await fire()
	return { claimed: true, started: true }
}

export async function runLoyaltyJourneys(
	orgId: string,
	options: { now?: number; db?: TenantDatabase; skipFlag?: boolean } = {},
): Promise<LoyaltyJourneyRun> {
	const now = options.now ?? Date.now()
	let started = 0
	try {
		if (!options.skipFlag && (await isLoyaltyEnabled(orgId, now)) !== true) {
			return { started: 0 }
		}
		const db = options.db ?? (await getTenantDb(orgId))
		const jobs: [LoyaltyJourneyTrigger, Finder][] = [
			['loyalty_welcome_paid', finders.loyalty_welcome_paid],
			['loyalty_reward_redeemed', finders.loyalty_reward_redeemed],
			['loyalty_referral_credited', finders.loyalty_referral_credited],
			['loyalty_tier_reached', findTierReached],
		]
		for (const [trigger, find] of jobs) {
			for (const journey of await activeJourneys(db, trigger, now)) {
				try {
					let after = ''
					// Every attempt counts toward the batch, so a worker that refuses
					// everything cannot make one pass dispatch the whole backlog.
					let attempted = 0
					while (attempted < TRIGGER_BATCH) {
						const { rows, last } = await find(db, journey, after)
						for (const candidate of rows) {
							if (attempted >= TRIGGER_BATCH) break
							const result = await startOne(
								db,
								orgId,
								trigger,
								journey.id,
								candidate,
								now,
							)
							if (result.claimed) attempted += 1
							if (result.started) started += 1
						}
						if (last === null) break
						after = last
					}
				} catch (error) {
					// One journey's failure must not hide the others.
					console.error('Loyalty journey pass failed', {
						orgId,
						trigger,
						error: error instanceof Error ? error.name : 'unknown',
					})
				}
			}
		}
	} catch (error) {
		console.error('Loyalty journeys could not run', {
			orgId,
			error: error instanceof Error ? error.name : 'unknown',
		})
	}
	return { started }
}

/**
 * Called by the expiry pass for a customer whose next lot is about to lapse.
 * Once per customer, expiry date and journey (the first stage that sees it).
 * The caller already checked the flag. Never throws.
 */
export async function emitPointsExpiring(
	db: TenantDatabase,
	orgId: string,
	input: { customerId: string; expiresAt: number; stage: number; now: number },
): Promise<number> {
	let started = 0
	try {
		for (const journey of await activeJourneys(
			db,
			'loyalty_points_expiring',
			input.now,
		)) {
			const [fired] = await db
				.select({ id: marketingTriggerEmissions.id })
				.from(marketingTriggerEmissions)
				.where(
					and(
						eq(marketingTriggerEmissions.customerId, input.customerId),
						eq(marketingTriggerEmissions.trigger, 'loyalty_points_expiring'),
						eq(marketingTriggerEmissions.status, 'fired'),
						eq(
							marketingTriggerEmissions.ref,
							`${input.expiresAt}:${journey.id}`,
						),
					),
				)
				.limit(1)
			if (fired) continue
			const result = await startOne(
				db,
				orgId,
				'loyalty_points_expiring',
				journey.id,
				{
					customerId: input.customerId,
					ref: String(input.expiresAt),
					context: { expiresAt: input.expiresAt, stage: input.stage },
				},
				input.now,
			)
			if (result.started) {
				started += 1
			}
		}
	} catch (error) {
		console.error('Loyalty expiring journey could not start', {
			orgId,
			error: error instanceof Error ? error.name : 'unknown',
		})
	}
	return started
}
