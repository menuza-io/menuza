import { describe, expect, it } from 'vitest'
import {
	joinDictation,
	speechLanguageFor,
	speechSupport,
	transcriptOf,
} from './speech-input.js'

class Recognizer {}
// Browsers that can run recognition on the device expose it on the prototype.
Object.defineProperty(Recognizer.prototype, 'processLocally', {
	value: false,
	writable: true,
})
class CloudOnlyRecognizer {}

describe('speechLanguageFor', () => {
	it('follows the app language: Arabic for ar, English otherwise', () => {
		expect(speechLanguageFor('ar')).toBe('ar')
		expect(speechLanguageFor('ar-SA')).toBe('ar')
		expect(speechLanguageFor('en')).toBe('en')
		expect(speechLanguageFor('fr')).toBe('en')
		expect(speechLanguageFor(undefined)).toBe('en')
	})
})

describe('joinDictation', () => {
	it('adds the words to what is already typed, with one space', () => {
		expect(joinDictation('', ' hello   world ')).toBe('hello world')
		expect(joinDictation('Please  ', 'pause delivery')).toBe(
			'Please pause delivery',
		)
		expect(joinDictation('Keep this', '   ')).toBe('Keep this')
	})
})

describe('transcriptOf', () => {
	it('separates the finished words from the interim ones', () => {
		const results = [
			Object.assign([{ transcript: 'pause' }], { isFinal: true }),
			Object.assign([{ transcript: 'delivery' }], { isFinal: true }),
			Object.assign([{ transcript: 'for thir' }], { isFinal: false }),
		]
		expect(transcriptOf(results)).toEqual({
			final: 'pause delivery',
			interim: 'for thir',
		})
	})
})

describe('speechSupport', () => {
	const recording = {
		MediaRecorder: class {},
		navigator: { mediaDevices: { getUserMedia: () => {} } },
	}

	it('uses the browser recogniser where cloud speech is allowed', () => {
		expect(
			speechSupport({
				policy: 'cloud',
				hasUploadRoute: false,
				win: { SpeechRecognition: Recognizer as never },
			}),
		).toEqual({ supported: true, method: 'recognition' })
	})

	it('falls back to a recording only where cloud speech is allowed and a route exists', () => {
		expect(
			speechSupport({ policy: 'cloud', hasUploadRoute: true, win: recording }),
		).toEqual({ supported: true, method: 'recording' })
		expect(
			speechSupport({ policy: 'cloud', hasUploadRoute: false, win: recording }),
		).toEqual({ supported: false, reason: 'no-browser-support' })
		expect(
			speechSupport({ policy: 'cloud', hasUploadRoute: true, win: {} }),
		).toEqual({ supported: false, reason: 'no-browser-support' })
	})

	it('on-device only: a recogniser that can run on the device, nothing else', () => {
		expect(
			speechSupport({
				policy: 'on-device',
				hasUploadRoute: true,
				win: { SpeechRecognition: Recognizer as never, ...recording },
			}),
		).toEqual({ supported: true, method: 'recognition' })
		expect(
			speechSupport({
				policy: 'on-device',
				hasUploadRoute: true,
				win: { SpeechRecognition: CloudOnlyRecognizer as never, ...recording },
			}),
		).toEqual({ supported: false, reason: 'on-device-unavailable' })
		// No upload, however much of a recorder there is.
		expect(
			speechSupport({
				policy: 'on-device',
				hasUploadRoute: true,
				win: recording,
			}),
		).toEqual({ supported: false, reason: 'no-browser-support' })
	})
})
