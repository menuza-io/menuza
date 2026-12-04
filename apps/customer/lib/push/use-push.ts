import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useAppSnapshot } from '../app/use-app'
import {
	pushManagerFor,
	type PushManager,
	type PushState,
} from './push-manager'

/**
 * The push manager for the signed-in customer's session, or null while signed
 * out. A new manager follows every new session, so one customer's device
 * registration is never used for the next.
 */
export function usePushManager(): PushManager | null {
	const { session, isSignedIn, language } = useAppSnapshot()
	const languageCode = useRef(language.code)
	languageCode.current = language.code
	return useMemo(
		() =>
			session && isSignedIn
				? pushManagerFor(session, () => languageCode.current)
				: null,
		[session, isSignedIn],
	)
}

export type PushScreenState =
	{ kind: 'loading' } | PushState | { kind: 'failed' }

/** The notification settings the profile screen shows. */
export function usePushSettings() {
	const manager = usePushManager()
	const [state, setState] = useState<PushScreenState>({ kind: 'loading' })
	const [busy, setBusy] = useState(false)
	const [denied, setDenied] = useState(false)

	// A save while a refresh is in flight makes that refresh's answer stale.
	const version = useRef(0)

	const refresh = useCallback(async () => {
		if (!manager) return
		const started = version.current
		try {
			const next = await manager.state()
			if (started === version.current) setState(next)
		} catch {
			if (started === version.current) setState({ kind: 'failed' })
		}
	}, [manager])

	useEffect(() => {
		setState({ kind: 'loading' })
		setDenied(false)
		void refresh()
	}, [refresh])

	// The customer may have changed the permission in the phone's settings.
	useEffect(() => {
		const subscription = AppState.addEventListener('change', (status) => {
			if (status === 'active') void refresh()
		})
		return () => subscription.remove()
	}, [refresh])

	const enable = useCallback(async () => {
		if (!manager || busy) return
		setBusy(true)
		try {
			const result = await manager.enable()
			setDenied(result.kind === 'denied')
			await refresh()
		} catch {
			setState({ kind: 'failed' })
		} finally {
			setBusy(false)
		}
	}, [manager, busy, refresh])

	const setMarketing = useCallback(
		async (marketing: boolean) => {
			if (!manager || busy) return
			setBusy(true)
			try {
				version.current += 1
				const preferences = await manager.setPreferences({ marketing })
				setState((current) =>
					current.kind === 'ready' ? { ...current, preferences } : current,
				)
			} catch {
				setState({ kind: 'failed' })
			} finally {
				setBusy(false)
			}
		},
		[manager, busy],
	)

	return { state, busy, denied, enable, setMarketing, retry: refresh, manager }
}
