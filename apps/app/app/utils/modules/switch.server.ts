import { AuditAction, auditService } from '@repo/audit'
import { getModuleOverride } from '@repo/common/feature-flag-store'
import {
	getModuleDefinition,
	isModuleInUse,
	moduleForFlag,
	resolveModule,
	type ModuleKey,
} from '@repo/common/modules'
import { loadModuleContext } from '@repo/common/modules-server'
import { and, db, eq, isNull, OrganizationModule } from '@repo/database'
import { recordOrganizationEvent } from '#app/utils/organization-events.server.ts'

export type ModuleSwitchRefusal =
	| 'unknown_module' // not a registered module flag
	| 'set_by_menuza' // an Admin override is in force
	| 'not_in_plan' // the plan does not include the module
	| 'master_required' // a sub-feature needs its module on
	| 'module_read_only' // the plan stopped including it; it can only be switched off

export type ModuleSwitchResult =
	| { ok: true; flag: string; enabled: boolean; changed: boolean }
	| { ok: false; refusal: ModuleSwitchRefusal }

/** HTTP status for each refusal (the server, not the UI, is what refuses). */
export const MODULE_SWITCH_STATUS: Record<ModuleSwitchRefusal, number> = {
	unknown_module: 400,
	set_by_menuza: 409,
	not_in_plan: 403,
	master_required: 409,
	module_read_only: 403,
}

/**
 * Turns a module (or one of its sub-features) on or off for the organization
 * (#127). The caller has already checked `update:settings:any`. The rules are
 * the same ones the Apps page shows:
 *
 * - only a registered module flag;
 * - an Admin override wins: nothing here can change it ("Set by Menuza");
 * - turning on needs the plan to include the module (a trial counts), and a
 *   sub-feature needs its module on;
 * - a module in its read-only window can only be turned off;
 * - turning off never deletes data and is always allowed.
 *
 * Every real change is audited and written to the Admin Timeline.
 */
export async function setModuleEnabled({
	organizationId,
	flag,
	enabled,
	actorId,
	request,
	now = new Date(),
}: {
	organizationId: string
	flag: string
	enabled: boolean
	actorId: string
	request?: Request
	now?: Date
}): Promise<ModuleSwitchResult> {
	const info = moduleForFlag(flag)
	if (!info) return { ok: false, refusal: 'unknown_module' }
	const moduleKey: ModuleKey = info.module.key
	const definition = getModuleDefinition(moduleKey)

	const override = await getModuleOverride(flag, { organizationId })
	if (override !== null) return { ok: false, refusal: 'set_by_menuza' }

	const context = await loadModuleContext(organizationId, now)
	const included = context.plan.modules.includes(moduleKey)
	const existing = context.rows.get(flag) ?? null

	if (enabled) {
		const masterOverride = info.master
			? null
			: await getModuleOverride(definition.masterFlag, { organizationId })
		const master = info.master
			? null
			: resolveModule({
					override: masterOverride,
					row: context.rows.get(definition.masterFlag) ?? null,
					included,
					now,
				})
		const own = resolveModule({
			override: null,
			row: existing,
			included,
			now,
		})
		if (own.state === 'read_only' || master?.state === 'read_only') {
			return { ok: false, refusal: 'module_read_only' }
		}
		if (!included) return { ok: false, refusal: 'not_in_plan' }
		if (master && !isModuleInUse(master)) {
			return { ok: false, refusal: 'master_required' }
		}
	}

	const changed = (existing?.enabled ?? false) !== enabled
	// Turning on repeats the read-only rule in the write itself: a row that
	// entered its window after the checks above (a webhook or the daily job)
	// is not updated, so a switch cannot reopen it.
	const written = await db
		.insert(OrganizationModule)
		.values({
			organizationId,
			module: flag,
			enabled,
			enabledBy: actorId,
			enabledAt: enabled ? now : null,
			readOnlyUntil: null,
		})
		.onConflictDoUpdate({
			target: [OrganizationModule.organizationId, OrganizationModule.module],
			set: {
				enabled,
				enabledBy: actorId,
				enabledAt: enabled ? now : null,
				readOnlyUntil: null,
				updatedAt: now,
			},
			...(enabled
				? { setWhere: isNull(OrganizationModule.readOnlyUntil) }
				: {}),
		})
		.returning({ id: OrganizationModule.id })
	if (written.length === 0) return { ok: false, refusal: 'module_read_only' }
	if (enabled) {
		// A plan change between the check and the write: the module just left the
		// plan, so the switch must not stay on (it would skip the read-only window
		// the daily job starts from the plan).
		const after = await loadModuleContext(organizationId, now)
		if (!after.plan.modules.includes(moduleKey)) {
			await db
				.update(OrganizationModule)
				.set({ enabled: existing?.enabled ?? false, updatedAt: now })
				.where(
					and(
						eq(OrganizationModule.organizationId, organizationId),
						eq(OrganizationModule.module, flag),
					),
				)
			return { ok: false, refusal: 'not_in_plan' }
		}
	}

	if (changed) {
		await auditService.log({
			action: AuditAction.ORG_SETTINGS_UPDATED,
			userId: actorId,
			organizationId,
			resourceType: 'organization_module',
			resourceId: flag,
			details: `${definition.label} ${info.master ? 'module' : `feature ${flag}`} turned ${enabled ? 'on' : 'off'}`,
			metadata: { module: moduleKey, flag, enabled },
			request,
		})
		await recordOrganizationEvent({
			organizationId,
			kind: 'module_changed',
			payload: {
				module: flag,
				state: enabled ? 'on' : 'off',
				source: 'organization',
			},
			dedupeKey: `module-switch:${flag}:${now.getTime()}`,
			at: now,
		})
	}
	return { ok: true, flag, enabled, changed }
}
