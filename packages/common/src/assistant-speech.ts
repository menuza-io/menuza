/**
 * Voice input for the AI assistant (#320), shared by the chat and the App's
 * speech-to-text route. Speech becomes text in the message box; the assistant
 * never acts on audio and audio is never stored.
 */

export const ASSISTANT_SPEECH_PATH = '/resources/assistant-speech'

/**
 * The regions where a cloud speech service is allowed (the browser's own
 * recogniser, and the App's speech-to-text route). Every other region gets
 * on-device recognition only, so a recording of a KSA operator's voice is never
 * processed outside the kingdom.
 */
export const CLOUD_SPEECH_REGIONS = ['us'] as const

export type AssistantSpeechPolicy = 'cloud' | 'on-device'

export function assistantSpeechPolicy(
	dataRegion: string | null | undefined,
): AssistantSpeechPolicy {
	return (CLOUD_SPEECH_REGIONS as readonly string[]).includes(dataRegion ?? '')
		? 'cloud'
		: 'on-device'
}

/** About a minute of compressed speech. */
export const SPEECH_MAX_BYTES = 2_000_000

export const SPEECH_AUDIO_TYPES = [
	'audio/webm',
	'audio/ogg',
	'audio/mp4',
	'audio/mpeg',
	'audio/wav',
	'audio/x-wav',
	'audio/x-m4a',
	'audio/aac',
] as const

export const SPEECH_LANGUAGES = ['en', 'ar'] as const
export type SpeechRouteLanguage = (typeof SPEECH_LANGUAGES)[number]

/** What the route tells the chat about voice input for this organization. */
export type AssistantSpeechConfig = {
	policy: AssistantSpeechPolicy
	/** A speech-to-text route is set up and allowed for this organization's region. */
	upload: boolean
}
