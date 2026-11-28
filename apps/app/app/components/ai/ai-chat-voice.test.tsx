// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { AIChat, type AIChatVoice } from '@repo/ai'
import { act, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

/** A stand-in for the browser's recogniser that tests drive by hand. */
class FakeRecognition {
	static instances: FakeRecognition[] = []
	static onDeviceCapable = true
	lang = ''
	continuous = false
	interimResults = false
	processLocally?: boolean
	onresult: ((event: unknown) => void) | null = null
	onerror: ((event: { error?: string }) => void) | null = null
	onend: (() => void) | null = null
	started = false
	stopped = false
	constructor() {
		FakeRecognition.instances.push(this)
	}
	start() {
		this.started = true
	}
	stop() {
		this.stopped = true
		this.onend?.()
	}
	abort() {
		this.onend?.()
	}
	/** One recognition event: finals so far and, optionally, the interim words. */
	say(finals: string[], interim = '') {
		const results = [
			...finals.map((transcript) =>
				Object.assign([{ transcript }], { isFinal: true }),
			),
			...(interim
				? [Object.assign([{ transcript: interim }], { isFinal: false })]
				: []),
		]
		act(() => this.onresult?.({ resultIndex: 0, results }))
	}
}

function installRecognition(onDeviceCapable = true) {
	FakeRecognition.instances = []
	FakeRecognition.onDeviceCapable = onDeviceCapable
	if (onDeviceCapable) {
		// The property exists on the prototype in browsers that can run on the device.
		;(
			FakeRecognition.prototype as unknown as { processLocally: boolean }
		).processLocally = false
	} else {
		delete (FakeRecognition.prototype as unknown as Record<string, unknown>)
			.processLocally
	}
	vi.stubGlobal('SpeechRecognition', FakeRecognition)
	;(window as unknown as { SpeechRecognition: unknown }).SpeechRecognition =
		FakeRecognition
}

function uninstallSpeech() {
	delete (window as unknown as Record<string, unknown>).SpeechRecognition
	delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition
	delete (window as unknown as Record<string, unknown>).MediaRecorder
}

const chatFetch = vi.fn<typeof fetch>()

beforeEach(() => {
	i18n.load('en', {})
	i18n.load('ar', {})
	i18n.activate('en')
	window.sessionStorage.clear()
	chatFetch.mockReset()
	vi.stubGlobal('fetch', chatFetch)
	Element.prototype.scrollTo ??= () => {}
	Element.prototype.getAnimations ??= () => []
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver
})

afterEach(() => {
	uninstallSpeech()
	vi.unstubAllGlobals()
})

function renderChat(voice: AIChatVoice | null = { policy: 'cloud' }) {
	return render(
		<I18nProvider i18n={i18n}>
			<AIChat orgSlug="acme" persistKey="voice" voice={voice ?? undefined} />
		</I18nProvider>,
	)
}

const box = () => screen.getByRole('textbox') as HTMLTextAreaElement
const mic = () => screen.getByRole('button', { name: 'Speak your request' })

test('speaking a request in English fills the message box with text, and nothing is sent', async () => {
	installRecognition()
	const user = userEvent.setup()
	renderChat()
	// The microphone is not asked for until the button is first used.
	expect(FakeRecognition.instances).toHaveLength(0)
	await user.click(mic())
	const recognition = FakeRecognition.instances[0]!
	expect(recognition.started).toBe(true)
	expect(recognition.lang).toBe('en-US')
	expect(recognition.interimResults).toBe(true)

	recognition.say([], '86 the sal')
	expect(box().value).toBe('86 the sal')
	recognition.say(['86 the salmon'], 'and pause deliv')
	expect(box().value).toBe('86 the salmon and pause deliv')
	recognition.say(['86 the salmon and pause delivery for 30 minutes'])
	expect(box().value).toBe('86 the salmon and pause delivery for 30 minutes')
	// Speech is text first: the member sends or edits it, nothing was sent.
	expect(chatFetch).not.toHaveBeenCalled()
})

test('speaking in Arabic fills the box, and the quick switch changes the language', async () => {
	installRecognition()
	const user = userEvent.setup()
	renderChat()
	await user.click(
		screen.getByRole('button', { name: 'Speaking English. Switch to Arabic' }),
	)
	await user.click(
		screen.getByRole('button', { name: 'Speaking Arabic. Switch to English' }),
	)
	await user.click(
		screen.getByRole('button', { name: 'Speaking English. Switch to Arabic' }),
	)
	await user.click(mic())
	const recognition = FakeRecognition.instances[0]!
	expect(recognition.lang).toBe('ar-SA')
	recognition.say(['أوقف التوصيل لمدة ثلاثين دقيقة'])
	expect(box().value).toBe('أوقف التوصيل لمدة ثلاثين دقيقة')
	expect(chatFetch).not.toHaveBeenCalled()
})

test('the language follows the app language', async () => {
	installRecognition()
	i18n.activate('ar')
	const user = userEvent.setup()
	renderChat()
	await user.click(mic())
	expect(FakeRecognition.instances[0]!.lang).toBe('ar-SA')
})

test('dictation is added to what was already typed, and can be edited', async () => {
	installRecognition()
	const user = userEvent.setup()
	renderChat()
	await user.type(box(), 'Please')
	await user.click(mic())
	FakeRecognition.instances[0]!.say(['pause delivery'])
	expect(box().value).toBe('Please pause delivery')
	await user.type(box(), ' now')
	expect(box().value).toBe('Please pause delivery now')
})

test('"Stop and keep the text" stops listening and keeps the words', async () => {
	installRecognition()
	const user = userEvent.setup()
	renderChat()
	await user.click(mic())
	const recognition = FakeRecognition.instances[0]!
	recognition.say(['close the patio'])
	await user.click(
		screen.getByRole('button', { name: 'Stop and keep the text' }),
	)
	expect(recognition.stopped).toBe(true)
	expect(box().value).toBe('close the patio')
	// Back to idle: the microphone button is there again.
	expect(mic()).toBeTruthy()
})

test('an unsupported browser gets a clear message, and the microphone is never asked for', async () => {
	uninstallSpeech()
	const getUserMedia = vi.fn()
	Object.defineProperty(navigator, 'mediaDevices', {
		configurable: true,
		value: { getUserMedia },
	})
	const user = userEvent.setup()
	renderChat({ policy: 'cloud' })
	await user.click(mic())
	expect(await screen.findByRole('status')).toHaveTextContent(
		"Voice input isn't available in this browser",
	)
	expect(getUserMedia).not.toHaveBeenCalled()
	expect(box().value).toBe('')
})

test('where speech must stay on the device, a recogniser that cannot is refused with a reason', async () => {
	installRecognition(false)
	const user = userEvent.setup()
	renderChat({ policy: 'on-device' })
	await user.click(mic())
	expect(await screen.findByRole('status')).toHaveTextContent(
		"can't recognise speech on the device",
	)
	expect(FakeRecognition.instances).toHaveLength(0)
})

test('where speech must stay on the device, recognition is asked to run locally', async () => {
	installRecognition(true)
	const user = userEvent.setup()
	renderChat({ policy: 'on-device' })
	await user.click(mic())
	expect(FakeRecognition.instances[0]!.processLocally).toBe(true)
})

test('on-device only never uploads a recording, even in a browser with no recogniser', async () => {
	uninstallSpeech()
	class Recorder {
		static instances = 0
		constructor() {
			Recorder.instances++
		}
	}
	;(window as unknown as { MediaRecorder: unknown }).MediaRecorder = Recorder
	const getUserMedia = vi.fn()
	Object.defineProperty(navigator, 'mediaDevices', {
		configurable: true,
		value: { getUserMedia },
	})
	const transcribe = vi.fn()
	const user = userEvent.setup()
	renderChat({ policy: 'on-device', transcribe })
	await user.click(mic())
	expect(await screen.findByRole('status')).toBeTruthy()
	expect(getUserMedia).not.toHaveBeenCalled()
	expect(Recorder.instances).toBe(0)
	expect(transcribe).not.toHaveBeenCalled()
})

test('a browser without a recogniser records, sends the recording for text, and keeps nothing', async () => {
	uninstallSpeech()
	const track = { stop: vi.fn() }
	const stream = { getTracks: () => [track] }
	const getUserMedia = vi.fn().mockResolvedValue(stream)
	Object.defineProperty(navigator, 'mediaDevices', {
		configurable: true,
		value: { getUserMedia },
	})
	let recorder: FakeRecorder | null = null
	class FakeRecorder {
		mimeType = 'audio/webm'
		state: 'inactive' | 'recording' = 'inactive'
		ondataavailable: ((event: { data: Blob }) => void) | null = null
		onstop: (() => void) | null = null
		constructor() {
			recorder = this
		}
		start() {
			this.state = 'recording'
		}
		stop() {
			this.state = 'inactive'
			this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])]) })
			this.onstop?.()
		}
	}
	;(window as unknown as { MediaRecorder: unknown }).MediaRecorder =
		FakeRecorder
	const transcribe = vi.fn().mockResolvedValue('pause delivery for 30 minutes')
	const user = userEvent.setup()
	renderChat({ policy: 'cloud', transcribe })

	expect(getUserMedia).not.toHaveBeenCalled()
	await user.click(mic())
	expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
	await waitFor(() => expect(recorder?.state).toBe('recording'))
	await user.click(
		screen.getByRole('button', { name: 'Stop and keep the text' }),
	)

	await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1))
	const [audio, language] = transcribe.mock.calls[0]!
	expect((audio as Blob).size).toBe(3)
	expect(language).toBe('en')
	await waitFor(() => expect(box().value).toBe('pause delivery for 30 minutes'))
	// The microphone is released, and the recording is not kept anywhere.
	expect(track.stop).toHaveBeenCalled()
	expect(JSON.stringify(window.sessionStorage)).not.toContain('audio')
	expect(chatFetch).not.toHaveBeenCalled()
})

test('a blocked microphone is explained', async () => {
	installRecognition()
	const user = userEvent.setup()
	renderChat()
	await user.click(mic())
	act(() => FakeRecognition.instances[0]!.onerror?.({ error: 'not-allowed' }))
	expect(await screen.findByRole('status')).toHaveTextContent(
		'The microphone is blocked',
	)
})

test('there is no microphone when the chat is given no voice settings', () => {
	installRecognition()
	renderChat(null)
	expect(
		screen.queryByRole('button', { name: 'Speak your request' }),
	).toBeNull()
})

test('every action still needs the usual confirmation: dictated text is only sent by the member', async () => {
	installRecognition()
	chatFetch.mockResolvedValue(
		new Response('data: {"type":"start"}\n\ndata: [DONE]\n\n', {
			headers: {
				'content-type': 'text/event-stream',
				'x-vercel-ai-ui-message-stream': 'v1',
			},
		}),
	)
	const user = userEvent.setup()
	renderChat()
	await user.click(mic())
	FakeRecognition.instances[0]!.say(['pause delivery'])
	expect(chatFetch).not.toHaveBeenCalled()
	await user.click(
		screen.getByRole('button', { name: 'Stop and keep the text' }),
	)
	expect(chatFetch).not.toHaveBeenCalled()
	await user.click(screen.getByRole('button', { name: 'Send' }))
	await waitFor(() => expect(chatFetch).toHaveBeenCalledTimes(1))
})
