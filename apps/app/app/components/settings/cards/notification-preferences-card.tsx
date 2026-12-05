import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { STAFFING_NOTIFICATION_WORKFLOWS } from '@repo/staffing'
import { Badge } from '@repo/ui/badge'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import { Icon, type IconName } from '@repo/ui/icon'
import { Separator } from '@repo/ui/separator'
import { Switch } from '@repo/ui/switch'
import React, { useEffect, useId, useRef } from 'react'
import { useFetcher } from 'react-router'
import { HoneypotInputs } from 'remix-utils/honeypot/react'

const channelIcons: Record<string, IconName> = {
	email: 'mail',
	inApp: 'bell',
	push: 'smartphone',
}

function getChannelLabel(channel: string, _: (msg: any) => string): string {
	const labels: Record<string, any> = {
		email: msg`Email`,
		inApp: msg`In-App`,
		push: msg`Phone push`,
	}
	return _(labels[channel]) || channel
}

function getWorkflowLabel(
	workflowName: string,
	_: (msg: any) => string,
): string {
	const labels: Record<string, any> = {
		'comment-mention-workflow': msg`Notifications when you are mentioned in a comment`,
		'note-comment-workflow': msg`Notifications when someone comments on your notes`,
		'staffing-attendance-workflow': msg`Time clock: someone has not clocked in or forgot to clock out`,
		'staffing-overtime-workflow': msg`Time clock: someone is close to overtime or has reached it`,
		'staffing-schedule-workflow': msg`Schedule: a week was published`,
		'staffing-hiring-workflow': msg`Hiring: someone applied for a job`,
		'form-response-workflow': msg`Website forms: a form got a new response`,
		'sso-failure-workflow': msg`Single sign-on: repeated sign-in failures`,
	}
	return labels[workflowName] ? _(labels[workflowName]) : workflowName
}

function getChannelIcon(channel: string): IconName {
	return channelIcons[channel] ?? 'bell'
}

type Preference = {
	workflow: string
	email: boolean
	inApp: boolean
	push: boolean
}

// Workflows whose notifications also go to the operator phone app.
const PUSH_WORKFLOWS = new Set([
	'comment-mention-workflow',
	'note-comment-workflow',
	'form-response-workflow',
	'sso-failure-workflow',
	'staffing-attendance-workflow',
	'staffing-overtime-workflow',
	'staffing-schedule-workflow',
	'staffing-hiring-workflow',
])

// Workflows configuration
const workflows = [
	{
		id: 'comment-mention-workflow',
		name: 'comment-mention-workflow',
		critical: false,
	},
	{
		id: 'note-comment-workflow',
		name: 'note-comment-workflow',
		critical: false,
	},
]

const ssoWorkflows = [
	{
		id: 'sso-failure-workflow',
		name: 'sso-failure-workflow',
		critical: false,
	},
]

// Time clock alerts: only offered to members who can actually receive them
// (staffing time clock is on and they can read timesheets), so nobody sees a
// switch that does nothing.
const staffingWorkflows = STAFFING_NOTIFICATION_WORKFLOWS.filter(
	(id) =>
		id !== 'staffing-schedule-workflow' && id !== 'staffing-hiring-workflow',
).map((id) => ({
	id,
	name: id,
	critical: false,
}))
// Schedule alerts are offered on their own: scheduling is on and the member can
// read the schedule.
const scheduleWorkflows = [
	{
		id: 'staffing-schedule-workflow',
		name: 'staffing-schedule-workflow',
		critical: false,
	},
]

// Applicant alerts are offered where hiring is on and the member can read the
// applicants they open.
const hiringWorkflows = [
	{
		id: 'staffing-hiring-workflow',
		name: 'staffing-hiring-workflow',
		critical: false,
	},
]

// Form response alerts are offered to members who can read website forms, the
// people the alerts are sent to (#142).
const formWorkflows = [
	{
		id: 'form-response-workflow',
		name: 'form-response-workflow',
		critical: false,
	},
]

interface ChannelSwitchListProps {
	preference: Preference
	// Id of the workflow heading, so each switch is named "<channel> <workflow>".
	headingId: string
	isUpdating: boolean
	onUpdate: (workflow: string, channel: string, enabled: boolean) => void
	disabled: boolean
}

function ChannelSwitchList({
	preference,
	headingId,
	isUpdating,
	onUpdate,
	disabled,
}: ChannelSwitchListProps) {
	const { _ } = useLingui()
	const channels = PUSH_WORKFLOWS.has(preference.workflow)
		? (['email', 'inApp', 'push'] as const)
		: (['email', 'inApp'] as const)
	return (
		<div className="grid gap-1 sm:pl-4">
			{channels.map((channel) => (
				<div
					key={channel}
					className="flex items-center justify-between gap-3 py-2"
				>
					<div className="flex min-w-0 items-center gap-3">
						<Icon
							name={getChannelIcon(channel)}
							className="text-muted-foreground h-4 w-4 shrink-0"
						/>
						<span
							id={`${headingId}-${channel}`}
							className="text-sm font-medium"
						>
							{getChannelLabel(channel, _)}
						</span>
					</div>
					<Switch
						aria-labelledby={`${headingId}-${channel} ${headingId}`}
						checked={preference[channel]}
						onCheckedChange={(checked) =>
							onUpdate(preference.workflow, channel, checked)
						}
						disabled={disabled || isUpdating}
					/>
				</div>
			))}
		</div>
	)
}

function WorkflowPreferenceRow({
	organizationId,
	workflow,
	serverPref,
	isLast,
}: {
	organizationId: string
	workflow: (typeof workflows)[0]
	serverPref: Preference
	isLast: boolean
}) {
	const { _ } = useLingui()
	const fetcher = useFetcher()
	const formRef = useRef<HTMLFormElement>(null)
	const headingId = useId()

	const isUpdating = fetcher.state !== 'idle'

	// Optimistic UI updates
	const pref = { ...serverPref }
	if (isUpdating && fetcher.formData) {
		const formChannel = fetcher.formData.get('channel') as
			'email' | 'inApp' | 'push'
		const formEnabled = fetcher.formData.get('enabled') === 'true'
		if (formChannel) {
			pref[formChannel] = formEnabled
		}
	}

	const updatePreference = (
		workflowId: string,
		channel: string,
		enabled: boolean,
	) => {
		const formData = new FormData(formRef.current!)
		formData.set('organizationId', organizationId)
		formData.set('workflow', workflowId)
		formData.set('channel', channel)
		formData.set('enabled', String(enabled))

		void fetcher.submit(formData, {
			method: 'POST',
			action: '/api/notifications/preferences',
		})
	}

	return (
		<div className="space-y-2">
			<form ref={formRef} className="hidden">
				<HoneypotInputs />
			</form>
			<div className="flex flex-wrap items-center gap-2">
				<Icon name="cog" className="h-4 w-4 shrink-0" />
				<h3 id={headingId} className="text-base font-medium">
					{getWorkflowLabel(workflow.name, _)}
				</h3>
				{workflow.critical && (
					<Badge variant="destructive" className="text-xs">
						<Trans>Critical</Trans>
					</Badge>
				)}
			</div>
			<ChannelSwitchList
				preference={pref}
				headingId={headingId}
				isUpdating={isUpdating}
				onUpdate={updatePreference}
				disabled={workflow.critical}
			/>
			{!isLast && <Separator />}
		</div>
	)
}

export function NotificationPreferencesCard({
	organizationId,
	showStaffingAlerts = false,
	showScheduleAlerts = false,
	showHiringAlerts = false,
	showFormAlerts = false,
	showSsoAlerts = false,
}: {
	organizationId: string
	showStaffingAlerts?: boolean
	showScheduleAlerts?: boolean
	showHiringAlerts?: boolean
	showFormAlerts?: boolean
	showSsoAlerts?: boolean
}) {
	const fetcher = useFetcher<{ preferences: Preference[] }>()

	useEffect(() => {
		if (fetcher.state === 'idle' && !fetcher.data) {
			void fetcher.load(
				`/api/notifications/preferences?organizationId=${organizationId}`,
			)
		}
	}, [fetcher, organizationId])

	const preferences = fetcher.data?.preferences || []
	const visibleWorkflows = [
		...workflows,
		...(showStaffingAlerts ? staffingWorkflows : []),
		...(showScheduleAlerts ? scheduleWorkflows : []),
		...(showHiringAlerts ? hiringWorkflows : []),
		...(showFormAlerts ? formWorkflows : []),
		...(showSsoAlerts ? ssoWorkflows : []),
	]

	const getPreference = (workflowId: string): Preference => {
		const pref = preferences.find((p) => p.workflow === workflowId)
		return (
			pref || { workflow: workflowId, email: true, inApp: true, push: true }
		)
	}

	return (
		<Card className="w-full">
			<CardHeader>
				<CardTitle>
					<Trans>Notification Preferences</Trans>
				</CardTitle>
				<CardDescription>
					<Trans>
						Manage your notification settings for different channels and
						workflows.
					</Trans>
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-6">
				{visibleWorkflows.map((workflow, index) => {
					const serverPref = getPreference(workflow.id)

					return (
						<WorkflowPreferenceRow
							key={workflow.id}
							organizationId={organizationId}
							workflow={workflow}
							serverPref={serverPref}
							isLast={index === visibleWorkflows.length - 1}
						/>
					)
				})}
			</CardContent>
		</Card>
	)
}
