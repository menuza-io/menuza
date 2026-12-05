import { msg, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { type LoyaltyAudienceFilter } from '@repo/common/loyalty'
import { Input } from '@repo/ui/input'
import { Label } from '@repo/ui/label'
import { useState, type ReactNode } from 'react'
import { SelectField } from '#app/components/staff/controls.tsx'

const ANY_TIER = 'any'

/**
 * Narrows a broadcast by loyalty standing. Posts plain form fields; the route
 * action turns them into the rule. It only narrows the consent-based audience,
 * never widens it.
 */
export function LoyaltyAudienceField({
	tiers,
	defaults,
	unreadable,
	editing,
}: {
	tiers: ReadonlyArray<{ id: string; name: string }>
	defaults?: LoyaltyAudienceFilter | null
	/** The stored rule cannot be read: it is kept unless explicitly removed. */
	unreadable?: boolean
	/** Editing a saved broadcast: unchanged fields keep the stored rule. */
	editing?: boolean
}) {
	const { _ } = useLingui()
	const [tierId, setTierId] = useState(defaults?.tierId ?? ANY_TIER)
	// What the controls mounted with, captured once. The number inputs and the
	// tier state do not follow later prop changes (a revalidation after a test
	// send may load a rule another editor saved), so the "unchanged" baseline
	// must not either: unchanged means unchanged from what the member saw.
	const [initial] = useState(() =>
		unreadable ? 'invalid' : JSON.stringify(defaults ?? null),
	)
	return (
		<fieldset className="space-y-3" data-testid="loyalty-audience">
			<legend className="text-sm font-medium">
				<Trans>Loyalty audience</Trans>
			</legend>
			<p className="text-muted-foreground text-sm">
				<Trans>
					Only send to customers who match. Leave empty to send to everyone who
					agreed to hear from you.
				</Trans>
			</p>
			<input type="hidden" name="loyaltyAudience" value="1" />
			{editing ? (
				<input type="hidden" name="loyaltyInitial" value={initial} />
			) : null}
			{unreadable ? (
				<div className="space-y-2">
					<p className="text-sm" role="alert">
						<Trans>
							The saved loyalty audience cannot be read, so this broadcast
							reaches nobody until you change it. Set a new one below, or remove
							it.
						</Trans>
					</p>
					<label className="flex items-center gap-2 text-sm">
						<input type="checkbox" name="loyaltyClear" value="1" />
						<Trans>Remove the saved loyalty audience</Trans>
					</label>
				</div>
			) : null}
			<input
				type="hidden"
				name="loyaltyTierId"
				value={tierId === ANY_TIER ? '' : tierId}
			/>
			{tiers.length > 0 || defaults?.tierId ? (
				<SelectField
					label={<Trans>Tier</Trans>}
					value={tierId}
					onValueChange={setTierId}
					options={[
						{ value: ANY_TIER, label: _(msg`Any tier`) },
						// Tiers that failed to load: the saved one stays visible so it is
						// not silently dropped; "Any tier" is the explicit way to clear it.
						...(tiers.length === 0 && defaults?.tierId
							? [{ value: defaults.tierId, label: _(msg`Saved tier`) }]
							: tiers.map((tier) => ({ value: tier.id, label: tier.name }))),
					]}
				/>
			) : null}
			<div className="grid gap-3 sm:grid-cols-3">
				<NumberInput
					id="loyaltyMinBalance"
					label={<Trans>Minimum balance</Trans>}
					defaultValue={defaults?.minBalance}
				/>
				<NumberInput
					id="loyaltyMaxBalance"
					label={<Trans>Maximum balance</Trans>}
					defaultValue={defaults?.maxBalance}
				/>
				<NumberInput
					id="loyaltyMinLifetime"
					label={<Trans>Minimum lifetime earned</Trans>}
					defaultValue={defaults?.minLifetimeEarned}
				/>
			</div>
		</fieldset>
	)
}

function NumberInput({
	id,
	label,
	defaultValue,
}: {
	id: string
	label: ReactNode
	defaultValue?: number
}) {
	return (
		<div className="space-y-2">
			<Label htmlFor={id}>{label}</Label>
			<Input
				id={id}
				name={id}
				type="number"
				min={0}
				inputMode="numeric"
				defaultValue={defaultValue}
			/>
		</div>
	)
}
