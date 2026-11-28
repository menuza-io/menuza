import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { PageHeader } from '@repo/ui/page-header'
import { Link, useLoaderData } from 'react-router'
import { detailLoader } from './assistant-feedback.server.ts'
import { useReasonLabels } from './assistant-feedback.tsx'

export { detailLoader as loader }

/**
 * One rated exchange and the other rated answers of the same conversation
 * (#321). Text is masked: a guest's name, number or email never shows here.
 */
export default function AssistantFeedbackDetailRoute() {
	const { feedback, conversation } = useLoaderData<typeof detailLoader>()
	const { i18n } = useLingui()
	const reasonLabels = useReasonLabels()
	const date = (iso: string) =>
		new Intl.DateTimeFormat(i18n.locale, {
			dateStyle: 'medium',
			timeStyle: 'short',
		}).format(new Date(iso))
	return (
		<div className="space-y-6">
			<PageHeader
				title={<Trans>Rated conversation</Trans>}
				description={`${feedback.organizationName} · ${date(feedback.createdAt)}`}
				actions={
					<Button variant="outline" render={<Link to="/assistant-feedback" />}>
						<Trans>Back to feedback</Trans>
					</Button>
				}
			/>
			<ol className="flex flex-col gap-4">
				{conversation.map((entry) => (
					<li
						key={entry.id}
						data-testid="conversation-entry"
						className={`flex flex-col gap-2 rounded-xl border p-4 ${entry.id === feedback.id ? 'border-primary' : ''}`}
					>
						<div className="flex flex-wrap items-center gap-2">
							<Badge
								variant={entry.rating === 'up' ? 'secondary' : 'destructive'}
							>
								{entry.rating === 'up' ? (
									<Trans>Thumbs up</Trans>
								) : (
									<Trans>Thumbs down</Trans>
								)}
							</Badge>
							{entry.reasons.map((reason) => (
								<Badge key={reason} variant="outline">
									{reasonLabels[reason]}
								</Badge>
							))}
							{entry.tools.map((tool) => (
								<Badge key={tool} variant="outline">
									{tool}
								</Badge>
							))}
						</div>
						<div className="bg-muted self-end rounded-2xl px-3 py-2 text-sm wrap-anywhere whitespace-pre-wrap">
							{entry.question}
						</div>
						<div className="text-sm wrap-anywhere whitespace-pre-wrap">
							{entry.answer}
						</div>
						{entry.note ? (
							<p className="text-muted-foreground text-xs wrap-anywhere whitespace-pre-wrap">
								{entry.note}
							</p>
						) : null}
					</li>
				))}
			</ol>
		</div>
	)
}
