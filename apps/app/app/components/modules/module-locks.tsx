import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	type ComparisonTable,
	type ModuleLock,
	type PlanSlug,
} from '@repo/common/modules'
import { Icon } from '@repo/ui/icon'
import {
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from '@repo/ui/sidebar'
import { useEffect, useState } from 'react'
import { Link, useFetcher } from 'react-router'
import { MODULE_COPY } from '#app/utils/modules/module-copy.ts'
import { ModulePreview } from './module-preview.tsx'
import { UpgradeSheet } from './upgrade-sheet.tsx'

type LocksPayload = {
	locks: ModuleLock[]
	comparison: ComparisonTable | null
	currentSlug: PlanSlug | null
	canManageBilling: boolean
	/** Announced features that are not open yet (#323). */
	announced?: Array<{ key: string; title: string }>
}

/**
 * Lock marks in the menu (#127): modules the next plan up includes show with a
 * lock and "Not on your plan"; choosing one opens the single upgrade sheet.
 * Loaded after the page, so nothing appears until the plan is known and the
 * menu never flickers. At most one sheet is open at a time.
 */
export function ModuleLocks({ orgSlug }: { orgSlug: string }) {
	const { _ } = useLingui()
	const fetcher = useFetcher<LocksPayload>()
	const [openKey, setOpenKey] = useState<ModuleLock['key'] | null>(null)
	const { load } = fetcher

	useEffect(() => {
		void load(`/${orgSlug}/module-locks`)
	}, [load, orgSlug])

	const payload = fetcher.data
	const announced = payload?.announced ?? []
	if (!payload || (payload.locks.length === 0 && announced.length === 0)) {
		return null
	}
	const open = payload.locks.find((lock) => lock.key === openKey) ?? null

	return (
		<>
			{payload.locks.length > 0 ? (
				<SidebarGroup data-testid="module-locks">
					<SidebarGroupLabel>
						<Trans>Not on your plan</Trans>
					</SidebarGroupLabel>
					<SidebarGroupContent>
						<SidebarMenu>
							{payload.locks.map((lock) => (
								<SidebarMenuItem key={lock.key}>
									<SidebarMenuButton
										tooltip={_(MODULE_COPY[lock.key].label)}
										onClick={() => setOpenKey(lock.key)}
										aria-haspopup="dialog"
										data-testid={`lock-${lock.key}`}
									>
										<Icon name="lock" className="h-4 w-4 shrink-0" />
										<span>{_(MODULE_COPY[lock.key].label)}</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
			) : null}
			{announced.length > 0 ? (
				<SidebarGroup data-testid="coming-soon">
					<SidebarGroupLabel>
						<Trans>Coming soon</Trans>
					</SidebarGroupLabel>
					<SidebarGroupContent>
						<SidebarMenu>
							{announced.map((item) => (
								<SidebarMenuItem key={item.key}>
									<SidebarMenuButton
										// No `tooltip`: the button swaps `render` for its tooltip
										// trigger, which would drop the Link. The native title keeps
										// the label when the menu is collapsed.
										title={item.title}
										render={<Link to={`/${orgSlug}/features/${item.key}`} />}
										data-testid={`announced-${item.key}`}
									>
										<Icon name="sparkles" className="h-4 w-4 shrink-0" />
										<span>{item.title}</span>
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
			) : null}
			<UpgradeSheet
				orgSlug={orgSlug}
				module={
					open
						? {
								key: open.key,
								planSlug: open.planSlug,
								planName: open.planName,
							}
						: null
				}
				comparison={payload.comparison}
				currentSlug={payload.currentSlug}
				canManageBilling={payload.canManageBilling}
				preview={
					open ? <ModulePreview orgSlug={orgSlug} module={open.key} /> : null
				}
				onClose={() => setOpenKey(null)}
			/>
		</>
	)
}
