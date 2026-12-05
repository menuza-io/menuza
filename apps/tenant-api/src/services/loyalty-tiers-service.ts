import {
	addCalendarMonths,
	LOYALTY_MAX_TIERS,
	tierStanding,
	type LoyaltyTierStanding,
	type LoyaltyTierView,
} from '@repo/common/loyalty'
import {
	loyaltyAccounts,
	loyaltyProgram,
	loyaltyTiers,
	runTenantTransaction,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, asc, eq, sql } from 'drizzle-orm'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'

/**
 * Tiers and the expiry setting (slice 5). A tier is a level reached by lifetime
 * earned points (`loyalty_accounts.lifetime_earned`, which only grows), so a
 * customer's tier is computed, never stored, and cannot go stale or be lost.
 * The multiplier applies to earn events only (see `earnFromSource`).
 */

type Reader = Pick<TenantDatabase, 'select'>

/** The tiers, lowest threshold first. */
export async function listTiers(db: Reader): Promise<LoyaltyTierView[]> {
	return db
		.select({
			id: loyaltyTiers.id,
			name: loyaltyTiers.name,
			threshold: loyaltyTiers.threshold,
			multiplierBp: loyaltyTiers.multiplierBp,
		})
		.from(loyaltyTiers)
		.orderBy(asc(loyaltyTiers.threshold), asc(loyaltyTiers.id))
		.limit(LOYALTY_MAX_TIERS)
}

/** A customer's standing, read from the stored lifetime total. */
export async function readStandingInTx(
	db: Reader,
	customerId: string,
): Promise<LoyaltyTierStanding> {
	const [account] = await db
		.select({ lifetimeEarned: loyaltyAccounts.lifetimeEarned })
		.from(loyaltyAccounts)
		.where(eq(loyaltyAccounts.customerId, customerId))
		.limit(1)
	return tierStanding(await listTiers(db), account?.lifetimeEarned ?? 0)
}

/** Replaces the whole list in one transaction (delete, then insert). */
export async function replaceTiers(
	db: TenantDatabase,
	tiers: readonly { name: string; threshold: number; multiplierBp: number }[],
	actor: string,
	now: number,
): Promise<LoyaltyTierView[]> {
	await retryOnSqliteBusy(() =>
		runTenantTransaction(db, async (tx) => {
			await tx.delete(loyaltyTiers)
			for (const tier of tiers) {
				await tx.insert(loyaltyTiers).values({
					name: tier.name,
					threshold: tier.threshold,
					multiplierBp: tier.multiplierBp,
					createdAt: now,
					updatedBy: actor,
				})
			}
		}),
	)
	return listTiers(db)
}

/**
 * The stamp that keeps every lot from lapsing before 30 days from `now` under
 * `months`. Month arithmetic clamps the day (31 May minus 3 months is 28
 * February, plus 3 months is 28 May), so step forward until it holds.
 */
export function graceStamp(months: number, now: number): number {
	const target = now + 30 * 24 * 60 * 60 * 1000
	let stamp = addCalendarMonths(target, -months)
	while (addCalendarMonths(stamp, months) < target) stamp += 24 * 60 * 60 * 1000
	return stamp
}

/**
 * The cursor is `<generation>:<last customer id>`. The generation changes when
 * the expiry setting is saved, so a pass that began before the save fails its
 * compare-and-set instead of moving the new sweep's cursor.
 */
export function cursorAfter(token: string | undefined): string {
	return token?.slice(token.indexOf(':') + 1) ?? ''
}

export function cursorFor(
	token: string | undefined,
	lastId: string | null,
): string | null {
	if (lastId === null) return null
	const generation = token?.includes(':')
		? token.slice(0, token.indexOf(':'))
		: '0'
	return `${generation}:${lastId}`
}

export async function readExpiryCursor(
	db: Reader,
): Promise<string | undefined> {
	const [row] = await db
		.select({ cursor: loyaltyProgram.expiryCursor })
		.from(loyaltyProgram)
		.where(eq(loyaltyProgram.id, 'default'))
		.limit(1)
	return row?.cursor ?? undefined
}

/**
 * Moves the cursor only if it is still what the pass started from, so a slow or
 * overlapping pass (or a saved setting that cleared it) never rewinds a newer one.
 */
export async function writeExpiryCursor(
	db: TenantDatabase,
	cursor: string | null,
	expected: string | undefined,
): Promise<boolean> {
	const updated = await db
		.update(loyaltyProgram)
		.set({ expiryCursor: cursor })
		.where(
			and(
				eq(loyaltyProgram.id, 'default'),
				sql`${loyaltyProgram.expiryCursor} IS ${expected ?? null}`,
			),
		)
		.returning({ id: loyaltyProgram.id })
	return updated.length > 0
}

export type ExpirySetting = { months: number | null; enabledAt: number | null }

export async function readExpirySetting(db: Reader): Promise<ExpirySetting> {
	const [row] = await db
		.select({
			months: loyaltyProgram.expiryMonths,
			enabledAt: loyaltyProgram.expiryEnabledAt,
		})
		.from(loyaltyProgram)
		.where(eq(loyaltyProgram.id, 'default'))
		.limit(1)
	return { months: row?.months ?? null, enabledAt: row?.enabledAt ?? null }
}

/**
 * Saves the expiry period. Turning it on from off stamps `expiryEnabledAt`, so
 * points earned before that moment get a full period from it. Changing the
 * length while on keeps the stamp, except that shortening it moves the stamp
 * so nothing lapses within 30 days of the change. The previous state is read inside the
 * transaction attempt.
 */
export async function saveExpiry(
	db: TenantDatabase,
	months: number | null,
	actor: string,
	now: number,
): Promise<ExpirySetting> {
	return retryOnSqliteBusy(() =>
		runTenantTransaction(db, async (tx) => {
			const before = await readExpirySetting(tx)
			// Shortening the period must not expire points at once: re-stamp so no
			// lot lapses before the longest notice window (30 days) from now.
			const lowered =
				months !== null && before.months !== null && months < before.months
			const enabledAt =
				months === null
					? null
					: before.months === null
						? now
						: lowered
							? // Keep the old stamp only when it already holds the grace
								// under the new period (it can be earlier than the computed
								// stamp and still hold, but month-end clamping can break it).
								before.enabledAt !== null &&
								addCalendarMonths(before.enabledAt, months) >=
									now + 30 * 24 * 60 * 60 * 1000
								? before.enabledAt
								: graceStamp(months, now)
							: before.enabledAt
			await tx
				.insert(loyaltyProgram)
				.values({
					id: 'default',
					expiryMonths: months,
					expiryEnabledAt: enabledAt,
					updatedAt: now,
					updatedBy: actor,
				})
				.onConflictDoUpdate({
					target: loyaltyProgram.id,
					set: {
						expiryMonths: months,
						expiryEnabledAt: enabledAt,
						// A changed setting starts a new sweep: a fresh generation that a
						// pass begun under the old setting can no longer write over.
						expiryCursor: `${now}:`,
						updatedAt: now,
						updatedBy: actor,
					},
				})
			return { months, enabledAt }
		}),
	)
}
