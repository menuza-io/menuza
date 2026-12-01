import { useCallback, useEffect, useRef, useState } from 'react'
import { useRevalidator } from 'react-router'

/**
 * True when a JWT's `exp` has passed or is within `skewMs`. A token that
 * cannot be read counts as not expired, so a refusal of it is shown as an
 * error instead of asking the loader for new tokens in a loop.
 */
export function tokenExpired(
	token: string | undefined,
	now = Date.now(),
	skewMs = 60_000,
): boolean {
	const payload = token?.split('.')[1]
	if (!payload) return false
	try {
		const claims = JSON.parse(
			atob(payload.replace(/-/g, '+').replace(/_/g, '/')),
		) as { exp?: unknown }
		return typeof claims.exp === 'number' && claims.exp * 1000 - skewMs <= now
	} catch {
		return false
	}
}

/**
 * A browser token that comes from the route loader. Every revalidation signs
 * a new one (new `exp`), so pages read it through `token()` instead of
 * listing it as an effect dependency: a revalidation then neither blanks the
 * page nor fetches again.
 *
 * When tenant-api answers 401, call `refreshIfExpired(token)`. If that token
 * has expired (a page left open past its lifetime) it revalidates the loader
 * once and returns true; `reloadKey` changes when the new token arrives, so an
 * effect that lists it fetches again. A refusal of a token that has not
 * expired returns false: show the error, do not loop.
 */
export function useLoaderToken(jwt: string | undefined) {
	const revalidator = useRevalidator()
	// Held in refs so `refreshIfExpired` stays stable for effect dependencies.
	const revalidate = useRef(revalidator.revalidate)
	const revalidatorState = useRef(revalidator.state)
	const latest = useRef(jwt)
	const awaitingToken = useRef(false)
	const sawLoading = useRef(false)
	const retriedExpired = useRef<string | undefined>(undefined)
	const [reloadKey, setReloadKey] = useState(0)

	useEffect(() => {
		revalidate.current = revalidator.revalidate
		revalidatorState.current = revalidator.state
	})

	// Settle a pending refresh once the revalidation finishes (even if two
	// signings in the same second produced the same JWT string) or as soon as a
	// new JWT arrives. Never settle twice for one revalidation.
	useEffect(() => {
		const jwtChanged = latest.current !== jwt
		latest.current = jwt
		if (jwtChanged) retriedExpired.current = undefined
		if (revalidator.state === 'loading') {
			if (awaitingToken.current) sawLoading.current = true
			return
		}
		if (awaitingToken.current && (jwtChanged || sawLoading.current)) {
			awaitingToken.current = false
			sawLoading.current = false
			setReloadKey((key) => key + 1)
		}
	}, [jwt, revalidator.state])

	const token = useCallback(() => latest.current, [])

	const refreshIfExpired = useCallback((failed: string | undefined) => {
		if (!tokenExpired(failed)) return false
		// Already revalidated once for this exact expired token and it is still
		// expired: let the caller surface the error instead of looping.
		if (retriedExpired.current === failed && !awaitingToken.current) {
			return false
		}
		if (!awaitingToken.current) {
			awaitingToken.current = true
			retriedExpired.current = failed
			sawLoading.current = revalidatorState.current === 'loading'
			void revalidate.current()
		}
		return true
	}, [])

	return { token, refreshIfExpired, reloadKey }
}
