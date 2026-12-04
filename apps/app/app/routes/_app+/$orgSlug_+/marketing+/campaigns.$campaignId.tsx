import { i18n, type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { CampaignDetailView, type CampaignDetail } from '@repo/marketing'
import { Skeleton } from '@repo/ui/skeleton'
import { useCallback, useEffect, useState } from 'react'
import {
	data,
	redirect,
	type ActionFunctionArgs,
	useLoaderData,
	type LoaderFunctionArgs,
} from 'react-router'
import { CampaignActions } from '#app/components/marketing/campaign-actions.tsx'
import { useLoaderToken } from '#app/hooks/use-loader-token.ts'
import { type BreadcrumbHandle } from '#app/utils/breadcrumb.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'

export const handle: BreadcrumbHandle<Awaited<ReturnType<typeof loader>>> = {
	breadcrumb: (data) => data.name ?? undefined,
}

/**
 * The recipient list holds customer names, emails and phones, which live in
 * the organization's region. The App server only reads the campaign summary
 * (id and name, no recipients) for the breadcrumb; the browser reads the
 * campaign and its recipients from tenant-api directly with the Marketing
 * token (docs/tenant-data-residency.md).
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const campaignId = params.campaignId || ''
	const { orgId, jwt, tenantApiUrl, fetchTenant } =
		await getOperatorTenantClient(request, orgSlug, { area: 'marketing' })

	await requireUserWithOrganizationPermission(
		request,
		orgId,
		ORG_PERMISSIONS.READ_CAMPAIGN_ANY,
	)

	let name: string | null = null
	const res = await fetchTenant(
		`/operator/marketing/campaigns/${encodeURIComponent(campaignId)}/summary`,
	).catch(() => null)
	if (res?.ok) {
		const data = (await res.json()) as {
			campaign?: { name?: string }
		}
		name = data.campaign?.name ?? null
	}

	return { orgSlug, jwt, tenantApiUrl, campaignId, name }
}

const ACTION_ERRORS: Record<string, MessageDescriptor> = {
	campaign_already_sending: msg`It is already sending, so it can no longer be changed.`,
	campaign_not_editable: msg`This broadcast can no longer be edited.`,
	campaign_not_cancellable: msg`Only a draft or scheduled broadcast can be cancelled.`,
	campaign_not_deletable: msg`Only a draft or cancelled broadcast can be deleted.`,
	not_found: msg`That broadcast no longer exists.`,
	retarget_too_early: msg`A re-send is available 48 hours after the broadcast finished.`,
	already_retargeted: msg`This broadcast already has a re-send.`,
	retarget_not_supported: msg`Only emails can be re-sent to people who did not open them.`,
	campaign_not_completed: msg`Only a finished broadcast can be re-sent.`,
	retarget_no_open_data: msg`Open tracking is not available, so a re-send to non-openers cannot be made.`,
}

/**
 * Cancel, delete and duplicate carry only the broadcast's id and status, never
 * a recipient, so the App server may make these calls on the operator's behalf.
 */
export async function action({ request, params }: ActionFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const campaignId = params.campaignId || ''
	const { orgId, fetchTenant } = await getOperatorTenantClient(
		request,
		orgSlug,
		{ canUpdate: true, canDelete: true },
	)
	await requireUserWithOrganizationPermission(
		request,
		orgId,
		ORG_PERMISSIONS.UPDATE_CAMPAIGN_ANY,
	)

	const intent = String((await request.formData()).get('intent') ?? '')
	const refused = async (res: Response) => {
		const body = (await res.json().catch(() => ({}))) as { error?: string }
		const known = body.error ? ACTION_ERRORS[body.error] : undefined
		return data(
			{
				ok: false as const,
				error: i18n._(known ?? msg`Something went wrong. Try again.`),
			},
			{ status: res.status >= 400 ? res.status : 400 },
		)
	}

	switch (intent) {
		case 'cancel': {
			const res = await fetchTenant(
				`/operator/marketing/campaigns/${encodeURIComponent(campaignId)}/cancel`,
				{ method: 'POST' },
			)
			return res.ok
				? { ok: true as const, message: i18n._(msg`Broadcast cancelled`) }
				: refused(res)
		}
		case 'delete': {
			const res = await fetchTenant(
				`/operator/marketing/campaigns/${encodeURIComponent(campaignId)}`,
				{ method: 'DELETE' },
			)
			return res.ok ? redirect(`/${orgSlug}/marketing/campaigns`) : refused(res)
		}
		case 'duplicate': {
			const res = await fetchTenant(
				`/operator/marketing/campaigns/${encodeURIComponent(campaignId)}/duplicate`,
				{ method: 'POST' },
			)
			if (!res.ok) return refused(res)
			const { campaignId: draftId } = (await res.json()) as {
				campaignId: string
			}
			return redirect(`/${orgSlug}/marketing/campaigns/${draftId}/edit`)
		}
		case 'retarget': {
			const res = await fetchTenant(
				`/operator/marketing/campaigns/${encodeURIComponent(campaignId)}/retarget`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: '{}',
				},
			)
			if (!res.ok) return refused(res)
			const { campaignId: draftId } = (await res.json()) as {
				campaignId: string
			}
			return redirect(`/${orgSlug}/marketing/campaigns/${draftId}/edit`)
		}
		default:
			return data(
				{
					ok: false as const,
					error: i18n._(msg`Something went wrong. Try again.`),
				},
				{ status: 400 },
			)
	}
}

type CampaignState =
	| { status: 'loading' }
	| { status: 'not_found' }
	| { status: 'failed' }
	| { status: 'ready'; campaign: CampaignDetail }

export default function CampaignDetailRoute() {
	const { _ } = useLingui()
	const { orgSlug, jwt, tenantApiUrl, campaignId } =
		useLoaderData<typeof loader>()
	const { token, refreshIfExpired, reloadKey } = useLoaderToken(jwt)
	const [state, setState] = useState<CampaignState>({ status: 'loading' })
	// An action (cancel) changed the broadcast: read it again, keeping what is
	// on screen until the new one arrives.
	const [changed, setChanged] = useState(0)
	const onChanged = useCallback(() => setChanged((value) => value + 1), [])

	// Keyed on the campaign, not on the token: a loader revalidation signs a
	// new token and must not blank the page or download the recipients again.
	// A 401 on an expired token asks the loader for a new one, and `reloadKey`
	// fetches again once it arrives, keeping what is on screen.
	useEffect(() => {
		const controller = new AbortController()
		async function load() {
			const used = token()
			try {
				const res = await fetch(
					`${tenantApiUrl}/operator/marketing/campaigns/${encodeURIComponent(campaignId)}`,
					{
						headers: { Authorization: `Bearer ${used}` },
						signal: controller.signal,
					},
				)
				if (res.status === 401 && refreshIfExpired(used)) return
				if (!res.ok) {
					setState({ status: res.status === 404 ? 'not_found' : 'failed' })
					return
				}
				const data = (await res.json()) as {
					campaign?: CampaignDetail
				}
				if (!data.campaign) {
					setState({ status: 'not_found' })
					return
				}
				setState({ status: 'ready', campaign: data.campaign })
			} catch {
				if (!controller.signal.aborted) setState({ status: 'failed' })
			}
		}
		void load()
		return () => controller.abort()
	}, [tenantApiUrl, campaignId, reloadKey, changed, token, refreshIfExpired])

	// Another campaign: show the skeleton, not the previous one's recipients.
	const [shownCampaignId, setShownCampaignId] = useState(campaignId)
	if (shownCampaignId !== campaignId) {
		setShownCampaignId(campaignId)
		setState({ status: 'loading' })
	}

	if (state.status === 'loading') {
		return (
			<div className="space-y-4" role="status" aria-busy="true">
				<span className="sr-only">{_(msg`Loading broadcast…`)}</span>
				<Skeleton className="h-8 w-64" aria-hidden />
				<Skeleton className="h-32 w-full rounded-lg" aria-hidden />
				<Skeleton className="h-48 w-full rounded-lg" aria-hidden />
			</div>
		)
	}

	if (state.status !== 'ready') {
		return (
			<p role="alert" className="text-destructive text-sm">
				{state.status === 'not_found'
					? _(msg`Broadcast not found`)
					: _(msg`Failed to load broadcast`)}
			</p>
		)
	}

	return (
		<CampaignDetailView
			campaign={state.campaign}
			actions={
				<CampaignActions
					orgSlug={orgSlug}
					campaign={{
						id: state.campaign.id,
						status: state.campaign.status,
						channel: state.campaign.channel,
						finishedAt: state.campaign.finishedAt ?? null,
						retargetedByCampaignId:
							state.campaign.retargetedByCampaignId ?? null,
					}}
					onChanged={onChanged}
				/>
			}
		/>
	)
}
