import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	type ComparisonTable,
	type ModuleKey,
	type PlanSlug,
} from '@repo/common/modules'
import { buttonVariants } from '@repo/ui/button'
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@repo/ui/sheet'
import { Link } from 'react-router'
import { MODULE_COPY } from '#app/utils/modules/module-copy.ts'
import { PlanComparisonTable } from './plan-comparison-table.tsx'

export type UpgradeSheetModule = {
	key: ModuleKey
	planSlug: PlanSlug
	planName: string
}

/**
 * The one upgrade sheet every locked item opens (#127): what the module does,
 * the restaurant's own preview of it (#326), the plan that includes it and the
 * comparison table. A member who cannot manage billing sees "Ask an owner to
 * upgrade" instead of the button. `preview` is the branded preview slot.
 */
export function UpgradeSheet({
	orgSlug,
	module,
	comparison,
	currentSlug,
	canManageBilling,
	preview,
	onClose,
}: {
	orgSlug: string
	module: UpgradeSheetModule | null
	comparison: ComparisonTable | null
	currentSlug: PlanSlug | null
	canManageBilling: boolean
	preview?: React.ReactNode
	onClose: () => void
}) {
	const { _ } = useLingui()
	const planName = module?.planName ?? ''
	return (
		<Sheet
			open={module !== null}
			onOpenChange={(open) => {
				if (!open) onClose()
			}}
		>
			<SheetContent className="overflow-y-auto sm:max-w-lg">
				{module ? (
					<>
						<SheetHeader>
							<SheetTitle>{_(MODULE_COPY[module.key].label)}</SheetTitle>
							<SheetDescription>
								{_(MODULE_COPY[module.key].description)}
							</SheetDescription>
						</SheetHeader>
						<div className="flex flex-col gap-4 px-4 pb-4">
							{preview}
							<p className="text-sm">
								<Trans>Not on your plan. Included in {planName}.</Trans>
							</p>
							{canManageBilling ? (
								<Link
									to={`/${orgSlug}/settings/billing?plan=${module.planSlug}&module=${module.key}`}
									className={buttonVariants()}
									data-testid="upgrade-button"
								>
									<Trans>Upgrade to {planName}</Trans>
								</Link>
							) : (
								<p
									className="text-muted-foreground text-sm"
									data-testid="ask-an-owner"
								>
									<Trans>Ask an owner to upgrade.</Trans>
								</p>
							)}
							{comparison ? (
								<PlanComparisonTable
									table={comparison}
									currentSlug={currentSlug}
								/>
							) : null}
						</div>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	)
}
