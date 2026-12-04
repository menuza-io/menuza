import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { RETARGET_MIN_AGE_MS } from '@repo/common/broadcast-checks'
import { type CampaignChannel, type CampaignStatus } from '@repo/marketing'
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@repo/ui/alert-dialog'
import { Button } from '@repo/ui/button'
import { Icon } from '@repo/ui/icon'
import { useEffect, useState } from 'react'
import { Link, useFetcher } from 'react-router'
import { toast } from 'sonner'
import { useHasPermission } from '#app/hooks/use-organization-permissions.ts'

export type CampaignActionTarget = {
	id: string
	status: CampaignStatus
	channel?: CampaignChannel
	/** When a Completed broadcast finished (for the re-send wait). */
	finishedAt?: string | Date | null
	/** The re-send of this broadcast, once there is one. */
	retargetedByCampaignId?: string | null
}

/**
 * What an operator can do with a broadcast: edit, duplicate, cancel, delete.
 * Which of them apply follows the status, as tenant-api enforces it (a
 * broadcast that is sending cannot be changed). Needs `update:campaign:any`;
 * people who can only read see nothing.
 */
export function CampaignActions({
	orgSlug,
	campaign,
	onChanged,
}: {
	orgSlug: string
	campaign: CampaignActionTarget
	/** Called after an action that changed the broadcast without leaving the page. */
	onChanged?: () => void
}) {
	const { _ } = useLingui()
	const hasPermission = useHasPermission()
	const fetcher = useFetcher<{
		ok?: boolean
		message?: string
		error?: string
	}>()
	const [confirm, setConfirm] = useState<'cancel' | 'delete' | null>(null)

	const path = `/${orgSlug}/marketing/campaigns/${campaign.id}`
	const busy = fetcher.state !== 'idle'

	useEffect(() => {
		const result = fetcher.data
		if (!result) return
		if (result.ok) {
			if (result.message) toast.success(result.message)
			onChanged?.()
		} else if (result.error) {
			toast.error(result.error)
		}
		setConfirm(null)
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once per answer
	}, [fetcher.data])

	if (!hasPermission('update:campaign:any')) return null

	const editable =
		campaign.status === 'Draft' || campaign.status === 'Scheduled'
	const deletable =
		campaign.status === 'Draft' || campaign.status === 'Cancelled'

	const finishedAt = campaign.finishedAt
		? new Date(campaign.finishedAt).getTime()
		: null
	// A re-send needs a finished email at least 48 hours old; tenant-api
	// enforces the same rules.
	const canRetarget =
		campaign.status === 'Completed' &&
		campaign.channel === 'email' &&
		finishedAt !== null &&
		Date.now() - finishedAt >= RETARGET_MIN_AGE_MS

	const submit = (intent: string) =>
		fetcher.submit({ intent }, { method: 'post', action: path })

	return (
		<>
			<div className="flex flex-wrap items-center gap-2">
				{editable ? (
					<Button
						variant="outline"
						size="sm"
						render={<Link to={`${path}/edit`} />}
					>
						<Icon name="pencil" className="size-3.5" />
						<Trans>Edit</Trans>
					</Button>
				) : null}
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={busy}
					onClick={() => submit('duplicate')}
				>
					<Icon name="copy" className="size-3.5" />
					<Trans>Duplicate</Trans>
				</Button>
				{campaign.retargetedByCampaignId ? (
					<Button
						variant="outline"
						size="sm"
						render={
							<Link
								to={`/${orgSlug}/marketing/campaigns/${campaign.retargetedByCampaignId}`}
							/>
						}
					>
						<Icon name="paper-plane" className="size-3.5" />
						<Trans>View re-send</Trans>
					</Button>
				) : canRetarget ? (
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={busy}
						onClick={() => submit('retarget')}
					>
						<Icon name="paper-plane" className="size-3.5" />
						<Trans>Re-send to non-openers</Trans>
					</Button>
				) : null}
				{editable ? (
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={busy}
						onClick={() => setConfirm('cancel')}
					>
						<Icon name="ban" className="size-3.5" />
						<Trans>Cancel</Trans>
					</Button>
				) : null}
				{deletable ? (
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="text-destructive"
						disabled={busy}
						onClick={() => setConfirm('delete')}
					>
						<Icon name="trash-2" className="size-3.5" />
						<Trans>Delete</Trans>
					</Button>
				) : null}
			</div>

			<AlertDialog
				open={confirm !== null}
				onOpenChange={(open) => !open && setConfirm(null)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{confirm === 'delete' ? (
								<Trans>Delete this broadcast?</Trans>
							) : (
								<Trans>Cancel this broadcast?</Trans>
							)}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{confirm === 'delete' ? (
								<Trans>
									It is removed for good. A broadcast that was already sent
									cannot be deleted.
								</Trans>
							) : (
								<Trans>
									It will not be sent. You can still duplicate it later.
								</Trans>
							)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>
							<Trans>Keep it</Trans>
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={busy}
							onClick={() => submit(confirm ?? '')}
						>
							{confirm === 'delete' ? (
								<Trans>Delete</Trans>
							) : (
								<Trans>Cancel broadcast</Trans>
							)}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	)
}
