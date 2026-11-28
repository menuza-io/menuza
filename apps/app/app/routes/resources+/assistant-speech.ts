import { requireUserId } from '@repo/auth'
import {
	SPEECH_LANGUAGES,
	SPEECH_MAX_BYTES,
	type SpeechRouteLanguage,
} from '@repo/common/assistant-speech'
import { type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'
import {
	assistantSpeechConfig,
	transcribeAudio,
} from '#app/utils/ai/assistant-speech.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ASSISTANT_SPEECH_RATE_LIMIT,
	checkRateLimit,
} from '#app/utils/rate-limit.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }
/** The multipart envelope around the largest recording. */
const MAX_BODY_BYTES = SPEECH_MAX_BYTES + 64 * 1024

/**
 * `GET /resources/assistant-speech?orgSlug=`: whether the assistant's
 * microphone may use a cloud speech service for this organization's region, and
 * whether there is a speech-to-text route for browsers without a recogniser
 * (#320). A member of the organization only.
 */
export async function loader({ request }: LoaderFunctionArgs) {
	await requireUserId(request)
	const orgSlug = new URL(request.url).searchParams.get('orgSlug') ?? ''
	if (!orgSlug) {
		return Response.json(
			{ error: 'invalid_request' },
			{ status: 400, headers: NO_STORE },
		)
	}
	const organization = await requireUserOrganization(request, orgSlug, {
		id: true,
		dataRegion: true,
	})
	return Response.json(assistantSpeechConfig(organization.dataRegion), {
		headers: NO_STORE,
	})
}

/**
 * `POST /resources/assistant-speech` (multipart: `orgSlug`, `language`,
 * `audio`): turns one short recording into text for the message box. The
 * recording lives in memory for this request only: it is not stored, logged or
 * kept, and only the words are returned. The assistant never acts on audio.
 */
export async function action({ request }: ActionFunctionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	const userId = await requireUserId(request)
	const declared = Number(request.headers.get('content-length') ?? 0)
	if (declared > MAX_BODY_BYTES) {
		return Response.json(
			{ error: 'too_large' },
			{ status: 413, headers: NO_STORE },
		)
	}
	const form = await request.formData().catch(() => null)
	const orgSlug = form?.get('orgSlug')
	const language = form?.get('language')
	const audio = form?.get('audio')
	if (
		typeof orgSlug !== 'string' ||
		typeof language !== 'string' ||
		!(SPEECH_LANGUAGES as readonly string[]).includes(language) ||
		!(audio instanceof Blob)
	) {
		return Response.json(
			{ error: 'invalid_request' },
			{ status: 400, headers: NO_STORE },
		)
	}
	if (audio.size === 0 || audio.size > SPEECH_MAX_BYTES) {
		return Response.json(
			{ error: audio.size === 0 ? 'invalid_request' : 'too_large' },
			{ status: audio.size === 0 ? 400 : 413, headers: NO_STORE },
		)
	}
	const organization = await requireUserOrganization(request, orgSlug, {
		id: true,
		dataRegion: true,
	})
	const limit = await checkRateLimit(
		{ type: 'user', value: userId },
		ASSISTANT_SPEECH_RATE_LIMIT,
	)
	if (!limit.allowed) {
		return Response.json(
			{ error: 'rate_limited' },
			{ status: 429, headers: NO_STORE },
		)
	}
	const result = await transcribeAudio({
		dataRegion: organization.dataRegion,
		audio,
		language: language as SpeechRouteLanguage,
	})
	if (!result.ok) {
		return Response.json(
			{ error: result.error },
			{
				status:
					result.error === 'not_allowed'
						? 403
						: result.error === 'unsupported_type'
							? 415
							: 502,
				headers: NO_STORE,
			},
		)
	}
	return Response.json({ text: result.text }, { headers: NO_STORE })
}
