import { describe, expect, it } from 'vitest'

import {
	birthMonthDayFromSelections,
	daysInMonth,
	splitBirthMonthDay,
} from './birthday-field.ts'

describe('birthday field', () => {
	it('builds MM-DD, null to clear, undefined when incomplete', () => {
		expect(birthMonthDayFromSelections('3', '7')).toBe('03-07')
		expect(birthMonthDayFromSelections('', '')).toBeNull()
		expect(birthMonthDayFromSelections('3', '')).toBeUndefined()
		expect(birthMonthDayFromSelections('2', '30')).toBeUndefined()
		expect(birthMonthDayFromSelections('2', '29')).toBe('02-29')
	})
	it('splits a stored value and ignores junk', () => {
		expect(splitBirthMonthDay('12-05')).toEqual({ month: '12', day: '5' })
		expect(splitBirthMonthDay('13-01')).toEqual({ month: '', day: '' })
		expect(splitBirthMonthDay(null)).toEqual({ month: '', day: '' })
	})
	it('knows month lengths', () => {
		expect(daysInMonth(2)).toBe(29)
		expect(daysInMonth(4)).toBe(30)
		expect(daysInMonth(1)).toBe(31)
	})
})
