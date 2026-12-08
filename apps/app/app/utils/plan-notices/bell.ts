import { type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/macro'
import {
	planNoticePath,
	type PlanNoticeKind,
	type PlanNoticeParams,
} from './copy.ts'

type Translate = (descriptor: MessageDescriptor) => string

/**
 * The notification bell's wording for plan notices (#323, #322), in the
 * member's own language. Built from the stored title and note
 * only (the same facts the email carries): never a guest, a card or an amount.
 */
export function planNoticeBellCopy(
	kind: PlanNoticeKind,
	params: PlanNoticeParams,
	_: Translate,
): { subject: string; body: string } {
	const title = params.title ?? ''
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
	}
}

export { planNoticePath }
