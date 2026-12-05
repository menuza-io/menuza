import { t, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	LOYALTY_MAX_PROMOTIONS,
	LOYALTY_MAX_RULE_POINTS,
	LOYALTY_PROMOTION_MAX_FLAT_POINTS,
	loyaltyPromotionInputSchema,
	type LoyaltyPromotionKind,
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
import {
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type FormEvent,
} from 'react'
import { toast } from 'sonner'
import { ERROR_MESSAGES } from '#app/components/loyalty/loyalty-messages.ts'
import { SelectField, TextField } from '#app/components/staff/controls.tsx'
import {
	knownErrorCode,
	promotionResultSchema,
	promotionsSchema,
	type PromotionRow,
} from '#app/utils/loyalty/loyalty-api.ts'

type Request = (route: string, init?: RequestInit) => Promise<Response>

type Field = 'name' | 'value' | 'startsAt' | 'endsAt' | 'maxPoints'
const FIELD_IDS: Record<Field, string> = {
	name: 'loyalty-promotion-name',
	value: 'loyalty-promotion-value',
	startsAt: 'loyalty-promotion-starts',
	endsAt: 'loyalty-promotion-ends',
	maxPoints: 'loyalty-promotion-max',
}
const FIELD_ORDER: Field[] = [
	'name',
	'value',
	'startsAt',
	'endsAt',
	'maxPoints',
]

/** A multiplier is typed as "2" or "1.5"; stored as basis points (20000). */
export function multiplierToBp(text: string): number {
	const trimmed = text.trim().replace(/x$/i, '')
	if (!/^\d{1,2}(\.\d{1,2})?$/.test(trimmed)) return Number.NaN
	return Math.round(Number(trimmed) * 10_000)
}

const bpToText = (bp: number) => String(bp / 10_000)

function wholeNumber(text: string): number {
	const trimmed = text.trim()
	return /^\d{1,7}$/.test(trimmed) ? Number(trimmed) : Number.NaN
}

const pad = (n: number) => String(n).padStart(2, '0')

/** The `datetime-local` text for an instant, in the browser's time zone. */
export function toLocalInput(ms: number | null): string {
	if (ms === null) return ''
	const d = new Date(ms)
	if (Number.isNaN(d.getTime())) return ''
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** An instant from `datetime-local` text; null when empty, NaN when invalid. */
export function fromLocalInput(text: string): number | null {
	if (text.trim() === '') return null
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return Number.NaN
	return new Date(text).getTime()
}

function formatInstant(ms: number): string {
	try {
		return new Intl.DateTimeFormat(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short',
		}).format(new Date(ms))
	} catch {
		return new Date(ms).toISOString()
	}
}

function promotionState(promotion: PromotionRow, now: number) {
	if (!promotion.enabled) return 'off' as const
	if (promotion.startsAt !== null && now < promotion.startsAt) {
		return 'scheduled' as const
	}
	if (promotion.endsAt !== null && now >= promotion.endsAt) {
		return 'ended' as const
	}
	return 'live' as const
}

/** The browser's IANA time zone, for labelling the dates it reads and shows. */
function readBrowserZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
	} catch {
		return 'UTC'
	}
}

const noSubscription = () => () => {}

/**
 * The browser's zone, read only on the client. The server snapshot is empty, so
 * the server render and the first client render agree (no zone is named until
 * hydration is done) and the server's own zone is never shown as the browser's.
 */
function useBrowserZone(): string {
	return useSyncExternalStore(noSubscription, readBrowserZone, () => '')
}

function describeOffer(promotion: PromotionRow, unitName: string) {
	return promotion.kind === 'multiplier'
		? `${bpToText(promotion.value)}x`
		: `+${promotion.value} ${unitName}`
}

/**
 * Bonus-point promotions: a time-boxed multiplier or flat bonus that an earn
 * picks up and pays as its own line. Loads and saves straight to the regional
 * tenant-api. A promotion that is live at the event's time wins by size: the
 * largest bonus applies and offers never add up.
 */
export function PromotionsPanel({
	request,
	canUpdate,
	unitName,
}: {
	request: Request
	canUpdate: boolean
	unitName: string
}) {
	const { _ } = useLingui()
	const [promotions, setPromotions] = useState<PromotionRow[] | null>(null)
	const [loadError, setLoadError] = useState(false)
	const [editing, setEditing] = useState<PromotionRow | 'new' | null>(null)
	const latest = useRef(0)

	const load = useCallback(async () => {
		const mine = ++latest.current
		// Another organization's list must not show (or be edited) meanwhile.
		setPromotions(null)
		try {
			const res = await request('/promotions')
			const parsed = promotionsSchema.safeParse(await res.json())
			if (!res.ok || !parsed.success) throw new Error('promotions')
			if (mine !== latest.current) return
			setPromotions(parsed.data.promotions)
			setLoadError(false)
		} catch {
			if (mine === latest.current) setLoadError(true)
		}
	}, [request])

	useEffect(() => {
		void load()
	}, [load])

	const now = Date.now()
	const zone = useBrowserZone()
	const stateLabels = {
		live: _(t`Live`),
		scheduled: _(t`Scheduled`),
		ended: _(t`Ended`),
		off: _(t`Off`),
	}

	return (
		<Frame className="w-full" aria-label={_(t`Promotions`)}>
			<div className="flex flex-col gap-4 p-4">
				<div className="flex items-center justify-between gap-2">
					<h2 className="text-base font-medium">
						<Trans>Promotions</Trans>
					</h2>
					{canUpdate ? (
						<Button
							variant="outline"
							disabled={promotions === null}
							onClick={() => setEditing('new')}
						>
							<Trans>Add promotion</Trans>
						</Button>
					) : null}
				</div>
				<p className="text-muted-foreground text-sm">
					<Trans>
						Give extra {unitName} for a limited time: a multiplier on what a
						purchase or visit earns, or a flat bonus. The bonus appears as its
						own line in the customer&apos;s history. When several promotions are
						running, the one with the largest bonus applies; they never add up.
						A promotion works from the {unitName} an event earned (after the
						tier multiplier) and never changes the welcome bonus, referral
						bonuses or manual changes. Example: a flat +50 next to a 2x does not
						add up; whichever gives more for that event applies. Times use your
						browser&apos;s time zone.
					</Trans>{' '}
					{zone ? <span>({zone})</span> : null}
				</p>
				{loadError ? (
					<Alert variant="destructive" role="alert">
						<AlertDescription>
							<Trans>Promotions could not be loaded.</Trans>{' '}
							<Button variant="link" onClick={() => void load()}>
								<Trans>Try again</Trans>
							</Button>
						</AlertDescription>
					</Alert>
				) : promotions === null ? (
					<Skeleton className="h-20 w-full" />
				) : promotions.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						<Trans>No promotions yet.</Trans>
					</p>
				) : (
					<Table variant="card">
						<TableHeader>
							<TableRow>
								<TableHead>
									<Trans>Promotion</Trans>
								</TableHead>
								<TableHead>
									<Trans>Bonus</Trans>
								</TableHead>
								<TableHead>
									{zone ? _(t`When (${zone})`) : _(t`When`)}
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
							{promotions.map((promotion) => {
								const promotionName = promotion.name
								const state = promotionState(promotion, now)
								const maxPerEvent = promotion.maxPoints
								return (
									<TableRow key={promotion.id}>
										<TableCell className="font-medium wrap-anywhere whitespace-normal">
											{promotion.name}
										</TableCell>
										<TableCell className="whitespace-normal tabular-nums">
											{describeOffer(promotion, unitName)}
											{promotion.maxPoints !== null ? (
												<span className="text-muted-foreground block text-xs">
													<Trans>Up to {maxPerEvent} per event</Trans>
												</span>
											) : null}
										</TableCell>
										<TableCell className="whitespace-normal">
											{promotion.startsAt === null &&
											promotion.endsAt === null ? (
												<Trans>Always</Trans>
											) : (
												<>
													{promotion.startsAt !== null
														? formatInstant(promotion.startsAt)
														: _(t`Now`)}
													{' – '}
													{promotion.endsAt !== null
														? formatInstant(promotion.endsAt)
														: _(t`No end`)}
												</>
											)}
										</TableCell>
										<TableCell>
											<Badge variant={state === 'live' ? 'default' : 'outline'}>
												{stateLabels[state]}
											</Badge>
										</TableCell>
										<TableCell className="text-right">
											{canUpdate ? (
												<Button
													size="sm"
													variant="outline"
													aria-label={_(t`Edit ${promotionName}`)}
													onClick={() => setEditing(promotion)}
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
			</div>
			{editing ? (
				<PromotionDialog
					key={editing === 'new' ? 'new' : editing.id}
					promotion={editing === 'new' ? null : editing}
					unitName={unitName}
					request={request}
					onClose={() => setEditing(null)}
					onChanged={() => void load()}
				/>
			) : null}
		</Frame>
	)
}

function errorText(
	body: unknown,
	fallback: string,
	_: ReturnType<typeof useLingui>['_'],
) {
	const code = knownErrorCode(body)
	return code ? _(ERROR_MESSAGES[code]) : fallback
}

function PromotionDialog({
	promotion,
	unitName,
	request,
	onClose,
	onChanged,
}: {
	promotion: PromotionRow | null
	unitName: string
	request: Request
	onClose: () => void
	onChanged: () => void
}) {
	const { _ } = useLingui()
	const [savedId, setSavedId] = useState(promotion?.id ?? null)
	// One id per dialog open: a create whose answer was lost is retried as the
	// same promotion, never a second one.
	const [createId] = useState(() => crypto.randomUUID())
	const [name, setName] = useState(promotion?.name ?? '')
	const [kind, setKind] = useState<LoyaltyPromotionKind>(
		promotion?.kind ?? 'multiplier',
	)
	const [value, setValue] = useState(
		promotion
			? promotion.kind === 'multiplier'
				? bpToText(promotion.value)
				: String(promotion.value)
			: '',
	)
	const [startsAt, setStartsAt] = useState(
		toLocalInput(promotion?.startsAt ?? null),
	)
	const [endsAt, setEndsAt] = useState(toLocalInput(promotion?.endsAt ?? null))
	const [maxPoints, setMaxPoints] = useState(
		promotion?.maxPoints != null ? String(promotion.maxPoints) : '',
	)
	const [enabled, setEnabled] = useState(promotion?.enabled ?? true)
	const [fieldErrors, setFieldErrors] = useState<
		Partial<Record<Field, string>>
	>({})
	const [error, setError] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)
	const [confirmDelete, setConfirmDelete] = useState(false)
	const zone = useBrowserZone()

	const messages: Record<Field, string> = {
		name: _(t`Enter a name of 1 to 80 characters.`),
		value:
			kind === 'multiplier'
				? _(t`Enter a multiplier above 1 and up to 10, such as 2 or 1.5.`)
				: _(
						t`Enter a whole number from 1 to ${LOYALTY_PROMOTION_MAX_FLAT_POINTS}.`,
					),
		startsAt: _(t`Enter a valid start date and time.`),
		endsAt: _(t`Enter a valid end that is after the start.`),
		maxPoints: _(t`Enter a whole number from 1 to ${LOYALTY_MAX_RULE_POINTS}.`),
	}

	function apply(stored: PromotionRow) {
		// Show what the server stored, not what was typed.
		setSavedId(stored.id)
		setName(stored.name)
		setKind(stored.kind)
		setValue(
			stored.kind === 'multiplier'
				? bpToText(stored.value)
				: String(stored.value),
		)
		setStartsAt(toLocalInput(stored.startsAt))
		setEndsAt(toLocalInput(stored.endsAt))
		setMaxPoints(stored.maxPoints !== null ? String(stored.maxPoints) : '')
		setEnabled(stored.enabled)
	}

	async function submit(event: FormEvent) {
		event.preventDefault()
		const candidate = loyaltyPromotionInputSchema.safeParse({
			name,
			kind,
			value: kind === 'multiplier' ? multiplierToBp(value) : wholeNumber(value),
			startsAt: fromLocalInput(startsAt),
			endsAt: fromLocalInput(endsAt),
			enabled,
			maxPoints: maxPoints.trim() === '' ? null : wholeNumber(maxPoints),
		})
		if (!candidate.success) {
			const errors: Partial<Record<Field, string>> = {}
			for (const issue of candidate.error.issues) {
				const field = issue.path[0]
				if (typeof field === 'string' && field in FIELD_IDS) {
					errors[field as Field] ??= messages[field as Field]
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
			const res = await request(
				savedId ? `/promotions/${savedId}` : '/promotions',
				{
					method: savedId ? 'PUT' : 'POST',
					body: JSON.stringify(
						savedId ? candidate.data : { ...candidate.data, id: createId },
					),
				},
			)
			const body: unknown = await res.json().catch(() => null)
			const parsed = promotionResultSchema.safeParse(body)
			if (!res.ok || !parsed.success) {
				setError(
					errorText(
						body,
						_(t`The promotion could not be saved. Try again.`),
						_,
					),
				)
				return
			}
			apply(parsed.data.promotion)
			toast.success(_(t`Promotion saved.`))
			onChanged()
			onClose()
		} catch {
			setError(_(t`The promotion could not be saved. Try again.`))
		} finally {
			setSaving(false)
		}
	}

	const promotionLabel = name.trim() || _(t`this promotion`)

	async function remove() {
		if (!savedId) return
		if (!confirmDelete) {
			setConfirmDelete(true)
			return
		}
		setSaving(true)
		setError(null)
		try {
			const res = await request(`/promotions/${savedId}`, {
				method: 'DELETE',
			})
			const body: unknown = await res.json().catch(() => null)
			// Already gone counts as deleted: the list reloads either way.
			if (!res.ok && res.status !== 404) {
				setError(
					errorText(
						body,
						_(t`The promotion could not be deleted. Try again.`),
						_,
					),
				)
				return
			}
			toast.success(_(t`Promotion deleted.`))
			onChanged()
			onClose()
		} catch {
			setError(_(t`The promotion could not be deleted. Try again.`))
		} finally {
			setSaving(false)
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
				<DialogHeader>
					<DialogTitle>
						{promotion ? (
							<Trans>Edit promotion</Trans>
						) : (
							<Trans>Add promotion</Trans>
						)}
					</DialogTitle>
					<DialogDescription>
						<Trans>
							Extra {unitName} on top of what a purchase or visit earns. Up to{' '}
							{LOYALTY_MAX_PROMOTIONS} promotions. Past awards never change.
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
					<SelectField
						label={<Trans>Type</Trans>}
						value={kind}
						onValueChange={(next) => {
							setKind(next as LoyaltyPromotionKind)
							setValue('')
							setFieldErrors((current) => ({ ...current, value: undefined }))
						}}
						options={[
							{ value: 'multiplier', label: _(t`Multiplier`) },
							{ value: 'bonus', label: _(t`Flat bonus`) },
						]}
					/>
					<TextField
						id={FIELD_IDS.value}
						label={
							kind === 'multiplier' ? (
								<Trans>Multiplier</Trans>
							) : (
								<Trans>Bonus {unitName} per event</Trans>
							)
						}
						hint={
							kind === 'multiplier' ? (
								<Trans>
									2 means double: the customer gets the extra on top of the
									earn.
								</Trans>
							) : undefined
						}
						inputMode={kind === 'multiplier' ? 'decimal' : 'numeric'}
						value={value}
						error={fieldErrors.value}
						onChange={(event) => setValue(event.target.value)}
					/>
					<TextField
						id={FIELD_IDS.startsAt}
						type="datetime-local"
						label={zone ? _(t`Starts (${zone})`) : _(t`Starts`)}
						optional
						value={startsAt}
						error={fieldErrors.startsAt}
						onChange={(event) => setStartsAt(event.target.value)}
					/>
					<TextField
						id={FIELD_IDS.endsAt}
						type="datetime-local"
						label={zone ? _(t`Ends (${zone})`) : _(t`Ends`)}
						optional
						value={endsAt}
						error={fieldErrors.endsAt}
						onChange={(event) => setEndsAt(event.target.value)}
					/>
					<TextField
						id={FIELD_IDS.maxPoints}
						label={<Trans>Most {unitName} per event</Trans>}
						optional
						inputMode="numeric"
						value={maxPoints}
						error={fieldErrors.maxPoints}
						onChange={(event) => setMaxPoints(event.target.value)}
					/>
					<SelectField
						label={<Trans>Status</Trans>}
						hint={<Trans>A paused promotion pays nothing.</Trans>}
						value={enabled ? 'on' : 'off'}
						onValueChange={(next) => setEnabled(next === 'on')}
						options={[
							{ value: 'on', label: _(t`Active`) },
							{ value: 'off', label: _(t`Paused`) },
						]}
					/>
					{error ? (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					) : null}
					<p aria-live="polite" className="sr-only">
						{confirmDelete ? (
							<Trans>Press Confirm delete to remove {promotionLabel}.</Trans>
						) : null}
					</p>
					<DialogFooter>
						{savedId ? (
							<Button
								type="button"
								variant="outline"
								className="sm:mr-auto"
								disabled={saving}
								onClick={() => void remove()}
								onBlur={() => setConfirmDelete(false)}
								onKeyDown={(event) => {
									if (event.key === 'Escape' && confirmDelete) {
										event.stopPropagation()
										setConfirmDelete(false)
									}
								}}
							>
								{confirmDelete ? (
									<Trans>Confirm delete</Trans>
								) : (
									<Trans>Delete</Trans>
								)}
							</Button>
						) : null}
						<Button
							type="button"
							variant="ghost"
							disabled={saving}
							onClick={onClose}
						>
							<Trans>Close</Trans>
						</Button>
						<Button type="submit" disabled={saving}>
							<Trans>Save promotion</Trans>
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}
