import { type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/macro'
import {
	PHONE_USAGE_ALERT_TYPE,
	PHONE_USAGE_CAP_TYPE,
} from '@repo/common/phone-usage'

/** The in-app notice of the phone agent's monthly spending alert and cap (#308). */
export type PhoneUsageNoticeKind = 'alert' | 'cap'

export function phoneUsageNoticeKind(
	type: unknown,
): PhoneUsageNoticeKind | null {
	if (type === PHONE_USAGE_ALERT_TYPE) return 'alert'
	if (type === PHONE_USAGE_CAP_TYPE) return 'cap'
	return null
}

export const PHONE_USAGE_NOTICE_COPY: Record<
	PhoneUsageNoticeKind,
	{ subject: MessageDescriptor; body: MessageDescriptor }
> = {
	alert: {
		subject: msg`**Your phone agent has used most of its included minutes**`,
		body: msg`Open Usage to see this month's minutes and the estimated cost.`,
	},
	cap: {
		subject: msg`**Your phone agent reached its limit**`,
		body: msg`New calls now go to your staff until next month, or until you raise the limit.`,
	},
}

export function phoneUsageNoticePath(): string {
	return '/phone-agent/usage'
}
