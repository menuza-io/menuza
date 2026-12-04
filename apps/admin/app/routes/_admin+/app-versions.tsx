import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@repo/ui/field'
import { Frame, FramePanel } from '@repo/ui/frame'
import { Input } from '@repo/ui/input'
import { PageHeader } from '@repo/ui/page-header'
import { Textarea } from '@repo/ui/textarea'
import { Form, useActionData, useLoaderData, useNavigation } from 'react-router'
import { action, loader, type AppVersionRow } from './app-versions.server.ts'

export { action, loader }

function PolicyForm({
	row,
	errors,
	busy,
}: {
	row: AppVersionRow
	errors: Record<string, string> | null
	busy: boolean
}) {
	const { _ } = useLingui()
	const id = `${row.app}-${row.platform}`
	const appName =
		row.app === 'operator' ? _(msg`Operator app`) : _(msg`Customer app`)
	const platformName = row.platform === 'ios' ? _(msg`iOS`) : _(msg`Android`)
	return (
		<Frame className="w-full">
			<FramePanel>
				<Form method="post" className="space-y-4" data-testid={`policy-${id}`}>
					<input type="hidden" name="app" value={row.app} />
					<input type="hidden" name="platform" value={row.platform} />
					<div className="flex items-center justify-between gap-2">
						<h2 className="text-base font-medium">
							{appName} <Badge variant="outline">{platformName}</Badge>
						</h2>
					</div>
					<div className="grid gap-4 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor={`${id}-recommended`}>
								<Trans>Recommended version</Trans>
							</FieldLabel>
							<Input
								id={`${id}-recommended`}
								name="recommendedVersion"
								defaultValue={row.recommendedVersion}
								placeholder="2.1.0"
								inputMode="decimal"
								aria-invalid={errors?.recommendedVersion ? true : undefined}
							/>
							<FieldDescription>
								<Trans>Older builds see a banner they can dismiss.</Trans>
							</FieldDescription>
							{errors?.recommendedVersion ? (
								<FieldError>{errors.recommendedVersion}</FieldError>
							) : null}
						</Field>
						<Field>
							<FieldLabel htmlFor={`${id}-minimum`}>
								<Trans>Minimum version</Trans>
							</FieldLabel>
							<Input
								id={`${id}-minimum`}
								name="minimumVersion"
								defaultValue={row.minimumVersion}
								placeholder="2.0.0"
								inputMode="decimal"
								aria-invalid={errors?.minimumVersion ? true : undefined}
							/>
							<FieldDescription>
								<Trans>
									Older builds are blocked until they update. Leave blank to
									block nothing.
								</Trans>
							</FieldDescription>
							{errors?.minimumVersion ? (
								<FieldError>{errors.minimumVersion}</FieldError>
							) : null}
						</Field>
					</div>
					<Field>
						<FieldLabel htmlFor={`${id}-message`}>
							<Trans>Message</Trans>
						</FieldLabel>
						<Textarea
							id={`${id}-message`}
							name="message"
							defaultValue={row.message}
							maxLength={300}
							rows={2}
							aria-invalid={errors?.message ? true : undefined}
						/>
						{errors?.message ? <FieldError>{errors.message}</FieldError> : null}
					</Field>
					<Field>
						<FieldLabel htmlFor={`${id}-store`}>
							<Trans>Store link</Trans>
						</FieldLabel>
						<Input
							id={`${id}-store`}
							name="storeUrl"
							defaultValue={row.storeUrl}
							placeholder="https://apps.apple.com/app/..."
							inputMode="url"
							aria-invalid={errors?.storeUrl ? true : undefined}
						/>
						{errors?.storeUrl ? (
							<FieldError>{errors.storeUrl}</FieldError>
						) : null}
						{row.app === 'customer' ? (
							<FieldDescription>
								<Trans>
									Branded customer apps open their own store listing (see
									Customer apps), not this link.
								</Trans>
							</FieldDescription>
						) : null}
					</Field>
					<Button type="submit" disabled={busy}>
						<Trans>Save</Trans>
					</Button>
				</Form>
			</FramePanel>
		</Frame>
	)
}

export default function AppVersionsAdminRoute() {
	const { policies } = useLoaderData<typeof loader>()
	const result = useActionData<{
		status: 'success' | 'error'
		app: string
		platform: string
		errors?: Record<string, string>
	}>()
	const navigation = useNavigation()
	const busy = navigation.state !== 'idle'
	return (
		<div className="space-y-6">
			<PageHeader
				title={<Trans>App versions</Trans>}
				description={
					<Trans>
						Ask people to update the operator app and the customer app. A build
						below the recommended version sees a banner; a build below the
						minimum is blocked until it updates. An app that cannot reach us
						carries on.
					</Trans>
				}
			/>
			{result?.status === 'success' ? (
				<p role="status" className="text-sm">
					<Trans>Saved.</Trans>
				</p>
			) : null}
			<div className="space-y-4">
				{policies.map((row) => (
					<PolicyForm
						key={`${row.app}-${row.platform}`}
						row={row}
						busy={busy}
						errors={
							result?.status === 'error' &&
							result.app === row.app &&
							result.platform === row.platform
								? (result.errors ?? null)
								: null
						}
					/>
				))}
			</div>
		</div>
	)
}
