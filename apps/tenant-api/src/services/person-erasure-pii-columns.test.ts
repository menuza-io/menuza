import * as schema from '@repo/tenant-db'
import { getTableConfig } from 'drizzle-orm/sqlite-core'
import { describe, expect, it } from 'vitest'

/**
 * Schema-driven guard for the person erasure flow (`person-erasure-service.ts`).
 *
 * Every column of every table in the regional tenant schema whose name looks
 * like personal data must be either COVERED by the erasure (with a note on how)
 * or explicitly ALLOWED (with the reason it is not a customer's data). Adding a
 * table or a column that looks like PII fails this test until someone decides
 * which one it is. The behavioral twin is `person-erasure.test.ts`, which seeds
 * a person across the tables and scans a dump of the whole database.
 */

const PII_COLUMN =
	/((^|_)phone|(^|_)email|first_name|last_name|full_name|display_name|caller_name|contact_name|address|postal|_lat$|_lng$|^lat$|^lng$|ip_hash|stripe_|last4|payment_method|customer_ref|card_|allerg|dietary|guest_requests|staff_notes|^transcript$|^summary$|^values$|^details$|^body$|^notes?$|token_hash|date_of_birth|^name$|staff_name$|guest_name)/

/** Columns the erasure removes or scrubs, and how. */
const COVERED: Record<string, string> = {
	'pos_orders.ready_text_phone':
		'scrubbed by normalised phone (ready_text_sent_at and the status stay); omitted from revision history and held records, also expires after 30 days',
	'pos_orders.customer_phone':
		'scrubbed by normalised phone; omitted from revision history and held records, also expires after 30 days',
	'pos_orders.delivery_address':
		'scrubbed by normalised phone (#164); omitted from revision history and held records, also expires after 30 days',
	'pos_orders.delivery_postal_code':
		'scrubbed by normalised phone (#164); omitted from revision history and held records, also expires after 30 days',
	'pos_orders.delivery_lat':
		'scrubbed by normalised phone (#164); omitted from revision history and held records, also expires after 30 days',
	'pos_orders.delivery_lng':
		'scrubbed by normalised phone (#164); omitted from revision history and held records, also expires after 30 days',
	'customers.name': 'row deleted',
	'customers.email': 'row deleted',
	'customers.phone': 'row deleted',
	'customers.phone_verified': 'row deleted',
	'customers.phone_verification_code': 'row deleted',
	'customers.phone_verification_expires_at': 'row deleted',
	'customers.refresh_token_hash': 'row deleted',
	'customers.stripe_customer_id': 'row deleted',
	'customers.birth_month_day': 'row deleted (#151); never exported or logged',
	'customers.birth_month_day_set_at': 'row deleted',
	'customer_subscriptions.confirmed_email_hash':
		'HMAC of the address, deleted with the subscription by customer id',
	'customer_refresh_tokens.token_hash': 'deleted by customer id',
	'customer_push_devices.token_hash':
		'HMAC of the device push token, deleted with the device by customer id (#105)',
	'customer_payment_methods.stripe_payment_method_id': 'deleted by customer id',
	'customer_payment_methods.last4': 'deleted by customer id',
	'shop_orders.stripe_checkout_session_id':
		'provider reference, no person data; order totals are kept, customer link nulled',
	'shop_orders.stripe_payment_intent_id':
		'provider reference, no person data; order totals are kept, customer link nulled',
	'restaurant_orders.contact_name':
		'scrubbed by customer id, normalised phone or case-insensitive email',
	'restaurant_orders.contact_phone':
		'scrubbed by customer id, normalised phone or case-insensitive email',
	'restaurant_orders.contact_email':
		'scrubbed by customer id, normalised phone or case-insensitive email',
	'restaurant_orders.delivery_address': 'scrubbed with the order contact',
	'restaurant_orders.delivery_postal_code': 'scrubbed with the order contact',
	'restaurant_orders.delivery_lat': 'scrubbed with the order contact',
	'restaurant_orders.delivery_lng': 'scrubbed with the order contact',
	'restaurant_orders.receipt_token_hash':
		'replaced by a random value, so the old receipt link stops working',
	'restaurant_orders.payment_token_hash': 'nulled with the order contact',
	'restaurant_orders.card_brand': 'nulled with the order contact',
	'restaurant_orders.card_last4': 'nulled with the order contact',
	'catering_quotes.contact_name':
		'scrubbed by customer id, paid order, normalised phone or case-insensitive email; version bumped to burn quote link',
	'catering_quotes.contact_phone':
		'scrubbed by customer id, paid order, normalised phone or case-insensitive email; version bumped to burn quote link',
	'catering_quotes.contact_email':
		'scrubbed by customer id, paid order, normalised phone or case-insensitive email; version bumped to burn quote link',
	'website_form_submissions.values':
		'redacted when a field holds the erased phone or email as a whole token (best effort, free text)',
	'voice_calls.caller_phone': 'call deleted by phone or customer id',
	'voice_calls.summary': 'call deleted',
	'voice_calls.transcript': 'call deleted',
	'voice_call_reviews.note':
		'cleared by the voice_calls delete trigger (migration 0078) when the call is deleted by phone or customer id; the retention purge clears it with the transcript (#354)',
	'voice_call_requests.caller_name': 'deleted by phone',
	'voice_call_requests.caller_phone': 'deleted by phone',
	'voice_call_requests.details': 'deleted by phone',
	'voice_sms_sends.to_phone': 'deleted by phone',
	'voice_link_handoffs.sent_to_phone': 'nulled by phone',
	'voice_link_handoffs.token_hash': 'handoff deleted with its call',
	'rsv_guests.first_name': 'anonymized',
	'rsv_guests.last_name': 'anonymized',
	'rsv_guests.phone_e164': 'nulled',
	'rsv_guests.email_norm': 'nulled',
	'rsv_guests.allergy_notes': 'nulled',
	'rsv_guest_notes.body': 'deleted',
	'rsv_holds.token_hash': 'hold deleted with the booking',
	'rsv_holds.ip_hash': 'hold deleted with the booking',
	'rsv_notify_requests.contact_phone_e164': 'nulled',
	'rsv_notify_requests.contact_email_norm': 'nulled',
	'rsv_notify_requests.ip_hash': 'nulled',
	'rsv_waitlist_entries.display_name': 'set to "Removed Guest"',
	'rsv_waitlist_entries.phone_e164': 'nulled',
	'rsv_waitlist_entries.email_norm': 'nulled',
	'rsv_waitlist_entries.notes': 'nulled',
	'rsv_waitlist_entries.ip_hash': 'nulled',
	'rsv_reservations.guest_requests': 'nulled',
	'rsv_reservations.dietary_notes': 'nulled',
	'rsv_reservations.staff_notes': 'nulled',
	'rsv_reservations.ip_hash': 'nulled',
	'rsv_payments.payment_method_ref': 'nulled',
	'rsv_payments.customer_ref': 'nulled',
	'rsv_payments.card_brand': 'nulled',
	'rsv_payments.card_last4': 'nulled',
	'rsv_payments.card_exp_month':
		'card metadata, with the nulled card brand and last4 it identifies no one',
	'rsv_payments.card_exp_year':
		'card metadata, with the nulled card brand and last4 it identifies no one',
	'customers.refresh_token_expires_at': 'row deleted',
	'restaurant_orders.delivery_notes': 'scrubbed with the order contact',
	'qr_tabs.guest_name':
		'nulled with the scrubbed rounds of the tab, or by normalised phone',
	'qr_tabs.guest_phone':
		'nulled with the scrubbed rounds of the tab, or by normalised phone',
	'qr_tabs.payment_token_hash': 'nulled with the tab guest',
	'loyalty_ledger.note':
		'operator note on a manual adjustment, nulled with the member by the erasure (the only update the append-only trigger allows)',
	'loyalty_refunds.note':
		'operator note on a recorded refund, nulled with the member by the erasure (the only update the append-only trigger allows)',
	'loyalty_welcome_grants.phone_hash':
		'purpose-prefixed keyed HMAC of verified E.164 phone retained after erasure so re-joining never re-grants welcome bonus (member_id is nulled)',
	'loyalty_referrals.friend_phone_hash':
		'purpose-prefixed keyed HMAC of friend phone retained after erasure for one-per-phone abuse prevention (friend_customer_id, friend_member_id and device_hash are nulled)',
	'restaurant_order_refunds.note':
		'operator note on an order refund, nulled with the scrubbed order (the only update the append-only trigger allows)',
	'qr_tab_refunds.note':
		'operator note on a tab payment refund, nulled with the scrubbed tab (the only update the append-only trigger allows)',
	'loyalty_member_bindings.token_hash':
		'till binding deleted with the member by the erasure',
	'sms_send_events.phone_hash':
		'keyed HMAC used to count send-code requests; deleted by phone, and by the regional tick after 24 hours',
	'sms_inbound_events.phone_hash':
		'purpose-prefixed keyed HMAC of the sender of a STOP, START or HELP reply (#75); deleted by phone, and pruned after 90 days',
	'gift_cards.purchaser_email':
		'nulled by the purchaser account or the lower-cased email (gift-card-erasure.ts); the card, its ledger and balance stay',
	'gift_cards.recipient_email':
		'nulled by the lower-cased email; an undelivered card is then not delivered and a manager can refund it',
	'gift_card_ledger.note':
		'operator note on a card of the person, nulled (the one update the append-only trigger allows besides the actor name)',
	'gift_card_purchase_attempts.email_hash':
		"keyed HMAC of the buyer email for purchase limits; deleted by the HMAC of the erased emails and with the rows of the person's cards",
	'gift_card_show_tokens.token_hash': 'till QR tokens deleted by customer id',
	'customer_addresses.postal_code':
		'saved delivery address (#113), deleted by customer id',
	'customer_addresses.notes':
		'gate code or delivery note on a saved address (#113), deleted by customer id',
	'customer_addresses.lat':
		'saved delivery point (#113), deleted by customer id',
	'customer_addresses.lng':
		'saved delivery point (#113), deleted by customer id',
	'group_carts.host_first_name':
		'first name of the host of a group order (#170): the group is deleted with its host by customer id, when the host ends it, and after 7 idle days',
	'group_cart_people.first_name':
		'first name a friend typed to join a group order (#170); the friend has no account, so the row is deleted with the group (host erasure, ending it, 7 idle days); a checked-out order keeps no name, the "For Sam" label is removed from its lines when the order is scrubbed',
	'group_cart_people.token_hash':
		'hash of the random per-person group token (#170), deleted with the group',
	'order_problems.note':
		"the guest's words about an order problem (#191), nulled with the scrubbed order together with the photo",
	'print_jobs.payload':
		'the ticket document a cloud printer was sent (guest first name, delivery address, group "For Sam" labels): deleted with the scrubbed order by source id',
	'order_problem_replies.body':
		'the words of the guest and of the restaurant on an order problem (#191), emptied with the scrubbed order (the one update the append-only trigger allows)',
}

/** Whole domains that are not a customer's data, with the reason. */
const ALLOWED_TABLES: Array<[RegExp, string]> = [
	[
		/^(staff_|hiring_|kiosk_|schedule_|shift|time_|sales_|tip_|onboarding_|labor_|staffing_)/,
		'staff module: people who work here or apply to, with their own erasure and retention (docs/staffing.md, ADR 047), not customers',
	],
]

const staffAtTheTill =
	'staff member who worked the till, not a customer; replaced by erasePosStaffNames when that person is erased'

const inventoryOperatorName =
	'inventory catalogue or setup name typed by the operator (an item, unit, storage area or count list), not about a person'
const inventoryStockNote =
	'operator or staff note about stock (an item, a stock change, waste), not about a customer; the append-only triggers allow clearing a movement or waste note'
const inventorySupplierContact =
	'business contact of a supplier the organization buys from, typed by the operator; not a customer, edited or archived with the supplier'
const inventoryActorId =
	'opaque id of the operator or staff member who did it (never a name), not a customer; staff ids follow the staff module retention'

/** Single columns that look like PII but are not a customer's data. */
const ALLOWED_COLUMNS: Record<string, string> = {
	'inv_count_entries.transcript':
		'the words a stock count was spoken in (#488): item names and amounts the counter said, kept for the review; the recording itself is never stored. Not about a customer',
	'inv_invoice_inbox.from_address':
		'the sender address of a supplier invoice email (#503): a supplier business contact, not a customer; the inbox row follows the invoice retention',
	'inv_invoice_senders.address':
		'a supplier address the owner allowed to send invoices (#503): a business contact, not a customer',
	'loyalty_rewards.name': 'reward title written by the operator',
	'print_devices.name': 'printer title written by the operator (#117)',
	'delivery_run_positions.lat':
		'the driver’s own shared position (staff, not a customer), one row per open run, deleted when the run ends (#287)',
	'delivery_run_positions.lng':
		'the driver’s own shared position (staff, not a customer), one row per open run, deleted when the run ends (#287)',
	'restaurant_orders.guest_allergy':
		'a yes the guest ticked (#294): a flag for the kitchen ticket header, never their words, which stay in the line and order notes',
	'restaurant_orders.gift_card_cents':
		'amount in cents paid with a gift card; no person data',
	'gift_cards.last4':
		'last four characters of the gift card code (not a payment card), kept so the card stays recognisable',
	'gift_cards.external_last4':
		"last four characters of an imported card's old number (not a payment card), kept for recognition",
	'gift_card_ledger.card_id': 'opaque id of the gift card, not a person',
	'gift_card_purchase_attempts.card_id':
		"opaque id of the gift card; rows of an erased person's cards are deleted",
	'gift_card_show_tokens.card_id':
		"opaque id of the gift card; the person's tokens are deleted by customer id",
	'gift_card_idempotency_keys.card_id':
		"opaque id of the gift card; stored responses of an erased person's cards are deleted",
	'sms_send_events.ip_hash':
		'purpose-prefixed keyed HMAC of the requesting IP, used only for send-code limits and pruned by the regional tick after 24 hours',
	'pos_terminal_profiles.name':
		'terminal profile title written by the operator',
	'pos_roles.name':
		'till role title written by the operator (#230), not a person',
	'marketing_campaigns.name': 'campaign title written by the operator',
	'marketing_journeys.name': 'journey title written by the operator',
	'marketing_audiences.name': 'audience title written by the operator',
	'website_forms.name': 'form title written by the operator',
	'restaurant_orders.payment_method':
		'cash or card, not personal data; the order totals are kept',
	'qr_tabs.payment_method':
		'counter or online, not personal data; the tab totals are kept',
	'qr_settings.require_guest_name':
		'organization setting (a yes/no switch), holds no one’s name',
	'qr_settings.require_guest_phone':
		'organization setting (a yes/no switch), holds no one’s phone',
	'voice_line_verifications.to_phone':
		"the organization's own phone line being verified, not a customer",
	'rsv_areas.name': 'room name written by the operator',
	'rsv_policies.name': 'policy title written by the operator',
	'rsv_section_layouts.name': 'layout title written by the operator',
	'rsv_sections.name': 'section title written by the operator',
	'rsv_services.name': 'service title written by the operator',
	'rsv_special_days.name': 'special day title written by the operator',
	'rsv_tags.name': 'tag catalog entry, not tied to a person',
	'rsv_blocks.note': 'operator note about a table block, not about a guest',
	'rsv_service_notes.body': 'operator note about a service period, not a guest',
	'rsv_message_texts.custom_note':
		'text the organization wrote for its messages',
	'rsv_location_settings.contact_phone': "the restaurant's own phone number",
	'rsv_location_settings.max_active_per_phone': 'a numeric limit',
	'rsv_location_settings.block_same_phone_overlap': 'a boolean setting',
	'rsv_guests.marketing_email_consent_at':
		'deprecated timestamp column, never read or written (single consent source)',
	'rsv_guests.marketing_sms_consent_at':
		'deprecated timestamp column, never read or written (single consent source)',
	'rsv_guests.consent_text_version': 'deprecated, a text version label',
	'voice_calls.transfer_contact_id': 'opaque id of an organization contact',
	'pos_orders.guest_name':
		'phone-order names scrubbed by matching phone, otherwise unlinked counter guest names; all expire after 30 days and are omitted from revision history',
	'pos_orders.staff_name':
		'staff member who worked the till, not a customer; replaced by erasePosStaffNames when that person is erased (revision history keeps ids only)',
	'pos_orders.voided_by_staff_name':
		'staff member who worked the till, not a customer; replaced by erasePosStaffNames when that person is erased (revision history keeps ids only)',
	'pos_orders.void_approved_by_staff_name':
		'staff member who worked the till, not a customer; replaced by erasePosStaffNames when that person is erased (revision history keeps ids only)',
	'pos_orders.delivery_min_override_by_staff_name': staffAtTheTill,
	'pos_orders.service_charge_removed_by_staff_name': staffAtTheTill,
	'pos_payments.staff_name':
		'staff member who worked the till, not a customer; replaced by erasePosStaffNames when that person is erased (revision history keeps ids only)',
	'pos_payments.approved_by_staff_name':
		'staff member who worked the till, not a customer; replaced by erasePosStaffNames when that person is erased (revision history keeps ids only)',
	'pos_order_lines.name': 'menu item name, not personal data',
	'pos_shifts.opened_by_staff_name': staffAtTheTill,
	'pos_shifts.closed_by_staff_name': staffAtTheTill,
	'pos_cash_movements.staff_name': staffAtTheTill,
	'pos_cash_movements.approved_by_staff_name': staffAtTheTill,
	'pos_held_uploads.payload':
		'guest names, callback numbers, table notes and staff names are removed on arrival (ids kept); erasure and the regional tick re-redact any record kept before that, and settled records are deleted after 30 days',
	'pos_cash_movements.note':
		'what cash taken from or put in the drawer was for, written by staff; not about a customer',
	'pos_zatca_settings.postal_code':
		"the restaurant's own business address, as registered with ZATCA",
	'inv_storage_areas.name': inventoryOperatorName,
	'inv_items.name': inventoryOperatorName,
	'inv_items.notes': inventoryStockNote,
	'inv_items.allergens':
		'food allergen keys on a stock ingredient in the inventory catalog (#496), not a person’s data',
	'inv_items.allergens_confirmed':
		'boolean flag showing whether the operator confirmed a stock ingredient’s allergens (#496), not personal data',
	'inv_item_units.name': inventoryOperatorName,
	'inv_count_lists.name': inventoryOperatorName,
	'inv_movements.note': inventoryStockNote,
	'inv_waste.note': inventoryStockNote,
	'inv_waste_dishes.note': inventoryStockNote,
	'inv_orders.note':
		'operator note on a purchase order to a supplier (e.g. "use the back gate"), not about a customer; frozen with the closed order',
	'inv_suppliers.name': inventorySupplierContact,
	'inv_suppliers.contact_name': inventorySupplierContact,
	'inv_suppliers.phone': inventorySupplierContact,
	'inv_suppliers.email': inventorySupplierContact,
	'inv_suppliers.notes': inventorySupplierContact,
	// Not matched by the pattern, listed so the decision is written down.
	'inv_movements.actor_id': inventoryActorId,
	'inv_counts.started_by_id': inventoryActorId,
	'inv_counts.approved_by_id': inventoryActorId,
	'inv_count_entries.counter_id': inventoryActorId,
	'inv_deliveries.received_by_id': inventoryActorId,
	'inv_waste.actor_id': inventoryActorId,
	'inv_audit_log.actor_id': inventoryActorId,
	'inv_orders.created_by_id': inventoryActorId,
	'inv_repeat_orders.note':
		'operator note on a scheduled repeat purchase order sent to a supplier (copied onto drafted orders), not about a customer',
	'inv_repeat_order_runs.note':
		'system/operator note on a repeat-order occurrence (e.g. holiday skip or dropped archived item), not about a customer',
	'inv_transfers.note':
		'operator note on a stock transfer or branch request between the organization\'s own places (e.g. "send before the 9am prep"), not about a customer; the form asks for a business note, and the closed-final trigger freezes it with the record',
	'inv_transfers.created_by_id': inventoryActorId,
	'inv_transfers.sent_by_id': inventoryActorId,
	'inv_transfers.received_by_id': inventoryActorId,
	'inv_recipes.created_by_id': inventoryActorId,
	'inv_sold_out.undone_by_id': inventoryActorId,
	'inv_prep_tasks.started_by_id': inventoryActorId,
	'inv_prep_tasks.done_by_id': inventoryActorId,
	'inv_waste.device_id':
		'opaque id of the Station terminal that logged the waste (feeds its recent-items chips), not a person',
}

function listColumns() {
	const all: Array<{ table: string; column: string }> = []
	for (const value of Object.values(schema)) {
		let config: ReturnType<typeof getTableConfig> | undefined
		try {
			config = getTableConfig(value as never)
		} catch {
			continue
		}
		if (!config || typeof config.name !== 'string') continue
		for (const column of config.columns) {
			all.push({ table: config.name, column: column.name })
		}
	}
	return all
}

describe('person erasure covers every PII column of the tenant schema', () => {
	const columns = listColumns()
	const names = new Set(columns.map((c) => `${c.table}.${c.column}`))

	it('finds the tenant tables', () => {
		expect(names.has('customers.phone')).toBe(true)
		expect(names.has('rsv_guests.phone_e164')).toBe(true)
		expect(names.has('customer_subscriptions.customer_id')).toBe(true)
		expect(columns.length).toBeGreaterThan(500)
	})

	it('has no PII-looking column that is neither covered nor allow-listed', () => {
		const uncovered = columns
			.filter(({ column }) => PII_COLUMN.test(column))
			.map(({ table, column }) => ({ key: `${table}.${column}`, table }))
			.filter(
				({ key, table }) =>
					!(key in COVERED) &&
					!(key in ALLOWED_COLUMNS) &&
					!ALLOWED_TABLES.some(([pattern]) => pattern.test(table)),
			)
			.map(({ key }) => key)
		expect(
			uncovered,
			"Decide for each column: erase it in person-erasure-service.ts and add it to COVERED, or add it to ALLOWED_* with the reason it is not a customer's data",
		).toEqual([])
	})

	it('erases every table keyed by a customer id', () => {
		// A table with a customer_id column holds a person's rows. It must be one
		// the erasure deletes from or unlinks (listed here), so a new one fails.
		const handled = new Set([
			'catering_quotes',
			'customer_refresh_tokens',
			// Guest push (#105): devices, switches and the send log.
			'customer_push_devices',
			'customer_push_preferences',
			'push_messages',
			'customer_subscriptions',
			'customer_payment_methods',
			// The left-behind cart and what order, birthday and cart journeys
			// started: deleted by customer id (#99 #151 #150).
			'customer_carts',
			// Saved addresses (#113) and favorite dishes (#158): deleted by customer id.
			'customer_addresses',
			'customer_favorites',
			'order_journey_emissions',
			'discount_redemptions',
			'discount_issued_codes',
			'gift_card_show_tokens',
			// Guest dish photos (#148): pending/rejected deleted (+ R2 object); approved/added unlinked.
			'guest_photo_submissions',
			'journey_runs',
			'loyalty_members',
			'journey_step_executions',
			'marketing_messages',
			'restaurant_orders',
			'rsv_guests',
			'rsv_reservations',
			'shop_orders',
			'voice_calls',
		])
		const keyed = columns
			.filter(({ column }) => column === 'customer_id')
			.map(({ table }) => table)
			.filter((table) => !handled.has(table))
		expect(
			keyed,
			'A table keyed by customer_id needs a delete or unlink in person-erasure-service.ts, then an entry here',
		).toEqual([])
	})

	it('leaves guest order message rows in place: they hold no contact or text', () => {
		// The erasure does not touch `order_messages`: the address or number is
		// read from the (scrubbed) order at send time, so a kept row names no one.
		const messageColumns = columns
			.filter(({ table }) => table === 'order_messages')
			.map(({ column }) => column)
		expect(messageColumns.sort()).toEqual(
			[
				'id',
				'order_id',
				'kind',
				'channel',
				'dedupe_key',
				'status',
				'attempts',
				'next_attempt_at',
				'last_error',
				'created_at',
				'sent_at',
			].sort(),
		)
		expect(messageColumns.filter((column) => PII_COLUMN.test(column))).toEqual(
			[],
		)
	})

	it('keeps COVERED and ALLOWED_COLUMNS free of stale entries', () => {
		const stale = [
			...Object.keys(COVERED),
			...Object.keys(ALLOWED_COLUMNS),
		].filter((key) => !names.has(key))
		expect(stale).toEqual([])
	})
})
