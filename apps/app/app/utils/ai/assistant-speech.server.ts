import {
	type AssistantSpeechConfig,
	assistantSpeechPolicy,
	SPEECH_AUDIO_TYPES,
	type SpeechRouteLanguage,
} from '@repo/common/assistant-speech'
import { fetchNoRedirect } from '@repo/security/fetch-no-redirect'
import { isLocalUrl } from '@repo/security/local-host'
import { readLiveEnv } from '#app/utils/env.server.ts'

/**
 * Speech to text for the assistant's microphone, for browsers that have no
 * recogniser of their own (#320). Through an OpenAI-compatible
 * `/audio/transcriptions` endpoint the deployment runs.
 *
 * - Only for an organization whose region allows a cloud speech service
 *   (`assistantSpeechPolicy`) AND whose region is the endpoint's own
 *   (`ASSISTANT_SPEECH_DATA_REGION`): there is no fallback to another region.
 * - The recording is held in memory for this one request. It is never written
 *   anywhere (no database, no storage, no log); only the words come back, and
 *   the assistant never acts on them until the member sends the message.
 * - `ASSISTANT_SPEECH_MOCK` (or `MOCKS=true`) is a local emulator, ignored
 *   unless BASE_URL is local, and the one tests use.
 */

const TRUE = ['1', 'true', 'on', 'yes']

export function isAssistantSpeechMock(): boolean {
	const on =
		TRUE.includes(readLiveEnv('ASSISTANT_SPEECH_MOCK').toLowerCase()) ||
		TRUE.includes(readLiveEnv('MOCKS').toLowerCase())
	return on && isLocalUrl(readLiveEnv('BASE_URL'))
}

function endpoint() {
	const baseUrl = readLiveEnv('ASSISTANT_SPEECH_BASE_URL')
	const apiKey = readLiveEnv('ASSISTANT_SPEECH_API_KEY')
	const model = readLiveEnv('ASSISTANT_SPEECH_MODEL')
	if (!baseUrl || !apiKey || !model) return null
	// The key and the recording travel with the request: https, or this machine.
	if (!baseUrl.toLowerCase().startsWith('https://') && !isLocalUrl(baseUrl)) {
		return null
	}
	return { baseUrl: baseUrl.replace(/\/$/, ''), apiKey, model }
}

/** What the chat is told about voice input for an organization in this region. */
export function assistantSpeechConfig(
	dataRegion: string | null | undefined,
): AssistantSpeechConfig {
	const policy = assistantSpeechPolicy(dataRegion)
	const configured =
		isAssistantSpeechMock() ||
		(endpoint() !== null &&
			readLiveEnv('ASSISTANT_SPEECH_DATA_REGION') === (dataRegion ?? ''))
	return { policy, upload: policy === 'cloud' && configured }
}

export type TranscribeResult =
	| { ok: true; text: string }
	| { ok: false; error: 'not_allowed' | 'unsupported_type' | 'failed' }

const clean = (value: string, max: number) =>
	value

		.replace(/[\u0000-\u001f\u007f]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, max)

const MOCK_TEXT: Record<SpeechRouteLanguage, string> = {
	en: 'Pause delivery for thirty minutes',
	ar: 'أوقف التوصيل لمدة ثلاثين دقيقة',
}

/** The audio's type without parameters (`audio/webm;codecs=opus` is `audio/webm`). */
export function audioBaseType(contentType: string): string {
	return contentType.toLowerCase().split(';')[0]!.trim()
}

export async function transcribeAudio(input: {
	dataRegion: string | null | undefined
	audio: Blob
	language: SpeechRouteLanguage
}): Promise<TranscribeResult> {
	if (!assistantSpeechConfig(input.dataRegion).upload) {
		return { ok: false, error: 'not_allowed' }
	}
	const type = audioBaseType(input.audio.type)
	if (!(SPEECH_AUDIO_TYPES as readonly string[]).includes(type)) {
		return { ok: false, error: 'unsupported_type' }
	}
	if (isAssistantSpeechMock()) {
		return { ok: true, text: MOCK_TEXT[input.language] }
	}
	const target = endpoint()
	if (!target) return { ok: false, error: 'not_allowed' }
	try {
		const form = new FormData()
		const extension = type.split('/')[1]!.replace('x-', '')
		form.append('file', input.audio, `speech.${extension}`)
		form.append('model', target.model)
		form.append('language', input.language)
		form.append('response_format', 'json')
		const response = await fetchNoRedirect(
			`${target.baseUrl}/audio/transcriptions`,
			{
				method: 'POST',
				headers: { Authorization: `Bearer ${target.apiKey}` },
				body: form,
				signal: AbortSignal.timeout(30_000),
			},
		)
		if (!response.ok) return { ok: false, error: 'failed' }
		const body = (await response.json()) as { text?: unknown }
		return typeof body.text === 'string'
			? { ok: true, text: clean(body.text, 1000) }
			: { ok: false, error: 'failed' }
	} catch {
		return { ok: false, error: 'failed' }
	}
}
