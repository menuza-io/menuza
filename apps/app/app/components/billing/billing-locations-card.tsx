import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { formatMinor } from '@repo/common/money-format'
import { type LocationBillingState } from '@repo/common/season-pause'
import { Badge } from '@repo/ui/badge'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import { Link } from 'react-router'

export type BillingLocationsView = {
	orgSlug: string
	locations: Array<{
		id: string
		name: string
		state: LocationBillingState
		resumesAt: string | null
	}>
	/** What the subscription bills: live locations, never fewer than one. */
	billed: number
	/** One location's monthly amount in minor units, when the price is a flat per-location one. */
	unitAmountMinor: number | null
	currency: string | null
}

function dateLabel(iso: string, locale: string) {
	try {
		return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
			new Date(iso),
		)
	} catch {
		return iso.slice(0, 10)
	}
}

/**
 * Billing, Locations (#128): every location with its state (active, paused,
 * not launched) and its monthly amount. A location is billed from the day it
 * goes live; a paused one and one that never went live cost nothing. Amounts
 * go through the one money formatter.
 */
export function BillingLocationsCard({ view }: { view: BillingLocationsView }) {
	const { i18n } = useLingui()
	const money = (minor: number) =>
		view.currency ? formatMinor(minor, view.currency, i18n.locale) : null
	const billed = view.billed
	const totalAmount =
		view.unitAmountMinor !== null ? money(view.unitAmountMinor * billed) : null
	return (
		<Card data-testid="billing-locations">
			<CardHeader>
				<CardTitle>
					<Trans>Locations</Trans>
				</CardTitle>
				<CardDescription>
					<Trans>
						Your plan is billed for each live location. A location is billed
						from the day it goes live. A paused location, and one that has not
						gone live yet, is not billed.
					</Trans>
				</CardDescription>
			</CardHeader>
			<CardContent className="p-0">
				<ul className="divide-border divide-y">
					{view.locations.map((location) => {
						const amount =
							location.state === 'active' && view.unitAmountMinor !== null
								? money(view.unitAmountMinor)
								: null
						const backOn = location.resumesAt
							? dateLabel(location.resumesAt, i18n.locale)
							: ''
						return (
							<li
								key={location.id}
								data-location={location.id}
								data-state={location.state}
								className="flex flex-wrap items-center justify-between gap-3 px-6 py-3"
							>
								<div className="min-w-0">
									<Link
										to={`/${view.orgSlug}/settings/locations/${location.id}`}
										className="text-sm font-medium underline-offset-2 hover:underline"
									>
										{location.name}
									</Link>
									<p className="text-muted-foreground text-xs">
										{location.state === 'paused' ? (
											location.resumesAt ? (
												<Trans>Paused for the season, back {backOn}</Trans>
											) : (
												<Trans>Paused for the season</Trans>
											)
										) : location.state === 'not_launched' ? (
											<Trans>Not live yet: free</Trans>
										) : location.state === 'inactive' ? (
											<Trans>Switched off: not billed</Trans>
										) : (
											<Trans>Live</Trans>
										)}
									</p>
								</div>
								<div className="flex items-center gap-3">
									<Badge
										variant={
											location.state === 'active' ? 'default' : 'outline'
										}
									>
										{location.state === 'active' ? (
											<Trans>Active</Trans>
										) : location.state === 'paused' ? (
											<Trans>Paused</Trans>
										) : location.state === 'not_launched' ? (
											<Trans>Not launched</Trans>
										) : (
											<Trans>Off</Trans>
										)}
									</Badge>
									<span
										className="text-sm tabular-nums"
										data-testid="location-amount"
									>
										{amount ? (
											<Trans>{amount} / month</Trans>
										) : location.state === 'active' ? (
											<Trans>Billed</Trans>
										) : (
											<Trans>Not billed</Trans>
										)}
									</span>
								</div>
							</li>
						)
					})}
				</ul>
				<p
					className="text-muted-foreground border-border border-t px-6 py-3 text-sm"
					data-testid="billing-locations-total"
				>
					{totalAmount ? (
						<Trans>
							Billed for {billed} location(s): {totalAmount} / month.
						</Trans>
					) : (
						<Trans>Billed for {billed} location(s).</Trans>
					)}
				</p>
			</CardContent>
		</Card>
	)
}
