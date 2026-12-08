import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/card'
import { Input } from '@repo/ui/input'
import { PageHeader } from '@repo/ui/page-header'
import { useFetcher, useLoaderData } from 'react-router'
import { type loader } from '#app/routes/_admin+/features.tsx'

type Definition = Awaited<ReturnType<typeof loader>>['definitions'][number]

/** What the page's action answers (JSON). */
type ActionAnswer = {
	ok?: boolean
	error?: string
	field?: string
	withdrawn?: number
	notice?: { status: string; notified?: number; stillClosed?: number }
}

const PLAN_OPTIONS = ['base', 'plus']
const REGION_OPTIONS = ['us', 'ksa']

function Checks({
	name,
	options,
	selected,
}: {
	name: string
	options: string[]
	selected: string[]
}) {
	return (
		<span className="flex flex-wrap gap-3">
			{options.map((option) => (
				<label key={option} className="flex items-center gap-1 text-sm">
					<input
						type="checkbox"
						name={name}
						value={option}
						defaultChecked={selected.includes(option)}
					/>
					{option}
				</label>
			))}
		</span>
	)
}

function DefinitionForm({ definition }: { definition?: Definition }) {
	const fetcher = useFetcher<ActionAnswer>()
	const { _ } = useLingui()
	const error = fetcher.data?.error ?? null
	const field = (label: string, node: React.ReactNode) => (
		<label className="flex flex-col gap-1 text-sm">
			<span className="text-muted-foreground">{label}</span>
			{node}
		</label>
	)
	return (
		<fetcher.Form
			method="post"
			className="grid gap-3 md:grid-cols-2"
			data-testid={
				definition ? `definition-${definition.key}` : 'definition-new'
			}
		>
			<input type="hidden" name="intent" value="save" />
			{field(
				_(msg`Flag key`),
				<Input
					name="key"
					defaultValue={definition?.key ?? ''}
					readOnly={Boolean(definition)}
					placeholder="ordering.upsell"
					required
				/>,
			)}
			{field(
				_(msg`Title`),
				<Input name="title" defaultValue={definition?.title ?? ''} required />,
			)}
			{field(
				_(msg`What it does`),
				<Input
					name="description"
					defaultValue={definition?.description ?? ''}
				/>,
			)}
			{field(
				_(msg`What is unfinished`),
				<Input name="unfinished" defaultValue={definition?.unfinished ?? ''} />,
			)}
			<fieldset className="flex flex-col gap-2 rounded-md border p-3">
				<legend className="px-1 text-sm font-medium">
					<Trans>Offer in Labs</Trans>
				</legend>
				<label className="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						name="labs"
						defaultChecked={definition?.labs}
					/>
					<Trans>Offer this flag in Labs</Trans>
				</label>
				{definition?.labsWithdrawnAt ? (
					<label className="flex items-center gap-2 text-sm">
						<input type="checkbox" name="reoffer" />
						<Trans>This preview ended: offer it again when saving</Trans>
					</label>
				) : null}
				<label className="flex items-center gap-2 text-sm">
					<Trans>Who switches it</Trans>
					<select
						name="labsScope"
						defaultValue={definition?.labsScope ?? 'organization'}
						className="border-input rounded-md border px-2 py-1"
					>
						<option value="organization">
							{_(msg`Owner or admin (whole restaurant)`)}
						</option>
						<option value="member">{_(msg`Any member (just them)`)}</option>
					</select>
				</label>
				<span className="text-sm">
					<Trans>Plans (none: everyone)</Trans>
				</span>
				<Checks
					name="labsPlans"
					options={PLAN_OPTIONS}
					selected={definition?.labsPlansList ?? []}
				/>
				<span className="text-sm">
					<Trans>Regions (none: everyone)</Trans>
				</span>
				<Checks
					name="labsRegions"
					options={REGION_OPTIONS}
					selected={definition?.labsRegionsList ?? []}
				/>
				{field(
					_(msg`Where it appears (for example staff/schedule)`),
					<Input name="labsPath" defaultValue={definition?.labsPath ?? ''} />,
				)}
				{field(
					_(msg`Feedback link (https)`),
					<Input
						name="feedbackUrl"
						defaultValue={definition?.feedbackUrl ?? ''}
					/>,
				)}
			</fieldset>
			<fieldset className="flex flex-col gap-2 rounded-md border p-3">
				<legend className="px-1 text-sm font-medium">
					<Trans>Request page</Trans>
				</legend>
				<label className="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						name="announced"
						defaultChecked={definition?.announced}
					/>
					<Trans>
						Show a "tell me when it's ready" page when it is not open
					</Trans>
				</label>
				<label className="flex items-center gap-2 text-sm">
					<Trans>Why it is not open</Trans>
					<select
						name="announcedReason"
						defaultValue={definition?.announcedReason ?? 'rollout'}
						className="border-input rounded-md border px-2 py-1"
					>
						<option value="rollout">{_(msg`Still rolling out`)}</option>
						<option value="region">{_(msg`Not in the region yet`)}</option>
						<option value="plan">{_(msg`Not on the plan`)}</option>
					</select>
				</label>
				<span className="text-sm">
					<Trans>Show only in regions (none: all)</Trans>
				</span>
				<Checks
					name="announcedRegions"
					options={REGION_OPTIONS}
					selected={definition?.announcedRegionsList ?? []}
				/>
				{field(
					_(msg`Module (when the plan is the reason)`),
					<Input name="moduleKey" defaultValue={definition?.moduleKey ?? ''} />,
				)}
				{field(
					_(msg`Preview picture`),
					<Input
						name="previewKind"
						defaultValue={definition?.previewKind ?? ''}
					/>,
				)}
			</fieldset>
			<div className="flex flex-wrap items-center gap-3 md:col-span-2">
				<Button type="submit" disabled={fetcher.state !== 'idle'}>
					<Trans>Save</Trans>
				</Button>
				{error ? (
					<p role="alert" className="text-destructive text-sm">
						{error === 'labs_not_allowed' ? (
							<Trans>
								This flag can never be offered in Labs (payments, billing, data
								residency, secrets, accounts and modules are not self-service).
							</Trans>
						) : (
							<Trans>Check the fields and try again.</Trans>
						)}
					</p>
				) : null}
			</div>
		</fetcher.Form>
	)
}

function DefinitionRow({
	definition,
	asked,
}: {
	definition: Definition
	asked: number
}) {
	const withdraw = useFetcher<ActionAnswer>()
	const remove = useFetcher<ActionAnswer>()
	return (
		<Card data-key={definition.key}>
			<CardHeader>
				<CardTitle className="flex flex-wrap items-center gap-2 text-base">
					{definition.title}
					<code className="text-muted-foreground text-xs">
						{definition.key}
					</code>
					{definition.labs ? (
						<Badge variant="secondary">
							{definition.labsWithdrawnAt ? (
								<Trans>Labs: ended</Trans>
							) : (
								<Trans>Labs</Trans>
							)}
						</Badge>
					) : null}
					{definition.announced ? (
						<Badge variant="outline">
							<Trans>Request page</Trans>
							{asked > 0 ? ` · ${asked}` : ''}
						</Badge>
					) : null}
				</CardTitle>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<DefinitionForm definition={definition} />
				<div className="flex flex-wrap gap-3 border-t pt-3">
					{definition.labs && !definition.labsWithdrawnAt ? (
						<withdraw.Form
							method="post"
							className="flex flex-wrap items-center gap-2"
						>
							<input type="hidden" name="intent" value="withdraw" />
							<input type="hidden" name="key" value={definition.key} />
							<Input
								name="notice"
								placeholder="Note to the restaurants (optional)"
							/>
							<Button type="submit" variant="outline" size="sm">
								<Trans>Withdraw this preview</Trans>
							</Button>
						</withdraw.Form>
					) : null}
					<remove.Form method="post">
						<input type="hidden" name="intent" value="delete" />
						<input type="hidden" name="key" value={definition.key} />
						<Button type="submit" variant="outline" size="sm">
							<Trans>Remove the markers</Trans>
						</Button>
					</remove.Form>
				</div>
			</CardContent>
		</Card>
	)
}

/** Admin, Features (#322, #323): markers, demand, adoption. */
export function FeatureDefinitions() {
	const { definitions, demand, adoption } = useLoaderData<typeof loader>()
	const notify = useFetcher<ActionAnswer>()
	const { _ } = useLingui()
	const askedByKey = new Map(demand.map((d) => [d.featureKey, d.asked]))
	const notice = notify.data?.notice ?? null
	const toldCount = notice?.notified ?? 0
	const waitingCount = notice?.stillClosed ?? 0
	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				title={_(msg`Previews and requests`)}
				description={_(
					msg`Offer a flag in Labs, or show a "tell me when it's ready" page for a feature that is not open yet.`,
				)}
			/>

			<Card data-testid="demand">
				<CardHeader>
					<CardTitle>
						<Trans>Demand</Trans>
					</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-3">
					{demand.length === 0 ? (
						<p className="text-muted-foreground text-sm">
							<Trans>Nobody has asked for a feature yet.</Trans>
						</p>
					) : (
						<ul className="divide-border divide-y">
							{demand.map((row) => {
								const asked = row.asked
								const told = row.notified
								return (
									<li
										key={row.featureKey}
										data-feature={row.featureKey}
										className="flex flex-wrap items-center justify-between gap-3 py-2"
									>
										<div className="min-w-0">
											<p className="text-sm font-medium">
												{row.title}{' '}
												<span className="text-muted-foreground font-normal">
													<Trans>{asked} asked</Trans>
												</span>
											</p>
											<p className="text-muted-foreground text-xs">
												{row.byPlan
													.map((p) => `${p.plan}: ${p.count}`)
													.join(' · ')}
												{' — '}
												{row.byRegion
													.map((r) => `${r.region}: ${r.count}`)
													.join(' · ')}
												{' — '}
												<Trans>{told} told</Trans>
											</p>
										</div>
										<notify.Form method="post">
											<input type="hidden" name="intent" value="notify" />
											<input type="hidden" name="key" value={row.featureKey} />
											<Button
												type="submit"
												size="sm"
												disabled={notify.state !== 'idle'}
											>
												<Trans>Notify requesters</Trans>
											</Button>
										</notify.Form>
									</li>
								)
							})}
						</ul>
					)}
					{notice ? (
						<p className="text-sm" data-testid="notify-result">
							{notice.status === 'answered' ? (
								<Trans>
									Told {toldCount} organization(s). {waitingCount} still waiting
									for it to open.
								</Trans>
							) : (
								<Trans>The App could not be reached. Nobody was told.</Trans>
							)}
						</p>
					) : null}
				</CardContent>
			</Card>

			<Card data-testid="adoption">
				<CardHeader>
					<CardTitle>
						<Trans>Labs adoption</Trans>
					</CardTitle>
				</CardHeader>
				<CardContent>
					{adoption.length === 0 ? (
						<p className="text-muted-foreground text-sm">
							<Trans>No preview is offered in Labs.</Trans>
						</p>
					) : (
						<ul className="divide-border divide-y">
							{adoption.map((row) => {
								const organizationCount = row.organizations.length
								return (
									<li
										key={row.flagKey}
										data-preview={row.flagKey}
										className="py-2"
									>
										<p className="text-sm font-medium">
											{row.title}{' '}
											<span className="text-muted-foreground font-normal">
												<Trans>{organizationCount} organization(s)</Trans>
											</span>
										</p>
										<p className="text-muted-foreground text-xs">
											{row.organizations.map((o) => o.name).join(', ') || '—'}
										</p>
									</li>
								)
							})}
						</ul>
					)}
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>
						<Trans>Add a flag</Trans>
					</CardTitle>
				</CardHeader>
				<CardContent>
					<DefinitionForm />
				</CardContent>
			</Card>

			{definitions.map((definition) => (
				<DefinitionRow
					key={definition.key}
					definition={definition}
					asked={askedByKey.get(definition.key) ?? 0}
				/>
			))}
		</div>
	)
}
