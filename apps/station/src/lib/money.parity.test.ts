import {
	MONEY_PARITY_CASES,
	normalizeMoneyText,
} from '@repo/common/money-format-cases'
import { describe, expect, it } from 'vitest'
import { moneyFormatter } from './money.ts'

describe('the till writes money like every other surface (#197)', () => {
	it.each(MONEY_PARITY_CASES)('$minor $currency in $locale is $text', (c) => {
		expect(
			normalizeMoneyText(moneyFormatter(c.currency, c.locale)(c.minor)),
		).toBe(c.text)
	})
})
