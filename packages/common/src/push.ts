import { z } from 'zod'

/** An Expo push token, as `expo-notifications` returns it. */
export const expoPushTokenSchema = z
	.string()
	.trim()
	.max(300)
	.regex(/^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{8,200}\]$/)

export const PUSH_PLATFORMS = ['ios', 'android'] as const
export type PushPlatform = (typeof PUSH_PLATFORMS)[number]

/** Most phones one member can have registered; the oldest go first. */
export const MAX_OPERATOR_DEVICES = 10

/** Most phones one customer can have registered; the oldest go first. */
export const MAX_CUSTOMER_DEVICES = 5

export const CUSTOMER_PUSH_KINDS = ['service', 'marketing'] as const
export type CustomerPushKind = (typeof CUSTOMER_PUSH_KINDS)[number]

/**
 * A page on the customer's own site, as a path (`/profile`, `/shop`). Never an
 * absolute address: the app joins it to the site it is bound to, so a push can
 * not send a customer to another host.
 */
export const customerPushPathSchema = z
	.string()
	.max(300)
	.regex(/^\/(?!\/)[^\s\\]*$/)

/**
 * What a customer push may carry. It passes through Apple, Google and Expo, so
 * there is no field for a name, phone number, email or any other personal
 * data: a title, a short body, a kind and a site path. `.strict()` rejects
 * any extra key, so a caller cannot slip one in.
 */
export const customerPushPayloadSchema = z
	.object({
		kind: z.enum(CUSTOMER_PUSH_KINDS),
		title: z.string().trim().min(1).max(80),
		body: z.string().trim().min(1).max(240),
		path: customerPushPathSchema.nullable().default(null),
		/** An opaque id for the message, echoed back when the customer taps it. */
		messageId: z
			.string()
			.regex(/^[A-Za-z0-9_-]{1,64}$/)
			.optional(),
	})
	.strict()
export type CustomerPushPayload = z.input<typeof customerPushPayloadSchema>

export const customerPushDeviceInputSchema = z
	.object({
		token: expoPushTokenSchema,
		platform: z.enum(PUSH_PLATFORMS),
		locale: z
			.string()
			.trim()
			.max(16)
			.regex(/^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/)
			.default('en'),
	})
	.strict()

export const customerPushPreferencesInputSchema = z
	.object({ marketing: z.boolean() })
	.strict()
