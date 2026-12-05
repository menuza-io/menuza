import { randomUUID } from 'node:crypto'
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { RETARGET_MIN_AGE_MS } from '@repo/common/broadcast-checks'
import {
	classifyStoredRules,
	type LoyaltyAudienceFilter,
} from '@repo/common/loyalty'
import { marketingCampaigns, type TenantDatabase } from '@repo/tenant-db'
import { broadcastLease } from './broadcast-dispatch.ts'

/**
 * What an operator can do with a broadcast after it exists. Every status change
 * is one compare-and-set UPDATE on the status it expects, so it cannot race the
 * regional tick: a campaign the tick claimed (`Processing`) matches no row, and
 * the answer is `campaign_already_sending`, never a half-applied edit. There is
 * no mid-send stop: a `Processing` campaign cannot be edited, cancelled or
 * deleted.
 */

type Db = TenantDatabase

export type CampaignActionError =
	| 'not_found'
	| 'campaign_already_sending'
	| 'campaign_not_editable'
	| 'campaign_not_cancellable'
	| 'campaign_not_deletable'
	| 'scheduled_in_past'
	| 'campaign_not_completed'
	| 'retarget_not_supported'
	| 'retarget_too_early'
	| 'already_retargeted'

export type ActionResult<T> =
	{ ok: true; value: T } | { ok: false; error: CampaignActionError }

const fail = (error: CampaignActionError) => ({ ok: false as const, error })

export { RETARGET_MIN_AGE_MS }

function isUniqueViolation(error: unknown): boolean {
	const text =
		String(
			(error as { message?: string; cause?: { message?: string } })?.message ??
				'',
		) +
		String((error as { cause?: { message?: string } })?.cause?.message ?? '')
	return /UNIQUE constraint failed/i.test(text)
}

const EDITABLE = ['Draft', 'Scheduled'] as const
const DELETABLE = ['Draft', 'Cancelled'] as const

async function statusOf(db: Db, id: string) {
	const row = await db
		.select({ status: marketingCampaigns.status })
		.from(marketingCampaigns)
		.where(eq(marketingCampaigns.id, id))
		.get()
	return row?.status ?? null
}

/** Why a compare-and-set matched nothing. */
function refusal(
	status: string | null,
	fallback: CampaignActionError,
): CampaignActionError {
	if (status === null) return 'not_found'
	// The tick claimed it (or it is still sending): the one the operator can act on.
	return status === 'Processing' ? 'campaign_already_sending' : fallback
}

export async function cancelCampaign(
	db: Db,
	id: string,
	now = Date.now(),
): Promise<ActionResult<{ status: 'Cancelled' }>> {
	const rows = await db
		.update(marketingCampaigns)
		.set({ status: 'Cancelled', updatedAt: new Date(now) })
		.where(
			and(
				eq(marketingCampaigns.id, id),
				inArray(marketingCampaigns.status, [...EDITABLE]),
			),
		)
		.returning({ id: marketingCampaigns.id })
	if (rows.length > 0) return { ok: true, value: { status: 'Cancelled' } }
	return fail(refusal(await statusOf(db, id), 'campaign_not_cancellable'))
}

export async function deleteCampaign(
	db: Db,
	id: string,
): Promise<ActionResult<true>> {
	const rows = await db
		.delete(marketingCampaigns)
		.where(
			and(
				eq(marketingCampaigns.id, id),
				inArray(marketingCampaigns.status, [...DELETABLE]),
			),
		)
		.returning({ id: marketingCampaigns.id })
	if (rows.length > 0) return { ok: true, value: true }
	return fail(refusal(await statusOf(db, id), 'campaign_not_deletable'))
}

/** A new Draft with the same message and audience; nothing scheduled, nothing linked. */
export async function duplicateCampaign(
	db: Db,
	id: string,
): Promise<ActionResult<{ campaignId: string }>> {
	const source = await db
		.select()
		.from(marketingCampaigns)
		.where(eq(marketingCampaigns.id, id))
		.get()
	if (!source) return fail('not_found')
	const campaignId = randomUUID()
	await db.insert(marketingCampaigns).values({
		id: campaignId,
		name: `${source.name} (copy)`.slice(0, 200),
		status: 'Draft',
		channel: source.channel,
		subject: source.subject,
		content: source.content,
		contentBlocks: source.contentBlocks,
		contentHtml: source.contentHtml,
		segmentationRules: source.segmentationRules,
		scheduledAt: null,
	})
	return { ok: true, value: { campaignId } }
}

/**
 * Re-send to non-openers: a linked Draft of a Completed email broadcast, once,
 * after 48 hours. The audience is not frozen here: the dispatcher picks the
 * people the original reached who still have no open and no click and are
 * still subscribed when it sends (`loadBroadcastAudience` with `retargetOf`).
 * SMS has no open signal, so no re-send.
 */
export async function retargetCampaign(
	db: Db,
	id: string,
	options: { subject?: string | null; now?: number } = {},
): Promise<ActionResult<{ campaignId: string }>> {
	const now = options.now ?? Date.now()
	const source = await db
		.select()
		.from(marketingCampaigns)
		.where(eq(marketingCampaigns.id, id))
		.get()
	if (!source) return fail('not_found')
	if (source.channel !== 'email') return fail('retarget_not_supported')
	if (source.status !== 'Completed') return fail('campaign_not_completed')
	// `updatedAt` is the finish time: once a campaign is Completed only the
	// dispatcher's `finish` writes the row (edits need Draft or Scheduled).
	// Anything new that writes Completed rows must keep it that way or add a
	// dedicated completion column.
	const finishedAt = source.updatedAt?.getTime() ?? now
	if (now - finishedAt < RETARGET_MIN_AGE_MS) return fail('retarget_too_early')

	const existing = await db
		.select({ id: marketingCampaigns.id })
		.from(marketingCampaigns)
		.where(
			and(
				eq(marketingCampaigns.retargetOfCampaignId, id),
				notInArray(marketingCampaigns.status, ['Failed', 'Cancelled']),
			),
		)
		.get()
	if (existing) return fail('already_retargeted')

	const campaignId = randomUUID()
	try {
		await db.insert(marketingCampaigns).values({
			id: campaignId,
			name: `${source.name} (re-send)`.slice(0, 200),
			status: 'Draft',
			channel: 'email',
			subject: options.subject?.trim() || source.subject,
			content: source.content,
			contentBlocks: source.contentBlocks,
			contentHtml: source.contentHtml,
			segmentationRules: source.segmentationRules,
			retargetOfCampaignId: id,
			scheduledAt: null,
		})
	} catch (error) {
		// Two clicks at once: the unique index lets exactly one through.
		if (isUniqueViolation(error)) return fail('already_retargeted')
		throw error
	}
	return { ok: true, value: { campaignId } }
}

/** True when something unreadable is stored (the rule dispatch also uses). */
function rulesDamaged(value: unknown): boolean {
	return classifyStoredRules(value).status === 'damaged'
}

/** The stored audience rules as an object, whichever shape the row holds. */
function storedRules(value: unknown): Record<string, unknown> {
	let rules = value
	if (typeof rules === 'string') {
		try {
			rules = JSON.parse(rules)
		} catch {
			return {}
		}
	}
	return rules && typeof rules === 'object' && !Array.isArray(rules)
		? (rules as Record<string, unknown>)
		: {}
}

export type CampaignPatch = {
	name?: string
	audience?: 'all' | 'verified' | 'unverified'
	/** A loyalty narrowing of the audience; null removes it. */
	loyalty?: LoyaltyAudienceFilter | null
	subject?: string | null
	content?: string
	contentBlocks?: string | null
	contentHtml?: string | null
	/** A future time schedules; null makes it a Draft again. */
	scheduledAt?: Date | null
	/** Start now: Draft or Scheduled becomes `Processing` under a new lease. */
	sendNow?: boolean
}

export type UpdatedCampaign = {
	status: 'Draft' | 'Scheduled' | 'Processing'
	/** The lease to dispatch under when `sendNow` started it. */
	lease: Date | null
}

/**
 * Edits a Draft or Scheduled campaign. The write and the status change are one
 * UPDATE guarded by the status that was read, so a tick that claims the
 * campaign in between makes this a no-op answered `campaign_already_sending`.
 */
export async function updateCampaign(
	db: Db,
	id: string,
	patch: CampaignPatch,
	now = Date.now(),
	hooks: {
		/** Test seam: runs between the read and the write, where the tick can strike. */
		afterRead?: () => Promise<void>
	} = {},
	attempt = 0,
): Promise<ActionResult<UpdatedCampaign>> {
	const row = await db
		.select({
			status: marketingCampaigns.status,
			segmentationRules: marketingCampaigns.segmentationRules,
			// The stored text, to make a rules edit a compare-and-set on it.
			rawRules: sql<string | null>`${marketingCampaigns.segmentationRules}`,
		})
		.from(marketingCampaigns)
		.where(eq(marketingCampaigns.id, id))
		.get()
	if (!row) return fail('not_found')
	if (row.status === 'Processing') return fail('campaign_already_sending')
	if (row.status !== 'Draft' && row.status !== 'Scheduled') {
		return fail('campaign_not_editable')
	}
	await hooks.afterRead?.()

	if (patch.scheduledAt && patch.scheduledAt.getTime() <= now) {
		return fail('scheduled_in_past')
	}

	let status: UpdatedCampaign['status'] = row.status
	let lease: Date | null = null
	if (patch.sendNow) {
		status = 'Processing'
		lease = broadcastLease(now)
	} else if (patch.scheduledAt) {
		status = 'Scheduled'
	} else if (patch.scheduledAt === null) {
		status = 'Draft'
	}

	const set: Partial<typeof marketingCampaigns.$inferInsert> = {
		status,
		updatedAt: lease ?? new Date(now),
	}
	if (patch.name !== undefined) set.name = patch.name
	if (patch.subject !== undefined) set.subject = patch.subject || null
	if (patch.content !== undefined) set.content = patch.content
	if (patch.contentBlocks !== undefined) set.contentBlocks = patch.contentBlocks
	if (patch.contentHtml !== undefined) set.contentHtml = patch.contentHtml
	if (patch.audience !== undefined || patch.loyalty !== undefined) {
		// A JSON column: write the object, not a string of it. Keep any other
		// keys already stored (the create path stores a string of JSON).
		const { loyalty: ignoredLoyalty, ...kept } = storedRules(
			row.segmentationRules,
		)
		// A damaged container sends to nobody; an edit that leaves the rule
		// alone must not turn it into a valid, wider audience, so keep it
		// damaged (an unreadable `loyalty` marker) unless the rule is replaced.
		const loyalty =
			patch.loyalty !== undefined
				? patch.loyalty
				: rulesDamaged(row.segmentationRules)
					? false
					: ignoredLoyalty
		set.segmentationRules = {
			...kept,
			...(patch.audience !== undefined ? { audience: patch.audience } : {}),
			// Only null and undefined drop the rule: anything else stored, even a
			// damaged value, stays so sending can refuse it.
			...(loyalty !== null && loyalty !== undefined ? { loyalty } : {}),
		}
	}
	const mergesRules = set.segmentationRules !== undefined
	if (patch.sendNow) set.scheduledAt = null
	else if (patch.scheduledAt !== undefined) set.scheduledAt = patch.scheduledAt

	const rows = await db
		.update(marketingCampaigns)
		.set(set)
		.where(
			and(
				eq(marketingCampaigns.id, id),
				// Compare-and-set: still the status we read.
				eq(marketingCampaigns.status, row.status),
				// A rules edit also needs the rules we merged into: a concurrent edit
				// of the other key would otherwise be overwritten from a stale read.
				mergesRules
					? sql`${marketingCampaigns.segmentationRules} IS ${row.rawRules}`
					: undefined,
			),
		)
		.returning({ id: marketingCampaigns.id })
	if (rows.length === 0) {
		const current = await statusOf(db, id)
		if (mergesRules && current === row.status && attempt < 3) {
			return updateCampaign(db, id, patch, now, {}, attempt + 1)
		}
		return fail(refusal(await statusOf(db, id), 'campaign_not_editable'))
	}
	return { ok: true, value: { status, lease } }
}
