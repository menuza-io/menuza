import { describe, expect, it } from 'vitest'
import {
	faqIdForSuggestion,
	introducedNames,
	mentionsCallerDetails,
	normalizeSubject,
	redactCallerDetails,
	suggestionFingerprintInput,
} from './learning.ts'

describe('redactCallerDetails', () => {
	it('removes phone numbers in every common spelling', () => {
		const text =
			'Call me on +1 (212) 555-1234 or 212.555.9876, or 2125551111. Seat 4 at 7 pm.'
		const out = redactCallerDetails(text)
		expect(out).not.toMatch(/555/)
		expect(out).not.toMatch(/2125551111/)
		// Short numbers that are not phone numbers stay.
		expect(out).toContain('Seat 4 at 7 pm')
	})

	it('removes numbers written in Arabic digits and spoken digits', () => {
		expect(redactCallerDetails('رقمي ٠٥٥٥١٢٣٤٥٦٧')).toBe('رقمي [number]')
		expect(redactCallerDetails('it is five five five one two three four')).toBe(
			'it is [number]',
		)
	})

	it('removes email addresses', () => {
		expect(
			redactCallerDetails('send it to maria.lopez@example.com please'),
		).toBe('send it to [email] please')
	})

	it('removes the names the call carries, whole and by part, in any case', () => {
		const out = redactCallerDetails(
			'Thanks Maria. Is that Maria Lopez? maria, lopez are on the booking.',
			['Maria Lopez'],
		)
		expect(out).not.toMatch(/maria|lopez/i)
		// A word that merely contains a name is not touched.
		expect(redactCallerDetails('Mariana called', ['Maria'])).toBe(
			'Mariana called',
		)
	})

	it('removes a name said after an introduction', () => {
		expect(
			redactCallerDetails("Hi, my name is Daniel Kim and I'd like a table"),
		).toBe("Hi, my name is [name] and I'd like a table")
		expect(redactCallerDetails('اسمي سارة أحمد وأريد حجزا')).toContain('[name]')
		expect(redactCallerDetails('اسمي سارة أحمد وأريد حجزا')).not.toContain(
			'سارة',
		)
	})

	it('leaves ordinary menu talk alone', () => {
		const text = 'Do you have a kids menu? Is the pasta gluten free on Friday?'
		expect(redactCallerDetails(text)).toBe(text)
		expect(mentionsCallerDetails(text)).toBe(false)
	})
})

describe('mentionsCallerDetails', () => {
	it('flags a suggestion that still carries a number, an email or a known name', () => {
		expect(mentionsCallerDetails('Call back on 212-555-1234')).toBe(true)
		expect(mentionsCallerDetails('Email sam@example.com')).toBe(true)
		expect(mentionsCallerDetails('Ask Priya about it', ['Priya Patel'])).toBe(
			true,
		)
		expect(mentionsCallerDetails('Offer a kids menu', ['Priya Patel'])).toBe(
			false,
		)
	})
})

describe('fingerprints', () => {
	it('is stable across wording noise and differs across subjects', () => {
		expect(normalizeSubject('  Do you have a KIDS menu?! ')).toBe(
			'do you have a kids menu',
		)
		const a = suggestionFingerprintInput({
			kind: 'faq',
			payload: {
				question: 'Do you have a kids menu?',
				answer: '',
				askedCount: 3,
			},
		})
		const b = suggestionFingerprintInput({
			kind: 'faq',
			payload: {
				question: 'do you have a kids menu',
				answer: 'Yes',
				askedCount: 9,
			},
		})
		const c = suggestionFingerprintInput({
			kind: 'term',
			payload: { term: 'do you have a kids menu', sayAs: '', askedCount: 1 },
		})
		expect(a).toBe(b)
		expect(a).not.toBe(c)
	})

	it('makes a stable FAQ id from the suggestion id', () => {
		expect(faqIdForSuggestion('3F2A-9C1D-0000-AAAA')).toBe(
			faqIdForSuggestion('3f2a9c1d0000aaaa'),
		)
		expect(faqIdForSuggestion('3F2A-9C1D')).toMatch(/^custom_[a-z0-9]+$/)
	})
})

describe('introducedNames', () => {
	it('collects the names speakers give, so the rest of the call can drop them', () => {
		expect(
			introducedNames('Hi, my name is Maria Lopez. Please ask for Daniel Kim.'),
		).toEqual(['Maria Lopez', 'Daniel Kim'])
		expect(introducedNames('اسمي سارة أحمد')).toEqual(['سارة أحمد'])
		expect(introducedNames('Do you have a kids menu?')).toEqual([])
	})
})
