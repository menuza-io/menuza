import { describe, expect, it } from 'vitest'
import { getLocationCurrency } from './location-currency.ts'

describe('getLocationCurrency', () => {
	it('resolves SAR for Saudi addresses', () => {
		for (const country of ['SA', 'SAU', 'Saudi Arabia', 'السعودية']) {
			expect(getLocationCurrency(JSON.stringify({ country }))).toBe('SAR')
		}
	})
	it('resolves USD for US address objects and stringified JSON', () => {
		expect(
			getLocationCurrency({
				formattedAddress: '123 Market St, San Francisco, CA 94105, USA',
				city: 'San Francisco',
				state: 'CA',
				postalCode: '94105',
				country: 'US',
				lat: 37.79,
				lng: -122.4,
			}),
		).toBe('USD')

		expect(
			getLocationCurrency(
				JSON.stringify({
					city: 'New York',
					state: 'NY',
					postalCode: '10001',
					country: 'United States',
				}),
			),
		).toBe('USD')
	})

	it('resolves CAD for Canadian addresses with country variants', () => {
		expect(
			getLocationCurrency({
				formattedAddress: '490 Bloor St W, Toronto, ON M5S 1X8, Canada',
				city: 'Toronto',
				state: 'ON',
				postalCode: 'M5S 1X8',
				country: 'CA',
				lat: 43.66,
				lng: -79.4,
			}),
		).toBe('CAD')

		expect(
			getLocationCurrency({
				formattedAddress: 'Vancouver, BC',
				city: 'Vancouver',
				state: 'BC',
				postalCode: 'V6B 1A1',
				country: 'Canada',
				lat: 49.28,
				lng: -123.12,
			}),
		).toBe('CAD')

		expect(
			getLocationCurrency(
				JSON.stringify({
					city: 'Montreal',
					state: 'QC',
					country: 'CAN',
				}),
			),
		).toBe('CAD')
	})

	it('resolves CAD when country is omitted but Canadian postal code or province is present', () => {
		expect(
			getLocationCurrency({
				formattedAddress: 'Bloor St W',
				city: 'Toronto',
				state: 'Ontario',
				postalCode: 'M5S 1X8',
				country: '',
				lat: 0,
				lng: 0,
			}),
		).toBe('CAD')

		expect(
			getLocationCurrency({
				formattedAddress: 'Robson St',
				city: 'Vancouver',
				state: 'BC',
				postalCode: '99999',
				country: '',
				lat: 0,
				lng: 0,
			}),
		).toBe('CAD')
	})

	it('falls back to USD for null, undefined, or empty address', () => {
		expect(getLocationCurrency(null)).toBe('USD')
		expect(getLocationCurrency(undefined)).toBe('USD')
		expect(getLocationCurrency('')).toBe('USD')
		expect(getLocationCurrency('invalid json')).toBe('USD')
	})
})
