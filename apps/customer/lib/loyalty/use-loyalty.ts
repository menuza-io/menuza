import { useEffect, useMemo, useState } from 'react'
import { AppState } from 'react-native'
import { useAppSnapshot } from '../app/use-app'
import { LoyaltyClient, type LoyaltyWallet } from './loyalty-client'

export type LoyaltyState =
	| { kind: 'loading' }
	| { kind: 'unavailable' }
	| { kind: 'ready'; wallet: LoyaltyWallet }

/**
 * The signed-in customer's wallet. Anything that stops it loading (the program
 * is off, an older node, no network) hides the card: the wallet is never
 * needed to use the app.
 */
export function useLoyaltyWallet(): LoyaltyState {
	const { session, isSignedIn } = useAppSnapshot()
	const client = useMemo(
		() => (session && isSignedIn ? new LoyaltyClient(session) : null),
		[session, isSignedIn],
	)
	const [state, setState] = useState<LoyaltyState>({ kind: 'loading' })

	useEffect(() => {
		if (!client) {
			setState({ kind: 'unavailable' })
			return
		}
		let current = true
		// Only the newest request may write: a slow older answer must not
		// overwrite newer data.
		let latest = 0
		let hasWallet = false
		const load = () => {
			latest += 1
			const request = latest
			return client
				.wallet()
				.then((wallet) => {
					if (!current || request !== latest) return
					if (wallet) {
						hasWallet = true
						setState({ kind: 'ready', wallet })
					} else {
						// Loyalty answered "not offered" (switched off): hide the card,
						// even over a wallet loaded earlier.
						hasWallet = false
						setState({ kind: 'unavailable' })
					}
				})
				.catch(() => {
					// A refresh that throws (offline, 5xx) keeps the last good wallet; only the first
					// load may hide the card.
					if (current && request === latest && !hasWallet) {
						setState({ kind: 'unavailable' })
					}
				})
		}
		setState({ kind: 'loading' })
		void load()
		// Points change while the app is in the background (a visit, a redemption
		// the shop confirmed): read them again when the app returns.
		const subscription = AppState.addEventListener('change', (status) => {
			if (status === 'active') void load()
		})
		return () => {
			current = false
			subscription.remove()
		}
	}, [client])

	return state
}
