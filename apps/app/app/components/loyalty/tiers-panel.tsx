import { msg, t, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	LOYALTY_EXPIRY_MAX_MONTHS,
	LOYALTY_EXPIRY_MIN_MONTHS,
	LOYALTY_MAX_TIERS,
	LOYALTY_MULTIPLIER_MAX_BP,
	LOYALTY_MULTIPLIER_ONE_BP,
	LOYALTY_TIER_MAX_THRESHOLD,
	loyaltyExpiryUpdateSchema,
	loyaltyTiersUpdateSchema,
} from '@repo/common/loyalty'
import { Alert, AlertDescription } from '@repo/ui/alert'
import { Button } from '@repo/ui/button'
import { Frame } from '@repo/ui/frame'
import { Skeleton } from '@repo/ui/skeleton'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { TextField } from '#app/components/staff/controls.tsx'
import {
	expirySchema,
	tiersSchema,
	type TierRow,
} from '#app/utils/loyalty/loyalty-api.ts'

type Request = (route: string, init?: RequestInit) => Promise<Response>

type Field = 'name' | 'threshold' | 'multiplier'
type Row = { key: number; name: string; threshold: string; multiplier: string }

const FIELD_MESSAGES = {
	name: msg`Enter a name of up to 40 characters. Each tier needs its own name.`,
	threshold: msg`Enter a whole number of points. Each tier needs its own number.`,
	multiplier: msg`Enter a multiplier from 1 to 5, such as 1.5.`,
} as const satisfies Record<Field, unknown>

/** 15000 basis points is shown as "1.5". */
function multiplierText(bp: number): string {
	return String(bp / LOYALTY_MULTIPLIER_ONE_BP)
}

/** "1.5" to 15000, or NaN when it is not a number we can store exactly. */
function multiplierBp(text: string): number {
	if (!/^\d{1,2}(\.\d{1,4})?$/.test(text.trim())) return Number.NaN
	return Math.round(Number(text) * LOYALTY_MULTIPLIER_ONE_BP)
}

function toRows(tiers: TierRow[], nextKey: () => number): Row[] {
	return tiers.map((tier) => ({
		key: nextKey(),
		name: tier.name,
		threshold: String(tier.threshold),
		multiplier: multiplierText(tier.multiplierBp),
	}))
}

const fieldId = (key: number, field: Field) => `loyalty-tier-${key}-${field}`

/**
 * Tiers and points expiry (slice 5). Both load and save straight to the
 * regional tenant-api, like the rest of the page. Until a saved value has
 * loaded its form cannot be saved (it would overwrite the real settings), and
 * after a save the form is rewritten from what the server stored.
 */
export function TiersPanel({
	request,
	canUpdate,
	unitName,
	onTiersChanged,
}: {
	request: Request
	canUpdate: boolean
	unitName: string
	/** Called after tiers were saved, so lists that show tier names reload. */
	onTiersChanged?: () => void
}) {
	const { _ } = useLingui()
	const keys = useRef(0)
	const nextKey = useCallback(() => ++keys.current, [])

	const [rows, setRows] = useState<Row[]>([])
	const [tiersLoaded, setTiersLoaded] = useState(false)
	const [tierErrors, setTierErrors] = useState<Record<string, string>>({})
	const [tiersError, setTiersError] = useState<string | null>(null)
	const [savingTiers, setSavingTiers] = useState(false)

	const [months, setMonths] = useState('')
	const [expiryLoaded, setExpiryLoaded] = useState(false)
	const [monthsError, setMonthsError] = useState<string | undefined>()
	const [expiryError, setExpiryError] = useState<string | null>(null)
	const [savingExpiry, setSavingExpiry] = useState(false)

	const tiersRequest = useRef(0)
	const loadTiers = useCallback(async () => {
		const mine = ++tiersRequest.current
		setTiersError(null)
		try {
			const res = await request('/tiers')
			const parsed = tiersSchema.safeParse(await res.json())
			if (!res.ok || !parsed.success) throw new Error('tiers')
			if (mine !== tiersRequest.current) return
			setRows(toRows(parsed.data.tiers, nextKey))
			setTiersLoaded(true)
		} catch {
			if (mine !== tiersRequest.current) return
			setTiersLoaded(false)
			setTiersError(_(t`Tiers could not be loaded.`))
		}
	}, [request, nextKey, _])

	const expiryRequest = useRef(0)
	const loadExpiry = useCallback(async () => {
		const mine = ++expiryRequest.current
		setExpiryError(null)
		try {
			const res = await request('/expiry')
			const parsed = expirySchema.safeParse(await res.json())
			if (!res.ok || !parsed.success) throw new Error('expiry')
			if (mine !== expiryRequest.current) return
			setMonths(
				parsed.data.expiry.months === null
					? ''
					: String(parsed.data.expiry.months),
			)
			setExpiryLoaded(true)
		} catch {
			if (mine !== expiryRequest.current) return
			setExpiryLoaded(false)
			setExpiryError(_(t`The expiry setting could not be loaded.`))
		}
	}, [request, _])

	useEffect(() => {
		void loadTiers()
		void loadExpiry()
	}, [loadTiers, loadExpiry])

	function update(key: number, field: Field, value: string) {
		setRows((current) =>
			current.map((row) =>
				row.key === key ? { ...row, [field]: value } : row,
			),
		)
	}

	async function saveTiers() {
		const whole = (value: string) =>
			/^\d{1,10}$/.test(value.trim()) && Number.isSafeInteger(Number(value))
		const candidate = loyaltyTiersUpdateSchema.safeParse({
			tiers: rows.map((row) => ({
				name: row.name,
				threshold: whole(row.threshold) ? Number(row.threshold) : Number.NaN,
				multiplierBp: multiplierBp(row.multiplier),
			})),
		})
		if (!candidate.success) {
			const errors: Record<string, string> = {}
			let first: string | null = null
			for (const issue of candidate.error.issues) {
				const [, index, field] = issue.path
				const row = typeof index === 'number' ? rows[index] : undefined
				const name =
					field === 'name' || field === 'threshold' || field === 'multiplierBp'
						? field === 'multiplierBp'
							? 'multiplier'
							: field
						: null
				if (!row || !name) continue
				const id = fieldId(row.key, name)
				if (!errors[id]) {
					errors[id] = _(FIELD_MESSAGES[name])
					first ??= id
				}
			}
			setTierErrors(errors)
			setTiersError(_(t`Fix the highlighted fields, then save again.`))
			if (first) document.getElementById(first)?.focus()
			return
		}
		setTierErrors({})
		setSavingTiers(true)
		setTiersError(null)
		try {
			const res = await request('/tiers', {
				method: 'PUT',
				body: JSON.stringify(candidate.data),
			})
			const parsed = tiersSchema.safeParse(await res.json().catch(() => null))
			if (!res.ok || !parsed.success) throw new Error('tiers')
			// Show what the server stored (sorted by threshold).
			setRows(toRows(parsed.data.tiers, nextKey))
			toast.success(_(t`Tiers saved.`))
			onTiersChanged?.()
		} catch {
			setTiersError(_(t`The tiers could not be saved. Try again.`))
		} finally {
			setSavingTiers(false)
		}
	}

	async function saveExpiry() {
		const trimmed = months.trim()
		const candidate = loyaltyExpiryUpdateSchema.safeParse({
			months:
				trimmed === ''
					? null
					: /^\d{1,3}$/.test(trimmed)
						? Number(trimmed)
						: Number.NaN,
		})
		if (!candidate.success) {
			setMonthsError(
				_(
					t`Enter a whole number of months from ${minMonths} to ${maxMonths}, or leave it empty.`,
				),
			)
			setExpiryError(_(t`Fix the highlighted fields, then save again.`))
			document.getElementById('loyalty-expiry-months')?.focus()
			return
		}
		setMonthsError(undefined)
		setSavingExpiry(true)
		setExpiryError(null)
		try {
			const res = await request('/expiry', {
				method: 'PUT',
				body: JSON.stringify(candidate.data),
			})
			const parsed = expirySchema.safeParse(await res.json().catch(() => null))
			if (!res.ok || !parsed.success) throw new Error('expiry')
			setMonths(
				parsed.data.expiry.months === null
					? ''
					: String(parsed.data.expiry.months),
			)
			toast.success(_(t`Expiry saved.`))
		} catch {
			setExpiryError(_(t`The expiry setting could not be saved. Try again.`))
		} finally {
			setSavingExpiry(false)
		}
	}

	// Locked while a save is pending: its answer rewrites the form, which would
	// otherwise replace an edit made in the meantime.
	const disabledTiers = !canUpdate || !tiersLoaded || savingTiers
	const maxMultiplier = LOYALTY_MULTIPLIER_MAX_BP / LOYALTY_MULTIPLIER_ONE_BP
	const maxThreshold = LOYALTY_TIER_MAX_THRESHOLD
	const minMonths = LOYALTY_EXPIRY_MIN_MONTHS
	const maxMonths = LOYALTY_EXPIRY_MAX_MONTHS
	return (
		<Frame className="w-full">
			<div className="flex flex-col gap-6 p-4">
				<form
					className="flex flex-col gap-4"
					aria-label={_(t`Tiers`)}
					onSubmit={(event: FormEvent) => {
						event.preventDefault()
						void saveTiers()
					}}
				>
					<div className="flex items-center justify-between gap-2">
						<h2 className="text-base font-medium">
							<Trans>Tiers</Trans>
						</h2>
						{canUpdate ? (
							<Button
								type="button"
								variant="outline"
								disabled={disabledTiers || rows.length >= LOYALTY_MAX_TIERS}
								onClick={() =>
									setRows((current) => [
										...current,
										{
											key: nextKey(),
											name: '',
											threshold: '',
											multiplier: '1',
										},
									])
								}
							>
								<Trans>Add tier</Trans>
							</Button>
						) : null}
					</div>
					<p className="text-muted-foreground text-sm">
						<Trans>
							A customer reaches a tier when the {unitName} they have ever
							earned pass its threshold, and keeps it. The multiplier applies to{' '}
							{unitName} from purchases and visits, not to the welcome bonus or
							adjustments.
						</Trans>
					</p>
					{!tiersLoaded && !tiersError ? (
						<Skeleton className="h-20 w-full" />
					) : rows.length === 0 && tiersLoaded ? (
						<p className="text-muted-foreground text-sm">
							<Trans>
								No tiers yet. Every customer earns at the base rate.
							</Trans>
						</p>
					) : (
						<ul className="flex flex-col gap-4">
							{rows.map((row, index) => {
								const position = index + 1
								return (
									<li
										key={row.key}
										className="flex flex-col gap-4 sm:flex-row sm:items-start"
									>
										<TextField
											className="sm:w-56"
											id={fieldId(row.key, 'name')}
											label={<Trans>Tier {position} name</Trans>}
											maxLength={40}
											value={row.name}
											error={tierErrors[fieldId(row.key, 'name')]}
											disabled={disabledTiers}
											onChange={(event) =>
												update(row.key, 'name', event.target.value)
											}
										/>
										<TextField
											className="sm:w-48"
											id={fieldId(row.key, 'threshold')}
											label={<Trans>Lifetime {unitName} needed</Trans>}
											inputMode="numeric"
											hint={<Trans>Up to {maxThreshold} in all.</Trans>}
											value={row.threshold}
											error={tierErrors[fieldId(row.key, 'threshold')]}
											disabled={disabledTiers}
											onChange={(event) =>
												update(row.key, 'threshold', event.target.value)
											}
										/>
										<TextField
											className="sm:w-40"
											id={fieldId(row.key, 'multiplier')}
											label={<Trans>Earn multiplier</Trans>}
											inputMode="decimal"
											hint={
												<Trans>1 to {maxMultiplier}; 1 is the base rate.</Trans>
											}
											value={row.multiplier}
											error={tierErrors[fieldId(row.key, 'multiplier')]}
											disabled={disabledTiers}
											onChange={(event) =>
												update(row.key, 'multiplier', event.target.value)
											}
										/>
										{canUpdate ? (
											<Button
												type="button"
												variant="ghost"
												className="sm:mt-6"
												disabled={disabledTiers}
												onClick={() =>
													setRows((current) =>
														current.filter((other) => other.key !== row.key),
													)
												}
											>
												<Trans>Remove</Trans>
												<span className="sr-only">
													{' '}
													<Trans>tier {position}</Trans>
												</span>
											</Button>
										) : null}
									</li>
								)
							})}
						</ul>
					)}
					{tiersError ? (
						<Alert variant="destructive" role="alert">
							<AlertDescription>
								{tiersError}{' '}
								{!tiersLoaded ? (
									<Button variant="link" onClick={() => void loadTiers()}>
										<Trans>Try again</Trans>
									</Button>
								) : null}
							</AlertDescription>
						</Alert>
					) : null}
					{canUpdate ? (
						<div>
							<Button type="submit" disabled={savingTiers || !tiersLoaded}>
								<Trans>Save tiers</Trans>
							</Button>
						</div>
					) : null}
				</form>

				<form
					className="flex flex-col gap-4"
					aria-label={_(t`Expiry`)}
					onSubmit={(event: FormEvent) => {
						event.preventDefault()
						void saveExpiry()
					}}
				>
					<h2 className="text-base font-medium">
						<Trans>Expiry</Trans>
					</h2>
					<p className="text-muted-foreground text-sm">
						<Trans>
							Earned {unitName} expire this many months after they were earned,
							oldest first. Customers with a device registered get a notice 30
							and 7 days before. Turning expiry on gives {unitName} earned until
							now a full period from today. Expiry only runs while the program
							is on. Shortening the period never expires points within 30 days
							of the change.
						</Trans>
					</p>
					<TextField
						className="sm:w-56"
						id="loyalty-expiry-months"
						label={<Trans>Months until {unitName} expire</Trans>}
						hint={<Trans>Leave empty so they never expire.</Trans>}
						inputMode="numeric"
						value={months}
						error={monthsError}
						disabled={!canUpdate || !expiryLoaded || savingExpiry}
						onChange={(event) => setMonths(event.target.value)}
					/>
					{expiryError ? (
						<Alert variant="destructive" role="alert">
							<AlertDescription>
								{expiryError}{' '}
								{!expiryLoaded ? (
									<Button variant="link" onClick={() => void loadExpiry()}>
										<Trans>Try again</Trans>
									</Button>
								) : null}
							</AlertDescription>
						</Alert>
					) : null}
					{canUpdate ? (
						<div>
							<Button type="submit" disabled={savingExpiry || !expiryLoaded}>
								<Trans>Save expiry</Trans>
							</Button>
						</div>
					) : null}
				</form>
			</div>
		</Frame>
	)
}
