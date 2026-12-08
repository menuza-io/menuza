import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { Badge } from '@repo/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/card'
import { Link } from 'react-router'
import { type AdminModulesView } from '#app/utils/modules-overview.server.ts'

/**
 * The modules of one restaurant and where each state comes from (#127): its
 * plan and its own switch, a read-only window, or "Set by Menuza" (an Admin
 * feature flag). Change an override on the feature flags page.
 */
export function AdminModulesCard({ view }: { view: AdminModulesView }) {
	const { _, i18n } = useLingui()
	const sourceLabel = {
		override_on: _(msg`Set by Menuza: on`),
		override_off: _(msg`Set by Menuza: off`),
		plan: _(msg`Plan and the restaurant's switch`),
		read_only: _(msg`Plan ended: readable until the date`),
		not_in_plan: _(msg`Not in the plan`),
		switched_off: _(msg`In the plan, switched off`),
	} as const
	const stateLabel = {
		on: _(msg`On`),
		read_only: _(msg`Read only`),
		off: _(msg`Off`),
	} as const
	const date = (iso: string) =>
		new Intl.DateTimeFormat(i18n.locale, { dateStyle: 'medium' }).format(
			new Date(iso),
		)
	return (
		<Card data-testid="admin-modules-card">
			<CardHeader>
				<CardTitle className="flex flex-wrap items-center justify-between gap-2">
					<span>
						<Trans>Modules</Trans>
					</span>
					<Link to="/feature-flags" className="text-sm font-normal underline">
						<Trans>Feature flags</Trans>
					</Link>
				</CardTitle>
			</CardHeader>
			<CardContent>
				{view.trialing ? (
					<p className="text-muted-foreground mb-3 text-sm">
						<Trans>
							On a trial: every module of the trial plan can be used.
						</Trans>
					</p>
				) : null}
				<ul className="divide-border divide-y">
					{view.modules.map((module) => {
						const setByMenuza = module.subFeaturesSetByMenuza.join(', ')
						return (
							<li
								key={module.key}
								data-module={module.key}
								className="flex flex-wrap items-center justify-between gap-2 py-2"
							>
								<div className="min-w-0">
									<p className="text-sm font-medium">{module.label}</p>
									<p className="text-muted-foreground text-xs">
										{sourceLabel[module.source]}
										{module.readOnlyUntil
											? ` · ${date(module.readOnlyUntil)}`
											: ''}
									</p>
									{module.subFeaturesSetByMenuza.length > 0 ? (
										<p className="text-muted-foreground text-xs">
											<Trans>Set by Menuza: {setByMenuza}</Trans>
										</p>
									) : null}
								</div>
								<Badge variant={module.state === 'on' ? 'default' : 'outline'}>
									{stateLabel[module.state]}
								</Badge>
							</li>
						)
					})}
				</ul>
			</CardContent>
		</Card>
	)
}
