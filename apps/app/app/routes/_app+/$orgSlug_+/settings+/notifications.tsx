import {
	ORG_PERMISSIONS,
	requireUserId,
	userHasOrganizationPermission,
} from '@repo/auth'
import { STAFFING_PERMISSIONS } from '@repo/staffing'
import { AnnotatedLayout, AnnotatedSection } from '@repo/ui/annotated-layout'
import { useLoaderData, type LoaderFunctionArgs } from 'react-router'
import { GeneralErrorBoundary } from '#app/components/error-boundary.tsx'
import { NotificationPreferencesCard } from '#app/components/settings/cards/notification-preferences-card.tsx'
import { ReportEmailsCard } from '#app/components/settings/cards/report-emails-card.tsx'
import { resolveDomainAlertRecipients } from '#app/utils/domains/recipients.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { listMemberReportEmails } from '#app/utils/reports/schedules.server.ts'
import {
	isStaffingFeatureEnabled,
	userHasStaffingPermission,
} from '#app/utils/staffing/access.server.ts'

export async function loader({ request, params }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const org = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
	})
	// Time clock alerts are offered only where they can arrive: the time clock
	// flag is on and this member can read timesheets (what the alerts open).
	const showStaffingAlerts =
		(await isStaffingFeatureEnabled(org.id, 'timeclock')) &&
		(await userHasStaffingPermission(
			userId,
			org.id,
			STAFFING_PERMISSIONS.READ_TIMESHEET,
		))
	// A published schedule is offered where scheduling is on and the member can
	// read the schedule it opens.
	const showScheduleAlerts =
		(await isStaffingFeatureEnabled(org.id, 'scheduling')) &&
		(await userHasStaffingPermission(
			userId,
			org.id,
			STAFFING_PERMISSIONS.READ_SCHEDULE,
		))
	// New applicants are offered where hiring is on and the member can read the
	// applicants they open.
	const showHiringAlerts =
		(await isStaffingFeatureEnabled(org.id, 'hiring')) &&
		(await userHasStaffingPermission(
			userId,
			org.id,
			STAFFING_PERMISSIONS.READ_HIRING,
		))
	const showFormAlerts = await userHasOrganizationPermission(
		userId,
		org.id,
		ORG_PERMISSIONS.READ_WEBSITE_ANY,
	)
	const showSsoAlerts = (await resolveDomainAlertRecipients(org.id)).some(
		(recipient) => recipient.userId === userId,
	)
	const reportEmails = await listMemberReportEmails({
		userId,
		organizationId: org.id,
	})
	return {
		organizationId: org.id,
		orgSlug: org.slug,
		reportEmails,
		showStaffingAlerts,
		showScheduleAlerts,
		showHiringAlerts,
		showFormAlerts,
		showSsoAlerts,
	}
}

export default function NotificationSettings() {
	const {
		organizationId,
		orgSlug,
		reportEmails,
		showStaffingAlerts,
		showScheduleAlerts,
		showHiringAlerts,
		showFormAlerts,
		showSsoAlerts,
	} = useLoaderData<typeof loader>()
	return (
		<AnnotatedLayout>
			<AnnotatedSection>
				<NotificationPreferencesCard
					organizationId={organizationId}
					showStaffingAlerts={showStaffingAlerts}
					showScheduleAlerts={showScheduleAlerts}
					showHiringAlerts={showHiringAlerts}
					showFormAlerts={showFormAlerts}
					showSsoAlerts={showSsoAlerts}
				/>
			</AnnotatedSection>
			{reportEmails.length > 0 ? (
				<AnnotatedSection>
					<ReportEmailsCard orgSlug={orgSlug} schedules={reportEmails} />
				</AnnotatedSection>
			) : null}
		</AnnotatedLayout>
	)
}

export function ErrorBoundary() {
	return <GeneralErrorBoundary />
}
