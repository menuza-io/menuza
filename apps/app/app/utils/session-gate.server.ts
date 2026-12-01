import { authSessionStorage, sessionKey } from '@repo/auth'
import { and, db, eq, gt, Session, User } from '@repo/database'

/**
 * Whether the request carries a signed operator session cookie for a session
 * that exists, has not expired, and belongs to a user who is not banned.
 *
 * Used where a yes/no is enough and nothing may be thrown or written: the
 * Worker's gate on private client code (`/assets/app/*`, `/__manifest`) and the
 * document's route manifest. Route loaders keep using `requireUserId`, which
 * also handles impersonation, ban expiry and cookie cleanup.
 *
 * One page load fetches many private chunks, so a positive answer is cached
 * per isolate for a short time. A logged-out or revoked session can keep
 * downloading UI code for at most {@link POSITIVE_CACHE_MS}; it never reaches
 * data, which every loader checks on its own.
 */
export async function hasActiveSession(request: Request): Promise<boolean> {
	return (await sessionStatus(request)) === 'active'
}

type SessionGateStatus = 'active' | 'none' | 'unavailable'
type InFlightResult = SessionGateStatus | 'abandoned'
type InFlightEntry = {
	promise: Promise<InFlightResult>
	startedAt: number
}

/**
 * Like {@link hasActiveSession}, but tells a failed database lookup
 * (`unavailable`) apart from no session (`none`), for callers that would
 * otherwise send a signed-in user to the login page during an outage.
 */
export async function sessionStatus(
	request: Request,
	options?: {
		lookup?: (sessionId: string, now: number) => Promise<SessionGateStatus>
	},
): Promise<SessionGateStatus> {
	const cookie = request.headers.get('cookie')
	if (!cookie) return 'none'

	let sessionId: unknown
	try {
		const session = await authSessionStorage.getSession(cookie)
		sessionId = session.get(sessionKey)
	} catch {
		return 'none'
	}
	if (typeof sessionId !== 'string' || !sessionId) return 'none'

	const now = Date.now()
	const cachedAt = positiveCache.get(sessionId)
	if (cachedAt !== undefined && now - cachedAt < POSITIVE_CACHE_MS)
		return 'active'

	const runLookup = options?.lookup ?? lookupSessionStatus

	// Deduplicate concurrent checks for the same session (e.g. a navigation
	// fetching 10+ `/assets/app/*.js` chunks in parallel after a cache miss)
	// so only one database query runs per isolate.
	//
	// Guard against Cloudflare Workers abandoning an owner's I/O when that
	// request disconnects: clear the entry on owner abort and bound how long
	// waiters will wait. On fallback, re-check positiveCache and re-enter
	// inFlight once so multiple woken waiters collapse onto a single new owner.
	for (let attempt = 0; attempt < 2; attempt++) {
		const checkNow = attempt === 0 ? now : Date.now()
		const freshCachedAt = positiveCache.get(sessionId)
		if (
			freshCachedAt !== undefined &&
			checkNow - freshCachedAt < POSITIVE_CACHE_MS
		) {
			return 'active'
		}

		const pending = inFlight.get(sessionId)
		if (pending) {
			const remainingMs = IN_FLIGHT_TIMEOUT_MS - (checkNow - pending.startedAt)
			if (remainingMs > 0) {
				const shared = await raceWithTimeout(pending.promise, remainingMs)
				if (shared !== 'abandoned' && shared !== 'timeout') return shared
			}
			if (inFlight.get(sessionId) === pending) {
				inFlight.delete(sessionId)
			}
			continue
		}

		if (request.signal?.aborted) {
			return runAndCacheLookup(sessionId, checkNow, runLookup)
		}

		return startOwnedLookup(sessionId, checkNow, request.signal, runLookup)
	}

	const finalNow = Date.now()
	const finalCachedAt = positiveCache.get(sessionId)
	if (
		finalCachedAt !== undefined &&
		finalNow - finalCachedAt < POSITIVE_CACHE_MS
	) {
		return 'active'
	}
	return runAndCacheLookup(sessionId, finalNow, runLookup)
}

function startOwnedLookup(
	sessionId: string,
	now: number,
	signal: AbortSignal | undefined,
	runLookup: (sessionId: string, now: number) => Promise<SessionGateStatus>,
): Promise<SessionGateStatus> {
	let resolveAbandoned!: (value: InFlightResult) => void
	const abandoned = new Promise<InFlightResult>((resolve) => {
		resolveAbandoned = resolve
	})

	let entry: InFlightEntry
	const onAbort = () => {
		if (inFlight.get(sessionId) === entry) {
			inFlight.delete(sessionId)
		}
		resolveAbandoned('abandoned')
	}

	signal?.addEventListener('abort', onAbort, { once: true })

	const ownedLookup = runAndCacheLookup(sessionId, now, runLookup).finally(
		() => {
			signal?.removeEventListener('abort', onAbort)
			if (inFlight.get(sessionId) === entry) {
				inFlight.delete(sessionId)
			}
		},
	)

	entry = {
		promise: Promise.race([ownedLookup, abandoned]),
		startedAt: now,
	}
	inFlight.set(sessionId, entry)
	return ownedLookup
}

function runAndCacheLookup(
	sessionId: string,
	now: number,
	runLookup: (sessionId: string, now: number) => Promise<SessionGateStatus>,
): Promise<SessionGateStatus> {
	return runLookup(sessionId, now).then((status) => {
		if (status === 'active') {
			if (positiveCache.size >= MAX_CACHE_ENTRIES) {
				const oldest = positiveCache.keys().next().value
				if (oldest !== undefined) positiveCache.delete(oldest)
			}
			positiveCache.set(sessionId, now)
		}
		return status
	})
}

function raceWithTimeout(
	promise: Promise<InFlightResult>,
	timeoutMs: number,
): Promise<InFlightResult | 'timeout'> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve('timeout'), timeoutMs)
		void promise.then(
			(value) => {
				clearTimeout(timer)
				resolve(value)
			},
			() => {
				clearTimeout(timer)
				resolve('abandoned')
			},
		)
	})
}

async function lookupSessionStatus(
	sessionId: string,
	now: number,
): Promise<SessionGateStatus> {
	try {
		const [row] = await db
			.select({
				isBanned: User.isBanned,
				banExpiresAt: User.banExpiresAt,
			})
			.from(Session)
			.innerJoin(User, eq(Session.userId, User.id))
			.where(
				and(eq(Session.id, sessionId), gt(Session.expirationDate, new Date())),
			)
			.limit(1)
		if (!row) return 'none'
		const banned =
			row.isBanned &&
			!(row.banExpiresAt && new Date(row.banExpiresAt).getTime() <= now)
		if (banned) return 'none'
	} catch {
		// Fail closed: without the database nothing behind the gate works anyway.
		return 'unavailable'
	}

	return 'active'
}

export const POSITIVE_CACHE_MS = 5 * 60_000
export const IN_FLIGHT_TIMEOUT_MS = 3_000
const MAX_CACHE_ENTRIES = 1_000
const positiveCache = new Map<string, number>()
const inFlight = new Map<string, InFlightEntry>()

/** Test helper. */
export function clearSessionGateCache() {
	positiveCache.clear()
	inFlight.clear()
}
