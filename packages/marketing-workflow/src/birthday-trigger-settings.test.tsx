import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BirthdayTriggerSettings } from './birthday-trigger-settings.tsx'

describe('BirthdayTriggerSettings', () => {
	it('shows defaults of 7 days and UTC', () => {
		const html = renderToStaticMarkup(
			<BirthdayTriggerSettings config={{}} onChange={() => {}} />,
		)
		expect(html).toContain('Days before the birthday')
		expect(html).toContain('value="7"')
		expect(html).toContain('value="UTC"')
	})
	it('shows saved values and the organization zone default', () => {
		const html = renderToStaticMarkup(
			<BirthdayTriggerSettings
				config={{ daysBefore: 14 }}
				defaultTimeZone="Asia/Riyadh"
				onChange={() => {}}
			/>,
		)
		expect(html).toContain('value="14"')
		expect(html).toContain('value="Asia/Riyadh"')
	})
})
