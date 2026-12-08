import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { reconcileBillableQuantity } from '#app/utils/payments.server.ts'
import { type Route } from './+types/jobs.seat-reconcile.ts'

/** Daily: puts each subscription's quantity back to its members, or to its live locations for a per-location one (#128). */
export async function action({ request }: Route.ActionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}

	await requireInternalCommandAuth(request)

	const result = await reconcileBillableQuantity()
	return Response.json({
		success: true,
		...result,
		timestamp: new Date().toISOString(),
	})
}
