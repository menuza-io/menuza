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
	/((^|_)phone|(^|_)email|first_name|last_name|full_name|display_name|caller_name|contact_name|address|postal|_lat$|_lng$|^lat$|^lng$|ip_hash|stripe_|last4|payment_method|card_|^transcript$|^summary$|^values$|^details$|^body$|^notes?$|token_hash|date_of_birth|^name$)/

/** Columns the erasure removes or scrubs, and how. */
const COVERED: Record<string, string> = {
	'customers.name': 'row deleted',
	'customers.email': 'row deleted',
	'customers.phone': 'row deleted',
	'customers.phone_verified': 'row deleted',
	'customers.phone_verification_code': 'row deleted',
	'customers.phone_verification_expires_at': 'row deleted',
	'customers.refresh_token_hash': 'row deleted',
	'customers.stripe_customer_id': 'row deleted',
	'customer_subscriptions.confirmed_email_hash':
		'HMAC of the address, deleted with the subscription by customer id',
	'customer_refresh_tokens.token_hash': 'deleted by customer id',
	'customer_payment_methods.stripe_payment_method_id': 'deleted by customer id',
	'customer_payment_methods.last4': 'deleted by customer id',
	'shop_orders.stripe_checkout_session_id':
		'provider reference, no person data; order totals are kept, customer link nulled',
	'shop_orders.stripe_payment_intent_id':
		'provider reference, no person data; order totals are kept, customer link nulled',
	'website_form_submissions.values':
		'redacted when a field holds the erased phone or email as a whole token (best effort, free text)',
	'voice_calls.caller_phone': 'call deleted by phone or customer id',
	'voice_calls.summary': 'call deleted',
	'voice_calls.transcript': 'call deleted',
	'voice_call_requests.caller_name': 'deleted by phone',
	'voice_call_requests.caller_phone': 'deleted by phone',
	'voice_call_requests.details': 'deleted by phone',
	'voice_sms_sends.to_phone': 'deleted by phone',
	'voice_link_handoffs.sent_to_phone': 'nulled by phone',
	'voice_link_handoffs.token_hash': 'handoff deleted with its call',
	'sms_inbound_events.phone_hash':
		'keyed HMAC of the sender of a STOP/START reply; deleted by phone, and pruned after 90 days',
	'sms_send_events.phone_hash':
		'keyed HMAC used to count send-code requests; deleted by phone, and by the regional tick after 24 hours',
}

/** Whole domains that are not a customer's data, with the reason. */
const ALLOWED_TABLES: Array<[RegExp, string]> = [
	[
		/^(staff_|hiring_|kiosk_|schedule_|shift|time_|sales_|tip_|onboarding_|labor_|staffing_)/,
		'staff module: people who work here or apply to, with their own erasure and retention (docs/staffing.md, ADR 047), not customers',
	],
]

/** Single columns that look like PII but are not a customer's data. */
const ALLOWED_COLUMNS: Record<string, string> = {
	'sms_send_events.ip_hash':
		'purpose-prefixed keyed HMAC of the requesting IP, used only for send-code limits and pruned by the regional tick after 24 hours',
	'marketing_campaigns.name': 'campaign title written by the operator',
	'marketing_journeys.name': 'journey title written by the operator',
	'website_forms.name': 'form title written by the operator',
	'loyalty_rewards.name': 'reward title written by the operator',
	'loyalty_tiers.name': 'tier title written by the operator',
	'loyalty_promotions.name': 'promotion title written by the operator',
	'voice_line_verifications.to_phone':
		"the organization's own phone line being verified, not a customer",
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
		expect(names.has('customer_subscriptions.customer_id')).toBe(true)
		expect(columns.length).toBeGreaterThan(300)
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
			'customer_refresh_tokens',
			'customer_subscriptions',
			'customer_payment_methods',
			'customer_push_devices',
			'customer_push_preferences',
			'journey_runs',
			'journey_step_executions',
			'loyalty_accounts',
			'loyalty_expiry_notices',
			'loyalty_ledger',
			'loyalty_redemptions',
			'loyalty_referral_codes',
			'loyalty_referrals',
			'marketing_messages',
			'marketing_trigger_emissions',
			'shop_orders',
			'voice_calls',
		])
		// A referral links two customers; both columns are erased by either one.
		const keyed = columns
			.filter(({ column }) =>
				['customer_id', 'referrer_customer_id', 'referee_customer_id'].includes(
					column,
				),
			)
			.map(({ table }) => table)
			.filter((table) => !handled.has(table))
		expect(
			keyed,
			'A table keyed by customer_id needs a delete or unlink in person-erasure-service.ts, then an entry here',
		).toEqual([])
	})

	it('keeps COVERED and ALLOWED_COLUMNS free of stale entries', () => {
		const stale = [
			...Object.keys(COVERED),
			...Object.keys(ALLOWED_COLUMNS),
		].filter((key) => !names.has(key))
		expect(stale).toEqual([])
	})
})
