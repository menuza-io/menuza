import { msg, t, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	LOYALTY_ADJUSTMENT_REASONS,
	LOYALTY_MAX_ADJUSTMENT,
	LOYALTY_MAX_SPEND_PER_MINOR,
	loyaltyProgramUpdateSchema,
	type LoyaltyAdjustmentReason,
	type LoyaltyEarnMethod,
	type LoyaltyProgramStatus,
	type LoyaltyUnitLabel,
} from '@repo/common/loyalty'
import { Alert, AlertDescription } from '@repo/ui/alert'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@repo/ui/dialog'
import { Frame } from '@repo/ui/frame'
import { Input } from '@repo/ui/input'
import { PageHeader } from '@repo/ui/page-header'
import { Skeleton } from '@repo/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@repo/ui/table'
import { WorkspacePage } from '@repo/ui/workspace'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { EmptyState } from '#app/components/empty-state.tsx'
import {
	ERROR_MESSAGES,
	REASON_LABELS,
	TYPE_LABELS,
} from '#app/components/loyalty/loyalty-messages.ts'
import { PromotionsPanel } from '#app/components/loyalty/promotions-panel.tsx'
import { ReferralsPanel } from '#app/components/loyalty/referrals-panel.tsx'
import {
	RewardsPanel,
	MemberRewards,
} from '#app/components/loyalty/rewards-panel.tsx'
import { TiersPanel } from '#app/components/loyalty/tiers-panel.tsx'
import { SelectField, TextField } from '#app/components/staff/controls.tsx'
import {
	adjustResultSchema,
	knownErrorCode,
	memberDetailSchema,
	membersSchema,
	programSchema,
	type LedgerRow,
	type MemberRow,
	type RedemptionRow,
} from '#app/utils/loyalty/loyalty-api.ts'

type RuleField =
	| 'earnPoints'
	| 'earnPerMinor'
	| 'currency'
	| 'minimumSpendMinor'
	| 'timeZone'
	| 'welcomePoints'

const RULE_FIELD_IDS: Record<RuleField, string> = {
	earnPoints: 'loyalty-earn-points',
	earnPerMinor: 'loyalty-earn-per-minor',
	currency: 'loyalty-currency',
	minimumSpendMinor: 'loyalty-minimum-spend',
	timeZone: 'loyalty-time-zone',
	welcomePoints: 'loyalty-welcome-points',
}
const RULE_FIELD_ORDER: RuleField[] = [
	'earnPoints',
	'earnPerMinor',
	'currency',
	'minimumSpendMinor',
	'timeZone',
	'welcomePoints',
]
const FIELD_MESSAGES = {
	earnPoints: msg`Enter a whole number from 1 to 100000.`,
	earnPerMinor: msg`Enter a whole number of at least 1.`,
	currency: msg`Use a three-letter code such as USD.`,
	minimumSpendMinor: msg`Enter a whole number, 0 or more.`,
	timeZone: msg`Choose a time zone.`,
	welcomePoints: msg`Enter a whole number from 0 to 100000.`,
} as const satisfies Record<RuleField, unknown>

/** Zones the runtime knows, with the saved one always present. */
function timeZoneOptions(current: string): string[] {
	const known =
		typeof Intl.supportedValuesOf === 'function'
			? Intl.supportedValuesOf('timeZone')
			: []
	return [...new Set(['UTC', ...known, current])].filter(Boolean)
}

type Props = { jwt: string; tenantApiUrl: string; canUpdate: boolean }

function useLoyaltyFetch({ jwt, tenantApiUrl }: Props) {
	return useCallback(
		(route: string, init?: RequestInit) =>
			fetch(`${tenantApiUrl}/operator/loyalty${route}`, {
				...init,
				headers: {
					Authorization: `Bearer ${jwt}`,
					'Content-Type': 'application/json',
				},
			}),
		[jwt, tenantApiUrl],
	)
}

/**
 * Loyalty, slice 1: switch the points program on, pick what it is called, see
 * every customer's balance and adjust it by hand. Balances are customer data,
 * so every read and write goes straight from this page to the regional
 * tenant-api (never through the App server).
 */
export function LoyaltyPage(props: Props) {
	const { canUpdate } = props
	const { _ } = useLingui()
	const request = useLoyaltyFetch(props)

	const [status, setStatus] = useState<LoyaltyProgramStatus>('paused')
	const [unitLabel, setUnitLabel] = useState<LoyaltyUnitLabel>('points')
	const [earnMethod, setEarnMethod] = useState<LoyaltyEarnMethod>('spend')
	const [earnPoints, setEarnPoints] = useState('1')
	const [earnPerMinor, setEarnPerMinor] = useState('100')
	const [currency, setCurrency] = useState('')
	const [minimumSpend, setMinimumSpend] = useState('0')
	const [timeZone, setTimeZone] = useState('UTC')
	const [welcomePoints, setWelcomePoints] = useState('0')
	// What the server holds. The welcome button grants this, not the draft.
	const [savedWelcomePoints, setSavedWelcomePoints] = useState(0)
	const [savedStatus, setSavedStatus] = useState<LoyaltyProgramStatus>('paused')
	const [fieldErrors, setFieldErrors] = useState<
		Partial<Record<RuleField, string>>
	>({})
	const [programError, setProgramError] = useState<string | null>(null)
	const [savingProgram, setSavingProgram] = useState(false)
	// Until the saved program has loaded the form shows defaults, so it must
	// not be savable (it would overwrite the real settings).
	const [programLoaded, setProgramLoaded] = useState(false)

	const [members, setMembers] = useState<MemberRow[]>([])
	const [total, setTotal] = useState(0)
	const [page, setPage] = useState(1)
	const [limit, setLimit] = useState(25)
	const [searchInput, setSearchInput] = useState('')
	const [search, setSearch] = useState('')
	const [loading, setLoading] = useState(true)
	const [refreshing, setRefreshing] = useState(false)
	const memberRequest = useRef(0)
	const membersLoaded = useRef(false)
	const [listError, setListError] = useState(false)
	const [adjusting, setAdjusting] = useState<MemberRow | null>(null)
	// Bumped when a customer window changes holds, so the queue reloads.
	const [queueVersion, setQueueVersion] = useState(0)

	const programRequest = useRef(0)
	const loadProgram = useCallback(async () => {
		// Only the newest request may update the form.
		const mine = ++programRequest.current
		setProgramError(null)
		try {
			const res = await request('/program')
			const parsed = programSchema.safeParse(await res.json())
			if (!res.ok || !parsed.success) throw new Error('program')
			if (mine !== programRequest.current) return
			setStatus(parsed.data.program.status)
			setSavedStatus(parsed.data.program.status)
			setUnitLabel(parsed.data.program.unitLabel)
			setEarnMethod(parsed.data.program.earnMethod)
			setEarnPoints(String(parsed.data.program.earnPoints))
			setEarnPerMinor(String(parsed.data.program.earnPerMinor))
			setCurrency(parsed.data.program.currency ?? '')
			setMinimumSpend(String(parsed.data.program.minimumSpendMinor))
			setTimeZone(parsed.data.program.timeZone)
			setWelcomePoints(String(parsed.data.program.welcomePoints))
			setSavedWelcomePoints(parsed.data.program.welcomePoints)
			setProgramLoaded(true)
		} catch {
			if (mine !== programRequest.current) return
			// Fail closed: with no known saved program the form must not save.
			setProgramLoaded(false)
			setProgramError(_(t`The program could not be loaded.`))
		}
	}, [request, _])

	useEffect(() => {
		void loadProgram()
	}, [loadProgram])

	const loadMembers = useCallback(async () => {
		// Only the newest request may update the screen.
		const mine = ++memberRequest.current
		// Before the first successful load (or after a failure) there are no
		// rows to keep on screen, so show the skeleton, not "No customers".
		if (!membersLoaded.current) setLoading(true)
		setRefreshing(true)
		setListError(false)
		try {
			const query = new URLSearchParams({ page: String(page) })
			if (search) query.set('search', search)
			const res = await request(`/members?${query}`)
			const parsed = membersSchema.safeParse(await res.json())
			if (!res.ok || !parsed.success) throw new Error('members')
			if (mine !== memberRequest.current) return
			membersLoaded.current = true
			setMembers(parsed.data.members)
			setTotal(parsed.data.total)
			setLimit(parsed.data.limit)
		} catch {
			if (mine === memberRequest.current) {
				membersLoaded.current = false
				setListError(true)
			}
		} finally {
			if (mine === memberRequest.current) {
				setLoading(false)
				setRefreshing(false)
			}
		}
	}, [request, page, search])

	useEffect(() => {
		void loadMembers()
	}, [loadMembers])

	async function saveProgram() {
		const isVisit = earnMethod === 'visit'
		const whole = (value: string) =>
			value.trim() !== '' && Number.isSafeInteger(Number(value))
		const inRange = (value: string, min: number) =>
			whole(value) &&
			Number(value) >= min &&
			Number(value) <= LOYALTY_MAX_SPEND_PER_MINOR
		// A visit rule does not use the spend fields, so a stale value there
		// must not block the save: send neutral values instead.
		const trimmedCurrency = currency.trim().toUpperCase()
		const candidate = loyaltyProgramUpdateSchema.safeParse({
			status,
			unitLabel,
			earnMethod,
			earnPoints: whole(earnPoints) ? Number(earnPoints) : Number.NaN,
			earnPerMinor:
				isVisit && !inRange(earnPerMinor, 1) ? 100 : Number(earnPerMinor),
			currency:
				trimmedCurrency === '' ||
				(isVisit && !/^[A-Z]{3}$/.test(trimmedCurrency))
					? null
					: trimmedCurrency,
			minimumSpendMinor:
				isVisit && !inRange(minimumSpend, 0) ? 0 : Number(minimumSpend),
			timeZone: timeZone.trim(),
			welcomePoints: whole(welcomePoints) ? Number(welcomePoints) : Number.NaN,
		})
		if (!candidate.success) {
			const errors: Partial<Record<RuleField, string>> = {}
			for (const issue of candidate.error.issues) {
				const field = issue.path[0]
				if (typeof field === 'string' && field in RULE_FIELD_IDS) {
					errors[field as RuleField] ??= _(FIELD_MESSAGES[field as RuleField])
				}
			}
			setFieldErrors(errors)
			setProgramError(_(t`Fix the highlighted fields, then save again.`))
			const first = RULE_FIELD_ORDER.find((field) => errors[field])
			if (first) document.getElementById(RULE_FIELD_IDS[first])?.focus()
			return
		}
		setFieldErrors({})
		setSavingProgram(true)
		setProgramError(null)
		try {
			const res = await request('/program', {
				method: 'PUT',
				body: JSON.stringify(candidate.data),
			})
			if (!res.ok) throw new Error('program')
			// Write the normalized values back, so the form shows what is stored.
			setSavedStatus(candidate.data.status)
			setSavedWelcomePoints(candidate.data.welcomePoints)
			setEarnPoints(String(candidate.data.earnPoints))
			setEarnPerMinor(String(candidate.data.earnPerMinor))
			setCurrency(candidate.data.currency ?? '')
			setMinimumSpend(String(candidate.data.minimumSpendMinor))
			setTimeZone(candidate.data.timeZone)
			setWelcomePoints(String(candidate.data.welcomePoints))
			toast.success(_(t`Program saved.`))
		} catch {
			setProgramError(_(t`The program could not be saved. Try again.`))
		} finally {
			setSavingProgram(false)
		}
	}

	const unitName = unitLabel === 'stars' ? _(t`stars`) : _(t`points`)
	const lastPage = Math.max(1, Math.ceil(total / limit))

	return (
		<WorkspacePage>
			<PageHeader
				title={_(t`Loyalty`)}
				description={_(
					t`Give customers points and see their balances. Balances stay in your customer data region.`,
				)}
			/>

			<Frame className="w-full">
				<form
					className="flex flex-col gap-4 p-4"
					onSubmit={(event) => {
						event.preventDefault()
						void saveProgram()
					}}
				>
					<div className="flex flex-col gap-4 sm:flex-row sm:items-end">
						<SelectField
							className="sm:w-56"
							label={<Trans>Program</Trans>}
							value={status}
							disabled={!canUpdate || !programLoaded}
							onValueChange={(value) =>
								setStatus(value as LoyaltyProgramStatus)
							}
							options={[
								{ value: 'paused', label: _(t`Paused`) },
								{ value: 'active', label: _(t`On`) },
							]}
						/>
						<SelectField
							className="sm:w-56"
							label={<Trans>Name for the currency</Trans>}
							value={unitLabel}
							disabled={!canUpdate || !programLoaded}
							onValueChange={(value) => setUnitLabel(value as LoyaltyUnitLabel)}
							options={[
								{ value: 'points', label: _(t`Points`) },
								{ value: 'stars', label: _(t`Stars`) },
							]}
						/>
					</div>
					<fieldset className="flex flex-col gap-4 sm:flex-row sm:items-end">
						<legend className="sr-only">
							<Trans>Earning rule</Trans>
						</legend>
						<SelectField
							className="sm:w-56"
							label={<Trans>How points are earned</Trans>}
							value={earnMethod}
							disabled={!canUpdate || !programLoaded}
							onValueChange={(value) =>
								setEarnMethod(value as LoyaltyEarnMethod)
							}
							options={[
								{ value: 'spend', label: _(t`By amount spent`) },
								{ value: 'visit', label: _(t`Per visit (once a day)`) },
							]}
						/>
						<TextField
							className="sm:w-40"
							id={RULE_FIELD_IDS.earnPoints}
							error={fieldErrors.earnPoints}
							label={<Trans>Points earned</Trans>}
							inputMode="numeric"
							value={earnPoints}
							disabled={!canUpdate || !programLoaded}
							onChange={(event) => setEarnPoints(event.target.value)}
						/>
						{earnMethod === 'spend' ? (
							<>
								<TextField
									className="sm:w-48"
									id={RULE_FIELD_IDS.earnPerMinor}
									error={fieldErrors.earnPerMinor}
									label={<Trans>For every (smallest unit)</Trans>}
									hint={<Trans>For example 100 cents is 1.00.</Trans>}
									inputMode="numeric"
									value={earnPerMinor}
									disabled={!canUpdate || !programLoaded}
									onChange={(event) => setEarnPerMinor(event.target.value)}
								/>
								<TextField
									className="sm:w-32"
									id={RULE_FIELD_IDS.currency}
									error={fieldErrors.currency}
									label={<Trans>Currency</Trans>}
									hint={<Trans>Three letters, such as USD.</Trans>}
									autoCapitalize="characters"
									placeholder="USD"
									maxLength={3}
									value={currency}
									disabled={!canUpdate || !programLoaded}
									onChange={(event) => setCurrency(event.target.value)}
								/>
								<TextField
									className="sm:w-48"
									id={RULE_FIELD_IDS.minimumSpendMinor}
									error={fieldErrors.minimumSpendMinor}
									label={<Trans>Minimum spend (smallest unit)</Trans>}
									inputMode="numeric"
									value={minimumSpend}
									disabled={!canUpdate || !programLoaded}
									onChange={(event) => setMinimumSpend(event.target.value)}
								/>
							</>
						) : (
							<SelectField
								id={RULE_FIELD_IDS.timeZone}
								error={fieldErrors.timeZone}
								className="sm:w-64"
								label={<Trans>Time zone for a visit day</Trans>}
								hint={
									<Trans>Decides which calendar day a visit counts for.</Trans>
								}
								value={timeZone}
								disabled={!canUpdate || !programLoaded}
								onValueChange={(value) => setTimeZone(value)}
								options={timeZoneOptions(timeZone).map((zone) => ({
									value: zone,
									label: zone,
								}))}
							/>
						)}
						<TextField
							className="sm:w-40"
							id={RULE_FIELD_IDS.welcomePoints}
							error={fieldErrors.welcomePoints}
							label={<Trans>Welcome bonus</Trans>}
							hint={<Trans>0 turns it off.</Trans>}
							inputMode="numeric"
							value={welcomePoints}
							disabled={!canUpdate || !programLoaded}
							onChange={(event) => setWelcomePoints(event.target.value)}
						/>
					</fieldset>
					<p className="text-muted-foreground text-sm">
						<Trans>
							Points from purchases arrive only when your business connects a
							source of events. Until then, add points by hand.
						</Trans>
					</p>
					{canUpdate ? (
						<div>
							<Button type="submit" disabled={savingProgram || !programLoaded}>
								<Trans>Save</Trans>
							</Button>
						</div>
					) : null}
				</form>
				{programError ? (
					<Alert variant="destructive" role="alert" className="m-4 mt-0">
						<AlertDescription>
							{programError}{' '}
							{!programLoaded ? (
								<Button variant="link" onClick={() => void loadProgram()}>
									<Trans>Try again</Trans>
								</Button>
							) : null}
						</AlertDescription>
					</Alert>
				) : null}
			</Frame>

			<RewardsPanel
				request={request}
				canUpdate={canUpdate}
				unitName={unitName}
				refreshKey={queueVersion}
				onChanged={() => void loadMembers()}
			/>

			<TiersPanel
				request={request}
				canUpdate={canUpdate}
				unitName={unitName}
				onTiersChanged={() => void loadMembers()}
			/>

			<PromotionsPanel
				request={request}
				canUpdate={canUpdate}
				unitName={unitName}
			/>

			<ReferralsPanel
				request={request}
				canUpdate={canUpdate}
				unitName={unitName}
			/>

			<form
				className="flex max-w-sm gap-2"
				role="search"
				onSubmit={(event) => {
					event.preventDefault()
					setPage(1)
					setSearch(searchInput.trim())
				}}
			>
				<Input
					aria-label={_(t`Search customers`)}
					placeholder={_(t`Search by name or phone`)}
					value={searchInput}
					maxLength={100}
					onChange={(event) => setSearchInput(event.target.value)}
				/>
				<Button type="submit" variant="outline">
					<Trans>Search</Trans>
				</Button>
			</form>

			{loading ? (
				<Skeleton className="h-40 w-full" />
			) : listError ? (
				<Alert variant="destructive">
					<AlertDescription>
						<Trans>Customers could not be loaded.</Trans>{' '}
						<Button variant="link" onClick={() => void loadMembers()}>
							<Trans>Try again</Trans>
						</Button>
					</AlertDescription>
				</Alert>
			) : members.length === 0 ? (
				<EmptyState
					title={<Trans>No customers found</Trans>}
					description={
						<Trans>
							Customers appear here after they sign up on your site.
						</Trans>
					}
					icons={['users', 'user', 'search']}
				/>
			) : (
				<Frame className="w-full" aria-busy={refreshing}>
					<Table variant="card">
						<TableHeader>
							<TableRow>
								<TableHead>
									<Trans>Name</Trans>
								</TableHead>
								<TableHead className="hidden sm:table-cell">
									<Trans>Phone</Trans>
								</TableHead>
								<TableHead className="hidden md:table-cell">
									<Trans>Tier</Trans>
								</TableHead>
								<TableHead className="text-right">
									<span className="capitalize">{unitName}</span>
								</TableHead>
								<TableHead className="w-28">
									<span className="sr-only">
										<Trans>Actions</Trans>
									</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{members.map((member) => (
								<TableRow key={member.customerId}>
									<TableCell className="font-medium">{member.name}</TableCell>
									<TableCell className="text-muted-foreground hidden sm:table-cell">
										{member.phone ?? '—'}
									</TableCell>
									<TableCell className="text-muted-foreground hidden md:table-cell">
										{member.tier ?? '—'}
									</TableCell>
									<TableCell className="text-right tabular-nums">
										{member.balance}
									</TableCell>
									<TableCell className="text-right">
										<Button
											size="sm"
											variant="outline"
											onClick={() => setAdjusting(member)}
										>
											{canUpdate ? (
												<Trans>Adjust</Trans>
											) : (
												<Trans>History</Trans>
											)}
										</Button>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</Frame>
			)}

			{total > limit ? (
				<div className="flex items-center justify-between gap-2 text-sm">
					<Button
						variant="outline"
						size="sm"
						disabled={page <= 1 || loading}
						onClick={() => setPage((p) => Math.max(1, p - 1))}
					>
						<Trans>Previous</Trans>
					</Button>
					<span aria-live="polite">
						<Trans>
							Page {page} of {lastPage}
						</Trans>
					</span>
					<Button
						variant="outline"
						size="sm"
						disabled={page >= lastPage || loading}
						onClick={() => setPage((p) => p + 1)}
					>
						<Trans>Next</Trans>
					</Button>
				</div>
			) : null}

			{adjusting ? (
				<AdjustDialog
					key={adjusting.customerId}
					member={adjusting}
					unitName={unitName}
					canUpdate={canUpdate}
					programOn={savedStatus === 'active'}
					welcomePoints={savedWelcomePoints}
					request={request}
					onClose={() => setAdjusting(null)}
					onChanged={() => {
						void loadMembers()
						setQueueVersion((version) => version + 1)
					}}
				/>
			) : null}
		</WorkspacePage>
	)
}

function AdjustDialog({
	member,
	unitName,
	canUpdate,
	programOn,
	welcomePoints,
	request,
	onClose,
	onChanged,
}: {
	member: MemberRow
	unitName: string
	canUpdate: boolean
	programOn: boolean
	welcomePoints: number
	request: (route: string, init?: RequestInit) => Promise<Response>
	onClose: () => void
	onChanged: () => void
}) {
	const { _ } = useLingui()
	const [balance, setBalance] = useState(member.balance)
	const [history, setHistory] = useState<LedgerRow[] | null>(null)
	const [redemptions, setRedemptions] = useState<RedemptionRow[]>([])
	const [historyError, setHistoryError] = useState(false)
	const [standing, setStanding] = useState<
		(typeof memberDetailSchema)['_output']['member']['tierStanding'] | null
	>(null)
	const [points, setPoints] = useState('')
	const [reason, setReason] = useState<LoyaltyAdjustmentReason>('goodwill')
	// One key per dialog open: a retry after a lost answer is the same change.
	const [idempotencyKey, setIdempotencyKey] = useState(() =>
		crypto.randomUUID(),
	)
	const [error, setError] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)
	const historyRequest = useRef(0)
	const currentTier = standing?.current?.name
	const nextTier = standing?.next?.name
	const pointsToGo = standing?.next?.pointsToGo

	const loadHistory = useCallback(async () => {
		const mine = ++historyRequest.current
		try {
			const res = await request(`/members/${member.customerId}`)
			const parsed = memberDetailSchema.safeParse(await res.json())
			if (!res.ok || !parsed.success) throw new Error('history')
			if (mine !== historyRequest.current) return
			setHistory(parsed.data.member.history)
			setRedemptions(parsed.data.member.redemptions)
			setBalance(parsed.data.member.balance)
			setStanding(parsed.data.member.tierStanding)
			setHistoryError(false)
		} catch {
			if (mine === historyRequest.current) setHistoryError(true)
		}
	}, [request, member.customerId])

	useEffect(() => {
		void loadHistory()
	}, [loadHistory])

	const amount = Number(points)
	const valid =
		/^-?\d+$/.test(points.trim()) &&
		Number.isSafeInteger(amount) &&
		amount !== 0 &&
		Math.abs(amount) <= LOYALTY_MAX_ADJUSTMENT

	async function submit(event: FormEvent) {
		event.preventDefault()
		if (!valid) return
		setSaving(true)
		setError(null)
		try {
			const res = await request(`/members/${member.customerId}/adjust`, {
				method: 'POST',
				body: JSON.stringify({ points: amount, reason, idempotencyKey }),
			})
			const body: unknown = await res.json().catch(() => null)
			const parsed = adjustResultSchema.safeParse(body)
			if (!res.ok || !parsed.success) {
				const code = knownErrorCode(body)
				setError(
					code
						? _(ERROR_MESSAGES[code])
						: _(t`The change could not be saved. Try again.`),
				)
				return
			}
			toast.success(_(t`Balance updated.`))
			setBalance(parsed.data.balance)
			setPoints('')
			setIdempotencyKey(crypto.randomUUID())
			void loadHistory()
			onChanged()
		} catch {
			// The answer may have been lost: the same key makes a retry safe.
			setError(_(t`The change could not be saved. Try again.`))
		} finally {
			setSaving(false)
		}
	}

	async function giveWelcome() {
		setSaving(true)
		setError(null)
		try {
			const res = await request(`/members/${member.customerId}/welcome`, {
				method: 'POST',
			})
			const body: unknown = await res.json().catch(() => null)
			const parsed = adjustResultSchema.safeParse(body)
			if (!res.ok || !parsed.success) {
				const code = knownErrorCode(body)
				setError(
					code
						? _(ERROR_MESSAGES[code])
						: _(t`The bonus could not be given. Try again.`),
				)
				return
			}
			toast.success(
				parsed.data.replayed
					? _(t`This customer already received the welcome bonus.`)
					: _(t`Welcome bonus given.`),
			)
			setBalance(parsed.data.balance)
			void loadHistory()
			onChanged()
		} catch {
			setError(_(t`The bonus could not be given. Try again.`))
		} finally {
			setSaving(false)
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{member.name}</DialogTitle>
					<DialogDescription>
						<Trans>
							Balance: <span className="tabular-nums">{balance}</span>{' '}
							{unitName}
						</Trans>
						{currentTier ? (
							<>
								{' '}
								<Trans>Tier: {currentTier}.</Trans>
							</>
						) : null}
						{nextTier ? (
							<>
								{' '}
								<Trans>
									{pointsToGo} more to reach {nextTier}.
								</Trans>
							</>
						) : null}
					</DialogDescription>
				</DialogHeader>

				{canUpdate ? (
					<form className="flex flex-col gap-4" onSubmit={submit}>
						{!programOn ? (
							<Alert>
								<AlertDescription>
									<Trans>
										The program is paused. Turn it on to change balances.
									</Trans>
								</AlertDescription>
							</Alert>
						) : null}
						<TextField
							label={<Trans>Points to add or remove</Trans>}
							hint={<Trans>Use a minus sign to remove, for example -10.</Trans>}
							inputMode="numeric"
							value={points}
							error={error}
							onChange={(event) => setPoints(event.target.value)}
						/>
						<SelectField
							label={<Trans>Reason</Trans>}
							value={reason}
							onValueChange={(value) =>
								setReason(value as LoyaltyAdjustmentReason)
							}
							options={LOYALTY_ADJUSTMENT_REASONS.map((value) => ({
								value,
								label: _(REASON_LABELS[value]),
							}))}
						/>
						{welcomePoints > 0 ? (
							<Button
								type="button"
								variant="outline"
								disabled={saving || !programOn}
								onClick={() => void giveWelcome()}
							>
								<Trans>Give the welcome bonus ({welcomePoints})</Trans>
							</Button>
						) : null}
						<DialogFooter>
							<Button type="button" variant="ghost" onClick={onClose}>
								<Trans>Close</Trans>
							</Button>
							<Button type="submit" disabled={!valid || saving || !programOn}>
								<Trans>Save change</Trans>
							</Button>
						</DialogFooter>
					</form>
				) : null}

				<MemberRewards
					customerId={member.customerId}
					balance={balance}
					unitName={unitName}
					canUpdate={canUpdate}
					programOn={programOn}
					redemptions={redemptions}
					request={request}
					onChanged={() => {
						void loadHistory()
						onChanged()
					}}
				/>

				<section
					aria-label={_(t`Recent changes`)}
					className="flex flex-col gap-2"
				>
					<h3 className="text-sm font-medium">
						<Trans>Recent changes</Trans>
					</h3>
					{historyError ? (
						<p className="text-destructive text-sm">
							<Trans>History could not be loaded.</Trans>
						</p>
					) : history === null ? (
						<Skeleton className="h-16 w-full" />
					) : history.length === 0 ? (
						<p className="text-muted-foreground text-sm">
							<Trans>No changes yet.</Trans>
						</p>
					) : (
						<ul className="flex flex-col gap-1 text-sm">
							{history.map((row) => (
								<li
									key={row.id}
									className="flex items-center justify-between gap-2"
								>
									<span className="text-muted-foreground">
										{new Date(row.createdAt).toLocaleDateString()}
										{` · ${_(TYPE_LABELS[row.type])}`}
										{row.reason ? ` · ${_(REASON_LABELS[row.reason])}` : ''}
									</span>
									<Badge variant="outline" className="tabular-nums">
										{row.points > 0 ? `+${row.points}` : row.points}
									</Badge>
								</li>
							))}
						</ul>
					)}
				</section>
			</DialogContent>
		</Dialog>
	)
}
