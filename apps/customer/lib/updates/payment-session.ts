import { appUpdateInstance } from './app-update'

/**
 * Holds a required update back while the customer is in a place where an order
 * may be being paid for (#299): the in-app browser runs the site's checkout and
 * the reservation payment page. `session` is the promise of that browser; the
 * update screen shows once it settles. Never throws and never delays `session`.
 */
export function trackPaymentSession<T>(session: Promise<T>): Promise<T> {
	let end: () => void
	try {
		end = appUpdateInstance().controller.beginPayment()
	} catch {
		// No update machinery (a test, an unusual build): nothing to hold back.
		return session
	}
	const release = () => end()
	session.then(release, release)
	return session
}
