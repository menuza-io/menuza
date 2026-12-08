import { TEST_ACCOUNT_FLAG } from '@repo/common/feature-definitions'
import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	and,
	asc,
	db,
	eq,
	FeatureDefinition,
	FeatureRequest,
	gt,
	isNull,
	Organization,
} from '@repo/database'
import {
	resolveActiveMember,
	resolveOrganizationOwners,
	sendPlanNotice,
	type NoticeDeps,
} from '#app/utils/plan-notices/notify.server.ts'

const MAX_REQUESTS_PER_RUN = 1000
/** Rows read per page, and the most rows one run looks at. */
const PAGE_SIZE = 500
const MAX_SCANNED = 20_000

export type NotifyResult = {
	/** Organizations told (one email and one notice each). */
	notified: number
	/** Requests whose organization does not have the feature yet: left waiting. */
	stillClosed: number
	/** Requests with nobody left to tell (the asker and every owner gone). */
	nobodyToTell: number
}

/**
 * Tells the organizations that asked for a feature that it is open for them
 * (#323). Only requests whose organization has the feature now are answered
 * (asking granted nothing, and a feature turned on for some organizations
 * must not tell the rest). Each request is claimed with one conditional update
 * on `notifiedAt`, so a retry or a second click tells nobody twice: one email
 * and one in-app notice to the member who asked (or, if they left, the
 * owners). `organizationId` limits the run to one organization (the automatic
 * call after Admin turns a flag on for it).
 */
export async function notifyFeatureRequesters(
	{
		featureKey,
		organizationId,
		now = new Date(),
	}: { featureKey: string; organizationId?: string | null; now?: Date },
	deps?: NoticeDeps,
): Promise<NotifyResult> {
	const result: NotifyResult = { notified: 0, stillClosed: 0, nobodyToTell: 0 }
	const [definition] = await db
		.select({ title: FeatureDefinition.title })
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.key, featureKey))
		.limit(1)
	const title = definition?.title ?? featureKey
	// Paged by id: requests of an organization that does not have the feature
	// yet stay unmodified, so a plain `limit` would hand the same first rows to
	// every run and never reach an open request behind them.
	let after = ''
	let scanned = 0
	let firstError: unknown = null
	while (result.notified < MAX_REQUESTS_PER_RUN && scanned < MAX_SCANNED) {
		const requests = await db
			.select({
				id: FeatureRequest.id,
				organizationId: FeatureRequest.organizationId,
				userId: FeatureRequest.userId,
			})
			.from(FeatureRequest)
			.where(
				and(
					gt(FeatureRequest.id, after),
					eq(FeatureRequest.featureKey, featureKey),
					isNull(FeatureRequest.notifiedAt),
					organizationId
						? eq(FeatureRequest.organizationId, organizationId)
						: undefined,
				),
			)
			.orderBy(asc(FeatureRequest.id))
			.limit(PAGE_SIZE)
		if (requests.length === 0) break
		after = requests[requests.length - 1]!.id
		scanned += requests.length
		for (const request of requests) {
			if (result.notified >= MAX_REQUESTS_PER_RUN) break
			const open =
				(await getFeatureFlag(featureKey, {
					organizationId: request.organizationId,
				})) === true
			if (!open) {
				result.stillClosed += 1
				continue
			}
			const claimed = await db
				.update(FeatureRequest)
				.set({ notifiedAt: now })
				.where(
					and(
						eq(FeatureRequest.id, request.id),
						isNull(FeatureRequest.notifiedAt),
					),
				)
				.returning({ id: FeatureRequest.id })
			if (claimed.length === 0) continue
			try {
				const asker = request.userId
					? await resolveActiveMember(request.organizationId, request.userId)
					: null
				const recipients = asker
					? [asker]
					: await resolveOrganizationOwners(request.organizationId, now)
				if (recipients.length === 0) {
					result.nobodyToTell += 1
					continue
				}
				await sendPlanNotice(
					{
						organizationId: request.organizationId,
						kind: 'feature_ready',
						entityId: `feature-ready:${featureKey}`,
						recipients,
						params: { title },
					},
					deps,
				)
				result.notified += 1
			} catch (error) {
				// Give the claim back so the next run tells this organization. A
				// recipient already told keeps their notice: the notice key is per
				// recipient, so the retry does not send it twice.
				await db
					.update(FeatureRequest)
					.set({ notifiedAt: null })
					.where(
						and(
							eq(FeatureRequest.id, request.id),
							eq(FeatureRequest.notifiedAt, now),
						),
					)
				// Keep going: one organization that cannot be told must not hold
				// back the open requests behind it. The run still fails at the end.
				firstError ??= error
			}
		}
	}
	if (firstError !== null) throw firstError
	return result
}

/** Whether an organization is flagged `account.test` (#268): kept out of counts. */
export async function isTestOrganization(organizationId: string) {
	const [org] = await db
		.select({ id: Organization.id })
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	if (!org) return false
	return (await getFeatureFlag(TEST_ACCOUNT_FLAG, { organizationId })) === true
}
