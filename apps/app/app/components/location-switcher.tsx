'use client'

import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	ACTIVE_LOCATION_PARAM,
	ALL_LOCATIONS,
	locationSwitcherMode,
} from '@repo/common/active-location'
import { Button } from '@repo/ui/button'
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from '@repo/ui/command'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@repo/ui/dropdown-menu'
import { Icon } from '@repo/ui/icon'
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from '@repo/ui/sidebar'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import {
	getLocationDisplayName,
	useActiveLocation,
} from '#app/utils/location/locations.ts'

/**
 * The one location switcher (#226), under the organization name in the
 * sidebar. "All locations" plus each location the member may see: a plain list
 * for five or fewer, a searchable dialog for more. Nothing renders for a member
 * who sees one location. Reservations, inventory, orders and reports all read
 * the same choice through `useActiveLocation()`.
 */
export function LocationSwitcher() {
	const { _, i18n } = useLingui()
	const { isMobile, toggleSidebar } = useSidebar()
	const { locations, activeLocationId, activeLocation, hasChoice, select } =
		useActiveLocation()
	const [dialogOpen, setDialogOpen] = useState(false)
	if (!hasChoice) return null

	const title = activeLocation
		? getLocationDisplayName(activeLocation.name, i18n.locale)
		: _(msg`All locations`)
	const mode = locationSwitcherMode(locations.length)
	const choose = (locationId: string) => {
		select(locationId)
		setDialogOpen(false)
		if (isMobile) toggleSidebar()
	}
	const trigger = (
		<SidebarMenuButton
			tooltip={title}
			data-testid="location-switcher"
			aria-label={_(msg`Location: ${title}`)}
			className="text-muted-foreground h-8 gap-2 px-1.5 text-sm font-normal group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-1.5!"
			onClick={mode === 'dialog' ? () => setDialogOpen(true) : undefined}
		>
			<Icon name="building" className="size-4 shrink-0" />
			<span className="min-w-0 flex-1 truncate group-data-[collapsible=icon]:hidden">
				{title}
			</span>
			<Icon
				name="chevron-down"
				className="size-3.5 shrink-0 group-data-[collapsible=icon]:hidden"
			/>
		</SidebarMenuButton>
	)

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				{mode === 'list' ? (
					<DropdownMenu>
						<DropdownMenuTrigger render={trigger} />
						<DropdownMenuContent
							className="w-64"
							align="start"
							side="bottom"
							sideOffset={4}
						>
							<LocationItem
								label={_(msg`All locations`)}
								current={activeLocationId === ALL_LOCATIONS}
								onSelect={() => choose(ALL_LOCATIONS)}
							/>
							{locations.map((location) => (
								<LocationItem
									key={location.id}
									label={getLocationDisplayName(location.name, i18n.locale)}
									current={location.id === activeLocationId}
									inactive={!location.isActive}
									onSelect={() => choose(location.id)}
								/>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				) : (
					<>
						{trigger}
						<CommandDialog
							open={dialogOpen}
							onOpenChange={setDialogOpen}
							title={_(msg`Choose a location`)}
							description={_(msg`Search your locations`)}
						>
							<Command>
								<CommandInput placeholder={_(msg`Search locations…`)} />
								<CommandList>
									<CommandEmpty>
										<Trans>No location found.</Trans>
									</CommandEmpty>
									<CommandGroup>
										<CommandItem
											value={_(msg`All locations`)}
											data-checked={activeLocationId === ALL_LOCATIONS}
											onSelect={() => choose(ALL_LOCATIONS)}
										>
											<Icon name="building" />
											<Trans>All locations</Trans>
										</CommandItem>
										{locations.map((location) => (
											<CommandItem
												key={location.id}
												value={`${getLocationDisplayName(location.name, i18n.locale)} ${location.id}`}
												data-checked={location.id === activeLocationId}
												onSelect={() => choose(location.id)}
											>
												<Icon name="locate-fixed" />
												<span className="min-w-0 flex-1 truncate">
													{getLocationDisplayName(location.name, i18n.locale)}
												</span>
											</CommandItem>
										))}
									</CommandGroup>
								</CommandList>
							</Command>
						</CommandDialog>
					</>
				)}
			</SidebarMenuItem>
		</SidebarMenu>
	)
}

function LocationItem({
	label,
	current,
	inactive,
	onSelect,
}: {
	label: string
	current: boolean
	inactive?: boolean
	onSelect: () => void
}) {
	const { _ } = useLingui()
	return (
		<DropdownMenuItem
			onClick={onSelect}
			className="gap-2 rounded-[8px] px-1.5 py-1.5"
		>
			<span className="flex size-6 shrink-0 items-center justify-center">
				<span
					aria-hidden="true"
					className={
						inactive
							? 'bg-muted-foreground/60 size-2 rounded-full'
							: 'size-2 rounded-full bg-emerald-500'
					}
				/>
			</span>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{current ? (
				<Icon
					name="check"
					className="text-primary size-4 shrink-0"
					title={_(msg`Current location`)}
				/>
			) : null}
		</DropdownMenuItem>
	)
}

/**
 * Puts the active location in the address bar so a copied link opens on the
 * same location (the choice is otherwise kept in a cookie). Only organization
 * pages, only while a single place is chosen; a replace, so Back is unaffected.
 */
export function ActiveLocationUrlSync() {
	const { orgSlug, activeLocationId, hasChoice } = useActiveLocation()
	const { pathname, search, hash } = useLocation()
	const navigate = useNavigate()
	useEffect(() => {
		if (!hasChoice || !orgSlug || activeLocationId === ALL_LOCATIONS) return
		if (!pathname.startsWith(`/${orgSlug}/`) && pathname !== `/${orgSlug}`) {
			return
		}
		const params = new URLSearchParams(search)
		if (params.get(ACTIVE_LOCATION_PARAM) === activeLocationId) return
		params.set(ACTIVE_LOCATION_PARAM, activeLocationId)
		void navigate(`${pathname}?${params.toString()}${hash}`, {
			replace: true,
			preventScrollReset: true,
		})
	}, [hasChoice, orgSlug, activeLocationId, pathname, search, hash, navigate])
	return null
}

/**
 * Shown in place of a page that works on one place at a time while "All
 * locations" is chosen: the list of locations, one tap to choose.
 */
export function ChooseLocation() {
	const { i18n } = useLingui()
	const { locations, select } = useActiveLocation()
	return (
		<section
			className="mx-auto flex w-full max-w-md flex-col gap-3 py-10"
			data-testid="choose-location"
		>
			<h2 className="text-lg font-medium">
				<Trans>Choose a location</Trans>
			</h2>
			<p className="text-muted-foreground text-sm">
				<Trans>This page works on one location at a time.</Trans>
			</p>
			<ul className="flex flex-col gap-2">
				{locations.map((location) => (
					<li key={location.id}>
						<Button
							variant="outline"
							className="w-full justify-start"
							onClick={() => select(location.id)}
						>
							<Icon name="locate-fixed" />
							<span className="min-w-0 truncate">
								{getLocationDisplayName(location.name, i18n.locale)}
							</span>
						</Button>
					</li>
				))}
			</ul>
		</section>
	)
}
