import { msg, t, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	LOYALTY_MAX_RULE_POINTS,
	LOYALTY_REFERRAL_MAX_PER_REFERRER,
	loyaltyReferralSettingsSchema,
} from '@repo/common/loyalty'
import { Alert, AlertDescription } from '@repo/ui/alert'
import { Button } from '@repo/ui/button'
import { Frame } from '@repo/ui/frame'
import { Skeleton } from '@repo/ui/skeleton'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { TextField } from '#app/components/staff/controls.tsx'
import {
	referralsSchema,
	type ReferralSummary,
} from '#app/utils/loyalty/loyalty-api.ts'

type Request = (route: string, init?: RequestInit) => Promise<Response>

type Field = 'referrerPoints' | 'refereePoints'

const FIELD_MESSAGES = {
	referrerPoints: msg`Enter a whole number of points from 0 to 100000.`,
	refereePoints: msg`Enter a whole number of points from 0 to 100000.`,
} as const satisfies Record<Field, unknown>

const fieldId = (field: Field) => `loyalty-referral-${field}`

/** Digits only and within what we can store; anything else is not a number we send. */
function pointsValue(text: string): number {
	const trimmed = text.trim()
	if (!/^\d{1,6}$/.test(trimmed)) return Number.NaN
	return Number(trimmed)
}

/**
 * Referrals (slice 6): what each side gets, and totals of who has been brought
 * in. Loads and saves straight to the regional tenant-api. The form cannot be
 * saved until the saved values loaded (it would overwrite the real settings),
 * is locked while a save is pending, and is rewritten from what the server
 * stored. Totals are counts only: no customer is named here.
 */
export function ReferralsPanel({
	request,
	canUpdate,
	unitName,
}: {
	request: Request
	canUpdate: boolean
	unitName: string
}) {
	const { _ } = useLingui()
	const [values, setValues] = useState<Record<Field, string>>({
		referrerPoints: '',
		refereePoints: '',
	})
	const [summary, setSummary] = useState<ReferralSummary | null>(null)
	const [loaded, setLoaded] = useState(false)
	const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
	const [formError, setFormError] = useState<string | null>(null)
	const [saving, setSaving] = useState(false)

	const apply = useCallback((next: ReferralSummary) => {
		setSummary(next)
		setValues({
			referrerPoints: String(next.settings.referrerPoints),
			refereePoints: String(next.settings.refereePoints),
		})
	}, [])

	const latest = useRef(0)
	const load = useCallback(async () => {
		const mine = ++latest.current
		setFormError(null)
		// Until this organization's settings arrive the form must not show, or
		// save, the previous organization's.
		setLoaded(false)
		try {
			const res = await request('/referrals')
			const parsed = referralsSchema.safeParse(await res.json())
			if (!res.ok || !parsed.success) throw new Error('referrals')
			if (mine !== latest.current) return
			apply(parsed.data.referrals)
			setLoaded(true)
		} catch {
			if (mine !== latest.current) return
			setLoaded(false)
			setFormError(_(t`Referral settings could not be loaded.`))
		}
	}, [request, apply, _])

	useEffect(() => {
		void load()
	}, [load])

	async function save() {
		const candidate = loyaltyReferralSettingsSchema.safeParse({
			referrerPoints: pointsValue(values.referrerPoints),
			refereePoints: pointsValue(values.refereePoints),
		})
		if (!candidate.success) {
			const next: Partial<Record<Field, string>> = {}
			let first: Field | null = null
			for (const issue of candidate.error.issues) {
				const field = issue.path[0]
				if (field !== 'referrerPoints' && field !== 'refereePoints') continue
				if (!next[field]) {
					next[field] = _(FIELD_MESSAGES[field])
					first ??= field
				}
			}
			setErrors(next)
			setFormError(_(t`Fix the highlighted fields, then save again.`))
			if (first) document.getElementById(fieldId(first))?.focus()
			return
		}
		setErrors({})
		setSaving(true)
		setFormError(null)
		const owner = latest.current
		try {
			const res = await request('/referrals', {
				method: 'PUT',
				body: JSON.stringify(candidate.data),
			})
			const parsed = referralsSchema.safeParse(
				await res.json().catch(() => null),
			)
			if (!res.ok || !parsed.success) throw new Error('referrals')
			// A newer load (another organization) owns the form now.
			if (owner !== latest.current) return
			apply(parsed.data.referrals)
			toast.success(_(t`Referral settings saved.`))
		} catch {
			if (owner !== latest.current) return
			setFormError(_(t`The referral settings could not be saved. Try again.`))
		} finally {
			setSaving(false)
		}
	}

	const disabled = !canUpdate || !loaded || saving
	const maxPoints = LOYALTY_MAX_RULE_POINTS
	const maxFriends = LOYALTY_REFERRAL_MAX_PER_REFERRER
	const credited = summary?.credited ?? 0
	const waiting = summary?.pending ?? 0
	const sharerTotal = summary?.referrerPointsGranted ?? 0
	const friendTotal = summary?.refereePointsGranted ?? 0
	const off =
		summary === null ||
		(summary.settings.referrerPoints === 0 &&
			summary.settings.refereePoints === 0)
	return (
		<Frame className="w-full">
			<form
				className="flex flex-col gap-4 p-4"
				aria-labelledby="loyalty-referrals-title"
				onSubmit={(event: FormEvent) => {
					event.preventDefault()
					void save()
				}}
			>
				<h2 id="loyalty-referrals-title" className="text-base font-medium">
					<Trans>Referrals</Trans>
				</h2>
				<p className="text-muted-foreground text-sm">
					<Trans>
						Every customer gets a share code. A friend who is new to the program
						enters it once. When the friend first earns {unitName}, both get the
						bonus below, once. Set both to 0 to turn referrals off. A customer
						can bring in up to {maxFriends} friends, and a friend who has
						already earned {unitName} cannot enter a code. Referrals only work
						while the program is on.
					</Trans>
				</p>
				{!loaded && !formError ? (
					<Skeleton className="h-20 w-full" />
				) : (
					<div className="flex flex-col gap-4 sm:flex-row sm:items-start">
						<TextField
							className="sm:w-56"
							id={fieldId('referrerPoints')}
							label={<Trans>Bonus for the customer who shares</Trans>}
							hint={
								<Trans>
									Up to {maxPoints} {unitName}.
								</Trans>
							}
							inputMode="numeric"
							value={values.referrerPoints}
							error={errors.referrerPoints}
							disabled={disabled}
							onChange={(event) =>
								setValues((current) => ({
									...current,
									referrerPoints: event.target.value,
								}))
							}
						/>
						<TextField
							className="sm:w-56"
							id={fieldId('refereePoints')}
							label={<Trans>Bonus for the friend</Trans>}
							hint={
								<Trans>
									Up to {maxPoints} {unitName}.
								</Trans>
							}
							inputMode="numeric"
							value={values.refereePoints}
							error={errors.refereePoints}
							disabled={disabled}
							onChange={(event) =>
								setValues((current) => ({
									...current,
									refereePoints: event.target.value,
								}))
							}
						/>
					</div>
				)}
				{loaded && summary && (!off || credited + waiting > 0) ? (
					<p className="text-muted-foreground text-sm">
						<Trans>
							Friends rewarded: {credited}. Waiting for their first purchase or
							visit: {waiting}. {unitName} paid out: {sharerTotal} to customers
							who shared and {friendTotal} to friends.
						</Trans>
					</p>
				) : null}
				{formError ? (
					<Alert variant="destructive" role="alert">
						<AlertDescription>
							{formError}{' '}
							{!loaded ? (
								<Button
									type="button"
									variant="link"
									onClick={() => void load()}
								>
									<Trans>Try again</Trans>
								</Button>
							) : null}
						</AlertDescription>
					</Alert>
				) : null}
				{canUpdate ? (
					<div>
						<Button type="submit" disabled={saving || !loaded}>
							<Trans>Save referrals</Trans>
						</Button>
					</div>
				) : null}
			</form>
		</Frame>
	)
}
