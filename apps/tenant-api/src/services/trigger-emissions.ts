import { marketingTriggerEmissions, type TenantDatabase } from '@repo/tenant-db'
import { and, eq, lt, sql } from 'drizzle-orm'

/** A claim older than this was left by a pass that died: it may be retaken. */
export const EMISSION_CLAIM_STALE_MS = 10 * 60 * 1000
/** A claim is retaken at most this many times in all: then it is given up. */
export const EMISSION_MAX_ATTEMPTS = 5
/** Most guests one time-driven trigger starts per journey per pass. */
export const TRIGGER_BATCH = 50

export type Emission = { customerId: string; trigger: string; ref: string }

/**
 * Claims the right to start a time-driven trigger once for
 * `(customer, trigger, ref)`. True only for the pass that holds the claim: a
 * fired row, or a fresh claim by another pass, answers false; a stale claim is
 * retaken with a compare-and-set so two passes cannot both take it.
 */
export async function claimEmission(
	db: TenantDatabase,
	emission: Emission,
	now: number,
): Promise<boolean> {
	const inserted = await db
		.insert(marketingTriggerEmissions)
		.values({ ...emission, status: 'pending', claimedAt: now })
		.onConflictDoNothing()
		.returning({ id: marketingTriggerEmissions.id })
	if (inserted.length > 0) return true
	const retaken = await db
		.update(marketingTriggerEmissions)
		.set({
			claimedAt: now,
			attempts: sql`${marketingTriggerEmissions.attempts} + 1`,
		})
		.where(
			and(
				eq(marketingTriggerEmissions.customerId, emission.customerId),
				eq(marketingTriggerEmissions.trigger, emission.trigger),
				eq(marketingTriggerEmissions.ref, emission.ref),
				eq(marketingTriggerEmissions.status, 'pending'),
				lt(marketingTriggerEmissions.attempts, EMISSION_MAX_ATTEMPTS),
				lt(marketingTriggerEmissions.claimedAt, now - EMISSION_CLAIM_STALE_MS),
			),
		)
		.returning({ id: marketingTriggerEmissions.id })
	return retaken.length > 0
}

/**
 * Promotes a claim to fired, or releases it so a later pass retries. `now` must
 * be the value the claim was taken with: a pass whose claim went stale and was
 * retaken by another pass matches nothing here, so it cannot fire or release
 * the new holder's claim. A release keeps the row (and its attempt count) and
 * makes it retakable at once, so repeated failures still hit the attempt cap.
 */
export async function settleEmission(
	db: TenantDatabase,
	emission: Emission,
	fired: boolean,
	now: number,
): Promise<void> {
	const where = and(
		eq(marketingTriggerEmissions.customerId, emission.customerId),
		eq(marketingTriggerEmissions.trigger, emission.trigger),
		eq(marketingTriggerEmissions.ref, emission.ref),
		eq(marketingTriggerEmissions.status, 'pending'),
		eq(marketingTriggerEmissions.claimedAt, now),
	)
	await db
		.update(marketingTriggerEmissions)
		.set(fired ? { status: 'fired', firedAt: now } : { claimedAt: 0 })
		.where(where)
		.run()
}
