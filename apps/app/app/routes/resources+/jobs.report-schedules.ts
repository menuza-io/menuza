import { type ActionFunctionArgs } from 'react-router'
import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { runDueReportSchedules } from '#app/utils/reports/schedule-runner.server.ts'

/**
 * Hourly (rides the existing hourly jobs-cron trigger, no cron slot of its
 * own): sends the scheduled report emails that are due in each schedule's own
 * reporting time zone (#121). The App decides what is due and who may receive
 * it; the organization's region runs the report and sends the email. Report
 * data never passes through this plane: the response carries counts only.
 *
 * Idempotent: a schedule runs once per local date, a failed run is retried
 * from the same instant, and a paused schedule is left alone.
 */
export async function action({ request }: ActionFunctionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	await requireInternalCommandAuth(request)
	try {
		const summary = await runDueReportSchedules()
		return Response.json({
			success: true,
			schedules: summary,
			timestamp: new Date().toISOString(),
		})
	} catch (error) {
		console.error(
			'Report schedule job failed:',
			error instanceof Error ? error.name : 'unknown',
		)
		return Response.json(
			{ success: false, timestamp: new Date().toISOString() },
			{ status: 500 },
		)
	}
}
