/**
 * Voice input for the assistant (#320): words, not audio. Speech becomes text
 * in the message box and the member sends or edits it; the assistant never acts
 * on audio, and nothing here keeps a recording.
 *
 * Two ways to get text, chosen by what the browser has and what the
 * organization's region allows:
 *
 * 1. The browser's own recogniser (`SpeechRecognition`). Where the region does
 *    not allow a cloud speech service the recogniser must run on the device
 *    (`processLocally`); a browser that cannot is reported as unsupported.
 * 2. Recorded audio sent to the App's speech-to-text route, only where a speech
 *    service is allowed for the organization's region.
 */

export type SpeechLanguage = 'en' | 'ar'

/** Where speech may be processed for this organization. */
export type SpeechPolicy =
	/** A cloud speech service is allowed: the browser's recogniser, else a recording sent to the route. */
	| 'cloud'
	/** Only on the device: no cloud recogniser, no upload. */
	| 'on-device'

export const SPEECH_LOCALES: Record<SpeechLanguage, string> = {
	en: 'en-US',
	ar: 'ar-SA',
}

export function speechLanguageFor(locale: string | undefined): SpeechLanguage {
	return locale?.toLowerCase().startsWith('ar') ? 'ar' : 'en'
}

/** The slice of the Web Speech API this uses (it is not in lib.dom everywhere). */
export type RecognitionResultList = ArrayLike<
	ArrayLike<{ transcript: string }> & { isFinal: boolean }
>
export type RecognitionEventLike = {
	resultIndex: number
	results: RecognitionResultList
}
export interface RecognitionLike {
	lang: string
	continuous: boolean
	interimResults: boolean
	/** Chrome: recognise on the device, never in the cloud. */
	processLocally?: boolean
	onresult: ((event: RecognitionEventLike) => void) | null
	onerror: ((event: { error?: string }) => void) | null
	onend: (() => void) | null
	start: () => void
	stop: () => void
	abort: () => void
}
export type RecognitionCtor = new () => RecognitionLike

type SpeechWindow = {
	SpeechRecognition?: RecognitionCtor
	webkitSpeechRecognition?: RecognitionCtor
	MediaRecorder?: unknown
	navigator?: { mediaDevices?: { getUserMedia?: unknown } }
}

export function recognitionCtor(
	win: SpeechWindow | undefined = typeof window === 'undefined'
		? undefined
		: (window as unknown as SpeechWindow),
): RecognitionCtor | null {
	return win?.SpeechRecognition ?? win?.webkitSpeechRecognition ?? null
}

export function canRecordAudio(
	win: SpeechWindow | undefined = typeof window === 'undefined'
		? undefined
		: (window as unknown as SpeechWindow),
): boolean {
	return Boolean(
		win?.MediaRecorder &&
		typeof win.navigator?.mediaDevices?.getUserMedia === 'function',
	)
}

export type SpeechSupport =
	| { supported: true; method: 'recognition' | 'recording' }
	| {
			supported: false
			reason: 'no-browser-support' | 'on-device-unavailable'
	  }

/**
 * Which way speech becomes text here, or why it cannot. `hasUploadRoute` says
 * the App has a speech-to-text route for this organization (and its region
 * allows it).
 */
export function speechSupport(input: {
	policy: SpeechPolicy
	hasUploadRoute: boolean
	win?: SpeechWindow
}): SpeechSupport {
	const Ctor = recognitionCtor(input.win)
	if (input.policy === 'on-device') {
		// Only a recogniser that can run on the device qualifies.
		if (Ctor && 'processLocally' in Ctor.prototype) {
			return { supported: true, method: 'recognition' }
		}
		return {
			supported: false,
			reason: Ctor ? 'on-device-unavailable' : 'no-browser-support',
		}
	}
	if (Ctor) return { supported: true, method: 'recognition' }
	if (input.hasUploadRoute && canRecordAudio(input.win)) {
		return { supported: true, method: 'recording' }
	}
	return { supported: false, reason: 'no-browser-support' }
}

/** What was dictated, joined onto the text that was already in the box. */
export function joinDictation(base: string, dictated: string): string {
	const spoken = dictated.replace(/\s+/g, ' ').trim()
	if (!spoken) return base
	if (!base.trim()) return spoken
	return `${base.replace(/\s+$/, '')} ${spoken}`
}

/** The text of every result of a recognition event, finals and the interim one. */
export function transcriptOf(results: RecognitionResultList): {
	final: string
	interim: string
} {
	let final = ''
	let interim = ''
	for (let index = 0; index < results.length; index++) {
		const result = results[index]!
		const text = result[0]?.transcript ?? ''
		if (result.isFinal) final += `${text} `
		else interim += text
	}
	return { final: final.trim(), interim: interim.trim() }
}
