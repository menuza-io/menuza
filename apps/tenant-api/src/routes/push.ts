import { Hono } from 'hono'
import {
	customerPushDeviceInputSchema,
	customerPushPreferencesInputSchema,
} from '@repo/common/push'
import { isPushEnabled } from '../lib/push-switch.ts'
import { rateLimit } from '../lib/rate-limit.ts'
import {
	getPushPreferences,
	registerDevice,
	removeDevice,
	setMarketingPreference,
} from '../services/customer-push.ts'
import { authenticateCustomer } from './auth.ts'

/**
 * Customer push (apps/customer): the signed-in customer registers this phone,
 * chooses whether marketing pushes may reach it, and removes it on sign-out.
 * Called by the app directly (never through a proxy): the push token is
 * personal data and stays in this region. Nothing here sends a push; see
 * `sendCustomerPush` in `services/customer-push.ts`.
 *
 * `GET /push/preferences` answers `{ available: false }` when this node has
 * push off (kill switch, or the KSA node before sign-off), so the app can hide
 * its notification settings instead of showing an error.
 */
export const pushRoutes = new Hono()

type Auth = Awaited<ReturnType<typeof authenticateCustomer>>

const limit = rateLimit('customer-push', {
	windowMs: 60 * 1000,
	maxRequests: 60,
})

pushRoutes.get('/preferences', limit, async (c) => {
	let auth: Auth
	try {
		auth = await authenticateCustomer(c)
	} catch (response) {
		return response as Response
	}
	if (!isPushEnabled()) return c.json({ available: false })
	const preferences = await getPushPreferences(auth.db, auth.customerId)
	return c.json({ available: true, ...preferences })
})

pushRoutes.put('/preferences', limit, async (c) => {
	let auth: Auth
	try {
		auth = await authenticateCustomer(c)
	} catch (response) {
		return response as Response
	}
	if (!isPushEnabled()) return c.json({ error: 'Push is not available' }, 503)
	const parsed = customerPushPreferencesInputSchema.safeParse(
		await c.req.json().catch(() => ({})),
	)
	if (!parsed.success) {
		return c.json(
			{ error: parsed.error.issues[0]?.message || 'Invalid payload' },
			400,
		)
	}
	const preferences = await setMarketingPreference(
		auth.db,
		auth.customerId,
		parsed.data.marketing,
	)
	return c.json({ available: true, ...preferences })
})

pushRoutes.post('/devices', limit, async (c) => {
	let auth: Auth
	try {
		auth = await authenticateCustomer(c)
	} catch (response) {
		return response as Response
	}
	if (!isPushEnabled()) return c.json({ error: 'Push is not available' }, 503)
	const parsed = customerPushDeviceInputSchema.safeParse(
		await c.req.json().catch(() => ({})),
	)
	if (!parsed.success) {
		return c.json(
			{ error: parsed.error.issues[0]?.message || 'Invalid payload' },
			400,
		)
	}
	const id = await registerDevice(auth.db, auth.customerId, parsed.data)
	return c.json({ id }, 201)
})

pushRoutes.delete('/devices/:id', limit, async (c) => {
	let auth: Auth
	try {
		auth = await authenticateCustomer(c)
	} catch (response) {
		return response as Response
	}
	// Removal works with push off: signing out must always forget the device.
	const removed = await removeDevice(
		auth.db,
		auth.customerId,
		c.req.param('id') ?? '',
	)
	if (!removed) return c.json({ error: 'Device not found' }, 404)
	return c.body(null, 204)
})
