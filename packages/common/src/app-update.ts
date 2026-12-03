import {
	type AppVersionApp,
	type AppVersionPlatform,
	type AppVersionResponse,
	appVersionResponseSchema,
	compareVersions,
	evaluateUpdate,
	shouldRecheckVersion,
	type UpdateState,
} from './app-version.ts'

/** Strips trailing `char`s in one linear pass (no backtracking regex). */
function trimTrailing(value: string, char: string): string {
	let end = value.length
	while (end > 0 && value[end - 1] === char) end -= 1
	return value.slice(0, end)
}

/**
 * The runtime side of "tell app users when an update is needed" (#299), shared
 * by the operator app and the customer app. Framework-free: each app wires it
 * to its own React and to `AppState`; the clock and the network are injected so
 * the rules are tested without a device.
 *
 * Rules it keeps:
 *  - the policy is asked for at start and on resume (resume is throttled);
 *  - a policy that cannot be reached or read changes nothing: the app carries
 *    on, never prompts and never blocks because of a failed check;
 *  - "Update available" is dismissable (until the recommended version moves);
 *  - "Update required" blocks, except while a payment is in progress: it waits
 *    and shows as soon as the payment ends, so an order being paid is never cut.
 */

export type FetchLike = (
	input: string,
	init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>

/** Asks the App's public policy route. Any failure (offline, timeout, bad body) is `null`. */
export async function fetchAppVersionPolicy(options: {
	baseUrl: string
	app: AppVersionApp
	platform: AppVersionPlatform
	/** A white-label customer app's build slug: its store link comes back. */
	slug?: string | null
	fetchImpl?: FetchLike
	timeoutMs?: number
}): Promise<AppVersionResponse | null> {
	const doFetch =
		options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike | undefined)
	if (!doFetch) return null
	const params = new URLSearchParams({
		app: options.app,
		platform: options.platform,
	})
	if (options.slug) params.set('slug', options.slug)
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000)
	try {
		const response = await doFetch(
			`${trimTrailing(options.baseUrl, '/')}/resources/app-version?${params}`,
			{ signal: controller.signal, headers: { Accept: 'application/json' } },
		)
		if (!response.ok) return null
		const parsed = appVersionResponseSchema.safeParse(await response.json())
		// A policy for another app or platform (a wrong base URL or a proxy) is
		// never applied here.
		return parsed.success &&
			parsed.data.app === options.app &&
			parsed.data.platform === options.platform
			? parsed.data
			: null
	} catch {
		return null
	} finally {
		clearTimeout(timer)
	}
}

/** The store listing an Android build can always reach, when Admin has not set a link. */
export function fallbackStoreUrl(input: {
	platform: AppVersionPlatform
	androidPackage?: string | null
}): string | null {
	if (input.platform === 'android' && input.androidPackage) {
		return `https://play.google.com/store/apps/details?id=${encodeURIComponent(input.androidPackage)}`
	}
	return null
}

export type AppUpdateSnapshot = {
	/** What to show right now: nothing, the banner, or the blocking screen. */
	state: UpdateState
	/** The Update button's target: the policy's link, else the fallback listing. */
	storeUrl: string | null
	/** A required update is waiting for a payment to finish. */
	deferred: boolean
}

export type UpdateController = {
	getSnapshot: () => AppUpdateSnapshot
	subscribe: (listener: () => void) => () => void
	/** Asks for the policy. `resume` is skipped inside the throttle window. */
	check: (reason: 'start' | 'resume') => Promise<void>
	/** Hides the banner until the recommended version moves. */
	dismiss: () => void
	/** Marks a payment as in progress; call the returned function when it ends. */
	beginPayment: () => () => void
}

export function createUpdateController(options: {
	currentVersion: string | null | undefined
	fetchPolicy: () => Promise<AppVersionResponse | null>
	fallbackStoreUrl?: string | null
	now?: () => number
}): UpdateController {
	const now = options.now ?? (() => Date.now())
	let policy: AppVersionResponse | null = null
	let lastCheckedAt: number | null = null
	let dismissedFor: string | null = null
	let payments = 0
	let inFlight: Promise<void> | null = null
	const listeners = new Set<() => void>()
	let snapshot: AppUpdateSnapshot | null = null

	const compute = (): AppUpdateSnapshot => {
		const evaluated = evaluateUpdate({
			currentVersion: options.currentVersion,
			policy,
		})
		let state: UpdateState = evaluated
		let deferred = false
		if (evaluated.kind === 'required' && payments > 0) {
			state = { kind: 'none' }
			deferred = true
		} else if (
			evaluated.kind === 'available' &&
			dismissedFor !== null &&
			compareVersions(dismissedFor, evaluated.recommendedVersion) === 0
		) {
			state = { kind: 'none' }
		}
		const storeUrl =
			(evaluated.kind === 'none' ? null : evaluated.storeUrl) ??
			options.fallbackStoreUrl ??
			null
		return { state, storeUrl, deferred }
	}

	const publish = () => {
		const next = compute()
		// Keep the same object while nothing visible changed (useSyncExternalStore).
		if (
			snapshot &&
			snapshot.state.kind === next.state.kind &&
			snapshot.storeUrl === next.storeUrl &&
			snapshot.deferred === next.deferred &&
			sameState(snapshot.state, next.state)
		) {
			return
		}
		snapshot = next
		for (const listener of listeners) listener()
	}

	return {
		getSnapshot() {
			snapshot ??= compute()
			return snapshot
		},
		subscribe(listener) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
		check(reason) {
			if (inFlight) return inFlight
			if (reason === 'resume' && !shouldRecheckVersion(lastCheckedAt, now())) {
				return Promise.resolve()
			}
			// The fetch starts at once. If it settles before the line below runs (it
			// threw synchronously), `inFlight` must not keep the finished promise.
			let settled = false
			const run = (async () => {
				try {
					const fresh = await options.fetchPolicy()
					// A failed check changes nothing: no new prompt, no new block, and
					// what was already known stays (it is retried on the next resume).
					if (fresh) {
						policy = fresh
						lastCheckedAt = now()
						publish()
					}
				} catch {
					// A failed check changes nothing; the next resume retries.
				} finally {
					settled = true
					inFlight = null
				}
			})()
			inFlight = settled ? null : run
			return run
		},
		dismiss() {
			const current = compute().state
			if (current.kind === 'available') {
				dismissedFor = current.recommendedVersion
				publish()
			}
		},
		beginPayment() {
			payments += 1
			publish()
			let ended = false
			return () => {
				if (ended) return
				ended = true
				payments = Math.max(0, payments - 1)
				publish()
			}
		},
	}
}

function sameState(a: UpdateState, b: UpdateState): boolean {
	if (a.kind === 'none' || b.kind === 'none') return a.kind === b.kind
	return (
		a.kind === b.kind &&
		a.message === b.message &&
		a.storeUrl === b.storeUrl &&
		a.recommendedVersion === b.recommendedVersion &&
		a.minimumVersion === b.minimumVersion
	)
}
