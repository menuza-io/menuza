import { t, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	loyaltyRewardInputSchema,
	LOYALTY_MAX_BALANCE,
	type LoyaltyRewardStatus,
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
import { Skeleton } from '@repo/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@repo/ui/table'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import {
	ERROR_MESSAGES,
	REDEMPTION_STATE_LABELS,
} from '#app/components/loyalty/loyalty-messages.ts'
import {
	SelectField,
	TextAreaField,
	TextField,
} from '#app/components/staff/controls.tsx'
import {
	knownErrorCode,
	redemptionResultSchema,
	redemptionsSchema,
	rewardResultSchema,
	rewardsSchema,
	type RedemptionRow,
	type RewardRow,
} from '#app/utils/loyalty/loyalty-api.ts'

type Request = (route: string, init?: RequestInit) => Promise<Response>

function errorText(
	body: unknown,
	fallback: string,
	_: ReturnType<typeof useLingui>['_'],
) {
	const code = knownErrorCode(body)
	return code ? _(ERROR_MESSAGES[code]) : fallback
}

/**
 * Confirm or cancel one held redemption. Returns the busy id, the error and a
 * decide function; the caller reloads whatever it shows.
 */
function useDecide(request: Request, onDecided: () => void) {
	const { _ } = useLingui()
	const [busyId, setBusyId] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const decide = useCallback(
		async (redemption: RedemptionRow, decision: 'confirm' | 'cancel') => {
			// Buttons stay focusable while a request runs (aria-disabled), so
			// the guard lives here.
			if (busyId !== null) return
			setBusyId(redemption.id)
			setError(null)
			try {
				const res = await request(`/redemptions/${redemption.id}/${decision}`, {
					method: 'POST',
				})
				const body: unknown = await res.json().catch(() => null)
				if (!res.ok || !redemptionResultSchema.safeParse(body).success) {
					setError(
						errorText(
							body,
							_(t`The redemption could not be updated. Try again.`),
							_,
						),
					)
					// A decided redemption is stale on screen: show the real state.
					if (res.status === 409) onDecided()
					return
				}
				toast.success(
					decision === 'confirm'
						? _(t`Redemption confirmed.`)
						: _(t`Redemption cancelled. The points were returned.`),
				)
				onDecided()
			} catch {
				// The answer may have been lost; repeating a decision is safe.
				setError(_(t`The redemption could not be updated. Try again.`))
			} finally {
				setBusyId(null)
			}
		},
		[request, onDecided, busyId, _],
	)
	return { busyId, error, decide }
}

function RedemptionActions({
	redemption,
	busyId,
	decide,
}: {
	redemption: RedemptionRow
	busyId: string | null
	decide: (r: RedemptionRow, d: 'confirm' | 'cancel') => Promise<void>
}) {
	const { _ } = useLingui()
	const rewardName = redemption.rewardName
	const customerName = redemption.customerName
	const busy = busyId !== null
	return (
		<span className="flex gap-2" aria-busy={busyId === redemption.id}>
			<Button
				size="sm"
				aria-disabled={busy}
				aria-label={_(t`Confirm ${rewardName} for ${customerName}`)}
				onClick={() => void decide(redemption, 'confirm')}
			>
				<Trans>Confirm</Trans>
			</Button>
			<Button
				size="sm"
				variant="outline"
				aria-disabled={busy}
				aria-label={_(
					t`Cancel ${rewardName} for ${customerName} and return the points`,
				)}
				onClick={() => void decide(redemption, 'cancel')}
			>
				<Trans>Cancel</Trans>
			</Button>
		</span>
	)
}

/**
 * The rewards catalog and the queue of held redemptions. Everything goes
 * straight to the regional tenant-api, like the rest of the page.
 */
export function RewardsPanel({
	request,
	canUpdate,
	unitName,
	refreshKey = 0,
	onChanged,
}: {
	request: Request
	canUpdate: boolean
	unitName: string
	/** Bump to reload, for example after a change in a customer window. */
	refreshKey?: number
	onChanged: () => void
}) {
	const { _ } = useLingui()
	const [rewards, setRewards] = useState<RewardRow[] | null>(null)
	const [held, setHeld] = useState<RedemptionRow[]>([])
	const [heldTotal, setHeldTotal] = useState(0)
	const [heldPages, setHeldPages] = useState(1)
	const [loadingMore, setLoadingMore] = useState(false)
	const [loadError, setLoadError] = useState(false)
	const [editing, setEditing] = useState<RewardRow | 'new' | null>(null)
	const latest = useRef(0)

	const load = useCallback(async () => {
		const mine = ++latest.current
		try {
			// Reload every page already shown, so a decision does not collapse
			// the list back to its first page.
			const [rewardsRes, ...heldResponses] = await Promise.all([
				request('/rewards'),
				...Array.from({ length: heldPages }, (_unused, index) =>
					request(`/redemptions?state=held&page=${index + 1}`),
				),
			])
			const rewardsBody = rewardsSchema.safeParse(await rewardsRes.json())
			const heldBodies = await Promise.all(
				heldResponses.map(async (res) =>
					redemptionsSchema.safeParse(await res.json()),
				),
			)
			if (
				!rewardsRes.ok ||
				!heldResponses.every((res) => res.ok) ||
				!rewardsBody.success ||
				!heldBodies.every((body) => body.success)
			) {
				throw new Error('rewards')
			}
			if (mine !== latest.current) return
			const rows = heldBodies.flatMap((body) =>
				body.success ? body.data.redemptions : [],
			)
			// Rows can shift between pages while loading: keep each id once.
			const unique = [...new Map(rows.map((row) => [row.id, row])).values()]
			setRewards(rewardsBody.data.rewards)
			setHeld(unique)
			setHeldTotal(heldBodies[0]!.success ? heldBodies[0]!.data.total : 0)
			setLoadError(false)
		} catch {
			if (mine === latest.current) setLoadError(true)
		} finally {
			if (mine === latest.current) setLoadingMore(false)
		}
	}, [request, heldPages])

	useEffect(() => {
		void load()
	}, [load, refreshKey])

	const shownCount = held.length
	const afterDecision = useCallback(() => {
		void load()
		onChanged()
	}, [load, onChanged])
	const {
		busyId,
		error: decideError,
		decide,
	} = useDecide(request, afterDecision)

	return (
		<Frame className="w-full" aria-label={_(t`Rewards`)}>
			<div className="flex flex-col gap-4 p-4">
				<div className="flex items-center justify-between gap-2">
					<h2 className="text-base font-medium">
						<Trans>Rewards</Trans>
					</h2>
					{canUpdate ? (
						<Button variant="outline" onClick={() => setEditing('new')}>
							<Trans>Add reward</Trans>
						</Button>
					) : null}
				</div>
				{loadError ? (
					<Alert variant="destructive" role="alert">
						<AlertDescription>
							<Trans>Rewards could not be loaded.</Trans>{' '}
							<Button variant="link" onClick={() => void load()}>
								<Trans>Try again</Trans>
							</Button>
						</AlertDescription>
					</Alert>
				) : rewards === null ? (
					<Skeleton className="h-20 w-full" />
				) : rewards.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						<Trans>
							No rewards yet. Add one so customers can spend their points.
						</Trans>
					</p>
				) : (
					<Table variant="card">
						<TableHeader>
							<TableRow>
								<TableHead>
									<Trans>Reward</Trans>
								</TableHead>
								<TableHead className="text-right">
									<span className="capitalize">{unitName}</span>
								</TableHead>
								<TableHead>
									<Trans>Status</Trans>
								</TableHead>
								<TableHead className="w-24">
									<span className="sr-only">
										<Trans>Actions</Trans>
									</span>
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{rewards.map((reward) => {
								const rewardName = reward.name
								return (
									<TableRow key={reward.id}>
										<TableCell className="font-medium wrap-anywhere whitespace-normal">
											{reward.name}
											{reward.description ? (
												<span className="text-muted-foreground block text-xs font-normal">
													{reward.description}
												</span>
											) : null}
										</TableCell>
										<TableCell className="text-right tabular-nums">
											{reward.pointsCost}
										</TableCell>
										<TableCell>
											<Badge
												variant={
													reward.status === 'active' ? 'default' : 'outline'
												}
											>
												{reward.status === 'active' ? (
													<Trans>Active</Trans>
												) : (
													<Trans>Archived</Trans>
												)}
											</Badge>
										</TableCell>
										<TableCell className="text-right">
											{canUpdate ? (
												<Button
													size="sm"
													variant="outline"
													aria-label={_(t`Edit ${rewardName}`)}
													onClick={() => setEditing(reward)}
												>
													<Trans>Edit</Trans>
												</Button>
											) : null}
										</TableCell>
									</TableRow>
								)
							})}
						</TableBody>
					</Table>
				)}

				{held.length > 0 ? (
					<section
						aria-label={_(t`Waiting for approval`)}
						className="flex flex-col gap-2"
					>
						<h3 className="text-sm font-medium">
							<Trans>Waiting for approval ({heldTotal})</Trans>
						</h3>
						<p className="text-muted-foreground text-sm">
							<Trans>
								The points are on hold. Confirm once the reward is handed over,
								or cancel to give the points back.
							</Trans>
						</p>
						<ul className="flex flex-col gap-2 text-sm">
							{held.map((redemption) => (
								<li
									key={redemption.id}
									className="flex flex-wrap items-center justify-between gap-2"
								>
									<span className="wrap-anywhere">
										{redemption.customerName} · {redemption.rewardName} ·{' '}
										<span className="tabular-nums">{redemption.points}</span>
									</span>
									{canUpdate ? (
										<RedemptionActions
											redemption={redemption}
											busyId={busyId}
											decide={decide}
										/>
									) : null}
								</li>
							))}
						</ul>
						{held.length < heldTotal ? (
							<div>
								<Button
									variant="outline"
									size="sm"
									disabled={loadingMore}
									onClick={() => {
										setLoadingMore(true)
										setHeldPages((pages) => pages + 1)
									}}
								>
									<Trans>
										Show more ({shownCount} of {heldTotal})
									</Trans>
								</Button>
							</div>
						) : null}
						{decideError ? (
							<p role="alert" className="text-destructive text-sm">
								{decideError}
							</p>
						) : null}
					</section>
				) : null}
			</div>

			{editing ? (
				<RewardDialog
					key={editing === 'new' ? 'new' : editing.id}
					reward={editing === 'new' ? null : editing}
					unitName={unitName}
					request={request}
					onClose={() => setEditing(null)}
					onSaved={() => void load()}
				/>
			) : null}
		</Frame>
	)
}

type RewardField = 'name' | 'description' | 'pointsCost'
const FIELD_IDS: Record<RewardField, string> = {
	name: 'loyalty-reward-name',
	description: 'loyalty-reward-description',
	pointsCost: 'loyalty-reward-cost',
}
const FIELD_ORDER: RewardField[] = ['name', 'description', 'pointsCost']

function RewardDialog({
	reward,
	unitName,
	request,
	onClose,
	onSaved,
}: {
	reward: RewardRow | null
	unitName: string
	request: Request
	onClose: () => void
	onSaved: () => void
}) {
	const { _ } = useLingui()
	// The id of the reward being edited; set after a create, so a second save
	// edits the reward instead of adding another.
	const [savedId, setSavedId] = useState(reward?.id ?? null)
	// One id per dialog open: a create whose answer was lost is retried as the
	// same reward, never a second one.
	const [createId] = useState(() => crypto.randomUUID())
	const [name, setName] = useState(reward?.name ?? '')
	const [description, setDescription] = useState(reward?.description ?? '')
	const [cost, setCost] = useState(reward ? String(reward.pointsCost) : '')
	const [status, setStatus] = useState<LoyaltyRewardStatus>(
		reward?.status ?? 'active',
	)
	const [fieldErrors, setFieldErrors] = useState<
		Partial<Record<RewardField, string>>
	>({})
	const [error, setError] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)

	const messages: Record<RewardField, string> = {
		name: _(t`Enter a name of 1 to 80 characters.`),
		description: _(t`Use at most 280 characters.`),
		pointsCost: _(t`Enter a whole number from 1 to ${LOYALTY_MAX_BALANCE}.`),
	}

	async function submit(event: FormEvent) {
		event.preventDefault()
		const whole = cost.trim() !== '' && Number.isSafeInteger(Number(cost))
		const candidate = loyaltyRewardInputSchema.safeParse({
			name,
			description: description.trim() === '' ? null : description,
			pointsCost: whole ? Number(cost) : Number.NaN,
			status,
		})
		if (!candidate.success) {
			const errors: Partial<Record<RewardField, string>> = {}
			for (const issue of candidate.error.issues) {
				const field = issue.path[0]
				if (typeof field === 'string' && field in FIELD_IDS) {
					errors[field as RewardField] ??= messages[field as RewardField]
				}
			}
			setFieldErrors(errors)
			setError(_(t`Fix the highlighted fields, then save again.`))
			const first = FIELD_ORDER.find((field) => errors[field])
			if (first) document.getElementById(FIELD_IDS[first])?.focus()
			return
		}
		setFieldErrors({})
		setError(null)
		setSaving(true)
		try {
			const res = await request(savedId ? `/rewards/${savedId}` : '/rewards', {
				method: savedId ? 'PUT' : 'POST',
				body: JSON.stringify(
					savedId ? candidate.data : { ...candidate.data, id: createId },
				),
			})
			const body: unknown = await res.json().catch(() => null)
			const parsed = rewardResultSchema.safeParse(body)
			if (!res.ok || !parsed.success) {
				setError(
					errorText(body, _(t`The reward could not be saved. Try again.`), _),
				)
				return
			}
			// Show what the server stored, not what was typed.
			const stored = parsed.data.reward
			setSavedId(stored.id)
			setName(stored.name)
			setDescription(stored.description ?? '')
			setCost(String(stored.pointsCost))
			setStatus(stored.status)
			toast.success(_(t`Reward saved.`))
			onSaved()
			onClose()
		} catch {
			setError(_(t`The reward could not be saved. Try again.`))
		} finally {
			setSaving(false)
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
				<DialogHeader>
					<DialogTitle>
						{reward ? <Trans>Edit reward</Trans> : <Trans>Add reward</Trans>}
					</DialogTitle>
					<DialogDescription>
						<Trans>
							Customers spend {unitName} on a reward. Changing the cost does not
							affect redemptions already made.
						</Trans>
					</DialogDescription>
				</DialogHeader>
				<form className="flex flex-col gap-4" onSubmit={submit} noValidate>
					<TextField
						id={FIELD_IDS.name}
						label={<Trans>Name</Trans>}
						maxLength={80}
						value={name}
						error={fieldErrors.name}
						onChange={(event) => setName(event.target.value)}
					/>
					<TextAreaField
						id={FIELD_IDS.description}
						label={<Trans>Description</Trans>}
						optional
						maxLength={280}
						value={description}
						error={fieldErrors.description}
						onChange={(event) => setDescription(event.target.value)}
					/>
					<TextField
						id={FIELD_IDS.pointsCost}
						label={<Trans>Cost</Trans>}
						inputMode="numeric"
						value={cost}
						error={fieldErrors.pointsCost}
						onChange={(event) => setCost(event.target.value)}
					/>
					<SelectField
						label={<Trans>Status</Trans>}
						hint={
							<Trans>
								An archived reward cannot be redeemed but stays in history.
							</Trans>
						}
						value={status}
						onValueChange={(value) => setStatus(value as LoyaltyRewardStatus)}
						options={[
							{ value: 'active', label: _(t`Active`) },
							{ value: 'archived', label: _(t`Archived`) },
						]}
					/>
					{error ? (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					) : null}
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							disabled={saving}
							onClick={onClose}
						>
							<Trans>Close</Trans>
						</Button>
						<Button type="submit" disabled={saving}>
							<Trans>Save reward</Trans>
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}

/**
 * Inside one customer's window: spend their points on a reward, and decide the
 * ones on hold. The redemptions come from the parent's member read.
 */
export function MemberRewards({
	customerId,
	balance,
	unitName,
	canUpdate,
	programOn,
	redemptions,
	request,
	onChanged,
}: {
	customerId: string
	balance: number
	unitName: string
	canUpdate: boolean
	programOn: boolean
	redemptions: RedemptionRow[]
	request: Request
	onChanged: () => void
}) {
	const { _ } = useLingui()
	const [rewards, setRewards] = useState<RewardRow[] | null>(null)
	const [rewardsError, setRewardsError] = useState(false)
	const [rewardId, setRewardId] = useState('')
	// One key per attempt: a retry after a lost answer is the same redemption.
	const [idempotencyKey, setIdempotencyKey] = useState(() =>
		crypto.randomUUID(),
	)
	const [error, setError] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)

	useEffect(() => {
		let cancelled = false
		async function load() {
			try {
				const res = await request('/rewards')
				const parsed = rewardsSchema.safeParse(await res.json())
				if (!res.ok || !parsed.success) throw new Error('rewards')
				if (!cancelled) {
					setRewards(parsed.data.rewards.filter((r) => r.status === 'active'))
				}
			} catch {
				if (!cancelled) setRewardsError(true)
			}
		}
		void load()
		return () => {
			cancelled = true
		}
	}, [request])

	const { busyId, error: decideError, decide } = useDecide(request, onChanged)
	const selected = rewards?.find((reward) => reward.id === rewardId) ?? null
	const affordable = selected ? selected.pointsCost <= balance : false

	async function redeem(event: FormEvent) {
		event.preventDefault()
		if (!selected || !affordable) return
		setSaving(true)
		setError(null)
		try {
			const res = await request(`/members/${customerId}/redemptions`, {
				method: 'POST',
				body: JSON.stringify({ rewardId: selected.id, idempotencyKey }),
			})
			const body: unknown = await res.json().catch(() => null)
			if (!res.ok || !redemptionResultSchema.safeParse(body).success) {
				setError(
					errorText(
						body,
						_(t`The reward could not be redeemed. Try again.`),
						_,
					),
				)
				// A key that clashes can never succeed: start a fresh attempt and
				// show what the server really holds.
				if (knownErrorCode(body) === 'idempotency_conflict') {
					setIdempotencyKey(crypto.randomUUID())
					onChanged()
				}
				return
			}
			toast.success(_(t`Points are on hold for this reward.`))
			setRewardId('')
			setIdempotencyKey(crypto.randomUUID())
			onChanged()
		} catch {
			// The hold may have been written even though the answer was lost:
			// keep the key for a retry of the same reward, and reload so the
			// list shows any hold that exists.
			setError(_(t`The reward could not be redeemed. Try again.`))
			onChanged()
		} finally {
			setSaving(false)
		}
	}

	const showForm = canUpdate && rewards !== null && rewards.length > 0

	return (
		<section aria-label={_(t`Rewards`)} className="flex flex-col gap-3">
			<h3 className="text-sm font-medium">
				<Trans>Rewards</Trans>
			</h3>
			{rewardsError ? (
				<p className="text-destructive text-sm">
					<Trans>Rewards could not be loaded.</Trans>
				</p>
			) : null}
			{showForm ? (
				<form className="flex flex-col gap-2" onSubmit={redeem}>
					<SelectField
						label={<Trans>Redeem a reward</Trans>}
						// The key belongs to the request in flight: no switching until
						// its answer is in.
						disabled={saving}
						value={rewardId}
						placeholder={_(t`Choose a reward`)}
						error={error}
						hint={
							!programOn ? (
								<Trans>The program is paused, so points cannot be held.</Trans>
							) : selected && !affordable ? (
								<Trans>Not enough {unitName} for this reward.</Trans>
							) : undefined
						}
						onValueChange={(value) => {
							// The key belongs to one reward: a different choice is a
							// new attempt.
							if (value !== rewardId) setIdempotencyKey(crypto.randomUUID())
							setRewardId(value)
							setError(null)
						}}
						options={(rewards ?? []).map((reward) => ({
							value: reward.id,
							label: `${reward.name} (${reward.pointsCost})`,
						}))}
					/>
					<div>
						<Button
							type="submit"
							variant="outline"
							disabled={!selected || !affordable || saving || !programOn}
						>
							<Trans>Hold the points</Trans>
						</Button>
					</div>
				</form>
			) : null}
			{redemptions.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					<Trans>No redemptions yet.</Trans>
				</p>
			) : (
				<ul className="flex flex-col gap-2 text-sm">
					{redemptions.map((redemption) => (
						<li
							key={redemption.id}
							className="flex flex-wrap items-center justify-between gap-2"
						>
							<span className="text-muted-foreground">
								{new Date(redemption.createdAt).toLocaleDateString()}
								{` · ${redemption.rewardName} · ${redemption.points} · `}
								{_(REDEMPTION_STATE_LABELS[redemption.state])}
							</span>
							{canUpdate && redemption.state === 'held' ? (
								<RedemptionActions
									redemption={redemption}
									busyId={busyId}
									decide={decide}
								/>
							) : null}
						</li>
					))}
				</ul>
			)}
			{decideError ? (
				<p role="alert" className="text-destructive text-sm">
					{decideError}
				</p>
			) : null}
		</section>
	)
}
