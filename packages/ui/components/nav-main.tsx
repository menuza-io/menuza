import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { Icon } from './icon'
import {
	DropdownMenu,
	DropdownMenuTrigger,
	DropdownMenuContent,
	DropdownMenuItem,
} from './ui/dropdown-menu'
import {
	SidebarGroup,
	SidebarGroupContent,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuBadge,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
	useSidebar,
} from './ui/sidebar'
import { WeightLabel } from './weight-label'

export function NavMain({
	items,
}: {
	items: {
		title: string
		url: string
		icon?: React.ComponentType<any>
		isActive: boolean
		badge?: number
		badgeLabel?: string
		items?: {
			title: string
			url: string
			isActive: boolean
		}[]
	}[]
}) {
	const [openItems, setOpenItems] = useState<Set<string>>(() => {
		const activeItems = items
			.filter((item) => item.isActive && item.items && item.items.length > 0)
			.map((item) => item.title)
		return new Set(activeItems)
	})
	const iconRefs = useRef<{ [key: string]: any }>({})
	const { state, isMobile } = useSidebar()

	useEffect(() => {
		const activeItems = items
			.filter((item) => item.isActive && item.items && item.items.length > 0)
			.map((item) => item.title)
		setOpenItems((prev) => {
			const newSet = new Set(prev)
			activeItems.forEach((title) => newSet.add(title))
			return newSet
		})
	}, [items])

	const toggleItem = (title: string) => {
		setOpenItems((prev) => {
			const newSet = new Set(prev)
			if (newSet.has(title)) {
				newSet.delete(title)
			} else {
				newSet.add(title)
			}
			return newSet
		})
	}

	const handleMenuItemMouseEnter = (title: string) => {
		const iconRef = iconRefs.current[title]
		if (iconRef?.startAnimation) {
			iconRef.startAnimation()
		}
	}

	const handleMenuItemMouseLeave = (title: string) => {
		const iconRef = iconRefs.current[title]
		if (iconRef?.stopAnimation) {
			iconRef.stopAnimation()
		}
	}

	return (
		<SidebarGroup>
			<SidebarGroupContent className="flex flex-col">
				<SidebarMenu>
					{items.map((item) => {
						const hasSubItems = item.items && item.items.length > 0
						const isOpen = openItems.has(item.title)
						const isSidebarCollapsed = state === 'collapsed' && !isMobile

						return (
							<SidebarMenuItem key={item.title}>
								{hasSubItems ? (
									isSidebarCollapsed ? (
										<DropdownMenu>
											<DropdownMenuTrigger
												render={
													<SidebarMenuButton
														tooltip={item.title}
														isActive={item.isActive}
														onMouseEnter={() =>
															handleMenuItemMouseEnter(item.title)
														}
														onMouseLeave={() =>
															handleMenuItemMouseLeave(item.title)
														}
													>
														<div className="flex min-w-0 items-center gap-2">
															{item.icon && (
																<item.icon
																	ref={(ref: any) =>
																		(iconRefs.current[item.title] = ref)
																	}
																	size={16}
																/>
															)}
															<WeightLabel active={item.isActive}>
																{item.title}
															</WeightLabel>
														</div>
													</SidebarMenuButton>
												}
											></DropdownMenuTrigger>
											<DropdownMenuContent side="right" align="start">
												{item.items?.map((subItem) => (
													<DropdownMenuItem
														key={subItem.title}
														render={
															<Link to={subItem.url} prefetch="intent">
																{subItem.title}
															</Link>
														}
													></DropdownMenuItem>
												))}
											</DropdownMenuContent>
										</DropdownMenu>
									) : (
										<>
											<SidebarMenuButton
												onClick={() => toggleItem(item.title)}
												tooltip={item.title}
												isActive={item.isActive && !isOpen}
												aria-expanded={isOpen}
												className="w-full justify-between"
												onMouseEnter={() =>
													handleMenuItemMouseEnter(item.title)
												}
												onMouseLeave={() =>
													handleMenuItemMouseLeave(item.title)
												}
											>
												<div className="flex min-w-0 items-center gap-2">
													{item.icon && (
														<span className="flex shrink-0 items-center justify-center group-data-[collapsible=icon]:size-4">
															<item.icon
																ref={(ref: any) =>
																	(iconRefs.current[item.title] = ref)
																}
																size={16}
															/>
														</span>
													)}
													<WeightLabel active={item.isActive && !isOpen}>
														{item.title}
													</WeightLabel>
												</div>
												<Icon
													name={isOpen ? 'chevron-down' : 'chevron-right'}
													className="h-4 w-4 opacity-60 rtl:rotate-180"
												/>
											</SidebarMenuButton>
											{isOpen && (
												<SidebarMenuSub>
													{item.items?.map((subItem) => (
														<SidebarMenuSubItem key={subItem.title}>
															<SidebarMenuSubButton
																render={
																	<Link to={subItem.url} prefetch="intent">
																		<WeightLabel active={subItem.isActive}>
																			{subItem.title}
																		</WeightLabel>
																	</Link>
																}
																isActive={subItem.isActive}
															></SidebarMenuSubButton>
														</SidebarMenuSubItem>
													))}
												</SidebarMenuSub>
											)}
										</>
									)
								) : (
									<SidebarMenuButton
										render={
											<Link
												to={item.url}
												prefetch="intent"
												className="flex items-center"
											>
												{item.icon && (
													<span className="flex shrink-0 items-center justify-center group-data-[collapsible=icon]:size-4">
														<item.icon
															ref={(ref: any) =>
																(iconRefs.current[item.title] = ref)
															}
															size={16}
															className={
																item.icon.displayName === 'ArrowLeftIcon'
																	? 'rtl:rotate-180'
																	: ''
															}
														/>
													</span>
												)}
												<WeightLabel active={item.isActive}>
													{item.title}
												</WeightLabel>
											</Link>
										}
										isActive={item.isActive}
										onMouseEnter={() => handleMenuItemMouseEnter(item.title)}
										onMouseLeave={() => handleMenuItemMouseLeave(item.title)}
									></SidebarMenuButton>
								)}
								{item.badge != null && item.badge > 0 ? (
									<SidebarMenuBadge
										aria-label={item.badgeLabel ?? `${item.badge} unread`}
									>
										{item.badge > 99 ? '99+' : item.badge}
									</SidebarMenuBadge>
								) : null}
							</SidebarMenuItem>
						)
					})}
				</SidebarMenu>
			</SidebarGroupContent>
		</SidebarGroup>
	)
}
