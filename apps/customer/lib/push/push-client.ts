import { z } from 'zod'
import { ApiError } from '../api/api-error'
import { buildUrl, decodeResponse, performRequest } from '../api/request'
import { type CustomerSession } from '../session/customer-session'

export type PushPreferences = { marketing: boolean }

export type PushDeviceInput = {
	token: string
	platform: 'ios' | 'android'
	locale: string
}

const preferencesSchema = z.union([
	z.object({ available: z.literal(false) }),
	z.object({ available: z.literal(true), marketing: z.boolean() }),
])
const deviceSchema = z.object({ id: z.string().min(1) })

/**
 * The customer's push calls to their organization's regional tenant-api
 * (`/push/*`). Browser-direct like every customer call: the push token is
 * personal data and never passes through the US control plane.
 */
export class PushClient {
	readonly #session: CustomerSession

	constructor(session: CustomerSession) {
		this.#session = session
	}

	#request(
		method: 'GET' | 'PUT' | 'POST' | 'DELETE',
		path: string,
		json?: unknown,
	) {
		const { client } = this.#session
		return this.#session.authorized((accessToken) =>
			performRequest(client.transport, {
				method,
				url: buildUrl(client.regionalBaseUrl(), path),
				headers: {
					Accept: 'application/json',
					Authorization: `Bearer ${accessToken}`,
				},
				json,
				timeoutMs: client.configuration.requestTimeoutMs,
			}),
		)
	}

	/**
	 * The customer's switches, or null when push is not offered: the node has it
	 * off (kill switch, or KSA before sign-off) or is an older node without the
	 * route. The screen then shows nothing.
	 */
	async preferences(): Promise<PushPreferences | null> {
		const path = '/push/preferences'
		try {
			return this.#decodePreferences(
				decodeResponse(
					await this.#request('GET', path),
					preferencesSchema,
					path,
				),
			)
		} catch (error) {
			if (error instanceof ApiError && error.isNotFound) return null
			throw error
		}
	}

	async setPreferences(change: PreferencesChange): Promise<PushPreferences> {
		const path = '/push/preferences'
		const result = this.#decodePreferences(
			decodeResponse(
				await this.#request('PUT', path, change),
				preferencesSchema,
				path,
			),
		)
		if (!result) throw new ApiError(503, 'Push is not available', 'push_off')
		return result
	}

	/** Registers this phone; returns the id the region gave it. */
	async register(input: PushDeviceInput): Promise<string> {
		const path = '/push/devices'
		const response = await this.#request('POST', path, input)
		return decodeResponse(response, deviceSchema, path).id
	}

	async remove(deviceId: string): Promise<void> {
		try {
			await this.#request(
				'DELETE',
				`/push/devices/${encodeURIComponent(deviceId)}`,
			)
		} catch (error) {
			// Already gone is as good as removed.
			if (error instanceof ApiError && error.isNotFound) return
			throw error
		}
	}

	#decodePreferences(
		value: z.output<typeof preferencesSchema>,
	): PushPreferences | null {
		return value.available ? { marketing: value.marketing } : null
	}
}

export type PreferencesChange = { marketing: boolean }
