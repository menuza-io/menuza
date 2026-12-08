import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { type ComparisonTable, type PlanSlug } from '@repo/common/modules'
import { Icon } from '@repo/ui/icon'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@repo/ui/table'
import { MODULE_COPY } from '#app/utils/modules/module-copy.ts'

/**
 * Every module as a row, every plan as a column, included or not (#127). One
 * component for the billing page and the upgrade sheet, fed by the same
 * `buildComparisonTable` data as the plan cards.
 */
export function PlanComparisonTable({
	table,
	currentSlug,
}: {
	table: ComparisonTable
	currentSlug: PlanSlug | null
}) {
	const { _ } = useLingui()
	return (
		<Table data-testid="plan-comparison-table">
			<TableHeader>
				<TableRow>
					<TableHead>
						<Trans>Module</Trans>
					</TableHead>
					{table.plans.map((plan) => (
						<TableHead key={plan.slug} className="text-center">
							{plan.name}
							{plan.slug === currentSlug ? (
								<span className="text-muted-foreground block text-xs font-normal">
									<Trans>Your plan</Trans>
								</span>
							) : null}
						</TableHead>
					))}
				</TableRow>
			</TableHeader>
			<TableBody>
				{table.rows.map((row) => (
					<TableRow key={row.key} data-module={row.key}>
						<TableCell className="font-medium">
							{_(MODULE_COPY[row.key].label)}
						</TableCell>
						{table.plans.map((plan) => {
							const included = row.included[plan.slug]
							return (
								<TableCell
									key={plan.slug}
									className="text-center"
									data-included={included ? 'true' : 'false'}
								>
									{included ? (
										<Icon name="check" className="mx-auto h-4 w-4" />
									) : (
										<span aria-hidden className="text-muted-foreground">
											&ndash;
										</span>
									)}
									<span className="sr-only">
										{included ? _(msg`Included`) : _(msg`Not included`)}
									</span>
								</TableCell>
							)
						})}
					</TableRow>
				))}
			</TableBody>
		</Table>
	)
}
