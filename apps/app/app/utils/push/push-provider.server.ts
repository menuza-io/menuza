import {
	ExpoPushProvider,
	MockPushProvider,
	type PushMessage,
	type PushProvider,
	type PushReceipt,
	type PushTicket,
} from '@repo/common/expo-push'

/**
 * The operator push provider (the shared Expo provider in `@repo/common`).
 * A payload passes through Apple, Google and Expo, so it carries a title, a
 * short body and `{ kind, url, notificationId }` only.
 */
export type OperatorPushMessage = PushMessage & {
	data: { kind: string; url: string | null; notificationId: string }
}
export type OperatorPushTicket = PushTicket
export type OperatorPushReceipt = PushReceipt
export interface OperatorPushProvider extends PushProvider {
	send(messages: OperatorPushMessage[]): Promise<OperatorPushTicket[]>
}
export class ExpoOperatorPushProvider extends ExpoPushProvider {
	override send(
		messages: OperatorPushMessage[],
	): Promise<OperatorPushTicket[]> {
		return super.send(messages)
	}
}
export class MockOperatorPushProvider extends MockPushProvider {
	override send(
		messages: OperatorPushMessage[],
	): Promise<OperatorPushTicket[]> {
		return super.send(messages)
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
