import { db, eq, FeatureDefinition } from '@repo/database'
import {
	resolveOrganizationOwners,
	sendPlanNotice,
	type NoticeDeps,
} from '#app/utils/plan-notices/notify.server.ts'

/**
 * Tells the owners of the organizations a withdrawn Labs preview was turned
 * off for (#322): one email and one in-app notice each, with the note Menuza
 * wrote (or the standard wording). Once per owner (the notice row is the
 * claim). Admin has already turned the preview off and kept the data.
 */
export async function notifyLabsWithdrawn(
	{
		flagKey,
		organizationIds,
		now = new Date(),
	}: { flagKey: string; organizationIds: readonly string[]; now?: Date },
	deps?: NoticeDeps,
) {
	const [definition] = await db
		.select({
			title: FeatureDefinition.title,
			notice: FeatureDefinition.labsWithdrawnNotice,
			withdrawnAt: FeatureDefinition.labsWithdrawnAt,
		})
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.key, flagKey))
		.limit(1)
	if (!definition?.withdrawnAt) return { notified: 0 }
	let notified = 0
	for (const organizationId of organizationIds) {
		const owners = await resolveOrganizationOwners(organizationId, now)
		if (owners.length === 0) continue
		const sent = await sendPlanNotice(
			{
				organizationId,
				kind: 'labs_withdrawn',
				entityId: `labs-withdrawn:${flagKey}`,
				recipients: owners,
				params: { title: definition.title, notice: definition.notice },
			},
			deps,
		)
		if (sent.inApp > 0) notified += 1
	}
	return { notified }
}
