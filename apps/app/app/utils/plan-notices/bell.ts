import { type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/macro'
import {
	planNoticePath,
	type PlanNoticeKind,
	type PlanNoticeParams,
} from './copy.ts'

type Translate = (descriptor: MessageDescriptor) => string

/**
 * The notification bell's wording for plan notices (#323, #322, #128), in the
 * member's own language. Built from the stored title, place, date and counts
 * only (the same facts the email carries): never a guest, a card or an amount.
 */
export function planNoticeBellCopy(
	kind: PlanNoticeKind,
	params: PlanNoticeParams,
	_: Translate,
): { subject: string; body: string } {
	const title = params.title ?? ''
	const locationName = params.locationName ?? ''
	const date = params.date ?? ''
	const quantity = params.quantity ?? 0
	switch (kind) {
		case 'feature_ready':
			return {
				subject: _(msg`**${title}** is ready`),
				body: _(
					msg`You asked us to tell you. It is turned on for your restaurant.`,
				),
			}
		case 'labs_withdrawn':
			return {
				subject: _(msg`The **${title}** preview has ended`),
				body: params.notice
					? params.notice
					: _(msg`It is turned off. Everything you entered is kept.`),
			}
		case 'season_resume_soon':
			return {
				subject: _(msg`**${locationName}** reopens on ${date}`),
				body: _(
					msg`It takes orders and bookings again and is billed again from that day.`,
				),
			}
		case 'season_resumed':
			return {
				subject: _(msg`**${locationName}** is open again`),
				body: _(
					msg`It takes orders and bookings again and is billed again from today.`,
				),
			}
		case 'billing_changed':
			return {
				subject: _(msg`Your billed locations changed`),
				body: _(msg`Your subscription now covers ${quantity} live locations.`),
			}
	}
}

export { planNoticePath }
