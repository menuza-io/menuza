import { db, eq, Organization, OrganizationModule } from '@repo/database'
import { getModuleOverride } from './feature-flag-store.server.ts'
import {
	defaultPlanModules,
	getModuleDefinition,
	isModuleInUse,
	MODULES,
	moduleForFlag,
	parseStoredPlanModules,
	planSlugForName,
	resolveModule,
	TRIAL_PLAN_SLUG,
	type ModuleKey,
	type ModuleResolution,
	type ModuleRowFacts,
	type PlanSlug,
} from './modules.ts'

/** Subscription states that end the plan (the same list payments uses). */
const ENDED_STATUSES = ['canceled', 'unpaid', 'incomplete_expired']
const DAY_MS = 86_400_000

export type EffectivePlan = {
	/** The modules the plan (or its trial) includes right now. */
	modules: ModuleKey[]
	planSlug: PlanSlug | null
	/** A trial: the subscription is trialing, or a manual trial is running. */
	trialing: boolean
	/** The organization has a subscription that still exists (paid or not). */
	hasSubscription: boolean
	/** A manual trial (no subscription, inside the trial days) is running. */
	manualTrial: boolean
}

export type PlanFacts = {
	planName: string | null
	planModules: string | null
	subscriptionStatus: string | null
	stripeSubscriptionId: string | null
	createdAt: Date
}

function manualTrialDays(): number {
	const days = Number.parseInt(String(process.env.TRIAL_DAYS ?? '14'), 10)
	return Number.isNaN(days) || days < 0 ? 14 : days
}

/**
 * What the organization's plan includes, worked out from the facts stored on
 * the Organization row (no payment provider call):
 *
 * - a live subscription: the modules synced from its product (`planModules`;
 *   never synced means none). Past due keeps them through dunning;
 * - no subscription and inside the trial days of a manual trial (the default
 *   `CREDIT_CARD_REQUIRED_FOR_TRIAL=manual`): every module of the trial plan;
 * - otherwise: none.
 */
export function effectivePlanFor(
	org: PlanFacts,
	now: Date = new Date(),
): EffectivePlan {
	const status = org.subscriptionStatus
	const ended = status !== null && ENDED_STATUSES.includes(status)
	const hasSubscription = Boolean(org.stripeSubscriptionId && status && !ended)
	if (hasSubscription) {
		return {
			modules: parseStoredPlanModules(org.planModules) ?? [],
			planSlug: planSlugForName(org.planName),
			trialing: status === 'trialing',
			hasSubscription: true,
			manualTrial: false,
		}
	}
	const neverSubscribed = !org.stripeSubscriptionId && status === null
	const manualMode =
		(process.env.CREDIT_CARD_REQUIRED_FOR_TRIAL ?? 'manual') === 'manual'
	if (
		neverSubscribed &&
		manualMode &&
		now.getTime() - org.createdAt.getTime() < manualTrialDays() * DAY_MS
	) {
		return {
			modules: defaultPlanModules(TRIAL_PLAN_SLUG),
			planSlug: null,
			trialing: true,
			hasSubscription: false,
			manualTrial: true,
		}
	}
	return {
		modules: [],
		planSlug: null,
		trialing: false,
		hasSubscription: false,
		manualTrial: false,
	}
}

export type ModuleContext = {
	plan: EffectivePlan
	rows: Map<string, ModuleRowFacts>
}

export async function loadModuleContext(
	organizationId: string,
	now: Date = new Date(),
): Promise<ModuleContext> {
	const [[org], rows] = await Promise.all([
		db
			.select({
				planName: Organization.planName,
				planModules: Organization.planModules,
				subscriptionStatus: Organization.subscriptionStatus,
				stripeSubscriptionId: Organization.stripeSubscriptionId,
				createdAt: Organization.createdAt,
			})
			.from(Organization)
			.where(eq(Organization.id, organizationId))
			.limit(1),
		db
			.select({
				module: OrganizationModule.module,
				enabled: OrganizationModule.enabled,
				readOnlyUntil: OrganizationModule.readOnlyUntil,
			})
			.from(OrganizationModule)
			.where(eq(OrganizationModule.organizationId, organizationId)),
	])
	const plan = org
		? effectivePlanFor(org, now)
		: effectivePlanFor(
				{
					planName: null,
					planModules: null,
					subscriptionStatus: null,
					stripeSubscriptionId: null,
					createdAt: new Date(0),
				},
				now,
			)
	return {
		plan,
		rows: new Map(
			rows.map((row) => [
				row.module,
				{ enabled: row.enabled, readOnlyUntil: row.readOnlyUntil },
			]),
		),
	}
}

async function resolveMasterWith(
	moduleKey: ModuleKey,
	organizationId: string,
	context: ModuleContext,
	now: Date,
	userId?: string,
): Promise<ModuleResolution> {
	const definition = getModuleDefinition(moduleKey)
	const override = await getModuleOverride(definition.masterFlag, {
		organizationId,
		userId,
	})
	return resolveModule({
		override,
		row: context.rows.get(definition.masterFlag) ?? null,
		included: context.plan.modules.includes(moduleKey),
		now,
	})
}

/**
 * The value `getFeatureFlag` returns for a module flag that has no row of its
 * own: `true` while the organization's switch counts (the plan includes the
 * module, or it is still readable after a downgrade), `null` otherwise. A
 * sub-feature also needs its master to be in use. When a user is given, an
 * Admin override of the master set for that user counts too, so a master forced
 * off for a person also turns its sub-features off for them.
 */
export async function resolveModuleFlag(
	flagKey: string,
	organizationId: string,
	now: Date = new Date(),
	userId?: string,
): Promise<true | null> {
	const info = moduleForFlag(flagKey)
	if (!info) return null
	const context = await loadModuleContext(organizationId, now)
	const master = await resolveMasterWith(
		info.module.key,
		organizationId,
		context,
		now,
		userId,
	)
	if (info.master) return isModuleInUse(master) ? true : null
	if (!isModuleInUse(master)) return null
	const child = resolveModule({
		override: null,
		row: context.rows.get(flagKey) ?? null,
		included: context.plan.modules.includes(info.module.key),
		now,
	})
	return isModuleInUse(child) ? true : null
}

export type ModuleOverview = {
	key: ModuleKey
	resolution: ModuleResolution
	included: boolean
	/** Sub-features: their own state (a switch the organization can use). */
	subFeatures: Array<{ flag: string; resolution: ModuleResolution }>
}

/** Every registered module's state for the Apps page, locks and guards. */
export async function getModuleOverviews(
	organizationId: string,
	now: Date = new Date(),
): Promise<{ plan: EffectivePlan; modules: ModuleOverview[] }> {
	const context = await loadModuleContext(organizationId, now)
	const modules = await Promise.all(
		MODULES.map(async (definition): Promise<ModuleOverview> => {
			const included = context.plan.modules.includes(definition.key)
			const [resolution, ...subOverrides] = await Promise.all([
				resolveMasterWith(definition.key, organizationId, context, now),
				...definition.subFeatures.map((sub) =>
					getModuleOverride(sub.flag, { organizationId }),
				),
			])
			return {
				key: definition.key,
				resolution,
				included,
				subFeatures: definition.subFeatures.map((sub, index) => ({
					flag: sub.flag,
					resolution: resolveModule({
						override: subOverrides[index] ?? null,
						row: context.rows.get(sub.flag) ?? null,
						included,
						now,
					}),
				})),
			}
		}),
	)
	return { plan: context.plan, modules }
}

export async function getModuleResolution(
	organizationId: string,
	moduleKey: ModuleKey,
	now: Date = new Date(),
): Promise<ModuleResolution> {
	const context = await loadModuleContext(organizationId, now)
	return resolveMasterWith(moduleKey, organizationId, context, now)
}
