import {
	DATA_REGIONS,
	isAnnouncedReason,
	isLabsEligibleFlag,
	isLabsScope,
	parseStringList,
	TEST_ACCOUNT_FLAG,
} from '@repo/common/feature-definitions'
import { isModuleKey, planSlugForName } from '@repo/common/modules'
import {
	and,
	ConfigFlag,
	db,
	eq,
	FeatureDefinition,
	FeatureRequest,
	inArray,
	LabsOptIn,
	Organization,
	sql,
} from '@repo/database'
import { z } from 'zod'

const FLAG_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/
const optionalText = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.transform((value) => (value === '' ? null : value))
		.nullable()
		.optional()
		.transform((value) => value ?? null)

/** What Admin can set on a flag (#322, #323). Product copy only. */
export const definitionSchema = z.object({
	key: z
		.string()
		.trim()
		.regex(FLAG_KEY, 'Use a flag key such as ordering.upsell')
		.max(80),
	title: z.string().trim().min(1).max(80),
	description: z.string().trim().max(400).default(''),
	unfinished: z.string().trim().max(400).default(''),
	labs: z.boolean().default(false),
	/** Offer an ended preview again: clears the withdrawal and its note. */
	reoffer: z.boolean().default(false),
	labsScope: z.string().default('organization'),
	labsPlans: z.array(z.string()).default([]),
	labsRegions: z.array(z.string()).default([]),
	feedbackUrl: optionalText(300),
	labsPath: optionalText(120),
	announced: z.boolean().default(false),
	announcedReason: z.string().default('rollout'),
	announcedRegions: z.array(z.string()).default([]),
	moduleKey: optionalText(40),
	previewKind: optionalText(40),
})
export type DefinitionInput = z.infer<typeof definitionSchema>

export type DefinitionRefusal =
	| 'invalid'
	| 'labs_not_allowed' // payments, billing, residency, a module...
	| 'bad_feedback_url'

export type SaveDefinitionResult =
	{ ok: true } | { ok: false; refusal: DefinitionRefusal; field?: string }

/** Saves (creates or updates) the markers of a flag. */
export async function saveDefinition(
	raw: unknown,
): Promise<SaveDefinitionResult> {
	const parsed = definitionSchema.safeParse(raw)
	if (!parsed.success) {
		return {
			ok: false,
			refusal: 'invalid',
			field: String(parsed.error.issues[0]?.path[0] ?? ''),
		}
	}
	const input = parsed.data
	// A flag that must never be self-service cannot be offered in Labs, however
	// it is asked: the App refuses it again, this keeps it from being offered.
	if (input.labs && !isLabsEligibleFlag(input.key)) {
		return { ok: false, refusal: 'labs_not_allowed', field: 'key' }
	}
	if (input.feedbackUrl && !/^https:\/\//i.test(input.feedbackUrl)) {
		return { ok: false, refusal: 'bad_feedback_url', field: 'feedbackUrl' }
	}
	if (!isLabsScope(input.labsScope)) {
		return { ok: false, refusal: 'invalid', field: 'labsScope' }
	}
	if (!isAnnouncedReason(input.announcedReason)) {
		return { ok: false, refusal: 'invalid', field: 'announcedReason' }
	}
	const plans = input.labsPlans.filter((slug) => planSlugForName(slug) !== null)
	const regions = input.labsRegions.filter((r) =>
		(DATA_REGIONS as readonly string[]).includes(r),
	)
	const announcedRegions = input.announcedRegions.filter((r) =>
		(DATA_REGIONS as readonly string[]).includes(r),
	)
	const values = {
		key: input.key,
		title: input.title,
		description: input.description,
		unfinished: input.unfinished,
		labs: input.labs,
		labsScope: input.labsScope,
		labsPlans: plans.length > 0 ? JSON.stringify(plans) : null,
		labsRegions: regions.length > 0 ? JSON.stringify(regions) : null,
		feedbackUrl: input.feedbackUrl,
		labsPath: input.labsPath?.replace(/^\/+|\/+$/g, '') ?? null,
		announced: input.announced,
		announcedReason: input.announcedReason,
		announcedRegions:
			announcedRegions.length > 0 ? JSON.stringify(announcedRegions) : null,
		moduleKey: isModuleKey(input.moduleKey) ? input.moduleKey : null,
		previewKind: input.previewKind,
	}
	const { key: ignoredKey, ...update } = values
	await db
		.insert(FeatureDefinition)
		.values(values)
		.onConflictDoUpdate({
			target: FeatureDefinition.key,
			set: {
				...update,
				...(input.labs && input.reoffer
					? { labsWithdrawnAt: null, labsWithdrawnNotice: null }
					: {}),
				updatedAt: new Date(),
			},
		})
	return { ok: true }
}

export async function deleteDefinition(key: string) {
	await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, key))
}

/** Organizations flagged `account.test` (#268): kept out of every count. */
export async function testOrganizationIds(): Promise<Set<string>> {
	const rows = await db
		.select({ organizationId: ConfigFlag.organizationId })
		.from(ConfigFlag)
		.where(
			and(
				eq(ConfigFlag.key, TEST_ACCOUNT_FLAG),
				eq(ConfigFlag.level, 'organization'),
				sql`${ConfigFlag.value} = 'true'`,
			),
		)
	return new Set(
		rows.flatMap((r) => (r.organizationId ? [r.organizationId] : [])),
	)
}

export type DemandRow = {
	featureKey: string
	title: string
	/** Organizations that asked, test organizations left out. */
	asked: number
	/** Of those, how many were already told. */
	notified: number
	byPlan: Array<{ plan: string; count: number }>
	byRegion: Array<{ region: string; count: number }>
}

/** How many organizations asked for each announced feature, by plan and region. */
export async function loadDemand(): Promise<DemandRow[]> {
	const tests = await testOrganizationIds()
	const definitions = await db
		.select({ key: FeatureDefinition.key, title: FeatureDefinition.title })
		.from(FeatureDefinition)
	const titles = new Map(definitions.map((d) => [d.key, d.title]))
	const rows = await db
		.select({
			featureKey: FeatureRequest.featureKey,
			organizationId: FeatureRequest.organizationId,
			notifiedAt: FeatureRequest.notifiedAt,
			planName: Organization.planName,
			dataRegion: Organization.dataRegion,
		})
		.from(FeatureRequest)
		.innerJoin(Organization, eq(Organization.id, FeatureRequest.organizationId))
	const byKey = new Map<string, DemandRow>()
	for (const row of rows) {
		if (tests.has(row.organizationId)) continue
		const entry =
			byKey.get(row.featureKey) ??
			({
				featureKey: row.featureKey,
				title: titles.get(row.featureKey) ?? row.featureKey,
				asked: 0,
				notified: 0,
				byPlan: [],
				byRegion: [],
			} satisfies DemandRow)
		entry.asked += 1
		if (row.notifiedAt) entry.notified += 1
		const plan = row.planName ?? 'No plan'
		const planRow = entry.byPlan.find((p) => p.plan === plan)
		if (planRow) planRow.count += 1
		else entry.byPlan.push({ plan, count: 1 })
		const regionRow = entry.byRegion.find((r) => r.region === row.dataRegion)
		if (regionRow) regionRow.count += 1
		else entry.byRegion.push({ region: row.dataRegion, count: 1 })
		byKey.set(row.featureKey, entry)
	}
	return [...byKey.values()].sort(
		(a, b) => b.asked - a.asked || a.title.localeCompare(b.title),
	)
}

export type AdoptionRow = {
	flagKey: string
	title: string
	organizations: Array<{
		id: string
		name: string
		slug: string
		members: number
	}>
	/** Organization-wide opt-ins plus personal ones. */
	total: number
}

/** Which organizations opted in to each Labs preview (test organizations left out). */
export async function loadAdoption(): Promise<AdoptionRow[]> {
	const tests = await testOrganizationIds()
	const definitions = await db
		.select({ key: FeatureDefinition.key, title: FeatureDefinition.title })
		.from(FeatureDefinition)
		.where(eq(FeatureDefinition.labs, true))
	const rows = await db
		.select({
			flagKey: LabsOptIn.flagKey,
			organizationId: LabsOptIn.organizationId,
			userId: LabsOptIn.userId,
			name: Organization.name,
			slug: Organization.slug,
		})
		.from(LabsOptIn)
		.innerJoin(Organization, eq(Organization.id, LabsOptIn.organizationId))
		.where(
			and(
				eq(LabsOptIn.enabled, true),
				inArray(
					LabsOptIn.flagKey,
					definitions.length > 0 ? definitions.map((d) => d.key) : [''],
				),
			),
		)
	return definitions.map((definition) => {
		const mine = rows.filter(
			(row) => row.flagKey === definition.key && !tests.has(row.organizationId),
		)
		const organizations = new Map<
			string,
			{ id: string; name: string; slug: string; members: number }
		>()
		for (const row of mine) {
			const entry = organizations.get(row.organizationId) ?? {
				id: row.organizationId,
				name: row.name,
				slug: row.slug,
				members: 0,
			}
			if (row.userId) entry.members += 1
			organizations.set(row.organizationId, entry)
		}
		return {
			flagKey: definition.key,
			title: definition.title,
			organizations: [...organizations.values()].sort((a, b) =>
				a.name.localeCompare(b.name),
			),
			total: mine.length,
		}
	})
}

/**
 * Withdraws a Labs preview (#322): marks it ended with a note, turns it off for
 * every organization (and member) that opted in by removing the flag rows the
 * App wrote, and keeps their data. Returns the organizations to tell.
 */
export async function withdrawPreview(
	key: string,
	notice: string | null,
	now: Date = new Date(),
): Promise<{ organizationIds: string[] }> {
	const optIns = await db
		.select()
		.from(LabsOptIn)
		.where(and(eq(LabsOptIn.flagKey, key), eq(LabsOptIn.enabled, true)))
	await db
		.update(FeatureDefinition)
		.set({
			labsWithdrawnAt: now,
			labsWithdrawnNotice: notice,
			updatedAt: now,
		})
		.where(eq(FeatureDefinition.key, key))
	for (const optIn of optIns) {
		await db
			.delete(ConfigFlag)
			.where(
				and(
					eq(ConfigFlag.key, key),
					optIn.userId
						? and(
								eq(ConfigFlag.level, 'user'),
								eq(ConfigFlag.userId, optIn.userId),
							)
						: and(
								eq(ConfigFlag.level, 'organization'),
								eq(ConfigFlag.organizationId, optIn.organizationId),
							),
				),
			)
		await db
			.update(LabsOptIn)
			.set({ enabled: false, updatedAt: now })
			.where(eq(LabsOptIn.id, optIn.id))
	}
	return { organizationIds: [...new Set(optIns.map((o) => o.organizationId))] }
}

export async function listDefinitions() {
	const rows = await db.select().from(FeatureDefinition)
	return rows
		.map((row) => ({
			...row,
			labsPlansList: parseStringList(row.labsPlans) ?? [],
			labsRegionsList: parseStringList(row.labsRegions) ?? [],
			announcedRegionsList: parseStringList(row.announcedRegions) ?? [],
			labsWithdrawnAt: row.labsWithdrawnAt?.toISOString() ?? null,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
		}))
		.sort((a, b) => a.key.localeCompare(b.key))
}
