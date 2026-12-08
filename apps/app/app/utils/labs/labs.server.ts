import { AuditAction, auditService } from '@repo/audit'
import {
	isLabsEligibleFlag,
	isLabsOfferedTo,
	isLabsScope,
	type LabsScope,
} from '@repo/common/feature-definitions'
import { TRIAL_PLAN_SLUG, type PlanSlug } from '@repo/common/modules'
import { effectivePlanFor } from '@repo/common/modules-server'
import {
	and,
	ConfigFlag,
	db,
	eq,
	FeatureDefinition,
	isNull,
	LabsOptIn,
	Organization,
} from '@repo/database'

export type LabsItem = {
	key: string
	title: string
	description: string
	unfinished: string
	scope: LabsScope
	feedbackUrl: string | null
	/** The preview is on for this organization (or this member, for a personal one). */
	on: boolean
	/** A flag row Menuza set: the App leaves it alone. */
	setByMenuza: boolean
	/** The signed-in member may switch it. */
	canSwitch: boolean
	/** Menuza ended this preview; the data is kept. */
	withdrawn: boolean
	withdrawnNotice: string | null
}

export type LabsOrganization = {
	id: string
	dataRegion: string
	planName: string | null
	planModules: string | null
	subscriptionStatus: string | null
	stripeSubscriptionId: string | null
	createdAt: Date
}

/** The plan a preview's plan filter compares: the current plan, or the trial plan. */
export function labsPlanSlug(
	organization: LabsOrganization,
	now: Date = new Date(),
): PlanSlug | null {
	const plan = effectivePlanFor(organization, now)
	return plan.planSlug ?? (plan.manualTrial ? TRIAL_PLAN_SLUG : null)
}

async function orgFlagRow(organizationId: string, key: string) {
	const [row] = await db
		.select({ id: ConfigFlag.id, value: ConfigFlag.value })
		.from(ConfigFlag)
		.where(
			and(
				eq(ConfigFlag.key, key),
				eq(ConfigFlag.level, 'organization'),
				eq(ConfigFlag.organizationId, organizationId),
			),
		)
		.limit(1)
	return row ?? null
}

async function userFlagRow(userId: string, key: string) {
	const [row] = await db
		.select({ id: ConfigFlag.id, value: ConfigFlag.value })
		.from(ConfigFlag)
		.where(
			and(
				eq(ConfigFlag.key, key),
				eq(ConfigFlag.level, 'user'),
				eq(ConfigFlag.userId, userId),
			),
		)
		.limit(1)
	return row ?? null
}

async function optIn(
	organizationId: string,
	key: string,
	userId: string | null,
) {
	const [row] = await db
		.select({ id: LabsOptIn.id, enabled: LabsOptIn.enabled })
		.from(LabsOptIn)
		.where(
			and(
				eq(LabsOptIn.organizationId, organizationId),
				eq(LabsOptIn.flagKey, key),
				userId ? eq(LabsOptIn.userId, userId) : isNull(LabsOptIn.userId),
			),
		)
		.limit(1)
	return row ?? null
}

/**
 * The previews offered to this organization and member, with their state
 * (#322). Only definitions Admin marked for Labs, still eligible, inside the
 * plans and regions chosen; a withdrawn preview shows only to an organization
 * that had opted in, with Menuza's note.
 */
export async function listLabs({
	organization,
	userId,
	canManageOrganization,
	now = new Date(),
}: {
	organization: LabsOrganization
	userId: string
	canManageOrganization: boolean
	now?: Date
}): Promise<LabsItem[]> {
	const definitions = await db
		.select()
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.labs, true))
	const planSlug = labsPlanSlug(organization, now)
	const items: LabsItem[] = []
	for (const definition of definitions) {
		if (!isLabsEligibleFlag(definition.key)) continue
		const scope: LabsScope = isLabsScope(definition.labsScope)
			? definition.labsScope
			: 'organization'
		const memberScope = scope === 'member'
		const withdrawn = definition.labsWithdrawnAt !== null
		const ours = await optIn(
			organization.id,
			definition.key,
			memberScope ? userId : null,
		)
		if (withdrawn) {
			// Only an organization that had opted in is told it ended.
			if (!ours) continue
		}
		const row = memberScope
			? await userFlagRow(userId, definition.key)
			: await orgFlagRow(organization.id, definition.key)
		if (
			!withdrawn &&
			!isLabsOfferedTo(definition, {
				planSlug,
				dataRegion: organization.dataRegion,
			})
		) {
			// No longer offered (the plan or region changed): an opt-in that is
			// still on stays listed so it can be turned off; nothing else shows.
			if (!(ours && row?.value === true)) continue
		}
		const on = !withdrawn && row?.value === true
		items.push({
			key: definition.key,
			title: definition.title,
			description: definition.description,
			unfinished: definition.unfinished,
			scope,
			feedbackUrl: definition.feedbackUrl,
			on,
			setByMenuza: row !== null && !ours,
			canSwitch: !withdrawn && (memberScope || canManageOrganization),
			withdrawn,
			withdrawnNotice: withdrawn ? definition.labsWithdrawnNotice : null,
		})
	}
	return items.sort((a, b) => a.title.localeCompare(b.title))
}

export type LabsRefusal =
	| 'not_in_labs' // not marked for Labs, not eligible, withdrawn or not offered here
	| 'forbidden' // an organization-wide preview needs an owner or admin
	| 'set_by_menuza' // an Admin flag row is in force

export type LabsResult =
	| { ok: true; flag: string; enabled: boolean; changed: boolean }
	| { ok: false; refusal: LabsRefusal }

export const LABS_STATUS: Record<LabsRefusal, number> = {
	not_in_labs: 404,
	forbidden: 403,
	set_by_menuza: 409,
}

/**
 * Turns a Labs preview on or off (#322). Only a flag Admin marked for Labs,
 * that is still eligible (never payments, billing or data residency) and
 * offered to this organization can be changed from the App; anything else is
 * refused as if it did not exist. Organization-wide previews need an owner or
 * admin (`canManageOrganization`), personal ones any member. The flag is
 * mirrored into `ConfigFlag` (so every reader keeps using `getFeatureFlag`) and
 * recorded in `LabsOptIn` (adoption). Turning off removes the flag row only; no
 * data is touched. Every real change is audited.
 */
export async function setLabsPreview({
	organization,
	userId,
	flag,
	enabled,
	canManageOrganization,
	request,
	now = new Date(),
}: {
	organization: LabsOrganization
	userId: string
	flag: string
	enabled: boolean
	canManageOrganization: boolean
	request?: Request
	now?: Date
}): Promise<LabsResult> {
	if (!isLabsEligibleFlag(flag)) return { ok: false, refusal: 'not_in_labs' }
	const [definition] = await db
		.select()
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.key, flag))
		.limit(1)
	if (!definition) return { ok: false, refusal: 'not_in_labs' }
	const scope: LabsScope = isLabsScope(definition.labsScope)
		? definition.labsScope
		: 'organization'
	const memberScope = scope === 'member'
	const ours = await optIn(organization.id, flag, memberScope ? userId : null)
	// The plan and region offer decide who can turn a preview ON. An opt-in that
	// is already ours can always be turned off, whatever the plan is now.
	const offered = isLabsOfferedTo(definition, {
		planSlug: labsPlanSlug(organization, now),
		dataRegion: organization.dataRegion,
	})
	if (!offered && !(definition.labs && ours && !enabled)) {
		return { ok: false, refusal: 'not_in_labs' }
	}
	if (!memberScope && !canManageOrganization) {
		return { ok: false, refusal: 'forbidden' }
	}
	const row = memberScope
		? await userFlagRow(userId, flag)
		: await orgFlagRow(organization.id, flag)
	// A row we did not write is Menuza's: leave it alone.
	if (row && !ours) return { ok: false, refusal: 'set_by_menuza' }

	const was = row?.value === true
	if (enabled) {
		if (!row) {
			await db
				.insert(ConfigFlag)
				.values({
					key: flag,
					value: true,
					level: memberScope ? 'user' : 'organization',
					organizationId: organization.id,
					userId: memberScope ? userId : null,
				})
				.onConflictDoNothing()
		} else if (!was) {
			await db
				.update(ConfigFlag)
				.set({ value: true })
				.where(eq(ConfigFlag.id, row.id))
		}
	} else if (row) {
		await db.delete(ConfigFlag).where(eq(ConfigFlag.id, row.id))
	}
	if (ours) {
		await db
			.update(LabsOptIn)
			.set({ enabled, updatedAt: now })
			.where(eq(LabsOptIn.id, ours.id))
	} else if (enabled) {
		await db
			.insert(LabsOptIn)
			.values({
				organizationId: organization.id,
				userId: memberScope ? userId : null,
				flagKey: flag,
				enabled: true,
			})
			.onConflictDoNothing()
	}
	const changed = was !== enabled
	if (changed) {
		await auditService.log({
			action: AuditAction.ORG_SETTINGS_UPDATED,
			userId,
			organizationId: organization.id,
			resourceType: 'labs_preview',
			resourceId: flag,
			details: `Labs preview ${flag} turned ${enabled ? 'on' : 'off'}${memberScope ? ' for one member' : ''}`,
			metadata: { flag, enabled, scope },
			request,
		})
	}
	return { ok: true, flag, enabled, changed }
}

export async function loadLabsOrganization(
	organizationId: string,
): Promise<LabsOrganization | null> {
	const [org] = await db
		.select({
			id: Organization.id,
			dataRegion: Organization.dataRegion,
			planName: Organization.planName,
			planModules: Organization.planModules,
			subscriptionStatus: Organization.subscriptionStatus,
			stripeSubscriptionId: Organization.stripeSubscriptionId,
			createdAt: Organization.createdAt,
		})
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	return org ?? null
}

export type ActiveLabsPreview = {
	key: string
	title: string
	/** Where it appears in the App, relative to the organization. */
	path: string
	feedbackUrl: string | null
}

/**
 * The previews that are on for this member in this organization and say where
 * they appear (#322): the App shows a "Preview" badge with a feedback link on
 * those pages. A withdrawn or no longer eligible preview never shows.
 */
export async function listActiveLabsPreviews({
	organizationId,
	userId,
}: {
	organizationId: string
	userId: string
}): Promise<ActiveLabsPreview[]> {
	const definitions = await db
		.select()
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.labs, true))
	const active: ActiveLabsPreview[] = []
	for (const definition of definitions) {
		if (
			!definition.labsPath ||
			definition.labsWithdrawnAt ||
			!isLabsEligibleFlag(definition.key)
		) {
			continue
		}
		const memberScope = definition.labsScope === 'member'
		const row = memberScope
			? await userFlagRow(userId, definition.key)
			: await orgFlagRow(organizationId, definition.key)
		if (row?.value !== true) continue
		active.push({
			key: definition.key,
			title: definition.title,
			path: definition.labsPath.replace(/^\/+|\/+$/g, ''),
			feedbackUrl: definition.feedbackUrl,
		})
	}
	return active
}
