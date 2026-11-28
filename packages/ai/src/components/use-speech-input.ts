'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
	joinDictation,
	type RecognitionLike,
	recognitionCtor,
	SPEECH_LOCALES,
	type SpeechLanguage,
	type SpeechPolicy,
	speechSupport,
	transcriptOf,
} from './speech-input.js'

export type SpeechState = 'idle' | 'listening' | 'transcribing'

export type SpeechError =
	/** The member (or the browser) refused the microphone. */
	| 'denied'
	/** The recogniser or the speech route failed. */
	| 'failed'
	/** Nothing was heard. */
	| 'no-speech'

export type UseSpeechInputOptions = {
	policy: SpeechPolicy
	language: SpeechLanguage
	/** The text now in the message box, read when listening starts. */
	getText: () => string
	/** Receives the box's new text while the member speaks. */
	setText: (text: string) => void
	/**
	 * Turns a recording into text through the App's route, or is omitted when
	 * there is none for this organization. Never called on an on-device policy.
	 */
	transcribe?: (audio: Blob, language: SpeechLanguage) => Promise<string>
}

/**
 * Dictation into the message box (#320). Speech becomes text and nothing else:
 * the text is put in the box for the member to edit or send, a recording is
 * held in memory only until it has been turned into text, and the microphone is
 * asked for only when the member first presses the button.
 */
export function useSpeechInput({
	policy,
	language,
	getText,
	setText,
	transcribe,
}: UseSpeechInputOptions) {
	const [state, setState] = useState<SpeechState>('idle')
	const [error, setError] = useState<SpeechError | null>(null)
	const [support, setSupport] = useState(() =>
		speechSupport({ policy, hasUploadRoute: Boolean(transcribe) }),
	)
	const recognitionRef = useRef<RecognitionLike | null>(null)
	const recorderRef = useRef<{
		recorder: MediaRecorder
		stream: MediaStream
		chunks: Blob[]
	} | null>(null)
	const baseRef = useRef('')
	const setTextRef = useRef(setText)
	setTextRef.current = setText

	// Support is read once on the client (a server render has no window).
	useEffect(() => {
		setSupport(speechSupport({ policy, hasUploadRoute: Boolean(transcribe) }))
	}, [policy, transcribe])

	const finish = useCallback(() => {
		recognitionRef.current = null
		setState('idle')
	}, [])

	const startRecognition = useCallback(() => {
		const Ctor = recognitionCtor()
		if (!Ctor) return
		const recognition = new Ctor()
		recognition.lang = SPEECH_LOCALES[language]
		recognition.continuous = true
		recognition.interimResults = true
		// Where cloud speech is not allowed, recognition must stay on the device.
		if (policy === 'on-device') recognition.processLocally = true
		baseRef.current = getText()
		recognition.onresult = (event) => {
			const { final, interim } = transcriptOf(event.results)
			setTextRef.current(joinDictation(baseRef.current, `${final} ${interim}`))
		}
		recognition.onerror = (event) => {
			const code = event.error
			if (code === 'not-allowed' || code === 'service-not-allowed') {
				setError('denied')
			} else if (code === 'no-speech') {
				setError('no-speech')
			} else if (code !== 'aborted') {
				setError('failed')
			}
		}
		recognition.onend = finish
		recognitionRef.current = recognition
		setState('listening')
		try {
			recognition.start()
		} catch {
			setError('failed')
			finish()
		}
	}, [finish, getText, language, policy])

	const startRecording = useCallback(async () => {
		if (!transcribe) return
		let stream: MediaStream
		try {
			// The microphone is asked for here, on first use, and never earlier.
			stream = await navigator.mediaDevices.getUserMedia({ audio: true })
		} catch {
			setError('denied')
			return
		}
		const recorder = new MediaRecorder(stream)
		const chunks: Blob[] = []
		recorder.ondataavailable = (event) => {
			if (event.data.size > 0) chunks.push(event.data)
		}
		recorder.onstop = () => {
			for (const track of stream.getTracks()) track.stop()
			recorderRef.current = null
			const audio = new Blob(chunks, {
				type: recorder.mimeType || 'audio/webm',
			})
			chunks.length = 0
			if (audio.size === 0) {
				setError('no-speech')
				setState('idle')
				return
			}
			setState('transcribing')
			baseRef.current = getText()
			void transcribe(audio, language)
				.then((text) => {
					if (text.trim()) {
						setTextRef.current(joinDictation(baseRef.current, text))
					} else {
						setError('no-speech')
					}
				})
				.catch(() => setError('failed'))
				.finally(() => setState('idle'))
		}
		recorderRef.current = { recorder, stream, chunks }
		setState('listening')
		recorder.start()
	}, [getText, language, transcribe])

	const start = useCallback(() => {
		if (state !== 'idle') return
		setError(null)
		if (!support.supported) return
		if (support.method === 'recognition') startRecognition()
		else void startRecording()
	}, [startRecognition, startRecording, state, support])

	/** Stops listening and keeps the text so far. */
	const stop = useCallback(() => {
		recognitionRef.current?.stop()
		const recording = recorderRef.current
		if (recording && recording.recorder.state !== 'inactive') {
			recording.recorder.stop()
		}
	}, [])

	// Leaving the page drops the recogniser and releases the microphone.
	useEffect(
		() => () => {
			recognitionRef.current?.abort()
			const recording = recorderRef.current
			if (recording) {
				recording.recorder.ondataavailable = null
				recording.recorder.onstop = null
				if (recording.recorder.state !== 'inactive') recording.recorder.stop()
				for (const track of recording.stream.getTracks()) track.stop()
			}
		},
		[],
	)

	return {
		state,
		error,
		support,
		start,
		stop,
		clearError: () => setError(null),
	}
}
