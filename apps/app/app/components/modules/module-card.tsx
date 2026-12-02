import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { getModuleDefinition } from '@repo/common/modules'
import { Badge } from '@repo/ui/badge'
import { buttonVariants } from '@repo/ui/button'
import { Card, CardContent } from '@repo/ui/card'
import { Switch } from '@repo/ui/switch'
import { Link } from 'react-router'
import { type ModuleCardView } from '#app/utils/modules/apps-view.server.ts'
import {
	MODULE_COPY,
	MODULE_PATHS,
	SUB_FEATURE_COPY,
} from '#app/utils/modules/module-copy.ts'

export function formatModuleDate(iso: string, locale: string) {
	try {
		return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
			new Date(iso),
		)
	} catch {
		return iso.slice(0, 10)
	}
}

/**
 * One module on the Apps page (#127): what it does, its state, the switch (or
 * Upgrade when the plan does not include it), and its sub-features. The server
 * refuses everything the switch cannot do; this only avoids offering it.
 */
export function ModuleCard({
	orgSlug,
	view,
	canManage,
	canManageBilling,
	onToggle,
	pendingFlag,
	error,
}: {
	orgSlug: string
	view: ModuleCardView
	canManage: boolean
	canManageBilling: boolean
	onToggle: (flag: string, enabled: boolean) => void
	pendingFlag: string | null
	error: string | null
}) {
	const { _, i18n } = useLingui()
	const copy = MODULE_COPY[view.key]
	const setByMenuza =
		view.source === 'override_on' || view.source === 'override_off'
	const notInPlan = view.source === 'not_in_plan' && view.state === 'off'
	const readOnly = view.state === 'read_only'
	const on = view.state !== 'off'
	const masterFlag = getModuleDefinition(view.key).masterFlag
	const readOnlyDate = view.readOnlyUntil
		? formatModuleDate(view.readOnlyUntil, i18n.locale)
		: ''
	const upgradeName = view.upgradePlan?.name ?? ''
	const canSwitch =
		canManage && !setByMenuza && !notInPlan && (on || view.included)

	return (
		<Card data-module={view.key} data-state={view.state}>
			<CardContent className="flex flex-col gap-4 p-5">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="flex min-w-0 flex-col gap-1">
						<div className="flex flex-wrap items-center gap-2">
							<h3 className="text-base font-medium">{_(copy.label)}</h3>
							{setByMenuza ? (
								<Badge variant="secondary">
									<Trans>Set by Menuza</Trans>
								</Badge>
							) : null}
							{readOnly ? (
								<Badge variant="outline">
									<Trans>Read only</Trans>
								</Badge>
							) : notInPlan ? (
								<Badge variant="outline">
									<Trans>Not in your plan</Trans>
								</Badge>
							) : on ? (
								<Badge>
									<Trans>On</Trans>
								</Badge>
							) : (
								<Badge variant="outline">
									<Trans>Off</Trans>
								</Badge>
							)}
						</div>
						<p className="text-muted-foreground text-sm text-pretty">
							{_(copy.description)}
						</p>
						{readOnly && view.readOnlyUntil ? (
							<p className="text-sm" data-testid="read-only-note">
								<Trans>
									Your plan no longer includes this. You can still read
									everything until {readOnlyDate}, then it switches off.
									Nothing is deleted.
								</Trans>
							</p>
						) : null}
						{setByMenuza ? (
							<p className="text-muted-foreground text-sm">
								{view.source === 'override_on' ? (
									<Trans>Menuza turned this on for your restaurant.</Trans>
								) : (
									<Trans>Menuza turned this off for your restaurant.</Trans>
								)}
							</p>
						) : null}
					</div>
					<div className="flex items-center gap-3">
						{on && view.state === 'on' ? (
							<Link
								to={`/${orgSlug}/${MODULE_PATHS[view.key]}`}
								className={buttonVariants({ variant: 'outline', size: 'sm' })}
							>
								<Trans>Open</Trans>
							</Link>
						) : null}
						{notInPlan && view.upgradePlan ? (
							canManageBilling ? (
								<Link
									to={`/${orgSlug}/settings/billing?plan=${view.upgradePlan.slug}&module=${view.key}`}
									className={buttonVariants({ size: 'sm' })}
									data-testid={`upgrade-${view.key}`}
								>
									<Trans>Upgrade to {upgradeName}</Trans>
								</Link>
							) : (
								<span
									className="text-muted-foreground text-sm"
									data-testid={`ask-owner-${view.key}`}
								>
									<Trans>Ask an owner to upgrade</Trans>
								</span>
							)
						) : notInPlan ? (
							<span className="text-muted-foreground text-sm">
								<Trans>Not available on your plan</Trans>
							</span>
						) : (
							<Switch
								aria-label={_(copy.label)}
								checked={on}
								disabled={!canSwitch || pendingFlag === masterFlag}
								onCheckedChange={(checked) => onToggle(masterFlag, checked)}
								data-testid={`switch-${view.key}`}
							/>
						)}
					</div>
				</div>
				{error ? (
					<p role="alert" className="text-destructive text-sm">
						{error}
					</p>
				) : null}
				{view.state === 'on' && view.subFeatures.length > 0 ? (
					<ul className="border-border flex flex-col gap-3 border-t pt-3">
						{view.subFeatures.map((sub) => {
							const subCopy = SUB_FEATURE_COPY[sub.flag]
							if (!subCopy) return null
							const subOverride =
								sub.source === 'override_on' || sub.source === 'override_off'
							return (
								<li
									key={sub.flag}
									className="flex items-center justify-between gap-3"
								>
									<div className="min-w-0">
										<p className="text-sm font-medium">{_(subCopy.label)}</p>
										<p className="text-muted-foreground text-xs">
											{_(subCopy.description)}
										</p>
									</div>
									{subOverride ? (
										<Badge variant="secondary">
											<Trans>Set by Menuza</Trans>
										</Badge>
									) : null}
									<Switch
										aria-label={_(subCopy.label)}
										checked={sub.state !== 'off'}
										disabled={
											!canManage || subOverride || pendingFlag === sub.flag
										}
										onCheckedChange={(checked) => onToggle(sub.flag, checked)}
										data-testid={`switch-${sub.flag}`}
									/>
								</li>
							)
						})}
					</ul>
				) : null}
			</CardContent>
		</Card>
	)
}
