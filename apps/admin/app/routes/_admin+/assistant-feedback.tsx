import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	ASSISTANT_DOWN_REASONS,
	type AssistantDownReason,
	NO_TOOL,
} from '@repo/common/assistant-feedback'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Frame } from '@repo/ui/frame'
import { PageHeader } from '@repo/ui/page-header'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@repo/ui/table'
import { Form, Link, useLoaderData } from 'react-router'
import { loader } from './assistant-feedback.server.ts'

export { loader }

export function useReasonLabels() {
	const { _ } = useLingui()
	const labels: Record<AssistantDownReason, string> = {
		wrong_information: _(msg`Wrong information`),
		wrong_action: _(msg`Did the wrong thing`),
		wrong_location: _(msg`Wrong location`),
		too_slow: _(msg`Too slow`),
		did_not_understand: _(msg`Did not understand`),
		other: _(msg`Other`),
	}
	return labels
}

export default function AssistantFeedbackAdminRoute() {
	const { filters, rows, rates, tools } = useLoaderData<typeof loader>()
	const { _, i18n } = useLingui()
	const reasonLabels = useReasonLabels()
	const date = (iso: string) =>
		new Intl.DateTimeFormat(i18n.locale, {
			dateStyle: 'medium',
			timeStyle: 'short',
		}).format(new Date(iso))
	const percent = (value: number) =>
		new Intl.NumberFormat(i18n.locale, {
			style: 'percent',
			maximumFractionDigits: 0,
		}).format(value)
	const toolLabel = (tool: string) =>
		tool === NO_TOOL ? _(msg`No tool`) : tool

	return (
		<div className="space-y-8">
			<PageHeader
				title={<Trans>Assistant feedback</Trans>}
				description={
					<Trans>
						Thumbs members gave the AI assistant's answers. Conversations can
						hold restaurant data: emails, phone numbers and guest details from
						tool results are hidden here.
					</Trans>
				}
			/>

			<section aria-labelledby="helpful-heading" className="space-y-3">
				<h2 id="helpful-heading" className="text-sm font-medium">
					<Trans>Helpful rate per tool, last 7 days</Trans>
				</h2>
				{rates.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						<Trans>No answers were rated in the last 7 days.</Trans>
					</p>
				) : (
					<Frame className="w-full">
						<Table variant="card">
							<TableHeader>
								<TableRow>
									<TableHead>
										<Trans>Tool</Trans>
									</TableHead>
									<TableHead className="text-end">
										<Trans>Thumbs up</Trans>
									</TableHead>
									<TableHead className="text-end">
										<Trans>Thumbs down</Trans>
									</TableHead>
									<TableHead className="text-end">
										<Trans>Helpful</Trans>
									</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{rates.map((rate) => (
									<TableRow key={rate.tool} data-testid="tool-rate-row">
										<TableCell className="font-medium">
											{toolLabel(rate.tool)}
										</TableCell>
										<TableCell className="text-end tabular-nums">
											{rate.up}
										</TableCell>
										<TableCell className="text-end tabular-nums">
											{rate.down}
										</TableCell>
										<TableCell className="text-end tabular-nums">
											{percent(rate.helpfulRate)}
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</Frame>
				)}
			</section>

			<section aria-labelledby="ratings-heading" className="space-y-3">
				<h2 id="ratings-heading" className="text-sm font-medium">
					<Trans>Ratings</Trans>
				</h2>
				<Form method="get" className="flex flex-wrap items-end gap-3">
					<label className="flex flex-col gap-1 text-xs font-medium">
						<Trans>Rating</Trans>
						<select
							name="rating"
							defaultValue={filters.rating ?? ''}
							className="bg-card h-9 rounded-md border px-2 text-sm"
						>
							<option value="">{_(msg`All`)}</option>
							<option value="up">{_(msg`Thumbs up`)}</option>
							<option value="down">{_(msg`Thumbs down`)}</option>
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium">
						<Trans>Reason</Trans>
						<select
							name="reason"
							defaultValue={filters.reason ?? ''}
							className="bg-card h-9 rounded-md border px-2 text-sm"
						>
							<option value="">{_(msg`All`)}</option>
							{ASSISTANT_DOWN_REASONS.map((reason) => (
								<option key={reason} value={reason}>
									{reasonLabels[reason]}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium">
						<Trans>Tool</Trans>
						<select
							name="tool"
							defaultValue={filters.tool ?? ''}
							className="bg-card h-9 rounded-md border px-2 text-sm"
						>
							<option value="">{_(msg`All`)}</option>
							{tools.map((tool) => (
								<option key={tool} value={tool}>
									{tool}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1 text-xs font-medium">
						<Trans>Days</Trans>
						<select
							name="days"
							defaultValue={String(filters.days)}
							className="bg-card h-9 rounded-md border px-2 text-sm"
						>
							{[7, 30, 90, 365].map((days) => (
								<option key={days} value={days}>
									{days}
								</option>
							))}
						</select>
					</label>
					<Button type="submit" size="sm">
						<Trans>Filter</Trans>
					</Button>
				</Form>

				{rows.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						<Trans>No feedback matches.</Trans>
					</p>
				) : (
					<Frame className="w-full">
						<Table variant="card">
							<TableHeader>
								<TableRow>
									<TableHead>
										<Trans>Answer</Trans>
									</TableHead>
									<TableHead>
										<Trans>Rating</Trans>
									</TableHead>
									<TableHead>
										<Trans>Tools</Trans>
									</TableHead>
									<TableHead />
								</TableRow>
							</TableHeader>
							<TableBody>
								{rows.map((row) => (
									<TableRow key={row.id} data-testid="feedback-row">
										<TableCell className="max-w-md">
											<div className="text-xs font-medium">
												{row.organizationName}
											</div>
											<div className="text-muted-foreground text-xs">
												{date(row.createdAt)}
											</div>
											<div className="mt-1 text-sm wrap-anywhere">
												{row.question}
											</div>
											<div className="text-muted-foreground text-xs wrap-anywhere">
												{row.answer}
											</div>
										</TableCell>
										<TableCell className="max-w-xs">
											<Badge
												variant={
													row.rating === 'up' ? 'secondary' : 'destructive'
												}
											>
												{row.rating === 'up' ? (
													<Trans>Thumbs up</Trans>
												) : (
													<Trans>Thumbs down</Trans>
												)}
											</Badge>
											{row.reasons.length ? (
												<div className="text-muted-foreground mt-1 text-xs">
													{row.reasons
														.map((reason) => reasonLabels[reason])
														.join(' · ')}
												</div>
											) : null}
											{row.note ? (
												<div className="mt-1 text-xs wrap-anywhere whitespace-pre-wrap">
													{row.note}
												</div>
											) : null}
										</TableCell>
										<TableCell className="text-xs">
											{row.tools.length ? row.tools.join(', ') : '—'}
										</TableCell>
										<TableCell>
											<Button
												size="sm"
												variant="outline"
												render={<Link to={`/assistant-feedback/${row.id}`} />}
											>
												<Trans>Open conversation</Trans>
											</Button>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</Frame>
				)}
			</section>
		</div>
	)
}
