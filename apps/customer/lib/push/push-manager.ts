import { Platform } from 'react-native'
import { tokenOrgId } from '../session/auth-tokens'
import { type CustomerSession } from '../session/customer-session'
import { secureDeviceStore, type PushDeviceStore } from './device-store'
import {
	notificationsAdapter,
	type NotificationPermission,
	type NotificationsAdapter,
} from './notifications'
import {
	PushClient,
	type PreferencesChange,
	type PushPreferences,
} from './push-client'

export type PushState =
	/** Push is not on for this site, or the node says no: show nothing. */
	| { kind: 'unavailable' }
	| {
			kind: 'ready'
			permission: NotificationPermission
			preferences: PushPreferences
	  }

export type EnableResult =
	| { kind: 'enabled'; preferences: PushPreferences }
	| { kind: 'denied' }
	| { kind: 'no_token' }

/**
 * Customer push on this device: asks the system, registers the token with the
 * regional tenant-api, keeps it fresh and deletes it on sign-out. Every call
 * goes browser-direct with the customer's token; nothing is proxied.
 */
export class PushManager {
	readonly #session: CustomerSession
	readonly #client: PushClient
	readonly #devices: PushDeviceStore
	readonly #adapter: () => NotificationsAdapter
	readonly #language: () => string
	readonly #platform: 'ios' | 'android'
	/** Registrations in flight: sign-out waits for them so none can re-register afterwards. */
	readonly #registering = new Set<Promise<boolean>>()
	/** Bumped by sign-out: a registration that started earlier gives up before it posts. */
	#generation = 0
	/** True while sign-out removes the device: nothing may register meanwhile. */
	#signingOut = false

	constructor(options: {
		session: CustomerSession
		language: () => string
		devices?: PushDeviceStore
		adapter?: () => NotificationsAdapter
		platform?: 'ios' | 'android'
	}) {
		this.#session = options.session
		this.#client = new PushClient(options.session)
		this.#devices = options.devices ?? secureDeviceStore
		this.#adapter = options.adapter ?? notificationsAdapter
		this.#language = options.language
		this.#platform =
			options.platform ?? (Platform.OS === 'android' ? 'android' : 'ios')
	}

	#orgId(): string | null {
		const tokens = this.#session.tokens
		return tokens ? tokenOrgId(tokens) : null
	}

	/** What the screen shows: unavailable, or the system permission and the switches. */
	async state(): Promise<PushState> {
		const preferences = await this.#client.preferences()
		if (!preferences) return { kind: 'unavailable' }
		const permission = await this.#adapter().permission()
		return { kind: 'ready', permission, preferences }
	}

	/**
	 * "Turn on": the system prompt, then the token, then the registration.
	 * Marketing stays off; it has its own switch.
	 */
	async enable(): Promise<EnableResult> {
		const generation = this.#generation
		const adapter = this.#adapter()
		const permission =
			(await adapter.permission()) === 'granted'
				? 'granted'
				: await adapter.requestPermission()
		if (permission !== 'granted') return { kind: 'denied' }
		if (!(await this.#register(generation))) return { kind: 'no_token' }
		adapter.showWhileOpen()
		const state = await this.#client.preferences()
		return { kind: 'enabled', preferences: state ?? { marketing: false } }
	}

	setPreferences(change: PreferencesChange): Promise<PushPreferences> {
		return this.#client.setPreferences(change)
	}

	/**
	 * On launch and after sign-in: when the system already allows notifications
	 * and push is on for this site, registers again (a push token can change).
	 * Never asks the system and never throws.
	 */
	async sync(): Promise<void> {
		const generation = this.#generation
		try {
			const adapter = this.#adapter()
			if ((await adapter.permission()) !== 'granted') return
			if (!(await this.#client.preferences())) return
			if (generation !== this.#generation || this.#signingOut) return
			await this.#register(generation)
			adapter.showWhileOpen()
		} catch {
			// Best effort: the next launch tries again.
		}
	}

	/**
	 * Sign-out: deletes this device on the server and forgets its id. Call it
	 * BEFORE the session ends (it needs the customer's token). Never throws.
	 */
	async unregister(): Promise<void> {
		const orgId = this.#orgId()
		if (!orgId) return
		// A registration still in flight would write the device back after the delete.
		this.#generation += 1
		this.#signingOut = true
		await Promise.allSettled(this.#registering)
		try {
			const deviceId = await this.#devices.read(orgId)
			if (deviceId) await this.#client.remove(deviceId)
		} catch {
			// Offline: the device stays registered until the next send to its token
			// is refused by Expo, or the next customer to sign in on this phone
			// registers the same token (it moves to them). See docs/customer-push.md.
		} finally {
			await this.#devices.write(orgId, null)
			this.#signingOut = false
		}
	}

	#register(generation: number): Promise<boolean> {
		const run = this.#registerNow(generation).finally(() => {
			this.#registering.delete(run)
		})
		this.#registering.add(run)
		return run
	}

	async #registerNow(generation: number): Promise<boolean> {
		const orgId = this.#orgId()
		if (!orgId) return false
		const token = await this.#adapter().token()
		if (!token || generation !== this.#generation || this.#signingOut) {
			return false
		}
		const id = await this.#client.register({
			token,
			platform: this.#platform,
			locale: this.#language(),
		})
		await this.#devices.write(orgId, id)
		return true
	}
}

const managers = new WeakMap<CustomerSession, PushManager>()

/**
 * One manager per session, so launch sync, the settings card and sign-out all
 * see the same in-flight registration.
 */
export function pushManagerFor(
	session: CustomerSession,
	language: () => string,
): PushManager {
	let manager = managers.get(session)
	if (!manager) {
		manager = new PushManager({ session, language })
		managers.set(session, manager)
	}
	return manager
}
