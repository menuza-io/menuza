// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { CampaignForm } from './campaign-form.tsx'

i18n.loadAndActivate({ locale: 'en', messages: {} })

function setup(props: Partial<Parameters<typeof CampaignForm>[0]> = {}) {
	const posted = vi.fn((_submitter?: string | null) => {})
	// Like React Router's <Form>: a submit that was prevented is not posted.
	const onSubmit = (event: React.FormEvent) => {
		if (event.defaultPrevented) return
		event.preventDefault()
		posted((event.nativeEvent as SubmitEvent).submitter?.getAttribute('name'))
	}
	render(
		<I18nProvider i18n={i18n}>
			<MemoryRouter>
				<form onSubmit={onSubmit}>
					<CampaignForm {...props} />
				</form>
			</MemoryRouter>
		</I18nProvider>,
	)
	return { onSubmit: posted }
}

function fill(label: string, value: string) {
	fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

describe('CampaignForm pre-send check', () => {
	it('posts a clean message straight away', () => {
		const { onSubmit } = setup()
		fill('Campaign name', 'Promo')
		fill('Subject', 'Hello')
		fill('Message', 'Our new menu is here')
		fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
		expect(onSubmit).toHaveBeenCalledTimes(1)
	})

	it('holds a message with placeholder text, and sends it on Send anyway', async () => {
		const { onSubmit } = setup()
		fill('Campaign name', 'Promo')
		fill('Subject', 'Hello')
		fill('Message', 'lorem ipsum')
		fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
		expect(onSubmit).not.toHaveBeenCalled()
		expect(await screen.findByText(/placeholder text/)).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'Send anyway' }))
		expect(onSubmit).toHaveBeenCalledTimes(1)
	})

	it('offers no way past a blocking problem', async () => {
		const { onSubmit } = setup({ defaults: { channel: 'sms' } })
		fill('Campaign name', 'Promo')
		fireEvent.change(screen.getByLabelText('Message'), {
			target: { value: '   ' },
		})
		fireEvent.submit(screen.getByRole('button', { name: 'Send now' }))
		expect(onSubmit).not.toHaveBeenCalled()
		expect(await screen.findByText('The message is empty.')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Send anyway' })).toBeNull()
	})

	it('does not check when turned off', () => {
		const { onSubmit } = setup({ checkBeforeSend: false })
		fill('Campaign name', 'Promo')
		fill('Subject', 'Hello')
		fill('Message', 'lorem ipsum')
		fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
		expect(onSubmit).toHaveBeenCalledTimes(1)
	})

	it('Send anyway posts the main button, not a save-draft button before it', async () => {
		const { onSubmit } = setup({
			secondaryAction: (
				<button type="submit" name="intent" value="save">
					Save draft
				</button>
			),
		})
		fill('Campaign name', 'Promo')
		fill('Subject', 'Hello')
		fill('Message', 'lorem ipsum')
		fireEvent.click(screen.getByRole('button', { name: 'Send now' }))
		fireEvent.click(await screen.findByRole('button', { name: 'Send anyway' }))
		expect(onSubmit).toHaveBeenCalledTimes(1)
		expect(onSubmit).toHaveBeenCalledWith(null)
	})
})
