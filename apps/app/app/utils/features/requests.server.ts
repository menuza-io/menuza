import {
	isAnnouncedFor,
	isAnnouncedReason,
	type AnnouncedReason,
} from '@repo/common/feature-definitions'
import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	isModuleKey,
	planIncludingModule,
	type ModuleKey,
	type PlanModuleSet,
	type PlanSlug,
} from '@repo/common/modules'
import {
	and,
	db,
	eq,
	FeatureDefinition,
	FeatureRequest,
	Organization,
} from '@repo/database'
import {
	isPreviewKind,
	MODULE_PREVIEW_KIND,
	type PreviewKind,
} from '#app/utils/modules/preview.ts'

export type FeaturePageView = {
	key: string
	title: string
	description: string
	reason: AnnouncedReason
	/** The module whose plan is the reason, when there is one. */
	moduleKey: ModuleKey | null
	/** The plan that would include it, when the plan is the reason. */
	upgradePlan: { slug: PlanSlug; name: string } | null
	previewKind: PreviewKind | null
	requested: boolean
	requestedAt: string | null
	/** Only the member who asked, or someone who manages settings, can withdraw. */
	canWithdraw: boolean
}

type OrganizationFacts = { id: string; dataRegion: string }

async function definitionFor(featureKey: string) {
	const [definition] = await db
		.select()
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.key, featureKey))
		.limit(1)
	return definition ?? null
}

/** Whether the feature is open for the organization right now (a literal `true`). */
export async function isFeatureAvailable(
	organizationId: string,
	featureKey: string,
): Promise<boolean> {
	return (await getFeatureFlag(featureKey, { organizationId })) === true
}

/**
 * The request page of an announced feature that is not open for the
 * organization (#323), or null: an unannounced feature, one already open, or
 * one for other regions has no page, so nothing about unannounced work shows.
 */
export async function loadFeaturePage({
	organization,
	featureKey,
	plans,
	currentSlug,
	viewerId = null,
	viewerCanManage = false,
}: {
	organization: OrganizationFacts
	featureKey: string
	plans: readonly PlanModuleSet[] | null
	currentSlug: PlanSlug | null
	viewerId?: string | null
	viewerCanManage?: boolean
}): Promise<FeaturePageView | null> {
	const definition = await definitionFor(featureKey)
	if (!definition) return null
	const available = await isFeatureAvailable(organization.id, featureKey)
	if (
		!isAnnouncedFor(definition, {
			dataRegion: organization.dataRegion,
			available,
		})
	) {
		return null
	}
	const [request] = await db
		.select({
			createdAt: FeatureRequest.createdAt,
			userId: FeatureRequest.userId,
		})
		.from(FeatureRequest)
		.where(
			and(
				eq(FeatureRequest.organizationId, organization.id),
				eq(FeatureRequest.featureKey, featureKey),
			),
		)
		.limit(1)
	const reason = isAnnouncedReason(definition.announcedReason)
		? definition.announcedReason
		: 'rollout'
	const moduleKey = isModuleKey(definition.moduleKey)
		? definition.moduleKey
		: null
	const upgrade =
		reason === 'plan' && moduleKey && plans
			? planIncludingModule(plans, moduleKey, currentSlug)
			: null
	return {
		key: definition.key,
		title: definition.title,
		description: definition.description,
		reason,
		moduleKey,
		upgradePlan: upgrade ? { slug: upgrade.slug, name: upgrade.name } : null,
		previewKind: isPreviewKind(definition.previewKind)
			? definition.previewKind
			: moduleKey
				? MODULE_PREVIEW_KIND[moduleKey]
				: null,
		requested: Boolean(request),
		requestedAt: request?.createdAt.toISOString() ?? null,
		canWithdraw:
			Boolean(request) &&
			(viewerCanManage || (viewerId !== null && request!.userId === viewerId)),
	}
}

export type RequestResult =
	| { ok: true; requested: boolean; changed: boolean }
	| { ok: false; refusal: 'not_found' | 'forbidden' }

/**
 * "Tell me when it's ready" (#323): one request per organization per feature.
 * Asking changes nothing about access: no flag is written. Only an announced,
 * not-yet-open feature can be asked for, so an unannounced key is refused as if
 * it did not exist.
 */
export async function requestFeature({
	organization,
	featureKey,
	userId,
}: {
	organization: OrganizationFacts
	featureKey: string
	userId: string
}): Promise<RequestResult> {
	const definition = await definitionFor(featureKey)
	if (!definition) return { ok: false, refusal: 'not_found' }
	const available = await isFeatureAvailable(organization.id, featureKey)
	if (
		!isAnnouncedFor(definition, {
			dataRegion: organization.dataRegion,
			available,
		})
	) {
		return { ok: false, refusal: 'not_found' }
	}
	const inserted = await db
		.insert(FeatureRequest)
		.values({ organizationId: organization.id, featureKey, userId })
		.onConflictDoNothing()
		.returning({ id: FeatureRequest.id })
	return { ok: true, requested: true, changed: inserted.length > 0 }
}

/**
 * Takes the organization's request back. The member who asked, or an admin
 * (`canManage`), can; a request already answered by a notice stays recorded.
 */
export async function withdrawFeatureRequest({
	organizationId,
	featureKey,
	userId,
	canManage,
}: {
	organizationId: string
	featureKey: string
	userId: string
	canManage: boolean
}): Promise<RequestResult> {
	const [request] = await db
		.select({ id: FeatureRequest.id, userId: FeatureRequest.userId })
		.from(FeatureRequest)
		.where(
			and(
				eq(FeatureRequest.organizationId, organizationId),
				eq(FeatureRequest.featureKey, featureKey),
			),
		)
		.limit(1)
	if (!request) return { ok: true, requested: false, changed: false }
	if (!canManage && request.userId !== userId) {
		return { ok: false, refusal: 'forbidden' }
	}
	await db.delete(FeatureRequest).where(eq(FeatureRequest.id, request.id))
	return { ok: true, requested: false, changed: true }
}

export type AnnouncedItem = { key: string; title: string }

/** The announced features that are not open for the organization: the menu's "Coming soon". */
export async function listAnnouncedFor(
	organization: OrganizationFacts,
): Promise<AnnouncedItem[]> {
	const definitions = await db
		.select()
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.announced, true))
	const items: AnnouncedItem[] = []
	for (const definition of definitions) {
		const available = await isFeatureAvailable(organization.id, definition.key)
		if (
			isAnnouncedFor(definition, {
				dataRegion: organization.dataRegion,
				available,
			})
		) {
			items.push({ key: definition.key, title: definition.title })
		}
	}
	return items.sort((a, b) => a.title.localeCompare(b.title))
}

export async function organizationFacts(
	organizationId: string,
): Promise<OrganizationFacts | null> {
	const [org] = await db
		.select({ id: Organization.id, dataRegion: Organization.dataRegion })
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	return org ?? null
}
