import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { Button } from '@repo/ui/button'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import { Icon } from '@repo/ui/icon'
import { Input } from '@repo/ui/input'
import { Label } from '@repo/ui/label'
import { Switch } from '@repo/ui/switch'
import { useEffect, useId, useState } from 'react'
import { useFetcher } from 'react-router'

type View = {
	available: boolean
	canEdit?: boolean
	enabled?: boolean
	phone?: string | null
	defaultPhone?: string | null
	waitMinutes?: number
	defaultWaitMinutes?: number
	minWaitMinutes?: number
	maxWaitMinutes?: number
	ok?: boolean
	called?: boolean
	error?: string
}

const ERRORS: Record<string, ReturnType<typeof msg>> = {
	invalid_phone: msg`Use a US or Canadian number, like (415) 555-0123.`,
	no_number: msg`Add a number to ring: this location has no phone number.`,
	rate_limited: msg`You tried that a few times already. Wait a little and try again.`,
	call_failed: msg`The test call could not be placed. Try again in a moment.`,
	not_found: msg`This isn't available for this location.`,
}

/**
 * Settings, Locations, Order alerts: "Call us if an order is not started"
 * (#258). Shown only where the feature is available (flag on, a US location).
 * A recorded voice rings the number when an online order is still New past the
 * wait and says the order number, type and time; pressing 1 confirms you saw it.
 * It never says a guest's name, phone, address or items.
 */
export function LocationUnstartedCallCard({
	orgSlug,
	locationId,
}: {
	orgSlug: string
	locationId: string
}) {
	const { _ } = useLingui()
	const baseId = useId()
	const url = `/${orgSlug}/settings/locations/${locationId}/unstarted-call`
	const fetcher = useFetcher<View>()
	const [data, setData] = useState<View | null>(null)
	const [enabled, setEnabled] = useState(false)
	const [phone, setPhone] = useState('')
	const [wait, setWait] = useState('5')
	const [tested, setTested] = useState(false)

	useEffect(() => {
		if (fetcher.state === 'idle' && !fetcher.data && !data) {
			void fetcher.load(url)
		}
	}, [fetcher, url, data])
	useEffect(() => {
		if (!fetcher.data) return
		if ('available' in fetcher.data && fetcher.data.available !== undefined) {
			if (!fetcher.data.available || 'enabled' in fetcher.data) {
				setData(fetcher.data)
			}
		}
		if (fetcher.data.called) setTested(true)
	}, [fetcher.data])
	useEffect(() => {
		if (!data?.available) return
		setEnabled(data.enabled ?? false)
		setPhone(data.phone ?? '')
		setWait(String(data.waitMinutes ?? data.defaultWaitMinutes ?? 5))
	}, [data])

	if (!data?.available) return null
	const canEdit = data.canEdit === true
	const saving = fetcher.state !== 'idle'
	const failed = fetcher.state === 'idle' && fetcher.data?.ok === false
	const errorText =
		failed && fetcher.data?.error
			? ERRORS[fetcher.data.error]
				? _(ERRORS[fetcher.data.error]!)
				: _(msg`That did not work. Try again.`)
			: null
	const fallback = data.defaultPhone ?? ''
	const submit = (fields: Record<string, string>) =>
		void fetcher.submit(fields, { method: 'POST', action: url })

	return (
		<Card data-testid="location-unstarted-call-card">
			<CardHeader>
				<CardTitle className="flex items-center gap-2 text-base">
					<Icon name="phone" className="size-4" />
					<Trans>Call us if an order is not started</Trans>
				</CardTitle>
				<CardDescription>
					<Trans>
						A recorded voice rings your phone when an online order has not been
						started in time. It says the order number, whether it is pickup or
						delivery, and the time, then asks you to press 1. It never says the
						guest's name, phone, address or what they ordered.
					</Trans>
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-5">
				<div className="flex items-center gap-3">
					<Switch
						id={`${baseId}-on`}
						checked={enabled}
						disabled={!canEdit || saving}
						onCheckedChange={setEnabled}
					/>
					<Label htmlFor={`${baseId}-on`}>
						<Trans>Call us if an order is not started</Trans>
					</Label>
				</div>

				<div className="grid gap-1">
					<Label htmlFor={`${baseId}-phone`}>
						<Trans>Number to ring</Trans>
					</Label>
					<Input
						id={`${baseId}-phone`}
						type="tel"
						className="max-w-xs"
						placeholder={fallback || _(msg`(415) 555-0123`)}
						value={phone}
						disabled={!canEdit || saving}
						onChange={(event) => setPhone(event.target.value)}
					/>
					<p className="text-muted-foreground text-xs">
						{fallback ? (
							<Trans>
								Leave empty to use this location's phone, {fallback}. US and
								Canadian numbers only.
							</Trans>
						) : (
							<Trans>US and Canadian numbers only.</Trans>
						)}
					</p>
				</div>

				<div className="grid gap-1">
					<Label htmlFor={`${baseId}-wait`}>
						<Trans>Call when an order has not been started after</Trans>
					</Label>
					<div className="flex items-center gap-2">
						<Input
							id={`${baseId}-wait`}
							type="number"
							className="w-24"
							min={data.minWaitMinutes ?? 1}
							max={data.maxWaitMinutes ?? 60}
							value={wait}
							disabled={!canEdit || saving}
							onChange={(event) => setWait(event.target.value)}
						/>
						<span className="text-muted-foreground text-sm">
							<Trans>minutes</Trans>
						</span>
					</div>
					<p className="text-muted-foreground text-xs">
						<Trans>
							Counted from when the kitchen should have started it. We call at
							most twice for an order, only while you are open, and never for an
							order that was already accepted.
						</Trans>
					</p>
				</div>

				{canEdit ? (
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							disabled={saving}
							onClick={() =>
								submit({
									intent: 'save',
									enabled: String(enabled),
									phone,
									waitMinutes: wait,
								})
							}
						>
							{saving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
						</Button>
						<Button
							type="button"
							variant="outline"
							disabled={saving}
							onClick={() => submit({ intent: 'call_me_now', phone })}
						>
							<Icon name="phone" />
							<Trans>Call me now</Trans>
						</Button>
					</div>
				) : null}
				{tested && !errorText ? (
					<p role="status" className="text-muted-foreground text-sm">
						<Trans>
							Calling you now with a sample order. Press 1 to hear what
							confirming sounds like.
						</Trans>
					</p>
				) : null}
				{errorText ? (
					<p role="alert" className="text-destructive text-sm">
						{errorText}
					</p>
				) : null}
			</CardContent>
		</Card>
	)
}
