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
	reservations: {
		label: msg`Reservations`,
		description: msg`Tables, online booking, the waitlist and a guestbook for your restaurant.`,
	},
	staffing: {
		label: msg`Staff`,
		description: msg`Hiring, schedules, the time clock and labor costs for your team.`,
	},
	inventory: {
		label: msg`Inventory`,
		description: msg`Stock counts, waste, deliveries and recipe costs for the kitchen.`,
	},
	loyalty: {
		label: msg`Loyalty rewards`,
		description: msg`Points and rewards that bring guests back.`,
	},
	discounts: {
		label: msg`Discounts and coupons`,
		description: msg`Automatic discounts, coupon codes and till discounts.`,
	},
	qr_ordering: {
		label: msg`QR ordering`,
		description: msg`Guests scan a table code to order, and order-ahead posters.`,
	},
	print_shop: {
		label: msg`Print shop`,
		description: msg`Table cards, menus and posters in your brand, as PDFs or shipped.`,
	},
}

export const SUB_FEATURE_COPY: Record<string, Copy> = {
	'reservations.online': {
		label: msg`Online booking`,
		description: msg`Guests book a table from your website.`,
	},
	'reservations.waitlist': {
		label: msg`Waitlist`,
		description: msg`Keep a walk-in waitlist and text guests when it is time.`,
	},
	'reservations.payments': {
		label: msg`Deposits and card guarantees`,
		description: msg`Ask for a deposit or a card to hold a booking.`,
	},
	'reservations.experiences': {
		label: msg`Experiences`,
		description: msg`Sell set events such as tastings and chef tables.`,
	},
	'reservations.voice': {
		label: msg`Phone bookings`,
		description: msg`Let the phone assistant take bookings.`,
	},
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
	'inventory.purchasing': {
		label: msg`Purchasing`,
		description: msg`Orders to suppliers and deliveries.`,
	},
	'inventory.recipes': {
		label: msg`Recipes and food cost`,
		description: msg`Cost every dish and use stock when you sell.`,
	},
	'inventory.prep': {
		label: msg`Prep lists`,
		description: msg`A daily prep plan for the kitchen.`,
	},
	'inventory.transfers': {
		label: msg`Transfers`,
		description: msg`Move stock between your places.`,
	},
	'inventory.use_by': {
		label: msg`Use-by dates`,
		description: msg`Track dates on stock and print prep labels.`,
	},
	'inventory.voice_counts': {
		label: msg`Count by voice`,
		description: msg`Speak the numbers while you count.`,
	},
	'inventory.invoice_inbox': {
		label: msg`Emailed invoices`,
		description: msg`Suppliers email invoices straight in.`,
	},
	'inventory.routines': {
		label: msg`Kitchen routines`,
		description: msg`Ready-made back-of-house routines.`,
	},
	'loyalty.redemption': {
		label: msg`Redeem rewards`,
		description: msg`Guests spend their points on rewards.`,
	},
	'loyalty.referrals': {
		label: msg`Referrals`,
		description: msg`Reward guests who bring a friend.`,
	},
	'discounts.automatic': {
		label: msg`Automatic discounts`,
		description: msg`Deals that apply on their own.`,
	},
	'discounts.coupons': {
		label: msg`Coupon codes`,
		description: msg`Codes guests type at checkout.`,
	},
	'qr_ordering.dine_in': {
		label: msg`Table tabs`,
		description: msg`Guests order and pay from the table.`,
	},
	'qr_ordering.online': {
		label: msg`Order ahead posters`,
		description: msg`A poster code that opens online ordering.`,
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
	reservations: 'reservations',
	staffing: 'staff',
	inventory: 'inventory',
	loyalty: 'loyalty',
	discounts: 'discounts',
	qr_ordering: 'settings/qr-tables',
	print_shop: 'marketing/print',
}
