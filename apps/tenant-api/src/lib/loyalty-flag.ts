import { LRUCache } from 'lru-cache'
import { ENV } from 'varlock/env'
import { z } from 'zod'
import { TENANT_ORG_ID_PATTERN } from '@repo/tenant-db'
import { fetchApp } from './app-service.ts'
import { getInternalCommandToken, syncEnvFromProcess } from './secrets.ts'

/**
 * Whether `loyalty.enabled` is on for an organization. The flag lives in the
 * control plane, which tenant-api cannot read, and a customer token outlives
 * any flag change, so the customer wallet routes ask the App
 * (`/resources/loyalty/context`, `INTERNAL_COMMAND_TOKEN`) and cache the answer.
 *
 * Fail closed: `null` (unknown) is treated as off by callers. A flag turned off
 * takes effect within `FRESH_MS`; when the App cannot be reached a value up to
 * `MAX_STALE_MS` old is used, and after that the wallet answers 503.
 */

const FRESH_MS = 60 * 1000
const MAX_STALE_MS = 5 * 60 * 1000
const FAILURE_COOLDOWN_MS = 15 * 1000

const responseSchema = z.object({
	orgId: z.string().regex(TENANT_ORG_ID_PATTERN),
	enabled: z.boolean(),
})

const cache = new LRUCache<string, { enabled: boolean; fetchedAt: number }>({
	max: 500,
	ttl: MAX_STALE_MS,
})
const lastFailureAt = new LRUCache<string, number>({
	max: 500,
	ttl: FAILURE_COOLDOWN_MS,
})

export function resetLoyaltyFlagCache() {
	cache.clear()
	lastFailureAt.clear()
	inflight.clear()
}

function appUrl() {
	syncEnvFromProcess()
	return (ENV.APP_URL || (ENV as { BASE_URL?: string }).BASE_URL || '').replace(
		/\/$/,
		'',
	)
}

async function fetchFlag(orgId: string): Promise<boolean | null> {
	const base = appUrl()
	const token = getInternalCommandToken()
	if (!base || token.length < 16) return null
	try {
		const response = await fetchApp(
			`${base}/resources/loyalty/context?${new URLSearchParams({ orgId })}`,
			{
				headers: {
					Accept: 'application/json',
					Authorization: `Bearer ${token}`,
				},
				signal: AbortSignal.timeout(3_000),
			},
		)
		if (!response.ok) return null
		const parsed = responseSchema.safeParse(await response.json())
		if (!parsed.success || parsed.data.orgId !== orgId) return null
		return parsed.data.enabled
	} catch {
		return null
	}
}

/** One App call per organization at a time: concurrent misses share it. */
const inflight = new Map<string, Promise<boolean | null>>()

function fetchFlagShared(orgId: string): Promise<boolean | null> {
	let pending = inflight.get(orgId)
	if (!pending) {
		pending = fetchFlag(orgId).finally(() => inflight.delete(orgId))
		inflight.set(orgId, pending)
	}
	return pending
}

/** `true` or `false`, or `null` when it cannot be confirmed. */
export async function isLoyaltyEnabled(
	orgId: string,
	now = Date.now(),
): Promise<boolean | null> {
	const cached = cache.get(orgId)
	if (cached && now - cached.fetchedAt < FRESH_MS) return cached.enabled
	const failedAt = lastFailureAt.get(orgId)
	if (failedAt === undefined || now - failedAt >= FAILURE_COOLDOWN_MS) {
		const fresh = await fetchFlagShared(orgId)
		if (fresh !== null) {
			lastFailureAt.delete(orgId)
			cache.set(orgId, { enabled: fresh, fetchedAt: now })
			return fresh
		}
		lastFailureAt.set(orgId, now)
	}
	if (cached && now - cached.fetchedAt < MAX_STALE_MS) return cached.enabled
	return null
}
