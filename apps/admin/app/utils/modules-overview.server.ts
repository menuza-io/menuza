import { MODULES, type ModuleSource } from '@repo/common/modules'
import { getModuleOverviews } from '@repo/common/modules-server'

export type AdminModuleRow = {
	key: string
	label: string
	state: 'on' | 'read_only' | 'off'
	source: ModuleSource
	readOnlyUntil: string | null
	/** Sub-features that are on, by label. */
	subFeaturesOn: string[]
	/** Sub-features Menuza forced (on or off). */
	subFeaturesSetByMenuza: string[]
}

export type AdminModulesView = {
	trialing: boolean
	planSlug: string | null
	modules: AdminModuleRow[]
}

/**
 * Where each module's state comes from for one restaurant (#127): the plan and
 * its own switch, a read-only window after a downgrade, or Menuza's override
 * (an Admin feature flag). The same resolver the App uses.
 */
export async function loadOrganizationModules(
	organizationId: string,
	now: Date = new Date(),
): Promise<AdminModulesView> {
	const { plan, modules } = await getModuleOverviews(organizationId, now)
	return {
		trialing: plan.trialing,
		planSlug: plan.planSlug,
		modules: modules.map((overview) => {
			const definition = MODULES.find((m) => m.key === overview.key)!
			const labelOf = (flag: string) =>
				definition.subFeatures.find((s) => s.flag === flag)?.label ?? flag
			return {
				key: overview.key,
				label: definition.label,
				state: overview.resolution.state,
				source: overview.resolution.source,
				readOnlyUntil: overview.resolution.readOnlyUntil?.toISOString() ?? null,
				subFeaturesOn: overview.subFeatures
					.filter((sub) => sub.resolution.state !== 'off')
					.map((sub) => labelOf(sub.flag)),
				subFeaturesSetByMenuza: overview.subFeatures
					.filter(
						(sub) =>
							sub.resolution.source === 'override_on' ||
							sub.resolution.source === 'override_off',
					)
					.map((sub) => labelOf(sub.flag)),
			}
		}),
	}
}
