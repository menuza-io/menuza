import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { readPushReceipts } from '#app/utils/push/notify.server.ts'
import { type Route } from './+types/jobs.push-receipts.ts'

/** Reads Expo push receipts and removes devices Expo says are gone. */
export async function action({ request }: Route.ActionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}

	await requireInternalCommandAuth(request)

	const result = await readPushReceipts()

	return Response.json({
		success: true,
		...result,
		timestamp: new Date().toISOString(),
	})
}
