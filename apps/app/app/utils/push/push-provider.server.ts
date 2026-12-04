/**
 * The operator push provider, behind one small interface. Expo's push service
 * fronts APNs and FCM; direct APNs/FCM can implement the same interface later.
 * `MockOperatorPushProvider` is the in-memory stand-in for tests and
 * `MOCKS=true`: nothing in tests calls Expo, Apple or Google.
 *
 * A push payload passes through Apple, Google and Expo, so it carries a title,
 * a short body and `{ kind, url, notificationId }` only.
 */

export type OperatorPushMessage = {
	/** The device's Expo token. */
	token: string
	title: string
	body: string
	data: { kind: string; url: string | null; notificationId: string }
	/** Our own id, echoed back with the ticket. */
	messageId: string
}

export type OperatorPushTicket =
	| { messageId: string; status: 'ok'; ticketId: string }
	/** The service says this token is no good: the device should be deleted. */
	| { messageId: string; status: 'invalid_token' }
	| {
			messageId: string
			status: 'error'
			code: string
			/** True for a 429/5xx or a network failure: the sender may retry later. */
			retryable: boolean
	  }

export interface OperatorPushProvider {
	readonly name: string
	send(messages: OperatorPushMessage[]): Promise<OperatorPushTicket[]>
}

const EXPO_SEND = 'https://exp.host/--/api/v2/push/send'
const EXPO_BATCH = 100
const TIMEOUT_MS = 8_000

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export class ExpoOperatorPushProvider implements OperatorPushProvider {
	readonly name = 'expo'

	constructor(
		private readonly options: {
			accessToken?: string
			fetchImpl?: FetchLike
		} = {},
	) {}

	async send(messages: OperatorPushMessage[]): Promise<OperatorPushTicket[]> {
		const fetchImpl = this.options.fetchImpl ?? fetch
		const out: OperatorPushTicket[] = []
		for (let start = 0; start < messages.length; start += EXPO_BATCH) {
			const batch = messages.slice(start, start + EXPO_BATCH)
			let tickets: Array<{
				status?: string
				id?: string
				details?: { error?: string }
			}> = []
			try {
				const response = await fetchImpl(EXPO_SEND, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Accept: 'application/json',
						...(this.options.accessToken
							? { Authorization: `Bearer ${this.options.accessToken}` }
							: {}),
					},
					body: JSON.stringify(
						batch.map((message) => ({
							to: message.token,
							title: message.title,
							body: message.body,
							data: message.data,
							sound: 'default',
							priority: 'high',
						})),
					),
					redirect: 'manual',
					signal: AbortSignal.timeout(TIMEOUT_MS),
				})
				if (!response.ok) {
					const retryable = response.status === 429 || response.status >= 500
					for (const message of batch) {
						out.push({
							messageId: message.messageId,
							status: 'error',
							code: `http_${response.status}`,
							retryable,
						})
					}
					continue
				}
				const json: unknown = await response.json()
				const data = (json as { data?: unknown } | null)?.data
				if (!Array.isArray(data) || data.length !== batch.length) {
					throw new Error('unexpected_response')
				}
				tickets = data as typeof tickets
			} catch {
				for (const message of batch) {
					out.push({
						messageId: message.messageId,
						status: 'error',
						code: 'provider_unreachable',
						retryable: true,
					})
				}
				continue
			}
			batch.forEach((message, index) => {
				const ticket = tickets[index]
				if (ticket?.status === 'ok' && ticket.id) {
					out.push({
						messageId: message.messageId,
						status: 'ok',
						ticketId: ticket.id,
					})
				} else if (ticket?.details?.error === 'DeviceNotRegistered') {
					out.push({ messageId: message.messageId, status: 'invalid_token' })
				} else {
					out.push({
						messageId: message.messageId,
						status: 'error',
						code: ticket?.details?.error ?? 'provider_error',
						retryable: ticket?.details?.error === 'MessageRateExceeded',
					})
				}
			})
		}
		return out
	}
}

/** In-memory emulator: records what it was asked to send. */
export class MockOperatorPushProvider implements OperatorPushProvider {
	readonly name = 'mock'
	readonly sent: OperatorPushMessage[] = []
	/** Tokens that answer `invalid_token`, to exercise device cleanup. */
	readonly invalidTokens = new Set<string>()

	async send(messages: OperatorPushMessage[]): Promise<OperatorPushTicket[]> {
		this.sent.push(...messages)
		return messages.map((message): OperatorPushTicket => {
			if (this.invalidTokens.has(message.token)) {
				return { messageId: message.messageId, status: 'invalid_token' }
			}
			return {
				messageId: message.messageId,
				status: 'ok',
				ticketId: `mock-ticket-${message.messageId}`,
			}
		})
	}
}

let override: OperatorPushProvider | null = null
let expo: ExpoOperatorPushProvider | null = null

/** Tests (and a future wiring point) install a provider here. */
export function setOperatorPushProvider(provider: OperatorPushProvider | null) {
	override = provider
}

export function getOperatorPushProvider(): OperatorPushProvider {
	if (override) return override
	// The mock never runs in production, whatever MOCKS says: it would swallow
	// every push.
	const mocks =
		String(process.env.MOCKS ?? '').toLowerCase() === 'true' &&
		process.env.NODE_ENV !== 'production'
	if (mocks) {
		override = new MockOperatorPushProvider()
		return override
	}
	expo ??= new ExpoOperatorPushProvider({
		accessToken: process.env.EXPO_ACCESS_TOKEN || undefined,
	})
	return expo
}
