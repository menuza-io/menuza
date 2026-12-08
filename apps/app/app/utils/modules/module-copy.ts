import { type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/macro'
import { type ModuleKey } from '@repo/common/modules'

/**
 * What each module and sub-feature says in the App (#127). The registry
 * (`@repo/common/modules`) holds the English defaults Admin and emails use;
 * these are the translated versions. A test checks that every registered
 * module and sub-feature has copy here.
 */
type Copy = { label: MessageDescriptor; description: MessageDescriptor }

export const MODULE_COPY: Record<ModuleKey, Copy> = {
	staffing: {
		label: msg`Staff`,
		description: msg`Hiring, schedules, the time clock and labor costs for your team.`,
	},
	loyalty: {
		label: msg`Loyalty rewards`,
		description: msg`Points and rewards that bring guests back.`,
	},
	print_shop: {
		label: msg`Print shop`,
		description: msg`Table cards, menus and posters in your brand, as PDFs or shipped.`,
	},
}

export const SUB_FEATURE_COPY: Record<string, Copy> = {
	'staffing.timeclock': {
		label: msg`Time clock`,
		description: msg`Staff clock in and out on a shared tablet.`,
	},
	'staffing.scheduling': {
		label: msg`Scheduling`,
		description: msg`Build weekly schedules and handle swaps.`,
	},
	'staffing.labor': {
		label: msg`Labor costs`,
		description: msg`See hours and labor against sales.`,
	},
	'staffing.hiring': {
		label: msg`Hiring`,
		description: msg`Post jobs and manage applicants.`,
	},
	'print_shop.shipping': {
		label: msg`Shipped prints`,
		description: msg`Order printed pieces to your door.`,
	},
	'print_shop.canva': {
		label: msg`Canva`,
		description: msg`Import designs from Canva and send prints to it.`,
	},
}

/** Where each module lives in the App, for the "Open" link on its card. */
export const MODULE_PATHS: Record<ModuleKey, string> = {
	staffing: 'staff',
	loyalty: 'loyalty',
	print_shop: 'marketing/print',
}
