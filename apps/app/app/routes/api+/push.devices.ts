import { AuditAction, auditService } from '@repo/audit'
import { expoPushTokenSchema } from '@repo/common/push'
import { type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { isAuthenticationError, requireAuth } from '#app/utils/jwt.server.ts'
import {
	listOperatorDevices,
	registerOperatorDevice,
	registerOperatorDeviceSchema,
	removeOperatorDevice,
} from '#app/utils/push/devices.server.ts'
import { checkRateLimit } from '#app/utils/rate-limit.server.ts'

/**
 * The operator phone's push registration, with the mobile operator token (a
 * bearer JWT, not a cookie).
 *
 * POST   `{ token, platform, locale?, deviceName?, appVersion? }` registers the
 *        phone for the signed-in member (re-registering is safe; the token is
 *        unique, so signing in as someone else on the phone moves it).
 * GET    lists the member's own devices.
 * DELETE `{ deviceId }` or `{ token }` (JSON body or query string) removes one.
 */

function failure(status: number, error: string, message: string) {
	return Response.json({ success: false, error, message }, { status })
}

async function authenticate(request: Request): Promise<string | Response> {
	let userId: string
	try {
		userId = (await requireAuth(request)).sub
	} catch (error) {
		if (isAuthenticationError(error)) {
			return failure(401, 'unauthorized', 'Authentication required')
		}
		throw error
	}
	const limit = await checkRateLimit(
		{ type: 'user', value: userId },
		{ scope: 'operator-push-devices', maxRequests: 60, windowMs: 60_000 },
	)
	if (limit.allowed) return userId
	const retryAfter = Math.max(
		1,
		Math.ceil((limit.resetAt.getTime() - Date.now()) / 1000),
	)
	return Response.json(
		{ success: false, error: 'rate_limited', message: 'Too many requests.' },
		{ status: 429, headers: { 'Retry-After': String(retryAfter) } },
	)
}

const MAX_BODY_BYTES = 4096

const removeSchema = z
	.strictObject({
		deviceId: z.string().trim().min(1).max(64).optional(),
		token: expoPushTokenSchema.optional(),
	})
	.refine((value) => Boolean(value.deviceId) !== Boolean(value.token), {
		error: 'Give exactly one of deviceId or token',
	})

async function readJson(request: Request): Promise<unknown> {
	const length = Number(request.headers.get('content-length') ?? 0)
	if (length > MAX_BODY_BYTES) return null
	const text = await request.text().catch(() => '')
	if (text.length > MAX_BODY_BYTES) return null
	try {
		return JSON.parse(text)
	} catch {
		return null
	}
}

export async function loader({ request }: LoaderFunctionArgs) {
	const userId = await authenticate(request)
	if (typeof userId !== 'string') return userId
	const devices = await listOperatorDevices(userId)
	return Response.json({
		success: true,
		data: {
			devices: devices.map((device) => ({
				...device,
				createdAt: device.createdAt.getTime(),
				lastSeenAt: device.lastSeenAt.getTime(),
			})),
		},
	})
}

export async function action({ request }: ActionFunctionArgs) {
	const userId = await authenticate(request)
	if (typeof userId !== 'string') return userId
	// DELETE bodies get dropped by some proxies, so DELETE also takes the
	// device from the query string.
	const url = new URL(request.url)
	const body: unknown =
		request.method === 'DELETE' && url.searchParams.size > 0
			? Object.fromEntries(url.searchParams)
			: await readJson(request)

	if (request.method === 'POST') {
		const parsed = registerOperatorDeviceSchema.safeParse(body)
		if (!parsed.success) {
			return failure(400, 'validation_error', 'Invalid request')
		}
		const { id, movedFromUserId } = await registerOperatorDevice(
			userId,
			parsed.data,
		)
		if (movedFromUserId) {
			// Ids only, never the token.
			void auditService.logAuth(
				AuditAction.OPERATOR_PUSH_DEVICE_MOVED,
				userId,
				'An operator push device was registered by another member',
				{ deviceId: id, previousUserId: movedFromUserId },
				request,
				true,
			)
		}
		return Response.json({ success: true, data: { deviceId: id } })
	}
	if (request.method === 'DELETE') {
		const parsed = removeSchema.safeParse(body)
		if (!parsed.success) {
			return failure(400, 'validation_error', 'Invalid request')
		}
		const removed = await removeOperatorDevice(userId, parsed.data)
		return Response.json({ success: true, data: { removed } })
	}
	return failure(405, 'method_not_allowed', 'Method not allowed')
}
