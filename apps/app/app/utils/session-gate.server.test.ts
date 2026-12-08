import { authSessionStorage } from '@repo/auth'
import { db, eq, Session, User } from '@repo/database'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { insertTestUser } from '#tests/dashboard-utils.ts'
import { createTestSession } from '#tests/test-utils.ts'
import {
	clearSessionGateCache,
	hasActiveSession,
	IN_FLIGHT_TIMEOUT_MS,
	POSITIVE_CACHE_MS,
	sessionStatus,
} from './session-gate.server.ts'

function requestWith(cookie?: string, signal?: AbortSignal) {
	return new Request('https://app.example.test/assets/app/x.js', {
		headers: cookie ? { Cookie: cookie } : {},
		signal,
	})
}

describe('hasActiveSession', () => {
	beforeEach(() => clearSessionGateCache())
	afterEach(() => vi.useRealTimers())

	it('trusts a cached session only for a short time after it is revoked', async () => {
		expect(POSITIVE_CACHE_MS).toBeLessThanOrEqual(60_000)
		vi.useFakeTimers({ toFake: ['Date'] })
		const user = await insertTestUser()
		const { session, cookie } = await createTestSession(user.id)
		expect(await hasActiveSession(requestWith(cookie))).toBe(true)

		await db.delete(Session).where(eq(Session.id, session.id))
		// Still inside the cache window: no database read.
		vi.advanceTimersByTime(POSITIVE_CACHE_MS - 1000)
		expect(await hasActiveSession(requestWith(cookie))).toBe(true)
		// Past it, the revoked session is refused.
		vi.advanceTimersByTime(2000)
		expect(await hasActiveSession(requestWith(cookie))).toBe(false)
	})

	it('is false without a cookie, with a forged cookie, or with an unknown session', async () => {
		expect(await hasActiveSession(requestWith())).toBe(false)
		expect(
			await hasActiveSession(
				requestWith('en_session=eyJzZXNzaW9uSWQiOiJ4In0%3D.forged'),
			),
		).toBe(false)

		const user = await insertTestUser()
		const { session, cookie } = await createTestSession(user.id)
		await db.delete(Session).where(eq(Session.id, session.id))
		expect(await hasActiveSession(requestWith(cookie))).toBe(false)
	})

	it('reports no session and a live session through sessionStatus', async () => {
		const user = await insertTestUser()
		const { cookie } = await createTestSession(user.id)
		expect(await sessionStatus(requestWith())).toBe('none')
		expect(await sessionStatus(requestWith(cookie))).toBe('active')
	})

	it('is true for a live session', async () => {
		const user = await insertTestUser()
		const { cookie } = await createTestSession(user.id)
		expect(await hasActiveSession(requestWith(cookie))).toBe(true)
	})

	it('is false for an expired session', async () => {
		const user = await insertTestUser()
		const { session, cookie } = await createTestSession(user.id)
		await db
			.update(Session)
			.set({ expirationDate: new Date(Date.now() - 1000) })
			.where(eq(Session.id, session.id))
		expect(await hasActiveSession(requestWith(cookie))).toBe(false)
	})

	it('deduplicates concurrent database lookups for the same session', async () => {
		const user = await insertTestUser()
		const { cookie } = await createTestSession(user.id)
		const realGetSession =
			authSessionStorage.getSession.bind(authSessionStorage)
		let parsedCount = 0
		let releaseBarrier!: () => void
		const barrier = new Promise<void>((resolve) => {
			releaseBarrier = resolve
		})
		vi.spyOn(authSessionStorage, 'getSession').mockImplementation(
			async (...args) => {
				const session = await realGetSession(...args)
				parsedCount += 1
				if (parsedCount === 4) releaseBarrier()
				await barrier
				return session
			},
		)

		let resolveLookup!: (status: 'active') => void
		const lookup = vi.fn(
			() =>
				new Promise<'active'>((resolve) => {
					resolveLookup = resolve
				}),
		)

		const pending = Promise.all([
			sessionStatus(requestWith(cookie), { lookup }),
			sessionStatus(requestWith(cookie), { lookup }),
			sessionStatus(requestWith(cookie), { lookup }),
			sessionStatus(requestWith(cookie), { lookup }),
		])
		// Wait until all four callers finished parsing their cookies and joined
		// the pending lookup while it is still unresolved.
		await barrier
		await new Promise((resolve) => setImmediate(resolve))
		expect(lookup).toHaveBeenCalledTimes(1)

		resolveLookup('active')
		expect(await pending).toEqual(['active', 'active', 'active', 'active'])
		expect(lookup).toHaveBeenCalledTimes(1)
	})

	it('shares a single fallback lookup across multiple waiters when the owner aborts', async () => {
		const user = await insertTestUser()
		const { cookie } = await createTestSession(user.id)
		const ownerController = new AbortController()
		let callCount = 0
		let resolveFallback!: (status: 'active') => void
		const lookup = vi.fn(async () => {
			callCount += 1
			if (callCount === 1) {
				// Simulate a Workers I/O promise abandoned on owner disconnect.
				return new Promise<'active'>(() => {})
			}
			return new Promise<'active'>((resolve) => {
				resolveFallback = resolve
			})
		})

		// Start owner request and wait until it registers the in-flight lookup.
		void sessionStatus(requestWith(cookie, ownerController.signal), { lookup })
		await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))

		// Three waiters join the in-flight lookup, then the owner disconnects.
		const waiters = Promise.all([
			sessionStatus(requestWith(cookie), { lookup }),
			sessionStatus(requestWith(cookie), { lookup }),
			sessionStatus(requestWith(cookie), { lookup }),
		])
		await new Promise((resolve) => setImmediate(resolve))
		ownerController.abort()

		// All three waiters should collapse onto one shared fallback lookup.
		await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
		await new Promise((resolve) => setImmediate(resolve))
		expect(lookup).toHaveBeenCalledTimes(2)

		resolveFallback('active')
		expect(await waiters).toEqual(['active', 'active', 'active'])
		expect(lookup).toHaveBeenCalledTimes(2)
	})

	it('clears a hung in-flight lookup after timeout so waiting requests complete', async () => {
		vi.useFakeTimers()
		const user = await insertTestUser()
		const { cookie } = await createTestSession(user.id)
		let callCount = 0
		const lookup = vi.fn(async () => {
			callCount += 1
			if (callCount === 1) {
				return new Promise<'active'>(() => {})
			}
			return 'active' as const
		})

		void sessionStatus(requestWith(cookie), { lookup })
		await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(1))

		const waiter = sessionStatus(requestWith(cookie), { lookup })
		await vi.advanceTimersByTimeAsync(IN_FLIGHT_TIMEOUT_MS)

		expect(await waiter).toBe('active')
		expect(lookup).toHaveBeenCalledTimes(2)
	})

	it('is false for a banned user until the ban expires', async () => {
		const user = await insertTestUser()
		const { cookie } = await createTestSession(user.id)
		await db
			.update(User)
			.set({ isBanned: true, banExpiresAt: null })
			.where(eq(User.id, user.id))
		expect(await hasActiveSession(requestWith(cookie))).toBe(false)

		await db
			.update(User)
			.set({ banExpiresAt: new Date(Date.now() - 1000) })
			.where(eq(User.id, user.id))
		expect(await hasActiveSession(requestWith(cookie))).toBe(true)
	})
})
