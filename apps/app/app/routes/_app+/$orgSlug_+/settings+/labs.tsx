import { Trans } from '@lingui/macro'
import { requireUserId, userHasOrganizationPermission } from '@repo/auth'
import { AnnotatedLayout, AnnotatedSection } from '@repo/ui/annotated-layout'
import { Badge } from '@repo/ui/badge'
import { Card, CardContent } from '@repo/ui/card'
import { Switch } from '@repo/ui/switch'
import {
	data,
	useFetcher,
	useLoaderData,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
} from 'react-router'
import {
	LABS_STATUS,
	listLabs,
	loadLabsOrganization,
	setLabsPreview,
	type LabsItem,
} from '#app/utils/labs/labs.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'

/**
 * Settings, Labs (#322): the preview features Menuza chose to offer, each with
 * what it does, what is unfinished and a switch. An organization-wide preview
 * needs an owner or admin; a personal one any member. Only flags Admin marked
 * for Labs can be changed here, and never payments, billing or data residency.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
	})
	const labsOrganization = await loadLabsOrganization(organization.id)
	if (!labsOrganization) throw new Response('Not Found', { status: 404 })
	const canManageOrganization = await userHasOrganizationPermission(
		userId,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	const items = await listLabs({
		organization: labsOrganization,
		userId,
		canManageOrganization,
	})
	return { items, canManageOrganization }
}

export async function action({ request, params }: ActionFunctionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
	})
	const form = await request.formData()
	const flag = form.get('flag')
	const enabled = form.get('enabled')
	if (
		form.get('intent') !== 'set' ||
		typeof flag !== 'string' ||
		(enabled !== 'true' && enabled !== 'false')
	) {
		return data({ error: 'invalid_request' }, { status: 400 })
	}
	const labsOrganization = await loadLabsOrganization(organization.id)
	if (!labsOrganization) throw new Response('Not Found', { status: 404 })
	const canManageOrganization = await userHasOrganizationPermission(
		userId,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	const result = await setLabsPreview({
		organization: labsOrganization,
		userId,
		flag,
		enabled: enabled === 'true',
		canManageOrganization,
		request,
	})
	if (!result.ok) {
		return data(
			{ error: result.refusal, flag },
			{ status: LABS_STATUS[result.refusal] },
		)
	}
	return { ok: true, flag, enabled: result.enabled }
}

function LabsRow({
	item,
	onToggle,
	pending,
}: {
	item: LabsItem
	onToggle: (flag: string, enabled: boolean) => void
	pending: boolean
}) {
	const unfinished = item.unfinished
	return (
		<Card data-preview={item.key} data-state={item.on ? 'on' : 'off'}>
			<CardContent className="flex flex-col gap-3 p-5">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="flex min-w-0 flex-col gap-1">
						<div className="flex flex-wrap items-center gap-2">
							<h3 className="text-base font-medium">{item.title}</h3>
							<Badge variant="secondary">
								<Trans>Preview</Trans>
							</Badge>
							{item.scope === 'member' ? (
								<Badge variant="outline">
									<Trans>Just for you</Trans>
								</Badge>
							) : (
								<Badge variant="outline">
									<Trans>Whole restaurant</Trans>
								</Badge>
							)}
							{item.setByMenuza ? (
								<Badge variant="outline">
									<Trans>Set by Menuza</Trans>
								</Badge>
							) : null}
							{item.withdrawn ? (
								<Badge variant="outline">
									<Trans>Ended</Trans>
								</Badge>
							) : null}
						</div>
						<p className="text-sm text-pretty">{item.description}</p>
						{item.unfinished ? (
							<p className="text-muted-foreground text-sm text-pretty">
								<Trans>Still unfinished: {unfinished}</Trans>
							</p>
						) : null}
						{item.withdrawn ? (
							<p className="text-sm" data-testid="withdrawn-note">
								{item.withdrawnNotice ?? (
									<Trans>
										We ended this preview and turned it off. Everything you
										entered is kept.
									</Trans>
								)}
							</p>
						) : null}
					</div>
					{item.withdrawn ? null : (
						<Switch
							aria-label={item.title}
							checked={item.on}
							disabled={!item.canSwitch || item.setByMenuza || pending}
							onCheckedChange={(checked) => onToggle(item.key, checked)}
							data-testid={`labs-${item.key}`}
						/>
					)}
				</div>
				{!item.canSwitch && !item.withdrawn ? (
					<p className="text-muted-foreground text-sm">
						<Trans>Ask an owner or admin to turn this on.</Trans>
					</p>
				) : null}
			</CardContent>
		</Card>
	)
}

export default function LabsSettings() {
	const { items } = useLoaderData<typeof loader>()
	const fetcher = useFetcher<typeof action>()
	const pendingFlag =
		fetcher.state !== 'idle'
			? (fetcher.formData?.get('flag') as string | null)
			: null
	const refusal =
		fetcher.data && 'error' in fetcher.data ? fetcher.data.error : null
	return (
		<AnnotatedLayout>
			<AnnotatedSection
				title={<Trans>Labs</Trans>}
				description={
					<Trans>
						Try features we are still building. Turn one off any time: it hides
						and keeps what you entered.
					</Trans>
				}
			>
				<div className="flex flex-col gap-4">
					{refusal ? (
						<p role="alert" className="text-destructive text-sm">
							{refusal === 'forbidden' ? (
								<Trans>Only an owner or admin can change this one.</Trans>
							) : refusal === 'set_by_menuza' ? (
								<Trans>Menuza controls this one for your restaurant.</Trans>
							) : (
								<Trans>That preview is not available.</Trans>
							)}
						</p>
					) : null}
					{items.length === 0 ? (
						<p
							className="text-muted-foreground text-sm"
							data-testid="labs-empty"
						>
							<Trans>No previews are offered right now.</Trans>
						</p>
					) : (
						items.map((item) => (
							<LabsRow
								key={item.key}
								item={item}
								pending={pendingFlag === item.key}
								onToggle={(flag, enabled) =>
									void fetcher.submit(
										{ intent: 'set', flag, enabled: String(enabled) },
										{ method: 'post' },
									)
								}
							/>
						))
					)}
				</div>
			</AnnotatedSection>
		</AnnotatedLayout>
	)
}
