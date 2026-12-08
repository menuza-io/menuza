import { getModuleOverride } from '@repo/common/feature-flag-store'
import {
	getModuleDefinition,
	moduleForFlag,
	parsePlanModules,
	type ModuleKey,
} from '@repo/common/modules'
import { effectivePlanFor } from '@repo/common/modules-server'
import {
	and,
	asc,
	db,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lte,
	not,
	Organization,
	OrganizationModule,
	or,
	sql,
} from '@repo/database'
import { recordOrganizationEvent } from '#app/utils/organization-events.server.ts'
import {
	recordOrganizationPlanModules,
	startReadOnlyWindows,
} from './plan-sync.server.ts'

const DAY_MS = 86_400_000
const MAX_SYNCS_PER_RUN = 200
/** Rows read per page. Every page is ordered by id and continues after the last. */
const PAGE_SIZE = 500

type ProductLike = {
	id: string
	name: string
	metadata?: Record<string, string> | null
}

/**
 * Daily (#127, the existing 03:00 slot). Three idempotent steps:
 *
 * 1. refresh the modules of subscribed organizations from the plan products'
 *    metadata (never synced, or older than a day), so a change Menuza made to
 *    a product reaches every customer without a page view;
 * 2. start the 30-day read-only window on a module an organization switched on
 *    that its plan does not include (a trial that ended, a plan that changed
 *    while a webhook was missed). An Admin override never starts one;
 * 3. switch off the modules whose window ended, if the plan still does not
 *    include them. Data is never deleted.
 *
 * A provider failure (`products` null) skips step 1 and 2 for subscribed
 * organizations: nothing is decided from a guess. A re-run changes nothing.
 */
export async function runModuleDowngrades({
	products,
	now = new Date(),
	pageSize = PAGE_SIZE,
}: {
	products: readonly ProductLike[] | null
	now?: Date
	/** Rows per page (tests use a small one to cross page boundaries). */
	pageSize?: number
}) {
	const result = { synced: 0, windowsStarted: 0, switchedOff: 0 }

	// 1. Refresh plan modules.
	if (products) {
		// Oldest cache first (never synced counts as oldest), then id, with a
		// keyset cursor on both: the organizations synced tonight sort last
		// tomorrow, so with more than MAX_SYNCS_PER_RUN stale ones every
		// organization is reached within a few nights, and one whose product is
		// gone (never updated) cannot hold the front of the line.
		const sortKey = sql<number>`coalesce(${Organization.planModulesSyncedAt}, 0)`
		let after: { key: number; id: string } | null = null
		while (result.synced < MAX_SYNCS_PER_RUN) {
			const stale: Array<{
				id: string
				stripeProductId: string | null
				key: number
			}> = await db
				.select({
					id: Organization.id,
					stripeProductId: Organization.stripeProductId,
					key: sortKey,
				})
				.from(Organization)
				.where(
					and(
						after
							? or(
									gt(sortKey, after.key),
									and(eq(sortKey, after.key), gt(Organization.id, after.id)),
								)
							: undefined,
						isNotNull(Organization.stripeSubscriptionId),
						isNotNull(Organization.stripeProductId),
						or(
							isNull(Organization.planModules),
							isNull(Organization.planModulesSyncedAt),
							lte(
								Organization.planModulesSyncedAt,
								new Date(now.getTime() - DAY_MS),
							),
						),
					),
				)
				.orderBy(asc(sortKey), asc(Organization.id))
				.limit(pageSize)
			if (stale.length === 0) break
			const last = stale[stale.length - 1]!
			after = { key: last.key, id: last.id }
			for (const org of stale) {
				if (result.synced >= MAX_SYNCS_PER_RUN) break
				const product = products.find((p) => p.id === org.stripeProductId)
				if (!product) continue
				// Only while the organization is still on the product read above: a
				// webhook that moved it since wins (null: nothing written).
				const changed = await recordOrganizationPlanModules({
					organizationId: org.id,
					modules: parsePlanModules({
						metadata: product.metadata ?? null,
						name: product.name,
					}),
					now,
					expect: { stripeProductId: org.stripeProductId },
				})
				if (changed) result.synced += 1
			}
		}
	}

	// 2. Start windows. Paged by id over every switched-on module: rows of a
	// module the plan includes stay in this set for good, so a plain `limit`
	// would look at the same first rows every night and never reach the rest.
	let afterModule = ''
	for (;;) {
		const candidates = await db
			.select({
				rowId: OrganizationModule.id,
				organizationId: OrganizationModule.organizationId,
				module: OrganizationModule.module,
				planName: Organization.planName,
				planModules: Organization.planModules,
				subscriptionStatus: Organization.subscriptionStatus,
				stripeSubscriptionId: Organization.stripeSubscriptionId,
				createdAt: Organization.createdAt,
			})
			.from(OrganizationModule)
			.innerJoin(
				Organization,
				eq(Organization.id, OrganizationModule.organizationId),
			)
			.where(
				and(
					gt(OrganizationModule.id, afterModule),
					eq(OrganizationModule.enabled, true),
					isNull(OrganizationModule.readOnlyUntil),
				),
			)
			.orderBy(asc(OrganizationModule.id))
			.limit(pageSize)
		if (candidates.length === 0) break
		afterModule = candidates[candidates.length - 1]!.rowId
		const byOrganization = new Map<string, typeof candidates>()
		for (const row of candidates) {
			const list = byOrganization.get(row.organizationId) ?? []
			list.push(row)
			byOrganization.set(row.organizationId, list)
		}
		// An organization's rows can continue on the next page: each module row is
		// judged on its own against the same plan, and starting a window is idempotent.
		for (const [organizationId, rows] of byOrganization) {
			const first = rows[0]!
			const plan = effectivePlanFor(first, now)
			// A live subscription whose plan was never synced says nothing yet, and
			// without the products its cached modules may be out of date.
			if (plan.hasSubscription && (first.planModules === null || !products)) {
				continue
			}
			const lost = new Set<ModuleKey>()
			for (const row of rows) {
				const info = moduleForFlag(row.module)
				if (!info || plan.modules.includes(info.module.key)) continue
				const override = await getModuleOverride(row.module, {
					organizationId,
				})
				if (override !== null) continue
				lost.add(info.module.key)
			}
			if (lost.size > 0) {
				result.windowsStarted += await startReadOnlyWindows(
					organizationId,
					[...lost],
					now,
					{ unlessPlanIncludes: true },
				)
			}
		}
	}

	// 3. Switch off finished windows.
	// Paged by id over every ended window, so rows skipped below (subscribed
	// organizations while the products are unreadable) can never fill a batch
	// and hold back the rows that are decided (a trial that ended).
	type DueRow = {
		id: string
		organizationId: string
		module: string
		readOnlyUntil: Date | null
		planName: string | null
		planModules: string | null
		subscriptionStatus: string | null
		stripeSubscriptionId: string | null
		stripeProductId: string | null
		createdAt: Date
	}
	const finished = new Map<string, DueRow>()
	const stillIncluded: string[] = []
	let afterDue = ''
	for (;;) {
		const due: DueRow[] = await db
			.select({
				id: OrganizationModule.id,
				organizationId: OrganizationModule.organizationId,
				module: OrganizationModule.module,
				readOnlyUntil: OrganizationModule.readOnlyUntil,
				planName: Organization.planName,
				planModules: Organization.planModules,
				subscriptionStatus: Organization.subscriptionStatus,
				stripeSubscriptionId: Organization.stripeSubscriptionId,
				stripeProductId: Organization.stripeProductId,
				createdAt: Organization.createdAt,
			})
			.from(OrganizationModule)
			.innerJoin(
				Organization,
				eq(Organization.id, OrganizationModule.organizationId),
			)
			.where(
				and(
					gt(OrganizationModule.id, afterDue),
					isNotNull(OrganizationModule.readOnlyUntil),
					lte(OrganizationModule.readOnlyUntil, now),
				),
			)
			.orderBy(asc(OrganizationModule.id))
			.limit(pageSize)
		if (due.length === 0) break
		afterDue = due[due.length - 1]!.id
		for (const row of due) {
			const info = moduleForFlag(row.module)
			const plan = effectivePlanFor(row, now)
			// Without the products the cached modules of a subscribed organization
			// may be out of date (a module restored since): decide nothing for it.
			// A trial that ended has no subscription and is still processed.
			if (!products && plan.hasSubscription) continue
			// A subscribed organization is judged by its product as read in this
			// run, not by a cache the refresh may not have reached yet (the cap).
			// A product that is gone or still includes the module decides nothing.
			if (plan.hasSubscription && info) {
				const product = products?.find((p) => p.id === row.stripeProductId)
				if (!product) continue
				const included = parsePlanModules({
					metadata: product.metadata ?? null,
					name: product.name,
				})
				if (included.includes(info.module.key)) continue
			}
			if (info && plan.modules.includes(info.module.key)) {
				stillIncluded.push(row.id)
				continue
			}
			finished.set(row.id, row)
		}
	}
	// Each write repeats the window predicate: an organization that switched the
	// module back on after an upgrade between the read above and now cleared its
	// `readOnlyUntil`, and must not be switched off by this stale read. Only rows
	// that really changed are counted and announced.
	const windowEnded = and(
		isNotNull(OrganizationModule.readOnlyUntil),
		lte(OrganizationModule.readOnlyUntil, now),
	)
	// Grouped by module: the write also checks the organization's cached plan
	// right now, in the same statement. An upgrade writes `planModules` before it
	// clears the window, and a disable landing between those two writes would
	// otherwise switch off a module the plan includes again.
	const idsByModule = new Map<string, string[]>()
	for (const [id, row] of finished) {
		const list = idsByModule.get(row.module) ?? []
		list.push(id)
		idsByModule.set(row.module, list)
	}
	for (const [flag, moduleIds] of idsByModule) {
		const info = moduleForFlag(flag)
		const planIncludes = info
			? sql`exists (select 1 from ${Organization} where ${Organization.id} = ${OrganizationModule.organizationId} and ${Organization.planModules} like ${`%"${info.module.key}"%`})`
			: undefined
		for (let i = 0; i < moduleIds.length; i += 50) {
			await switchOff(moduleIds.slice(i, i + 50), planIncludes)
		}
	}
	async function switchOff(
		batchIds: string[],
		planIncludes: ReturnType<typeof sql> | undefined,
	) {
		const switched = await db
			.update(OrganizationModule)
			.set({ enabled: false, readOnlyUntil: null, updatedAt: now })
			.where(
				and(
					inArray(OrganizationModule.id, batchIds),
					windowEnded,
					planIncludes ? not(planIncludes) : undefined,
				),
			)
			.returning({ id: OrganizationModule.id })
		for (const { id } of switched) {
			const row = finished.get(id)!
			result.switchedOff += 1
			const info = moduleForFlag(row.module)
			if (info?.master) {
				await recordOrganizationEvent({
					organizationId: row.organizationId,
					kind: 'module_changed',
					payload: {
						module: getModuleDefinition(info.module.key).key,
						state: 'off',
						source: 'plan_ended',
					},
					dedupeKey: `module-off:${row.module}:${row.readOnlyUntil?.toISOString().slice(0, 10)}`,
					at: now,
				})
			}
		}
	}
	for (let i = 0; i < stillIncluded.length; i += 50) {
		await db
			.update(OrganizationModule)
			.set({ readOnlyUntil: null, updatedAt: now })
			.where(
				and(
					inArray(OrganizationModule.id, stillIncluded.slice(i, i + 50)),
					windowEnded,
				),
			)
	}
	return result
}
