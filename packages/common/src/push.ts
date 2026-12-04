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
