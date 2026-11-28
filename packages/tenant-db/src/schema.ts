import {
	type AnySQLiteColumn,
	sqliteTable,
	text,
	integer,
	index,
	uniqueIndex,
	primaryKey,
	real,
	check,
} from 'drizzle-orm/sqlite-core'
import { sql, relations } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'

import {
	ORDER_CANCELLED_BY_VALUES,
	ORDER_DISPUTE_STATUSES,
	ORDER_PAYMENT_PROCESSORS,
	ORDER_REFUND_KINDS,
	ORDER_REFUND_ORIGINS,
	ORDER_REFUND_STATUSES,
	ORDER_STORED_CANCEL_REASONS,
	RESTAURANT_ACTIVE_ORDER_STATUSES,
	RESTAURANT_ORDER_STATUS_VALUES,
	RESTAURANT_PAYMENT_STATUS_VALUES,
} from '@repo/common/restaurant-orders'
import { CATERING_QUOTE_STATUSES } from '@repo/common/catering'
import {
	QR_ORDER_SOURCE_VALUES,
	QR_TAB_PAYMENT_STATUS_VALUES,
	QR_TAB_STATUS_VALUES,
} from '@repo/common/qr-ordering'
import {
	GIFT_CARD_CHANNELS,
	GIFT_CARD_HOLD_REASONS,
	GIFT_CARD_LEDGER_KINDS,
	GIFT_CARD_SOURCE_TYPES,
	GIFT_CARD_SOURCES,
	GIFT_CARD_STATUSES,
} from '@repo/common/gift-cards'
import { STAFF_CONSENT_METHODS } from '@repo/common/marketing-consent'
import {
	ORDER_STEP_ACTOR_KIND_VALUES,
	ORDER_STEP_EVENT_VALUES,
	ORDER_STEP_SOURCE_VALUES,
	ORDER_STEP_VALUES,
} from '@repo/common/order-steps'
import { SITE_CONTENT_LOCALES } from '@repo/common/site-locales'
import {
	ORDER_PROBLEM_AUTHOR_KINDS,
	ORDER_PROBLEM_ENTRY_KINDS,
	ORDER_PROBLEM_KINDS,
	ORDER_PROBLEM_RESOLUTIONS,
	ORDER_PROBLEM_STATUSES,
} from '@repo/common/order-problems'
import { GROUP_STATUSES } from '@repo/common/group-orders'

// ==========================================
// 1. CUSTOMERS TABLE
// ==========================================
export const customers = sqliteTable('customers', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => randomUUID()),
	name: text('name').notNull(),
	email: text('email'),
	phone: text('phone').unique(),
	phoneVerified: integer('phone_verified', { mode: 'boolean' }).default(false),
	phoneVerificationCode: text('phone_verification_code'),
	phoneVerificationExpiresAt: integer('phone_verification_expires_at', {
		mode: 'timestamp',
	}),
	refreshTokenHash: text('refresh_token_hash'),
	refreshTokenExpiresAt: integer('refresh_token_expires_at', {
		mode: 'timestamp',
	}),
	stripeCustomerId: text('stripe_customer_id').unique(),
	// Birthday (#151) as `MM-DD`, year never kept. Personal data: cleared by
	// person erasure, never in an export, a log or a cross-plane payload. A
	// birthday alone is not marketing consent.
	birthMonthDay: text('birth_month_day'),
	// When the birthday was last set (ms). The birthday journey fires once per
	// guest per year (`birthday_journey_emissions`), so editing never fires again.
	birthMonthDaySetAt: integer('birth_month_day_set_at'),
	createdAt: integer('created_at', { mode: 'timestamp' }).default(
		sql`(strftime('%s', 'now'))`,
	),
	updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
		sql`(strftime('%s', 'now'))`,
	),
})

// Refresh tokens are retained after rotation so reuse of an older token can
// invalidate the session instead of being indistinguishable from a typo.
export const customerRefreshTokens = sqliteTable(
	'customer_refresh_tokens',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
		rotatedAt: integer('rotated_at', { mode: 'timestamp' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp' }),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		uniqueIndex('customer_refresh_tokens_token_hash_unique').on(
			table.tokenHash,
		),
		index('idx_customer_refresh_tokens_customer').on(table.customerId),
	],
)

// Explicit marketing consent, one row per customer + topic + channel. Opting
// out keeps the row (unsubscribedAt set) as the record of the opt-out; a later
// opt-in clears it and restamps subscribedAt/source. A customer with no active
// row has not consented: broadcasts never reach them.
export const CUSTOMER_SUBSCRIPTION_TOPICS = [
	'marketing',
	'product_updates',
	// Fork: SMS drop alerts (menu / drops pages).
	'drops',
	// Reservation journeys: a guest who ticked the marketing box on a booking
	// form agreed to hear from the restaurant about their visits.
	'reservations',
] as const
export const CUSTOMER_SUBSCRIPTION_CHANNELS = ['sms', 'email', 'push'] as const
export const CUSTOMER_SUBSCRIPTION_SOURCES = [
	'signup',
	'profile',
	'checkout',
	'form',
	'operator',
	'import',
	// Fork: drop-alert entry points.
	'menu',
	'drops_page',
	'drop_page',
	'order_success',
	// Reservations: the marketing box on a booking form.
	'reservation_booking',
	// Push marketing (#105): the guest turned on Offers and news in the app's
	// pre-prompt (`app_prompt`) or in Profile, Notifications (`profile`).
	'app_prompt',
	// A staff member recorded consent the guest gave in person, on a paper
	// form or by phone (`recorded_by` and `consent_method` say who and how).
	// Email stays pending until the owner confirms, unlike `operator`.
	'staff',
	// The guest texted START back to the platform number (#75).
	'sms_reply',
] as const

/**
 * Who ended a subscription (`unsubscribed_source`): `self` is the guest
 * (profile switch, email unsubscribe link, any guest-facing route),
 * `operator` a member of staff through the App, `import` a list import. A
 * guest's own opt-out blocks a staff-recorded opt-in for a cooling-off period
 * (`STAFF_CONSENT_COOLING_OFF_DAYS` in `@repo/common/marketing-consent`).
 * Null on rows opted out before this was recorded.
 */
export const CUSTOMER_UNSUBSCRIBE_SOURCES = [
	'self',
	'operator',
	'import',
	// The guest replied STOP (or a synonym) to a text (#75). A guest's own
	// opt-out, like `self`; kept apart so the person page can say how.
	'sms_reply',
] as const
export type CustomerUnsubscribeSource =
	(typeof CUSTOMER_UNSUBSCRIBE_SOURCES)[number]

/** How a guest gave the consent a staff member records (`consent_method`). */
export const CUSTOMER_CONSENT_METHODS = STAFF_CONSENT_METHODS
export type CustomerConsentMethod = (typeof CUSTOMER_CONSENT_METHODS)[number]

export type CustomerSubscriptionTopic =
	(typeof CUSTOMER_SUBSCRIPTION_TOPICS)[number]
export type CustomerSubscriptionChannel =
	(typeof CUSTOMER_SUBSCRIPTION_CHANNELS)[number]
export type CustomerSubscriptionSource =
	(typeof CUSTOMER_SUBSCRIPTION_SOURCES)[number]

export const customerSubscriptions = sqliteTable(
	'customer_subscriptions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		topic: text('topic', { enum: CUSTOMER_SUBSCRIPTION_TOPICS }).notNull(),
		channel: text('channel', {
			enum: CUSTOMER_SUBSCRIPTION_CHANNELS,
		}).notNull(),
		source: text('source', { enum: CUSTOMER_SUBSCRIPTION_SOURCES }).notNull(),
		subscribedAt: integer('subscribed_at', { mode: 'timestamp' }).notNull(),
		unsubscribedAt: integer('unsubscribed_at', { mode: 'timestamp' }),
		/**
		 * HMAC of the (lower-cased) email address the owner confirmed. An address
		 * a customer typed is not proof they own it, so an email subscription is
		 * deliverable only while this matches the customer's current address: it
		 * is set when the owner follows the emailed confirmation link (or an
		 * operator or import vouches for it) and stops matching if the address
		 * changes. Always null for texts (the OTP proved the phone).
		 */
		confirmedEmailHash: text('confirmed_email_hash'),
		/**
		 * The last confirmation email that was actually sent: when, and an HMAC
		 * of the address it went to. Only a repeat request for the same address
		 * within the resend interval is throttled; a new address is not.
		 */
		confirmationSentAt: integer('confirmation_sent_at', { mode: 'timestamp' }),
		confirmationSentHash: text('confirmation_sent_hash'),
		/**
		 * Version id of the consent wording the guest (or the staff member
		 * recording it) was shown (`@repo/common/marketing-consent`). Written on
		 * opt-in, kept on opt-out as the record. Null when the client sent none.
		 */
		consentTextVersion: text('consent_text_version'),
		/**
		 * Opaque operator user id of the staff member who recorded the consent
		 * (source `staff`). Never a name or address. Null for guest-made rows.
		 */
		recordedBy: text('recorded_by'),
		/** How the guest gave a staff-recorded consent; null otherwise. */
		consentMethod: text('consent_method', { enum: CUSTOMER_CONSENT_METHODS }),
		/** Who opted out (see `CUSTOMER_UNSUBSCRIBE_SOURCES`); cleared on opt-in. */
		unsubscribedSource: text('unsubscribed_source', {
			enum: CUSTOMER_UNSUBSCRIBE_SOURCES,
		}),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		uniqueIndex('uniq_customer_subscriptions_customer_topic_channel').on(
			table.customerId,
			table.topic,
			table.channel,
		),
		index('idx_customer_subscriptions_topic_channel').on(
			table.topic,
			table.channel,
			table.unsubscribedAt,
		),
	],
)

// Record that a person's data was erased (see the person erasure service in
// tenant-api). Holds no personal data: the customer row is gone, so its id
// points at nothing, and the counts say how much was removed. Never purged.
export const personErasureLog = sqliteTable(
	'person_erasure_log',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		at: integer('at', { mode: 'timestamp_ms' }).notNull(),
		// The operator (control-plane user id) who ran the erasure.
		actorId: text('actor_id').notNull(),
		// Opaque id of the erased customer. Not a foreign key on purpose.
		subjectId: text('subject_id').notNull(),
		counts: text('counts', { mode: 'json' })
			.$type<Record<string, number>>()
			.notNull(),
	},
	(table) => [index('idx_person_erasure_log_at').on(table.at)],
)

export type PersonErasureLogEntry = typeof personErasureLog.$inferSelect

// One row per sign-in code sent. The send-code limits that must hold across
// isolates and Durable Object restarts (the in-process limiter does not) count
// these rows. Phone and IP are stored only as purpose-prefixed HMACs, and rows
// older than a day are deleted by the hourly regional tick (and now and then as
// new ones are written).
export const smsSendEvents = sqliteTable(
	'sms_send_events',
	{
		id: integer('id').primaryKey({ autoIncrement: true }),
		at: integer('at', { mode: 'timestamp_ms' }).notNull(),
		// 'browser' passed Turnstile; 'native' was the customer app's header.
		kind: text('kind', { enum: ['browser', 'native'] }).notNull(),
		phoneHash: text('phone_hash').notNull(),
		ipHash: text('ip_hash').notNull(),
	},
	(table) => [
		index('idx_sms_send_events_kind_at').on(table.kind, table.at),
		index('idx_sms_send_events_phone_at').on(table.phoneHash, table.at),
		index('idx_sms_send_events_ip_at').on(table.ipHash, table.at),
		// The retention prune deletes by `at` alone.
		index('idx_sms_send_events_at').on(table.at),
	],
)

// ==========================================
// 2. MARKETING JOURNEYS (Workflow Definitions)
// ==========================================
export const marketingJourneys = sqliteTable(
	'marketing_journeys',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		description: text('description'),
		status: text('status', {
			enum: ['draft', 'active', 'paused', 'archived'],
		})
			.notNull()
			.default('draft'),
		triggerType: text('trigger_type', {
			enum: [
				'phone_verified',
				'profile_completed',
				'custom_event',
				'manual',
				'reservation_booked',
				'reservation_completed',
				'reservation_no_show',
				'reservation_cancelled',
				'loyalty_reward_available',
				'loyalty_near_reward',
				'loyalty_inactive',
				'order_first_placed',
				'order_completed',
				'guest_lapsed',
				'birthday_coming_up',
				'cart_left_behind',
			],
		})
			.notNull()
			.default('phone_verified'),
		triggerConfig: text('trigger_config', { mode: 'json' })
			.notNull()
			.default('{}'),
		graphJson: text('graph_json', { mode: 'json' })
			.notNull()
			.default('{"nodes":[],"edges":[]}'),
		nodes: text('nodes', { mode: 'json' }).notNull().default('[]'),
		edges: text('edges', { mode: 'json' }).notNull().default('[]'),
		version: integer('version').notNull().default(1),
		// "Stop when the guest places an order" (#99): `order` checks before every
		// step, including after a delay. Null: no goal.
		goal: text('goal', { enum: ['order'] }),
		// The ready-made program this journey was created from (#100) and the
		// template version it was created at; later template changes never
		// rewrite it. Null for a journey built by hand.
		programId: text('program_id'),
		programVersion: integer('program_version'),
		publishedAt: integer('published_at', { mode: 'timestamp' }),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_marketing_journeys_status').on(table.status),
		// One journey per program (#100): turning a program on twice is refused.
		uniqueIndex('uniq_marketing_journeys_program')
			.on(table.programId)
			.where(
				sql`${table.programId} IS NOT NULL AND ${table.status} <> 'archived'`,
			),
		index('idx_marketing_journeys_trigger_type').on(table.triggerType),
	],
)

// ==========================================
// 3. JOURNEY RUNS (Instance per Customer per Trigger)
// ==========================================
export const journeyRuns = sqliteTable(
	'journey_runs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		journeyId: text('journey_id')
			.notNull()
			.references(() => marketingJourneys.id, { onDelete: 'cascade' }),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		workflowInstanceId: text('workflow_instance_id'),
		status: text('status', {
			enum: ['running', 'completed', 'failed', 'cancelled'],
		})
			.notNull()
			.default('running'),
		currentNodeId: text('current_node_id'),
		currentStepNodeId: text('current_step_node_id'),
		triggerEvent: text('trigger_event').notNull().default('phone_verified'),
		contextData: text('context_data', { mode: 'json' }).default('{}'),
		errorMessage: text('error_message'),
		startedAt: integer('started_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		completedAt: integer('completed_at', { mode: 'timestamp' }),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_journey_runs_journey_status').on(table.journeyId, table.status),
		index('idx_journey_runs_customer').on(table.customerId),
		index('idx_journey_runs_status').on(table.status),
		// Once-per-customer triggers enroll a customer in a journey once. The
		// enrolling transaction checks first; this is the backstop. Manual test
		// runs (`manual`) and repeatable triggers are not covered.
		uniqueIndex('uniq_journey_runs_once_per_customer')
			.on(table.journeyId, table.customerId, table.triggerEvent)
			.where(
				sql`${table.triggerEvent} IN ('phone_verified', 'profile_completed')`,
			),
	],
)

// ==========================================
// 4. JOURNEY STEP EXECUTIONS (Audit Trail & Outbox)
// ==========================================
export const journeyStepExecutions = sqliteTable(
	'journey_step_executions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		runId: text('run_id')
			.notNull()
			.references(() => journeyRuns.id, { onDelete: 'cascade' }),
		journeyId: text('journey_id').references(() => marketingJourneys.id, {
			onDelete: 'cascade',
		}),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'cascade',
		}),
		nodeId: text('node_id').notNull(),
		nodeType: text('node_type', {
			enum: [
				'trigger',
				'delay',
				'action_email',
				'action_sms',
				'action_push',
				'email',
				'sms',
				'push',
				'condition',
			],
		})
			.notNull()
			.default('trigger'),
		stepType: text('step_type', {
			enum: [
				'trigger',
				'delay',
				'action_email',
				'action_sms',
				'action_push',
				'email',
				'sms',
				'push',
				'condition',
			],
		}),
		status: text('status', {
			enum: [
				'pending',
				'processing',
				'completed',
				'delivered',
				'failed',
				'skipped',
			],
		})
			.notNull()
			.default('pending'),
		retryCount: integer('retry_count').notNull().default(0),
		metadata: text('metadata', { mode: 'json' }).default('{}'),
		executionDetails: text('execution_details', { mode: 'json' }).default('{}'),
		errorMessage: text('error_message'),
		executedAt: integer('executed_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		completedAt: integer('completed_at', { mode: 'timestamp' }),
	},
	(table) => [
		uniqueIndex('uniq_journey_step_executions_run_node').on(
			table.runId,
			table.nodeId,
		),
		index('idx_journey_step_executions_customer').on(table.customerId),
		index('idx_journey_step_executions_journey').on(table.journeyId),
		index('idx_journey_step_executions_status').on(table.status),
	],
)

// ==========================================
// 5. EXISTING CAMPAIGN TABLES (Preserved & Enhanced)
// ==========================================
export const marketingCampaigns = sqliteTable(
	'marketing_campaigns',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		/**
		 * `Cancelled`: the operator stopped it before the tick claimed it (#101).
		 * `SkippedLate`: a scheduled send that could not start inside its window
		 * (`late_after_minutes`) and was never sent (#232).
		 */
		status: text('status', {
			enum: [
				'Draft',
				'Scheduled',
				'Processing',
				'Completed',
				'Failed',
				'Cancelled',
				'SkippedLate',
			],
		})
			.notNull()
			.default('Draft'),
		channel: text('channel', { enum: ['email', 'sms', 'push'] })
			.notNull()
			.default('email'),
		subject: text('subject'),
		content: text('content').notNull().default(''),
		/** JSON array of email blocks (source of truth for the email designer). */
		contentBlocks: text('content_blocks'),
		/** Design-time rendered HTML for email broadcasts. */
		contentHtml: text('content_html'),
		/** JSON coupon for `{{couponCode}}` (`marketingOfferSchema`), or null. */
		discountOffer: text('discount_offer'),
		/** Push broadcast (#105): optional image and the page or dish it opens. */
		pushImageUrl: text('push_image_url'),
		pushLink: text('push_link'),
		targetAudienceCount: integer('target_audience_count').default(0),
		segmentationRules: text('segmentation_rules', { mode: 'json' }).default(
			'{"audience": "all"}',
		),
		scheduledAt: integer('scheduled_at', { mode: 'timestamp' }),
		/**
		 * "Don't send if more than N minutes late" (#232): a scheduled broadcast the
		 * tick could not start inside this window becomes `SkippedLate`. A send that
		 * has started is never cut off. Whole hours in the App; default 4 hours.
		 */
		lateAfterMinutes: integer('late_after_minutes').notNull().default(240),
		/**
		 * The broadcast this one re-sends to non-openers (#101). One re-send per
		 * original: the unique index refuses a second.
		 */
		retargetOfCampaignId: text('retarget_of_campaign_id'),
		/**
		 * Dispatch attempts in a row that ended in an unexpected error; reset when
		 * a batch goes out. The campaign is marked `Failed` at the cap.
		 */
		dispatchFailures: integer('dispatch_failures').notNull().default(0),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		uniqueIndex('uniq_marketing_campaigns_retarget_of')
			.on(table.retargetOfCampaignId)
			.where(sql`${table.retargetOfCampaignId} IS NOT NULL`),
	],
)

/**
 * One row per "Send a test" (#101), so the limit of 10 per operator per hour
 * holds across isolates and restarts. The operator is a control-plane user id,
 * never an address or a number: the test goes to the operator's own contact,
 * which is passed in the request and not kept here. Rows older than a day are
 * pruned when a new one is written.
 */
export const marketingTestSends = sqliteTable(
	'marketing_test_sends',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		operatorId: text('operator_id').notNull(),
		channel: text('channel', { enum: ['email', 'sms'] }).notNull(),
		sentAt: integer('sent_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(strftime('%s', 'now'))`),
	},
	(table) => [
		index('idx_marketing_test_sends_operator').on(
			table.operatorId,
			table.sentAt,
		),
	],
)

export const marketingMessages = sqliteTable(
	'marketing_messages',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		campaignId: text('campaign_id').references(() => marketingCampaigns.id, {
			onDelete: 'cascade',
		}),
		journeyStepExecutionId: text('journey_step_execution_id').references(
			() => journeyStepExecutions.id,
			{ onDelete: 'set null' },
		),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		channel: text('channel', { enum: ['email', 'sms', 'push'] })
			.notNull()
			.default('email'),
		status: text('status').notNull().default('Sent'),
		sentAt: integer('sent_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		openedAt: integer('opened_at', { mode: 'timestamp' }),
		clickedAt: integer('clicked_at', { mode: 'timestamp' }),
	},
	(table) => [
		index('idx_marketing_messages_campaign').on(table.campaignId),
		index('idx_marketing_messages_customer').on(table.customerId),
		index('idx_marketing_messages_status').on(table.status),
		index('idx_marketing_messages_sent_at').on(table.sentAt),
		index('idx_marketing_messages_journey_step').on(
			table.journeyStepExecutionId,
		),
		// One broadcast message per customer: a dispatcher sends only to the
		// customers whose row it inserted, so two dispatchers never both send.
		uniqueIndex('uniq_marketing_messages_campaign_customer')
			.on(table.campaignId, table.customerId)
			.where(sql`${table.campaignId} IS NOT NULL`),
	],
)

// ==========================================
// 6. RELATIONS
// ==========================================
export const customersRelations = relations(customers, ({ many }) => ({
	marketingMessages: many(marketingMessages),
	journeyRuns: many(journeyRuns),
	journeyStepExecutions: many(journeyStepExecutions),
}))

export const marketingJourneysRelations = relations(
	marketingJourneys,
	({ many }) => ({
		runs: many(journeyRuns),
		stepExecutions: many(journeyStepExecutions),
	}),
)

export const journeyRunsRelations = relations(journeyRuns, ({ one, many }) => ({
	journey: one(marketingJourneys, {
		fields: [journeyRuns.journeyId],
		references: [marketingJourneys.id],
	}),
	customer: one(customers, {
		fields: [journeyRuns.customerId],
		references: [customers.id],
	}),
	stepExecutions: many(journeyStepExecutions),
}))

export const journeyStepExecutionsRelations = relations(
	journeyStepExecutions,
	({ one, many }) => ({
		run: one(journeyRuns, {
			fields: [journeyStepExecutions.runId],
			references: [journeyRuns.id],
		}),
		journey: one(marketingJourneys, {
			fields: [journeyStepExecutions.journeyId],
			references: [marketingJourneys.id],
		}),
		customer: one(customers, {
			fields: [journeyStepExecutions.customerId],
			references: [customers.id],
		}),
		messages: many(marketingMessages),
	}),
)

export const marketingCampaignsRelations = relations(
	marketingCampaigns,
	({ many }) => ({
		messages: many(marketingMessages),
	}),
)

export const marketingMessagesRelations = relations(
	marketingMessages,
	({ one }) => ({
		campaign: one(marketingCampaigns, {
			fields: [marketingMessages.campaignId],
			references: [marketingCampaigns.id],
		}),
		customer: one(customers, {
			fields: [marketingMessages.customerId],
			references: [customers.id],
		}),
		stepExecution: one(journeyStepExecutions, {
			fields: [marketingMessages.journeyStepExecutionId],
			references: [journeyStepExecutions.id],
		}),
	}),
)

// ==========================================
// 7. SHOP ORDERS (customer purchases on tenant sites)
// ==========================================
export const shopOrders = sqliteTable(
	'shop_orders',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		productName: text('product_name').notNull(),
		amountCents: integer('amount_cents').notNull(),
		platformFeeCents: integer('platform_fee_cents').notNull(),
		orgPayoutCents: integer('org_payout_cents').notNull(),
		currency: text('currency').notNull().default('usd'),
		paymentProvider: text('payment_provider', {
			enum: ['stripe', 'polar', 'checkout'],
		})
			.notNull()
			.default('stripe'),
		stripeCheckoutSessionId: text('stripe_checkout_session_id'),
		stripePaymentIntentId: text('stripe_payment_intent_id'),
		polarCheckoutId: text('polar_checkout_id'),
		polarOrderId: text('polar_order_id'),
		checkoutSessionId: text('checkout_session_id'),
		checkoutPaymentId: text('checkout_payment_id'),
		status: text('status', {
			enum: ['pending', 'paid', 'failed', 'refunded', 'disputed'],
		})
			.notNull()
			.default('pending'),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_shop_orders_customer').on(table.customerId),
		index('idx_shop_orders_status').on(table.status),
		uniqueIndex('shop_orders_stripe_checkout_session_id_unique').on(
			table.stripeCheckoutSessionId,
		),
		uniqueIndex('shop_orders_stripe_payment_intent_id_unique').on(
			table.stripePaymentIntentId,
		),
		uniqueIndex('shop_orders_polar_checkout_id_unique').on(
			table.polarCheckoutId,
		),
		uniqueIndex('shop_orders_polar_order_id_unique').on(table.polarOrderId),
		uniqueIndex('shop_orders_checkout_session_id_unique').on(
			table.checkoutSessionId,
		),
		uniqueIndex('shop_orders_checkout_payment_id_unique').on(
			table.checkoutPaymentId,
		),
	],
)

export const shopOrdersRelations = relations(shopOrders, ({ one }) => ({
	customer: one(customers, {
		fields: [shopOrders.customerId],
		references: [customers.id],
	}),
}))

// ==========================================
// 8. CUSTOMER PAYMENT METHODS (shop card snapshots)
// ==========================================
export const customerPaymentMethods = sqliteTable(
	'customer_payment_methods',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		stripePaymentMethodId: text('stripe_payment_method_id').notNull().unique(),
		brand: text('brand').notNull(),
		last4: text('last4').notNull(),
		expMonth: integer('exp_month').notNull(),
		expYear: integer('exp_year').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_customer_payment_methods_customer').on(table.customerId),
	],
)

export const customerPaymentMethodsRelations = relations(
	customerPaymentMethods,
	({ one }) => ({
		customer: one(customers, {
			fields: [customerPaymentMethods.customerId],
			references: [customers.id],
		}),
	}),
)

// ==========================================
// 9. WEBSITE FORMS (regional definitions + submissions)
// ==========================================
export const websiteForms = sqliteTable(
	'website_forms',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		description: text('description'),
		fields: text('fields', { mode: 'json' }).notNull().default('[]'),
		submitLabel: text('submit_label').notNull().default('Submit'),
		successMessage: text('success_message')
			.notNull()
			.default('Thank you. Your response has been received.'),
		status: text('status', { enum: ['draft', 'published'] })
			.notNull()
			.default('published'),
		// Who hears about a new response (#142): null or `{"mode":"all"}` for every
		// member with website access, `{"mode":"members","userIds":[...]}` for
		// chosen members. Opaque control-plane user ids only.
		notify: text('notify', { mode: 'json' }),
		// Restricted form (#357): only holders of `read:form_restricted:any` read
		// its responses. Applies to past responses too.
		restricted: integer('restricted', { mode: 'boolean' })
			.notNull()
			.default(false),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [index('idx_website_forms_status').on(table.status)],
)

// Queued "new response" events for the App (#142). Ids only: the form id and
// when it happened, never a value. Written in the submission's transaction (a
// spam-blocked submission never reaches it) and drained to the App, which
// creates the notifications and the batched emails.
export const formResponseOutbox = sqliteTable(
	'form_response_outbox',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		formId: text('form_id').notNull(),
		status: text('status', { enum: ['pending', 'sent', 'failed'] })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
	},
	(table) => [
		index('idx_form_response_outbox_due').on(table.status, table.nextAttemptAt),
	],
)

// One row per CSV export (#142, #231): who, which form, posting or list, how
// many rows. Never a value. `kind` is plain text (no CHECK), so a new kind
// needs no migration.
export const formExportAudit = sqliteTable(
	'form_export_audit',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		kind: text('kind', {
			enum: ['form_responses', 'applicants', 'people', 'orders'],
		}).notNull(),
		// The form id, or the posting id (empty for "all postings").
		targetId: text('target_id').notNull().default(''),
		operatorId: text('operator_id').notNull(),
		rowCount: integer('row_count').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
	},
	(table) => [index('idx_form_export_audit_created').on(table.createdAt)],
)

// First-party funnel counts (#179). Counts only: no visitor id, no address, no
// user agent. A visit is de-duplicated in the browser, never here. `variant`
// names the A/B arm (`<experimentId>:a|b`, empty outside a test; #338).
export const siteEventsDaily = sqliteTable(
	'site_events_daily',
	{
		date: text('date').notNull(),
		locationId: text('location_id').notNull().default(''),
		event: text('event', {
			enum: [
				'visit',
				'menu_view',
				'add_to_cart',
				'checkout',
				'order',
				// Clicks that leave for another site (#318): counts beside the funnel.
				'outbound_order',
				'outbound_gift_cards',
				'outbound_reservations',
			],
		}).notNull(),
		device: text('device', { enum: ['phone', 'tablet', 'desktop'] }).notNull(),
		entry: text('entry', {
			enum: ['qr_poster', 'qr_table', 'direct', 'marketing'],
		}).notNull(),
		variant: text('variant').notNull().default(''),
		count: integer('count').notNull().default(0),
	},
	(table) => [
		primaryKey({
			columns: [
				table.date,
				table.locationId,
				table.event,
				table.device,
				table.entry,
				table.variant,
			],
		}),
	],
)

// Dish photo A/B tests (#192). Numbers only: a view or an add to cart counts
// per day, test, dish and photo (`A` or `B`). No visitor id, address or user
// agent is stored; the browser keeps its anonymous id to itself. Orders are not
// counted here: they are read from `dish_photo_order_lines` and the orders
// themselves, so a cancelled or refunded order stops counting.
export const dishPhotoDaily = sqliteTable(
	'dish_photo_daily',
	{
		day: text('day').notNull(),
		testId: text('test_id').notNull(),
		itemId: text('item_id').notNull(),
		variant: text('variant', { enum: ['A', 'B'] }).notNull(),
		views: integer('views').notNull().default(0),
		adds: integer('adds').notNull().default(0),
	},
	(table) => [
		primaryKey({
			columns: [table.day, table.testId, table.itemId, table.variant],
		}),
		index('idx_dish_photo_daily_test').on(table.testId, table.day),
	],
)

// Which photo a guest saw for each dish in test when they ordered (#192).
// Ids only; deleted with the order.
export const dishPhotoOrderLines = sqliteTable(
	'dish_photo_order_lines',
	{
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		testId: text('test_id').notNull(),
		itemId: text('item_id').notNull(),
		variant: text('variant', { enum: ['A', 'B'] }).notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.orderId, table.testId, table.itemId] }),
		index('idx_dish_photo_order_lines_test').on(table.testId, table.variant),
	],
)

export const websiteFormSubmissions = sqliteTable(
	'website_form_submissions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		formId: text('form_id')
			.notNull()
			.references(() => websiteForms.id, { onDelete: 'cascade' }),
		values: text('values', { mode: 'json' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_website_form_submissions_form_created').on(
			table.formId,
			table.createdAt,
		),
	],
)

export const websiteFormSubmissionsRelations = relations(
	websiteFormSubmissions,
	({ one }) => ({
		form: one(websiteForms, {
			fields: [websiteFormSubmissions.formId],
			references: [websiteForms.id],
		}),
	}),
)

// Read receipts are scoped to the authenticated operator, never a shared inbox flag.
export const mailboxReadReceipts = sqliteTable(
	'mailbox_read_receipts',
	{
		submissionId: text('submission_id')
			.notNull()
			.references(() => websiteFormSubmissions.id, { onDelete: 'cascade' }),
		operatorId: text('operator_id').notNull(),
		readAt: integer('read_at', { mode: 'timestamp' }).notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.submissionId, table.operatorId] }),
		index('idx_mailbox_read_receipts_operator').on(table.operatorId),
	],
)

// ==========================================
// 10. RESTAURANT ORDERS (regional durable ordering)
// ==========================================

// Server-repriced restaurant orders. All money is integer cents. Contact and
// delivery fields are customer PII and must never leave this regional DB.
// `status` states that consume capacity: pending_acceptance | accepted |
// preparing | ready | completed. cancelled / expired / payment_review release
// capacity. `status` has no CHECK constraint: the value list is TypeScript only.
// Canonical status values live in @repo/common/restaurant-orders.
export const RESTAURANT_ORDER_STATUSES = RESTAURANT_ORDER_STATUS_VALUES

export const RESTAURANT_ORDER_ACTIVE_STATUSES = RESTAURANT_ACTIVE_ORDER_STATUSES

export const RESTAURANT_PAYMENT_STATUSES = RESTAURANT_PAYMENT_STATUS_VALUES

/**
 * Which guest order messages may go out for one order (snapshot of the order
 * context's `guestMessages` at placement, stored only while enabled). Kinds
 * without a switch (out for delivery, a changed time) follow `enabled`.
 */
export type OrderGuestMessagesPolicy = {
	receipt: boolean
	ready: boolean
	cancelled: boolean
	/** The restaurant takes order problem reports (#191); only ever stored as `true`. */
	problemReports?: boolean
}

/** One applied discount, as stored on the order (`restaurant_orders.discounts`). */
export type OrderDiscountSnapshot = {
	discountId: string
	version: number
	name: string
	/** `name` per website language, when the operator translated it. */
	nameI18n?: Record<string, string>
	code: string | null
	amountMinor: number
	deliveryAmountMinor: number
	allocation: Array<{ lineId: string; amountMinor: number; units: number }>
	/**
	 * Set when the sale was paid after its hold lapsed and the discount's total,
	 * customer or code limit had been used up by others in the meantime. The
	 * sale is honored; an operator sees why it waits in `payment_review`.
	 */
	limitExceeded?: true
}

export const restaurantOrders = sqliteTable(
	'restaurant_orders',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orgId: text('org_id').notNull(),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		number: text('number').notNull(),
		locale: text('locale').notNull().default('en'),
		status: text('status', {
			enum: [...RESTAURANT_ORDER_STATUSES],
		})
			.notNull()
			.default('accepted'),
		paymentMethod: text('payment_method', {
			enum: ['handoff', 'online'],
		}).notNull(),
		paymentStatus: text('payment_status', {
			enum: [...RESTAURANT_PAYMENT_STATUSES],
		}).notNull(),
		paymentProcessor: text('payment_processor', {
			enum: ['connect', 'checkout'],
		}),
		paymentSessionId: text('payment_session_id'),
		// The provider's id of the payment that settled the order (Stripe
		// PaymentIntent `pi_…`, Checkout.com payment `pay_…`), when the paid
		// event names it (0044; null for older orders). Provider refunds use it;
		// without it the App resolves the payment from `payment_session_id`.
		paymentId: text('payment_id'),
		// Card brand (e.g. 'visa', 'mastercard', 'mada') and last four digits
		// only (#423, migration 0075). Never stores full card numbers.
		cardBrand: text('card_brand'),
		cardLast4: text('card_last4'),
		paymentEventAt: integer('payment_event_at', { mode: 'timestamp' }),
		fulfillment: text('fulfillment', {
			enum: ['pickup', 'delivery', 'dine_in'],
		}).notNull(),
		locationId: text('location_id').notNull(),
		locationName: text('location_name').notNull(),
		dropId: text('drop_id'),
		dropSlug: text('drop_slug'),
		pickupWindowId: text('pickup_window_id'),
		pickupDate: text('pickup_date'),
		pickupTime: text('pickup_time'),
		pickupTimezone: text('pickup_timezone'),
		contactName: text('contact_name').notNull(),
		contactPhone: text('contact_phone').notNull(),
		contactEmail: text('contact_email'),
		deliveryAddress: text('delivery_address'),
		deliveryCity: text('delivery_city'),
		deliveryUnit: text('delivery_unit'),
		deliveryNotes: text('delivery_notes'),
		deliveryZoneId: text('delivery_zone_id'),
		// Geocoded delivery point from a signed delivery quote (null for
		// zip-verified orders).
		deliveryPostalCode: text('delivery_postal_code'),
		deliveryLat: real('delivery_lat'),
		deliveryLng: real('delivery_lng'),
		// Customer-chosen fulfilment time; null = ASAP.
		scheduledFor: integer('scheduled_for', { mode: 'timestamp' }),
		// Kitchen-ready instant used for per-slot capacity (#108); null until set.
		readySlotAt: integer('ready_slot_at', { mode: 'timestamp' }),
		/** Dish- or order-units charged against the slot limit at placement. */
		readySlotUnits: integer('ready_slot_units'),
		// When the restaurant says the order will be ready (pickup) or start
		// arriving (delivery), and for delivery the end of that range. Null until
		// set; `promised_version` counts the changes. Not personal data.
		promisedAt: integer('promised_at', { mode: 'timestamp' }),
		promisedUntil: integer('promised_until', { mode: 'timestamp' }),
		promisedVersion: integer('promised_version').notNull().default(0),
		// Minutes the kitchen has pushed the promised time back in total (capped
		// at 90 per order). Not personal data.
		promisedDelayMinutes: integer('promised_delay_minutes')
			.notNull()
			.default(0),
		// IANA time zone of the order's location when it was placed, so readers
		// (the Orders page, messages) show the promised time in the restaurant's
		// zone without a network call. `pickup_timezone` is set only for pickup
		// windows. Not personal data.
		locationTimezone: text('location_timezone'),
		// The guest ticked "Text me order updates" (transactional texts about this
		// order only; never marketing consent). Stored true only on the US node,
		// with a phone, for pickup or delivery.
		smsUpdatesOptIn: integer('sms_updates_opt_in', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Guest order messages policy as the control plane sent it when the order
		// was placed (`ordering.guest_messages` and the per-message switches).
		// Null when the flag was off or unreadable: nothing is queued for it.
		guestMessages: text('guest_messages', {
			mode: 'json',
		}).$type<OrderGuestMessagesPolicy>(),
		currency: text('currency').notNull(),
		subtotalCents: integer('subtotal_cents').notNull(),
		taxCents: integer('tax_cents').notNull(),
		deliveryFeeCents: integer('delivery_fee_cents').notNull().default(0),
		tipCents: integer('tip_cents').notNull().default(0),
		// Null for an exact amount the guest typed (#118): `tip_cents` is the tip.
		tipPercent: integer('tip_percent'),
		// The guest service fee (#123), before its tax. Its tax is part of
		// `tax_cents` (and of the total when prices exclude tax); the label is the
		// name the guest saw. Zero and null when no fee applied. Never rewritten:
		// changing a location's fee does not touch orders already placed.
		serviceFeeCents: integer('service_fee_cents').notNull().default(0),
		serviceFeeTaxCents: integer('service_fee_tax_cents').notNull().default(0),
		serviceFeeLabel: text('service_fee_label'),
		packagingFeeCents: integer('packaging_fee_cents').notNull().default(0),
		packagingFeeTaxCents: integer('packaging_fee_tax_cents')
			.notNull()
			.default(0),
		packagingFeeLabel: text('packaging_fee_label'),
		/** Snapshot shown at pickup checkout (#251). */
		pickupInstructions: text('pickup_instructions'),
		/** Nullable: null when not asked (#257). */
		utensilsRequested: integer('utensils_requested', { mode: 'boolean' }),
		/** Extra prep minutes applied at placement (#355). */
		largeOrderExtraMinutes: integer('large_order_extra_minutes')
			.notNull()
			.default(0),
		/**
		 * The order was over the location's large-order alert threshold at
		 * placement (#300): by dishes or by item subtotal. Marks it "Large order" in
		 * the Orders list and on the kitchen ticket. A fact about the order, not a
		 * person.
		 */
		largeOrder: integer('large_order', { mode: 'boolean' })
			.notNull()
			.default(false),
		/**
		 * The guest said yes to "I am 21 or older and will show ID" (#167). Null
		 * when alcohol was not in the cart and nothing was asked. Never a birth
		 * date: a yes on the order is all that is kept.
		 */
		ageConfirmed: integer('age_confirmed', { mode: 'boolean' }),
		/** The order has an item or option flagged alcohol: tickets say "Check ID" (#167). */
		hasAlcohol: integer('has_alcohol', { mode: 'boolean' })
			.notNull()
			.default(false),
		/**
		 * The guest ticked "Someone in my party has an allergy" at checkout (#294).
		 * A flag only: the guest's words stay in the line and order notes. It
		 * highlights the whole kitchen ticket header.
		 */
		guestAllergy: integer('guest_allergy', { mode: 'boolean' })
			.notNull()
			.default(false),
		totalCents: integer('total_cents').notNull(),
		// A loyalty reward's discount, taken off the subtotal before tax. The
		// redemption (`loyalty_redemptions`, source `restaurant_order`) holds how
		// it splits over the lines.
		loyaltyDiscountCents: integer('loyalty_discount_cents')
			.notNull()
			.default(0),
		// Discounts and coupons (`discount_redemptions` holds one row per applied
		// discount): the sum of their line discounts, the delivery fee they took
		// off, and a snapshot of each as it applied.
		discountCents: integer('discount_cents').notNull().default(0),
		deliveryDiscountCents: integer('delivery_discount_cents')
			.notNull()
			.default(0),
		discounts: text('discounts', { mode: 'json' })
			.$type<OrderDiscountSnapshot[]>()
			.notNull()
			.default([]),
		// Money an operator recorded as returned (`restaurant_order_refunds`
		// adds up to it). The payment status stays `paid`.
		// What a gift card paid of `total_cents` (gift cards, migration 0047).
		// `total_cents` stays the whole order; the provider is charged
		// `total_cents - gift_card_cents`.
		giftCardCents: integer('gift_card_cents').notNull().default(0),
		refundedCents: integer('refunded_cents').notNull().default(0),
		// Provider refunds the provider reversed after reporting them succeeded
		// (0044): their sum. `refunded_cents` never shrinks, so what is really
		// back is `refunded_cents - refund_reversed_cents`. Only grows, never past
		// `refunded_cents` (trigger).
		refundReversedCents: integer('refund_reversed_cents').notNull().default(0),
		// A cancel asked for a full provider refund while another refund of the
		// order still waited on the provider (0044): the rest is owed. Set when
		// the cancel could not book it; cleared once it is booked (when that
		// refund settles, or by the orders tick), or when nothing is left.
		cancelRefundDueAt: integer('cancel_refund_due_at', { mode: 'timestamp' }),
		lines: text('lines', { mode: 'json' }).notNull(),
		// QR ordering: a dine-in round belongs to a tab at a table; the label is
		// a snapshot so history reads right after a table is renamed.
		tabId: text('tab_id'),
		tableId: text('table_id'),
		tableLabel: text('table_label'),
		source: text('source', { enum: [...QR_ORDER_SOURCE_VALUES] }),
		// Where the guest came from (#115): UTM source, medium, campaign and
		// content, a Menuza campaign id (`mzc`), a short-link id (`mzl`) and a
		// coupon code, all capped and stripped of control characters, used only
		// for reporting. `attribution_source` is the one value reports group by
		// (`utm_source`, `email`, `sms`, `short_link`, `coupon`, `qr_table`,
		// `qr_poster`, `direct`). Holds no visitor id, address or user agent.
		attribution: text('attribution', { mode: 'json' }),
		attributionSource: text('attribution_source'),
		idempotencyKey: text('idempotency_key').notNull(),
		requestHash: text('request_hash').notNull(),
		receiptTokenHash: text('receipt_token_hash').notNull(),
		paymentTokenHash: text('payment_token_hash'),
		holdExpiresAt: integer('hold_expires_at', { mode: 'timestamp' }),
		paidAt: integer('paid_at', { mode: 'timestamp' }),
		completedAt: integer('completed_at', { mode: 'timestamp' }),
		cancelledAt: integer('cancelled_at', { mode: 'timestamp' }),
		// Why and by whom the order was cancelled (#80, #111, #107). Null for
		// orders cancelled before 0044 and for every other status. Machine
		// values only (`ORDER_STORED_CANCEL_REASONS`); the guest is told only
		// `guestVisibleCancelReason()`.
		cancelReason: text('cancel_reason', {
			enum: [...ORDER_STORED_CANCEL_REASONS],
		}),
		cancelledBy: text('cancelled_by', { enum: [...ORDER_CANCELLED_BY_VALUES] }),
		// Manual acceptance (#107). `acceptance_deadline_at` is set when the order
		// is placed `pending_acceptance`; `accepted_at` when a person accepts it;
		// `rejected_reason` (same values as `cancel_reason`) only when it was
		// turned down while waiting (by a person or `not_accepted_in_time`).
		acceptanceDeadlineAt: integer('acceptance_deadline_at', {
			mode: 'timestamp',
		}),
		acceptedAt: integer('accepted_at', { mode: 'timestamp' }),
		rejectedReason: text('rejected_reason', {
			enum: [...ORDER_STORED_CANCEL_REASONS],
		}),
		// A payment dispute (chargeback) reported by the provider (#80, #187): when
		// it was first opened, its latest state, when a lost dispute was applied
		// (idempotency guard for loyalty reversal), and the provider's dispute fee.
		disputedAt: integer('disputed_at', { mode: 'timestamp' }),
		disputeStatus: text('dispute_status', {
			enum: [...ORDER_DISPUTE_STATUSES],
		}),
		disputedLostAt: integer('disputed_lost_at', { mode: 'timestamp' }),
		disputeFeeCents: integer('dispute_fee_cents').notNull().default(0),
		// Catering (#124, #361; migration 0071). `is_catering` marks an order
		// placed through the catering page or paid from a quote; the event time
		// and head count are what the guest chose, the notes are the guest's own
		// words (personal data, regional only). `deposit_*` and `balance_*` say how
		// the total is collected: the order's own payment is the deposit (or the
		// whole total when none), the balance is paid later through its own link
		// (`catering_payments`). `paid_cents` is what was really captured so far
		// (null for every other order: the total once paid). The balance link is a
		// capability of `balance_version`, burned by bumping it.
		isCatering: integer('is_catering', { mode: 'boolean' })
			.notNull()
			.default(false),
		cateringEventAt: integer('catering_event_at', { mode: 'timestamp' }),
		guestCount: integer('guest_count'),
		cateringNotes: text('catering_notes'),
		cateringQuoteId: text('catering_quote_id'),
		paidCents: integer('paid_cents'),
		depositPercent: integer('deposit_percent'),
		depositCents: integer('deposit_cents'),
		balanceDueAt: integer('balance_due_at', { mode: 'timestamp' }),
		balanceState: text('balance_state', { enum: ['due', 'paid', 'void'] }),
		balancePaidCents: integer('balance_paid_cents').notNull().default(0),
		balanceVersion: integer('balance_version').notNull().default(1),
		balanceBeforeDueSentAt: integer('balance_before_due_sent_at', {
			mode: 'timestamp',
		}),
		balanceOverdueSentAt: integer('balance_overdue_sent_at', {
			mode: 'timestamp',
		}),
		eventAlertSentAt: integer('event_alert_sent_at', { mode: 'timestamp' }),
		// The deposit (or the whole total) cleared and the guest and the alert
		// members were told, once: claimed by a compare-and-set on this column.
		cateringConfirmedAt: integer('catering_confirmed_at', {
			mode: 'timestamp',
		}),
		// Order editing (#162) and tax-exempt (#166), migration 0072.
		// `revision` starts at 1 and increments on every operator edit;
		// `time_change_count` tracks scheduled/ready time changes (max 1 without
		// manager override). `tax_exempt_*` holds the certificate ref and org name.
		revision: integer('revision').notNull().default(1),
		timeChangeCount: integer('time_change_count').notNull().default(0),
		taxExemptRef: text('tax_exempt_ref'),
		taxExemptOrg: text('tax_exempt_org'),
		// A free test order placed with a one-time code before going live (#119,
		// migration 0077). Never charged, never counted in sales or reports, never
		// earns or spends loyalty, never records a discount use or stock use, never
		// carries attribution or marketing consent. The kitchen screens badge it;
		// the regional tick completes it after two hours. `test_print_answer` is
		// the "Did the ticket print?" answer and when it was given (epoch ms).
		isTest: integer('is_test', { mode: 'boolean' }).notNull().default(false),
		testPrintAnswer: text('test_print_answer'),
		testPrintAnsweredAt: integer('test_print_answered_at'),
		// The group order (#170) this order was checked out from, when it was.
		groupId: text('group_id'),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_restaurant_orders_number').on(table.number),
		// Card last-four search (#423, migration 0075).
		index('idx_restaurant_orders_card_last4')
			.on(table.cardLast4)
			.where(sql`${table.cardLast4} is not null`),
		// The catering tab, the day-before alert and the balance reminders.
		index('idx_restaurant_orders_catering_event')
			.on(table.cateringEventAt)
			.where(sql`${table.isCatering} = 1`),
		// The acceptance tick's scan: orders waiting, by deadline.
		index('idx_restaurant_orders_acceptance_deadline')
			.on(table.acceptanceDeadlineAt)
			.where(sql`${table.status} = 'pending_acceptance'`),
		// The orders tick's sweep of cancel refunds still owed.
		index('idx_restaurant_orders_cancel_refund_due')
			.on(table.cancelRefundDueAt)
			.where(sql`${table.cancelRefundDueAt} is not null`),
		uniqueIndex('restaurant_orders_idempotency_key_unique').on(
			table.idempotencyKey,
		),
		uniqueIndex('restaurant_orders_payment_session_id_unique').on(
			table.paymentSessionId,
		),
		index('idx_restaurant_orders_status_created').on(
			table.status,
			table.createdAt,
		),
		index('idx_restaurant_orders_slot').on(
			table.pickupWindowId,
			table.pickupTime,
			table.status,
		),
		index('idx_restaurant_orders_location_ready_slot').on(
			table.locationId,
			table.readySlotAt,
			table.status,
		),
		index('idx_restaurant_orders_customer').on(table.customerId),
		// The regional tick's sweep of open test orders (#119).
		index('idx_restaurant_orders_test_open')
			.on(table.createdAt)
			.where(sql`${table.isTest} = 1`),
		index('idx_restaurant_orders_group')
			.on(table.groupId)
			.where(sql`${table.groupId} is not null`),
		index('idx_restaurant_orders_location_created').on(
			table.locationId,
			table.createdAt,
		),
		index('idx_restaurant_orders_tab').on(table.tabId),
		index('idx_restaurant_orders_table_created').on(
			table.tableId,
			table.createdAt,
		),
		// Order history filters (#224).
		index('idx_restaurant_orders_created_at').on(table.createdAt),
		index('idx_restaurant_orders_fulfillment_created').on(
			table.fulfillment,
			table.createdAt,
		),
		index('idx_restaurant_orders_payment_method_created').on(
			table.paymentMethod,
			table.createdAt,
		),
		index('idx_restaurant_orders_tax_exempt')
			.on(table.taxExemptRef)
			.where(sql`${table.taxExemptRef} is not null`),
	],
)

/**
 * Append-only revision history for operator edits on online orders (#162).
 * Each edit writes one row with the new revision number, snapshot of lines and
 * totals, editor id/name, and reason.
 */
export const restaurantOrderRevisions = sqliteTable(
	'restaurant_order_revisions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		revision: integer('revision').notNull(),
		lines: text('lines', { mode: 'json' }).notNull(),
		totals: text('totals', { mode: 'json' }).notNull(),
		changes: text('changes', { mode: 'json' }),
		reason: text('reason'),
		actorId: text('actor_id').notNull(),
		actorName: text('actor_name'),
		idempotencyKey: text('idempotency_key'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(strftime('%s', 'now'))`),
	},
	(table) => [
		uniqueIndex('restaurant_order_revisions_order_rev_unique').on(
			table.orderId,
			table.revision,
		),
		uniqueIndex('restaurant_order_revisions_idempotency_unique')
			.on(table.orderId, table.idempotencyKey)
			.where(sql`${table.idempotencyKey} is not null`),
		index('idx_restaurant_order_revisions_order').on(
			table.orderId,
			table.createdAt,
		),
	],
)

// One row per capacity-governed entity per order (drop inventory caps).
// Live capacity is counted by joining these rows against their order's status,
// so cancelled / expired orders stop consuming capacity automatically.
export const restaurantOrderReservations = sqliteTable(
	'restaurant_order_reservations',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: ['item', 'category'] }).notNull(),
		entityId: text('entity_id').notNull(),
		windowId: text('window_id'),
		slotTime: text('slot_time'),
		quantity: integer('quantity').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_restaurant_reservations_entity').on(table.kind, table.entityId),
		index('idx_restaurant_reservations_slot_entity').on(
			table.entityId,
			table.windowId,
			table.slotTime,
		),
		index('idx_restaurant_reservations_order').on(table.orderId),
	],
)

// Money returned on an order. `kind = record`: an operator's record of money
// returned outside Menuza (written `succeeded`). `kind = provider`: a refund
// through the payment provider, booked `pending` by the region and finished by
// the App (the region never calls a provider) as `succeeded` or `failed`. Only
// `succeeded` rows add to `restaurant_orders.refunded_cents`; a `pending` one
// reserves its amount; at most one provider refund is pending per order.
// Append-only (0044 triggers): no delete; an update may only erase the
// note, record `provider_refund_id` while pending, settle a pending row once
// (`status`, `failure_code`, `settled_at`, `updated_at`), or mark a succeeded
// provider row reversed once (`reversed_at`, `reversal_code`). Rows from
// before 0044 read `record` / `succeeded` / `operator`.
export const restaurantOrderRefunds = sqliteTable(
	'restaurant_order_refunds',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id),
		amountCents: integer('amount_cents').notNull(),
		currency: text('currency').notNull(),
		// This refund brought the refunded total up to the order total.
		full: integer('full', { mode: 'boolean' }).notNull().default(false),
		note: text('note'),
		actorId: text('actor_id').notNull(),
		idempotencyKey: text('idempotency_key').notNull(),
		requestHash: text('request_hash').notNull(),
		createdAt: integer('created_at')
			.notNull()
			.default(sql`(cast(strftime('%s', 'now') as integer) * 1000)`),
		kind: text('kind', { enum: [...ORDER_REFUND_KINDS] })
			.notNull()
			.default('record'),
		status: text('status', { enum: [...ORDER_REFUND_STATUSES] })
			.notNull()
			.default('succeeded'),
		// Who started it; `actor_id` holds the user id (operator), `staff:<id>`
		// (Station), or `guest` / `system`.
		origin: text('origin', { enum: [...ORDER_REFUND_ORIGINS] })
			.notNull()
			.default('operator'),
		// Provider rows only: the processor and the payment reference the money
		// came in on (copied from the order at booking), the provider's refund id
		// once known, and a short machine failure code.
		processor: text('processor', { enum: [...ORDER_PAYMENT_PROCESSORS] }),
		sessionId: text('session_id'),
		providerRefundId: text('provider_refund_id'),
		failureCode: text('failure_code'),
		// Epoch ms: when a provider row reached `succeeded` / `failed` (null for
		// `record` rows, final from `created_at`), and the last status write.
		settledAt: integer('settled_at'),
		updatedAt: integer('updated_at'),
		// Epoch ms and a short machine code: the provider reported a `succeeded`
		// provider refund failed afterwards (0044). The row stays `succeeded` and
		// `refunded_cents` keeps it; `refund_reversed_cents` takes it back out.
		// Set once, never cleared.
		reversedAt: integer('reversed_at'),
		reversalCode: text('reversal_code'),
		// The part of `amount_cents` that is the guest service fee and its tax
		// (#123): a full refund carries what was left, a partial one only when the
		// operator ticked "include service fee". Lets the next refund see how much
		// of the fee is already back. Zero for every row from before 0045.
		serviceFeeCents: integer('service_fee_cents').notNull().default(0),
		// The provider's id of the payment this refund returns, when it is not the
		// order's own (a catering balance paid through its own session, 0071).
		// Null means `restaurant_orders.payment_id`.
		paymentId: text('payment_id'),
	},
	(table) => [
		uniqueIndex('restaurant_order_refunds_idempotency_unique').on(
			table.orderId,
			table.idempotencyKey,
		),
		// One provider refund in flight per order (409 `refund_pending`).
		uniqueIndex('restaurant_order_refunds_one_pending')
			.on(table.orderId)
			.where(sql`${table.kind} = 'provider' and ${table.status} = 'pending'`),
		uniqueIndex('restaurant_order_refunds_provider_refund_unique')
			.on(table.providerRefundId)
			.where(sql`${table.providerRefundId} is not null`),
		// The App's execute and reconcile scans.
		index('idx_restaurant_order_refunds_pending')
			.on(table.createdAt)
			.where(sql`${table.status} = 'pending'`),
		index('idx_restaurant_order_refunds_order').on(
			table.orderId,
			table.createdAt,
		),
		index('idx_restaurant_order_refunds_created').on(table.createdAt),
		check('chk_restaurant_order_refunds_amount', sql`${table.amountCents} > 0`),
	],
)

/**
 * Catering quotes (#124): a guest's request or a quote an operator wrote, and
 * the lines, charges and total the guest pays. Everything here is regional:
 * the guest's contact, the event notes and the delivery address are personal
 * data and never leave the region (the App and Sites see ids and amounts only).
 * `version` counts edits of a sent quote; the guest's link is an HMAC of the id
 * and version carried in the URL fragment, never stored, so a new version
 * burns the old link. A paid quote becomes a catering order (`paid_order_id`).
 */
export const cateringQuotes = sqliteTable(
	'catering_quotes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		status: text('status', { enum: [...CATERING_QUOTE_STATUSES] })
			.notNull()
			.default('draft'),
		version: integer('version').notNull().default(1),
		// `guest` for a request from the catering page, `operator` for a quote an
		// operator started (a phone enquiry).
		source: text('source', { enum: ['guest', 'operator'] })
			.notNull()
			.default('operator'),
		locale: text('locale').notNull().default('en'),
		currency: text('currency').notNull(),
		fulfillment: text('fulfillment', { enum: ['pickup', 'delivery'] })
			.notNull()
			.default('pickup'),
		eventAt: integer('event_at'),
		guestCount: integer('guest_count'),
		contactName: text('contact_name').notNull().default(''),
		contactPhone: text('contact_phone').notNull().default(''),
		contactEmail: text('contact_email'),
		delivery: text('delivery', { mode: 'json' }),
		// What the guest wrote with the request (personal data).
		eventNotes: text('event_notes'),
		// What the operator tells the guest on the quote.
		quoteNote: text('quote_note'),
		lines: text('lines', { mode: 'json' }).notNull().default([]),
		charges: text('charges', { mode: 'json' }).notNull().default([]),
		subtotalCents: integer('subtotal_cents').notNull().default(0),
		taxCents: integer('tax_cents').notNull().default(0),
		totalCents: integer('total_cents').notNull().default(0),
		taxRateBp: integer('tax_rate_bp').notNull().default(0),
		taxInclusive: integer('tax_inclusive', { mode: 'boolean' })
			.notNull()
			.default(false),
		// The location's deposit percent is used unless this overrides it.
		depositPercent: integer('deposit_percent'),
		validDays: integer('valid_days'),
		expiresAt: integer('expires_at'),
		createdBy: text('created_by'),
		sentAt: integer('sent_at'),
		paidAt: integer('paid_at'),
		paidOrderId: text('paid_order_id'),
		// The hosted payment the guest started (the `quote:<id>` bridge): one
		// session at a time, unbound when it fails or expires.
		paymentSessionId: text('payment_session_id'),
		paymentProcessor: text('payment_processor', {
			enum: [...ORDER_PAYMENT_PROCESSORS],
		}),
		paymentId: text('payment_id'),
		paymentEventAt: integer('payment_event_at'),
		// Guest requests: a retried submit returns the same request.
		idempotencyKey: text('idempotency_key'),
		requestHash: text('request_hash'),
		createdAt: integer('created_at')
			.notNull()
			.default(sql`(cast(strftime('%s', 'now') as integer) * 1000)`),
		updatedAt: integer('updated_at')
			.notNull()
			.default(sql`(cast(strftime('%s', 'now') as integer) * 1000)`),
	},
	(table) => [
		uniqueIndex('catering_quotes_idempotency_unique')
			.on(table.idempotencyKey)
			.where(sql`${table.idempotencyKey} is not null`),
		uniqueIndex('catering_quotes_payment_session_unique')
			.on(table.paymentSessionId)
			.where(sql`${table.paymentSessionId} is not null`),
		index('idx_catering_quotes_status').on(table.status, table.updatedAt),
		index('idx_catering_quotes_location').on(table.locationId, table.createdAt),
		check(
			'chk_catering_quotes_status',
			sql`${table.status} in ('draft', 'sent', 'accepted', 'paid', 'expired', 'cancelled')`,
		),
	],
)

/**
 * One payment toward a catering order's balance (#361): a hosted session the
 * guest starts from the balance link (`bal:<orderId>`). The deposit (or the
 * whole total) is the order's own payment, so only later payments live here.
 * `paid` rows add to `restaurant_orders.balance_paid_cents` and `paid_cents`.
 */
export const cateringPayments = sqliteTable(
	'catering_payments',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: ['balance', 'pay_link'] })
			.notNull()
			.default('balance'),
		amountCents: integer('amount_cents').notNull(),
		currency: text('currency').notNull(),
		status: text('status', {
			enum: ['pending', 'paid', 'failed', 'expired', 'review'],
		})
			.notNull()
			.default('pending'),
		processor: text('processor', { enum: [...ORDER_PAYMENT_PROCESSORS] }),
		sessionId: text('session_id'),
		paymentId: text('payment_id'),
		// The order's balance version this payment was started for.
		balanceVersion: integer('balance_version').notNull().default(1),
		createdAt: integer('created_at')
			.notNull()
			.default(sql`(cast(strftime('%s', 'now') as integer) * 1000)`),
		paidAt: integer('paid_at'),
		updatedAt: integer('updated_at')
			.notNull()
			.default(sql`(cast(strftime('%s', 'now') as integer) * 1000)`),
	},
	(table) => [
		uniqueIndex('catering_payments_session_unique')
			.on(table.sessionId)
			.where(sql`${table.sessionId} is not null`),
		index('idx_catering_payments_order').on(table.orderId, table.createdAt),
		check('chk_catering_payments_amount', sql`${table.amountCents} > 0`),
	],
)

/**
 * What an order claims of a daily-capped dish or option (#409): one row per
 * order and counter key (`item:<id>` / `option:<id>`). The state is derived
 * from the order itself (`dailyDishClaimState` in `@repo/common`) and only
 * ever moves `held` -> `sold` or to `released`, which is final, so a repeated
 * payment event, a late cancel or a lapsed hold cannot count twice. Ids and
 * counts only, no guest data.
 */
export const orderDishDailyClaims = sqliteTable(
	'order_dish_daily_claims',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		locationId: text('location_id').notNull(),
		/** The location's business date (`YYYY-MM-DD`) when the order was placed. */
		businessDate: text('business_date').notNull(),
		catalogKey: text('catalog_key').notNull(),
		units: integer('units').notNull(),
		state: text('state', { enum: ['held', 'sold', 'released'] }).notNull(),
		createdAt: integer('created_at').notNull(),
		updatedAt: integer('updated_at').notNull(),
	},
	(table) => [
		uniqueIndex('order_dish_daily_claims_order_key').on(
			table.orderId,
			table.catalogKey,
		),
		index('idx_order_dish_daily_claims_day').on(
			table.locationId,
			table.businessDate,
			table.catalogKey,
			table.state,
		),
	],
)

/**
 * A manager's adjustment to one capped dish or option for one business date
 * (#409): units added (or taken away, when negative) to the day's allowance.
 * The allowance is the configured limit plus this, so a limit edited mid-day
 * takes effect at once and the next business date starts again at the limit.
 */
export const orderDishDailyTopups = sqliteTable(
	'order_dish_daily_topups',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		businessDate: text('business_date').notNull(),
		catalogKey: text('catalog_key').notNull(),
		toppedUpUnits: integer('topped_up_units').notNull().default(0),
		/** Control-plane user id of the last editor (an id, never a name). */
		updatedBy: text('updated_by'),
		updatedAt: integer('updated_at').notNull(),
	},
	(table) => [
		uniqueIndex('order_dish_daily_topups_key').on(
			table.locationId,
			table.businessDate,
			table.catalogKey,
		),
	],
)

export const ORDER_MESSAGE_KINDS = [
	'receipt',
	'accepted',
	'ready',
	'out_for_delivery',
	'cancelled',
	'eta_changed',
	// The restaurant's own driver marked the order delivered (#287).
	'delivered',
] as const
export type OrderMessageKind = (typeof ORDER_MESSAGE_KINDS)[number]
export const ORDER_MESSAGE_CHANNELS = ['email', 'sms'] as const
export type OrderMessageChannel = (typeof ORDER_MESSAGE_CHANNELS)[number]
export const ORDER_MESSAGE_STATUSES = [
	'queued',
	'sent',
	'failed',
	'dropped',
] as const
export type OrderMessageStatus = (typeof ORDER_MESSAGE_STATUSES)[number]

// Transactional guest messages about one online order (receipt, ready, ...),
// at most one per order, kind, channel and `dedupe_key`. The key is '' for
// every kind but `eta_changed`, which uses the order's `promised_version`, so
// each push-back of the promised time gets its own row while every other kind
// goes out at most once. No contact data and no message body: the address or
// number is read from the order when the message is sent, so a person erased
// later leaves rows that name no one. `last_error` holds a short machine code
// only. Times are epoch ms.
export const orderMessages = sqliteTable(
	'order_messages',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: [...ORDER_MESSAGE_KINDS] }).notNull(),
		channel: text('channel', { enum: [...ORDER_MESSAGE_CHANNELS] }).notNull(),
		dedupeKey: text('dedupe_key').notNull().default(''),
		status: text('status', { enum: [...ORDER_MESSAGE_STATUSES] })
			.notNull()
			.default('queued'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull(),
		lastError: text('last_error'),
		createdAt: integer('created_at').notNull(),
		sentAt: integer('sent_at'),
	},
	(table) => [
		uniqueIndex('order_messages_order_kind_channel_key_unique').on(
			table.orderId,
			table.kind,
			table.channel,
			table.dedupeKey,
		),
		index('idx_order_messages_due').on(table.status, table.nextAttemptAt),
		check(
			'chk_order_messages_kind',
			sql`${table.kind} in ('receipt', 'accepted', 'ready', 'out_for_delivery', 'cancelled', 'eta_changed', 'delivered')`,
		),
		check(
			'chk_order_messages_channel',
			sql`${table.channel} in ('email', 'sms')`,
		),
		check(
			'chk_order_messages_status',
			sql`${table.status} in ('queued', 'sent', 'failed', 'dropped')`,
		),
	],
)

// Manager alerts about an order (#131, #241, #300, #190): one row per order and
// kind, so an order alerts at most once for each. `placed` is queued in the
// order's own transaction and sent after commit (the tick retries it); the
// others are written when the tick finds the order. Ids and times only: the
// order number is read from the order when the event is posted. `last_sent_at`
// is only for the repeating critical kind (every kitchen tablet offline).
export const ORDER_ALERT_KINDS = [
	'placed',
	'waiting',
	'due_soon',
	'payment_review',
	'large_soon',
	'kitchen_offline',
] as const
export const ORDER_ALERT_STATUSES = ['pending', 'sent', 'dropped'] as const

export const orderAlerts = sqliteTable(
	'order_alerts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: [...ORDER_ALERT_KINDS] }).notNull(),
		locationId: text('location_id').notNull(),
		status: text('status', { enum: [...ORDER_ALERT_STATUSES] })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull(),
		createdAt: integer('created_at').notNull(),
		sentAt: integer('sent_at'),
		lastSentAt: integer('last_sent_at'),
	},
	(table) => [
		uniqueIndex('order_alerts_order_kind_unique').on(table.orderId, table.kind),
		index('idx_order_alerts_due').on(table.status, table.nextAttemptAt),
		index('idx_order_alerts_location_kind').on(
			table.locationId,
			table.kind,
			table.createdAt,
		),
		check(
			'chk_order_alerts_kind',
			sql`${table.kind} in ('placed', 'waiting', 'due_soon', 'payment_review', 'large_soon', 'kitchen_offline')`,
		),
		check(
			'chk_order_alerts_status',
			sql`${table.status} in ('pending', 'sent', 'dropped')`,
		),
	],
)

export const restaurantOrdersRelations = relations(
	restaurantOrders,
	({ one, many }) => ({
		customer: one(customers, {
			fields: [restaurantOrders.customerId],
			references: [customers.id],
		}),
		reservations: many(restaurantOrderReservations),
	}),
)

export const restaurantOrderReservationsRelations = relations(
	restaurantOrderReservations,
	({ one }) => ({
		order: one(restaurantOrders, {
			fields: [restaurantOrderReservations.orderId],
			references: [restaurantOrders.id],
		}),
	}),
)

// ==========================================
// 11. AI PHONE CALLS (caller numbers and transcripts stay regional)
// ==========================================
export type VoiceTranscriptTurn = {
	role: 'agent' | 'caller'
	text: string
	at: number
}

export const voiceCalls = sqliteTable(
	'voice_calls',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		channel: text('channel', { enum: ['phone', 'web_test'] }).notNull(),
		// Opaque part of the business the call was for (defined by the vertical).
		scopeId: text('scope_id'),
		flowVersionId: text('flow_version_id'),
		roomName: text('room_name').notNull(),
		callerPhone: text('caller_phone'),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		// A definition slug (`callPurposeIds(vertical)`), checked in code.
		purpose: text('purpose'),
		outcome: text('outcome', {
			enum: [
				'resolved',
				'link_sent',
				'escalated',
				'message_taken',
				'abandoned',
				'failed',
			],
		}),
		summary: text('summary'),
		transcript: text('transcript', { mode: 'json' })
			.$type<VoiceTranscriptTurn[]>()
			.notNull()
			.default(sql`'[]'`),
		recordingKey: text('recording_key'),
		recordingExpiresAt: integer('recording_expires_at', { mode: 'timestamp' }),
		// Set once retention has queued the call's expected recording key for
		// deletion. A recording that starts after the call finishes never
		// reaches recording_key, so without this sweep the object is orphaned.
		recordingSweptAt: integer('recording_swept_at', { mode: 'timestamp' }),
		transcriptExpiresAt: integer('transcript_expires_at', {
			mode: 'timestamp',
		}),
		startedAt: integer('started_at', { mode: 'timestamp' }).notNull(),
		endedAt: integer('ended_at', { mode: 'timestamp' }),
		durationSeconds: integer('duration_seconds'),
		// Calls logged before follow-up tracking existed count as resolved.
		followUpStatus: text('follow_up_status', { enum: ['open', 'resolved'] })
			.notNull()
			.default('resolved'),
		followUpResolvedAt: integer('follow_up_resolved_at', {
			mode: 'timestamp',
		}),
		autoResolveAt: integer('auto_resolve_at', { mode: 'timestamp' }),
		tags: text('tags', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		rating: integer('rating'),
		sentiment: text('sentiment', {
			enum: ['positive', 'neutral', 'negative'],
		}),
		transferResult: text('transfer_result', {
			enum: ['none', 'answered', 'no_answer', 'referred'],
		})
			.notNull()
			.default('none'),
		transferContactId: text('transfer_contact_id'),
		voicemail: integer('voicemail', { mode: 'boolean' })
			.notNull()
			.default(false),
		calledWhileOpen: integer('called_while_open', { mode: 'boolean' }),
		linkSent: integer('link_sent', { mode: 'boolean' })
			.notNull()
			.default(false),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_voice_calls_started').on(table.startedAt),
		index('idx_voice_calls_purpose').on(table.purpose),
		index('idx_voice_calls_follow_up').on(
			table.followUpStatus,
			table.startedAt,
		),
		index('idx_voice_calls_auto_resolve').on(table.autoResolveAt),
		index('idx_voice_calls_caller_phone').on(table.callerPhone),
		index('idx_voice_calls_customer').on(table.customerId),
		index('idx_voice_calls_recording_expires').on(table.recordingExpiresAt),
		index('idx_voice_calls_transcript_expires').on(table.transcriptExpiresAt),
		uniqueIndex('voice_calls_room_name_unique').on(table.roomName),
	],
)

export const VOICE_CALL_ACTION_OUTCOME_VALUES = [
	'pending',
	'ok',
	'refused',
	'failed',
] as const

// One row per action the voice agent asked tenant-api to run during a call.
// The rows are the per-call cap: an action is reserved here (counted against
// its cap) before it runs. Holds no caller data: ids and outcomes only.
export const voiceCallActions = sqliteTable(
	'voice_call_actions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		callId: text('call_id')
			.notNull()
			.references(() => voiceCalls.id, { onDelete: 'cascade' }),
		action: text('action').notNull(),
		outcome: text('outcome', { enum: VOICE_CALL_ACTION_OUTCOME_VALUES })
			.notNull()
			.default('pending'),
		dryRun: integer('dry_run', { mode: 'boolean' }).notNull().default(false),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(strftime('%s', 'now'))`),
	},
	(table) => [
		index('idx_voice_call_actions_call_action').on(table.callId, table.action),
	],
)

// Data from a call that a texted link carries to a site page. The link token
// is only stored hashed; the raw token exists in the SMS.
export const voiceLinkHandoffs = sqliteTable(
	'voice_link_handoffs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		callId: text('call_id')
			.notNull()
			.references(() => voiceCalls.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		scopeId: text('scope_id'),
		// Site path the link opens, without the token fragment.
		path: text('path').notNull(),
		payload: text('payload', { mode: 'json' }).$type<unknown>().notNull(),
		sentToPhone: text('sent_to_phone'),
		smsSentAt: integer('sms_sent_at', { mode: 'timestamp' }),
		expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
		openedAt: integer('opened_at', { mode: 'timestamp' }),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		uniqueIndex('voice_link_handoffs_token_hash_unique').on(table.tokenHash),
		index('idx_voice_link_handoffs_call').on(table.callId),
	],
)

export const voiceCallRequests = sqliteTable(
	'voice_call_requests',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		callId: text('call_id')
			.notNull()
			.references(() => voiceCalls.id, { onDelete: 'cascade' }),
		// A definition slug (`callRequestTypeIds(vertical)`), checked in code.
		type: text('type').notNull(),
		status: text('status', { enum: ['open', 'done'] })
			.notNull()
			.default('open'),
		callerName: text('caller_name'),
		callerPhone: text('caller_phone'),
		details: text('details', { mode: 'json' })
			.$type<Record<string, string>>()
			.notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
		updatedAt: integer('updated_at', { mode: 'timestamp' }).default(
			sql`(strftime('%s', 'now'))`,
		),
	},
	(table) => [
		index('idx_voice_call_requests_status').on(table.status, table.createdAt),
		index('idx_voice_call_requests_call').on(table.callId),
		index('idx_voice_call_requests_caller_phone').on(table.callerPhone),
	],
)

// Every SMS attempt from a call, including blocked ones, so per-call and
// per-org caps can be enforced and abuse can be audited.
export const voiceSmsSends = sqliteTable(
	'voice_sms_sends',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		callId: text('call_id')
			.notNull()
			.references(() => voiceCalls.id, { onDelete: 'cascade' }),
		// staff_alert rows go to the org's own team and have a separate cap.
		kind: text('kind', {
			enum: ['handoff_link', 'website_link', 'staff_alert'],
		}).notNull(),
		toPhone: text('to_phone').notNull(),
		status: text('status', {
			enum: ['sent', 'failed', 'blocked', 'skipped'],
		}).notNull(),
		reason: text('reason'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(strftime('%s', 'now'))`),
	},
	(table) => [
		index('idx_voice_sms_sends_created').on(table.createdAt),
		index('idx_voice_sms_sends_call').on(table.callId),
		index('idx_voice_sms_sends_to_phone').on(table.toPhone),
	],
)

// Recording objects whose call row is already gone but which could not be
// deleted from storage yet (for example, storage credentials are missing).
// The retention purge retries them so erasure never orphans a recording.
export const voiceRecordingDeletions = sqliteTable(
	'voice_recording_deletions',
	{
		recordingKey: text('recording_key').primaryKey(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(strftime('%s', 'now'))`),
	},
)

// Phone-line ownership codes sent for this org, so the daily cap survives
// restarts and holds across processes.
export const voiceLineVerifications = sqliteTable(
	'voice_line_verifications',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		toPhone: text('to_phone').notNull(),
		method: text('method', { enum: ['sms', 'call'] }).notNull(),
		status: text('status', { enum: ['sent', 'failed'] }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.default(sql`(strftime('%s', 'now'))`),
	},
	(table) => [
		index('idx_voice_line_verifications_created').on(table.createdAt),
	],
)

export const voiceCallsRelations = relations(voiceCalls, ({ one, many }) => ({
	customer: one(customers, {
		fields: [voiceCalls.customerId],
		references: [customers.id],
	}),
	handoffs: many(voiceLinkHandoffs),
	requests: many(voiceCallRequests),
	smsSends: many(voiceSmsSends),
}))

export const voiceSmsSendsRelations = relations(voiceSmsSends, ({ one }) => ({
	call: one(voiceCalls, {
		fields: [voiceSmsSends.callId],
		references: [voiceCalls.id],
	}),
}))

export const voiceLinkHandoffsRelations = relations(
	voiceLinkHandoffs,
	({ one }) => ({
		call: one(voiceCalls, {
			fields: [voiceLinkHandoffs.callId],
			references: [voiceCalls.id],
		}),
	}),
)

export const voiceCallRequestsRelations = relations(
	voiceCallRequests,
	({ one }) => ({
		call: one(voiceCalls, {
			fields: [voiceCallRequests.callId],
			references: [voiceCalls.id],
		}),
	}),
)

// ==========================================
// 11b. STAFF (people who work here; regional data plane)
// ==========================================
// Conventions: `*_at` is epoch milliseconds (UTC), `*_date` is `YYYY-MM-DD` in
// the scope timezone, money is integer minor units with an explicit
// currency, multipliers are basis points. This is the HR data plane, so none of
// it ever leaves the regional node except through `/operator/staff`.
const nowMs = sql`(cast(strftime('%s', 'now') as integer) * 1000)`

export const STAFF_STATUS_VALUES = [
	'invited',
	'active',
	'on_leave',
	'terminated',
] as const
export const STAFF_WORKER_TYPE_VALUES = ['employee', 'contractor'] as const
export const STAFF_PAY_TYPE_VALUES = ['hourly', 'salary'] as const
export const STAFF_AUDIT_SENSITIVITY_VALUES = [
	'standard',
	'pay',
	'private',
] as const

export const staffMembers = sqliteTable(
	'staff_members',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		status: text('status', { enum: [...STAFF_STATUS_VALUES] })
			.notNull()
			.default('active'),
		workerType: text('worker_type', { enum: [...STAFF_WORKER_TYPE_VALUES] })
			.notNull()
			.default('employee'),
		firstName: text('first_name').notNull(),
		lastName: text('last_name').notNull(),
		firstNameAr: text('first_name_ar'),
		lastNameAr: text('last_name_ar'),
		email: text('email'),
		// E.164.
		phone: text('phone'),
		// Opaque control-plane user id for staff who also have an App login. No
		// foreign key: the user lives in the US control plane.
		userId: text('user_id'),
		// Payroll id.
		employeeNumber: text('employee_number'),
		locale: text('locale').notNull().default('en'),
		hiredDate: text('hired_date'),
		terminatedAt: integer('terminated_at'),
		terminationReason: text('termination_reason'),
		eligibleForRehire: integer('eligible_for_rehire', {
			mode: 'boolean',
		}),
		primaryScopeId: text('primary_scope_id'),
		/**
		 * Till role (#230). Null keeps the old rule: a row in `pos_managers` is
		 * the built-in manager, everyone else is the built-in cashier.
		 */
		posRoleId: text('pos_role_id'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_staff_members_user_id')
			.on(table.userId)
			.where(sql`${table.userId} is not null`),
		uniqueIndex('uniq_staff_members_employee_number')
			.on(table.employeeNumber)
			.where(sql`${table.employeeNumber} is not null`),
		index('idx_staff_members_status').on(table.status),
		index('idx_staff_members_name').on(table.lastName, table.firstName),
	],
)

// Date of birth, home address and emergency contact. Separate table so a
// query for the roster can never select it by accident, and gated by its own
// permission (`staff_private`).
export const staffPrivate = sqliteTable('staff_private', {
	staffId: text('staff_id')
		.primaryKey()
		.references(() => staffMembers.id, { onDelete: 'cascade' }),
	dateOfBirth: text('date_of_birth'),
	addressLine1: text('address_line1'),
	addressLine2: text('address_line2'),
	city: text('city'),
	region: text('region'),
	postalCode: text('postal_code'),
	country: text('country'),
	emergencyContactName: text('emergency_contact_name'),
	emergencyContactPhone: text('emergency_contact_phone'),
	emergencyContactRelation: text('emergency_contact_relation'),
	updatedBy: text('updated_by'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

export const staffPositions = sqliteTable(
	'staff_positions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		nameAr: text('name_ar'),
		area: text('area'),
		// Theme-token key (never a hex color) so it follows light and dark themes.
		colorKey: text('color_key').notNull().default('neutral'),
		defaultRateMinor: integer('default_rate_minor'),
		currency: text('currency'),
		tipEligible: integer('tip_eligible', { mode: 'boolean' })
			.notNull()
			.default(false),
		// "Delivers orders" (#287): people with this job can sign in to the Station
		// driver view and be assigned deliveries. A fact about the job, not a person.
		deliversOrders: integer('delivers_orders', { mode: 'boolean' })
			.notNull()
			.default(false),
		archivedAt: integer('archived_at'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_staff_positions_active_name')
			.on(sql`lower(${table.name})`)
			.where(sql`${table.archivedAt} is null`),
	],
)

export const staffScopeAssignments = sqliteTable(
	'staff_scope_assignments',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id, { onDelete: 'cascade' }),
		// Opaque control-plane scope id.
		scopeId: text('scope_id').notNull(),
		// HMAC-SHA256 (AUTH_HMAC_SECRET) of org, scope and PIN. The PIN itself
		// is never stored and never returned after it is first shown.
		pinLookup: text('pin_lookup'),
		pinSetAt: integer('pin_set_at'),
		pinFailedCount: integer('pin_failed_count').notNull().default(0),
		pinLockedUntil: integer('pin_locked_until'),
		isPrimary: integer('is_primary', { mode: 'boolean' })
			.notNull()
			.default(false),
		showInSchedule: integer('show_in_schedule', { mode: 'boolean' })
			.notNull()
			.default(true),
		eligibleOpenShifts: integer('eligible_open_shifts', { mode: 'boolean' })
			.notNull()
			.default(true),
		includeInClockErrors: integer('include_in_clock_errors', {
			mode: 'boolean',
		})
			.notNull()
			.default(true),
		canWaiveBreaks: integer('can_waive_breaks', { mode: 'boolean' })
			.notNull()
			.default(false),
		active: integer('active', { mode: 'boolean' }).notNull().default(true),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_staff_assignments_staff_scope').on(
			table.staffId,
			table.scopeId,
		),
		uniqueIndex('uniq_staff_assignments_scope_pin')
			.on(table.scopeId, table.pinLookup)
			.where(sql`${table.pinLookup} is not null`),
		uniqueIndex('uniq_staff_assignments_primary')
			.on(table.staffId)
			.where(sql`${table.isPrimary} = 1`),
		index('idx_staff_assignments_scope').on(table.scopeId, table.active),
	],
)

// Effective-dated and append-only: a rate change closes the open row (sets
// `effective_to`) and inserts a new one. Triggers in the migration reject any
// other update and every delete, so wage history cannot be rewritten.
export const staffJobs = sqliteTable(
	'staff_jobs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id, { onDelete: 'cascade' }),
		scopeId: text('scope_id').notNull(),
		positionId: text('position_id')
			.notNull()
			.references(() => staffPositions.id),
		payType: text('pay_type', { enum: [...STAFF_PAY_TYPE_VALUES] })
			.notNull()
			.default('hourly'),
		// Null means "use the position default".
		rateMinor: integer('rate_minor'),
		annualSalaryMinor: integer('annual_salary_minor'),
		currency: text('currency').notNull(),
		overtimeExempt: integer('overtime_exempt', { mode: 'boolean' })
			.notNull()
			.default(false),
		tipEligible: integer('tip_eligible', { mode: 'boolean' })
			.notNull()
			.default(false),
		isPrimary: integer('is_primary', { mode: 'boolean' })
			.notNull()
			.default(false),
		effectiveFrom: text('effective_from').notNull(),
		effectiveTo: text('effective_to'),
		changeReason: text('change_reason'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_staff_jobs_open_position')
			.on(table.staffId, table.scopeId, table.positionId)
			.where(sql`${table.effectiveTo} is null`),
		uniqueIndex('uniq_staff_jobs_open_primary')
			.on(table.staffId, table.scopeId)
			.where(sql`${table.isPrimary} = 1 and ${table.effectiveTo} is null`),
		index('idx_staff_jobs_staff').on(table.staffId, table.effectiveFrom),
		index('idx_staff_jobs_scope').on(table.scopeId),
	],
)

export const staffNotes = sqliteTable(
	'staff_notes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id, { onDelete: 'cascade' }),
		// Opaque operator user id.
		authorId: text('author_id').notNull(),
		body: text('body').notNull(),
		deletedAt: integer('deleted_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_staff_notes_staff').on(table.staffId, table.createdAt),
	],
)

// One row per org (`id = 'org'`).
export const staffingSettings = sqliteTable('staffing_settings', {
	id: text('id').primaryKey().default('org'),
	pinLength: integer('pin_length').notNull().default(4),
	payPeriod: text('pay_period').notNull().default('weekly'),
	// A date that fixes where periods start: the first day of a weekly or
	// biweekly period, or the day of the month a monthly or semimonthly period
	// starts on. Null means the built-in anchor.
	payPeriodAnchor: text('pay_period_anchor'),
	// 'full' (US default) or 'minimal' (KSA default): how much staff-facing
	// messages say.
	contactLevel: text('contact_level').notNull().default('full'),
	retentionDaysPunchCoordinates: integer('retention_days_punch_coordinates'),
	retentionDaysDeclinedApplicants: integer(
		'retention_days_declined_applicants',
	),
	updatedBy: text('updated_by'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

// Append-only (triggers reject update and delete). Authoritative audit trail
// for staff data; the US control plane only ever receives generic events.
export const staffAuditLog = sqliteTable(
	'staff_audit_log',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		at: integer('at').notNull().default(nowMs),
		actorKind: text('actor_kind').notNull().default('operator'),
		actorId: text('actor_id').notNull(),
		impersonated: integer('impersonated', { mode: 'boolean' })
			.notNull()
			.default(false),
		action: text('action').notNull(),
		entityType: text('entity_type').notNull(),
		entityId: text('entity_id'),
		staffId: text('staff_id'),
		scopeId: text('scope_id'),
		sensitivity: text('sensitivity', {
			enum: [...STAFF_AUDIT_SENSITIVITY_VALUES],
		})
			.notNull()
			.default('standard'),
		// Field-level before/after. Pay and private values live only in rows whose
		// sensitivity matches, so reading them needs the matching grant.
		changes: text('changes', { mode: 'json' }),
		ipHash: text('ip_hash'),
	},
	(table) => [
		index('idx_staff_audit_log_at').on(table.at),
		index('idx_staff_audit_log_staff').on(table.staffId, table.at),
	],
)

export const staffMembersRelations = relations(
	staffMembers,
	({ one, many }) => ({
		private: one(staffPrivate, {
			fields: [staffMembers.id],
			references: [staffPrivate.staffId],
		}),
		assignments: many(staffScopeAssignments),
		jobs: many(staffJobs),
		notes: many(staffNotes),
	}),
)

export const staffScopeAssignmentsRelations = relations(
	staffScopeAssignments,
	({ one }) => ({
		staff: one(staffMembers, {
			fields: [staffScopeAssignments.staffId],
			references: [staffMembers.id],
		}),
	}),
)

export const staffJobsRelations = relations(staffJobs, ({ one }) => ({
	staff: one(staffMembers, {
		fields: [staffJobs.staffId],
		references: [staffMembers.id],
	}),
	position: one(staffPositions, {
		fields: [staffJobs.positionId],
		references: [staffPositions.id],
	}),
}))

// ==========================================
// 11c. TIME CLOCK (labor policy, punches, entries, kiosk devices)
// ==========================================
// Same conventions as the staff tables above. Punches and edits are
// append-only and entries can only be voided, never deleted (triggers in the
// migration); a locked entry is immutable until it is unlocked.

export const KIOSK_IDENTIFY_MODE_VALUES = ['pin', 'pick_name'] as const
export const PUNCH_KIND_VALUES = [
	'clock_in',
	'break_start',
	'break_end',
	'clock_out',
] as const
export const PUNCH_SOURCE_VALUES = [
	'kiosk',
	'web',
	'mobile',
	'manager',
	// A paired Station tablet's time clock.
	'pos',
] as const
export const PUNCH_OUTCOME_VALUES = [
	'accepted',
	'rejected_state',
	'rejected_policy',
] as const
export const TIME_ENTRY_STATUS_VALUES = [
	'open',
	'closed',
	'needs_review',
	'approved',
	'locked',
] as const
export const TIME_BREAK_KIND_VALUES = ['meal', 'rest'] as const

// One row per scope plus one organization default (scope_id is null). A
// scope row overrides the default; with neither the code uses built-in
// neutral values. Tenant-api cannot read the control plane, so the policy is
// the node's own source of truth for overtime, break and clock rules.
export const laborPolicies = sqliteTable(
	'labor_policies',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Opaque control-plane scope id; null is the organization default.
		scopeId: text('scope_id'),
		// The scope id, or '*' for the organization default: one policy each.
		scopeKey: text('scope_key').notNull(),
		timeTrackingEnabled: integer('time_tracking_enabled', { mode: 'boolean' })
			.notNull()
			.default(true),
		// Snapshot used when the control plane cannot be reached.
		timeZone: text('time_zone'),
		weekStartsOn: integer('week_starts_on').notNull().default(1),
		workdayStartMinute: integer('workday_start_minute').notNull().default(0),
		lateGraceMinutes: integer('late_grace_minutes').notNull().default(5),
		preventEarlyMinutes: integer('prevent_early_minutes'),
		allowUnscheduled: integer('allow_unscheduled', { mode: 'boolean' })
			.notNull()
			.default(true),
		missedClockOutReminderMinutes: integer('missed_clock_out_reminder_minutes'),
		autoClockOutMinutes: integer('auto_clock_out_minutes'),
		// Alerts the regional tick sends. Null is off. Nothing fires without a
		// schedule (scheduling is a later slice) except the overtime warning.
		noClockInAlertMinutes: integer('no_clock_in_alert_minutes').default(15),
		preShiftReminderMinutes: integer('pre_shift_reminder_minutes').default(240),
		overtimeAlertMinutes: integer('overtime_alert_minutes').default(60),
		roundingMode: text('rounding_mode').notNull().default('none'),
		roundingIncrementMinutes: integer('rounding_increment_minutes')
			.notNull()
			.default(1),
		dailyOvertimeMinutes: integer('daily_overtime_minutes'),
		dailyOvertimeBp: integer('daily_overtime_bp').notNull().default(15000),
		dailyDoubleTimeMinutes: integer('daily_double_time_minutes'),
		dailyDoubleTimeBp: integer('daily_double_time_bp').notNull().default(20000),
		weeklyOvertimeMinutes: integer('weekly_overtime_minutes'),
		weeklyOvertimeBp: integer('weekly_overtime_bp').notNull().default(15000),
		holidayMultiplierBp: integer('holiday_multiplier_bp')
			.notNull()
			.default(10000),
		holidayDates: text('holiday_dates', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		breakRules: text('break_rules', { mode: 'json' })
			.$type<{
				rules: Array<{
					kind: 'meal' | 'rest'
					afterMinutes: number
					minutes: number
					paid: boolean
					mandatory: boolean
				}>
				autoDeduction: { afterMinutes: number; deductMinutes: number } | null
			}>()
			.notNull()
			.default(sql`'{"rules":[],"autoDeduction":null}'`),
		longShiftMinutes: integer('long_shift_minutes').notNull().default(960),
		geofenceMode: text('geofence_mode').notNull().default('off'),
		geofenceRadiusMeters: integer('geofence_radius_meters'),
		requirePhoto: integer('require_photo', { mode: 'boolean' })
			.notNull()
			.default(false),
		timesheetApprovalMode: text('timesheet_approval_mode')
			.notNull()
			.default('none'),
		scheduleVisibility: text('schedule_visibility').notNull().default('own'),
		publishLeadHours: integer('publish_lead_hours').notNull().default(0),
		timeOffMaxPerDay: integer('time_off_max_per_day'),
		laborTargetBp: integer('labor_target_bp'),
		// No default on purpose: null means "not chosen yet" and must be chosen
		// wherever staff work at more than one scope.
		aggregateOvertimeAcrossScopes: integer('aggregate_overtime_across_scopes', {
			mode: 'boolean',
		}),
		rulePack: text('rule_pack').notNull().default('generic'),
		rulePackVersion: integer('rule_pack_version').notNull().default(1),
		// Hour caps (#527): most paid minutes scheduled per person in a day and a
		// week, and the Ramadan figures for people who follow that limit. Null is
		// no cap. The schedule warns above them; nothing refuses a shift.
		hourCapDailyMinutes: integer('hour_cap_daily_minutes'),
		hourCapWeeklyMinutes: integer('hour_cap_weekly_minutes'),
		hourCapRamadanDailyMinutes: integer('hour_cap_ramadan_daily_minutes'),
		hourCapRamadanWeeklyMinutes: integer('hour_cap_ramadan_weekly_minutes'),
		version: integer('version').notNull().default(1),
		updatedBy: text('updated_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [uniqueIndex('uniq_labor_policies_scope').on(table.scopeKey)],
)

export const kioskDevices = sqliteTable(
	'kiosk_devices',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Bound to one scope for life (a trigger rejects any change).
		scopeId: text('scope_id').notNull(),
		name: text('name').notNull(),
		// Keyed hash of the device secret. The secret itself is never stored.
		secretHash: text('secret_hash').notNull(),
		identifyMode: text('identify_mode', {
			enum: [...KIOSK_IDENTIFY_MODE_VALUES],
		})
			.notNull()
			.default('pin'),
		showNextShifts: integer('show_next_shifts', { mode: 'boolean' })
			.notNull()
			.default(false),
		timeZone: text('time_zone'),
		scopeName: text('scope_name'),
		pairedBy: text('paired_by').notNull(),
		pairedAt: integer('paired_at').notNull().default(nowMs),
		lastSeenAt: integer('last_seen_at'),
		lastSeenIpHash: text('last_seen_ip_hash'),
		revokedAt: integer('revoked_at'),
		revokedBy: text('revoked_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_kiosk_devices_secret_hash').on(table.secretHash),
		index('idx_kiosk_devices_scope').on(table.scopeId),
	],
)

// One-time pairing codes: stored only as a keyed hash, valid for ten minutes.
export const kioskPairingCodes = sqliteTable(
	'kiosk_pairing_codes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		codeHash: text('code_hash').notNull(),
		scopeId: text('scope_id').notNull(),
		deviceName: text('device_name').notNull(),
		identifyMode: text('identify_mode', {
			enum: [...KIOSK_IDENTIFY_MODE_VALUES],
		})
			.notNull()
			.default('pin'),
		showNextShifts: integer('show_next_shifts', { mode: 'boolean' })
			.notNull()
			.default(false),
		timeZone: text('time_zone'),
		scopeName: text('scope_name'),
		createdBy: text('created_by').notNull(),
		expiresAt: integer('expires_at').notNull(),
		usedAt: integer('used_at'),
		deviceId: text('device_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_kiosk_pairing_codes_hash').on(table.codeHash),
		index('idx_kiosk_pairing_codes_scope').on(table.scopeId),
	],
)

// ---------------------------------------------------------------------------
// Point of sale in Station (apps/station). A paired terminal rings up orders in the
// restaurant, possibly offline, and uploads each revision of an order. Holds
// short-lived customer contact data on phone pickups, or a counter guest name
// and table label (cleared after `POS_GUEST_NAME_RETENTION_DAYS`).
//
// Money rows are append-only (triggers in migration 0020): payments and refunds,
// every accepted revision of an order, and the fiscal document chain. The order
// row itself is the current state; its history is `pos_order_revisions`.
// ---------------------------------------------------------------------------

/** Default end of a business day: 04:00, so a late service stays on one day. */
export const POS_DEFAULT_DAY_START_MINUTES = 240

export const posDevices = sqliteTable(
	'pos_devices',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		label: text('label').notNull(),
		// Short prefix for order numbers (`T1-0042`), unique per organization so
		// two terminals can never issue the same number.
		terminalCode: text('terminal_code').notNull(),
		locationId: text('location_id'),
		// The workplace whose staff PINs sign in here (a staff scope; `main` when the
		// organization has only one).
		scopeId: text('scope_id').notNull().default('main'),
		// When true the till locks until a staff member enters their PIN, and every
		// order records who took it. Off by default so a terminal that already
		// exists keeps working; new pairings choose explicitly (on unless a manager
		// turns it off).
		signInRequired: integer('sign_in_required', { mode: 'boolean' })
			.notNull()
			.default(false),
		// When sign-in was last switched on, so orders rung up before that are not
		// flagged for having no staff member.
		signInRequiredSince: integer('sign_in_required_since'),
		// Minutes after local midnight when the business day turns over (0-720).
		dayStartMinutes: integer('day_start_minutes')
			.notNull()
			.default(POS_DEFAULT_DAY_START_MINUTES),
		// When true the till sells only inside a cash drawer shift (opened with a
		// float, closed with a count).
		shiftsRequired: integer('shifts_required', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Station apps beside the till. The time clock punches with each person's
		// PIN; reservations open the host stand for the terminal's location and need
		// sign-in. Each is also gated by the organization's feature flag.
		timeclockEnabled: integer('timeclock_enabled', { mode: 'boolean' })
			.notNull()
			.default(false),
		// When the time clock was last switched off here. A punch the till made
		// offline before then is still accepted; one made after is not.
		timeclockDisabledAt: integer('timeclock_disabled_at'),
		// When a manager bound a terminal paired without a location to one. Orders
		// the till started before then (at the location it chose itself) still
		// upload; anything newer must be at the bound location.
		locationBoundAt: integer('location_bound_at'),
		reservationsEnabled: integer('reservations_enabled', { mode: 'boolean' })
			.notNull()
			.default(false),
		// The Stock app (counts, waste, receiving), gated by the organization's
		// `inventory.enabled` flag. `inventory_disabled_at` is when it was last
		// switched off here, so a replay can tell an item made before from one
		// made after.
		inventoryEnabled: integer('inventory_enabled', { mode: 'boolean' })
			.notNull()
			.default(false),
		inventoryDisabledAt: integer('inventory_disabled_at'),
		// The Orders app: the location's online orders (web, QR) from arrival to
		// handed over, with cancel, refund and reprint. Needs sign-in and a
		// location; every action records the signed-in person.
		ordersEnabled: integer('orders_enabled', { mode: 'boolean' })
			.notNull()
			.default(false),
		// The terminal profile this terminal inherits its settings from (#373), and
		// the settings it overrides (a JSON array of setting keys). The effective
		// value of every setting is kept on the terminal itself; a profile change
		// writes the new value to each terminal that does not override that key.
		profileId: text('profile_id'),
		profileOverrides: text('profile_overrides').notNull().default('[]'),
		// The settings that have no column of their own (lock timeout, kitchen
		// station, menu layout, guest second screen), as JSON. See
		// `@repo/common/terminal-profiles`.
		deviceSettings: text('device_settings').notNull().default('{}'),
		/**
		 * Till / kitchen / time clock (#173). A replacement must be the same kind.
		 * `permission_allow` is a JSON array of permission keys (#230); null means
		 * the terminal adds no limit of its own.
		 */
		terminalKind: text('terminal_kind', {
			enum: ['till', 'kitchen', 'time_clock'],
		})
			.notNull()
			.default('till'),
		permissionAllow: text('permission_allow'),
		/** Print the Z report when a drawer closes (#278). Off by default. */
		printShiftOnClose: integer('print_shift_on_close', { mode: 'boolean' })
			.notNull()
			.default(false),
		/** Print a slip on clock in and clock out (#278). Off by default. */
		printClockSlip: integer('print_clock_slip', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Keyed hash of the device secret. The secret itself is never stored.
		secretHash: text('secret_hash').notNull(),
		pairedBy: text('paired_by').notNull(),
		pairedAt: integer('paired_at').notNull().default(nowMs),
		lastSeenAt: integer('last_seen_at'),
		// What the tablet last reported in its heartbeat (#190): battery 0-100 and
		// the Station version. Technical facts only. Null until it reports them.
		batteryPercent: integer('battery_percent'),
		appVersion: text('app_version'),
		// When the last heartbeat arrived while the organization had manager alerts
		// on. A tablet is watched for going offline only once it has sent one, so a
		// tablet that was asking only every ten minutes is never called offline.
		lastHeartbeatAt: integer('last_heartbeat_at'),
		// When the current outage began (the tablet's last-seen time when it was
		// found silent), set once the offline alert went out and cleared when the
		// tablet checks in again (#190): one alert per tablet per outage.
		offlineAlertedAt: integer('offline_alerted_at'),
		revokedAt: integer('revoked_at'),
		revokedBy: text('revoked_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_pos_devices_secret_hash').on(table.secretHash),
		// A revoked terminal frees its code for the replacement tablet.
		uniqueIndex('uniq_pos_devices_terminal_code')
			.on(table.terminalCode)
			.where(sql`${table.revokedAt} is null`),
	],
)

// One-time pairing codes: stored only as a keyed hash, valid for ten minutes.
export const posPairingCodes = sqliteTable(
	'pos_pairing_codes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		codeHash: text('code_hash').notNull(),
		label: text('label').notNull(),
		terminalCode: text('terminal_code').notNull(),
		locationId: text('location_id'),
		scopeId: text('scope_id').notNull().default('main'),
		signInRequired: integer('sign_in_required', { mode: 'boolean' })
			.notNull()
			.default(false),
		dayStartMinutes: integer('day_start_minutes')
			.notNull()
			.default(POS_DEFAULT_DAY_START_MINUTES),
		shiftsRequired: integer('shifts_required', { mode: 'boolean' })
			.notNull()
			.default(false),
		timeclockEnabled: integer('timeclock_enabled', { mode: 'boolean' })
			.notNull()
			.default(false),
		reservationsEnabled: integer('reservations_enabled', { mode: 'boolean' })
			.notNull()
			.default(false),
		inventoryEnabled: integer('inventory_enabled', { mode: 'boolean' })
			.notNull()
			.default(false),
		// The profile the new terminal will inherit (#373).
		profileId: text('profile_id'),
		/**
		 * When set, pairing this code replaces that terminal (#173): copy its
		 * settings and revoke it in the same transaction. Null is a new terminal.
		 */
		replacesDeviceId: text('replaces_device_id'),
		createdBy: text('created_by').notNull(),
		expiresAt: integer('expires_at').notNull(),
		usedAt: integer('used_at'),
		deviceId: text('device_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [uniqueIndex('uniq_pos_pairing_codes_hash').on(table.codeHash)],
)

/**
 * Reusable terminal settings (#373): the Station apps, sign-in and drawer
 * rules, kitchen station, lock timeout, menu layout and guest second screen a
 * terminal starts with. `settings` is JSON checked by `terminalSettingsSchema`
 * in `@repo/common/terminal-profiles`. Settings only, no personal data. A
 * profile is deleted only while no terminal and no pairing code uses it
 * (enforced by the service; revoked terminals do not count).
 */
export const posTerminalProfiles = sqliteTable(
	'pos_terminal_profiles',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		settings: text('settings').notNull(),
		version: integer('version').notNull().default(1),
		createdBy: text('created_by').notNull(),
		updatedBy: text('updated_by').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [uniqueIndex('uniq_pos_terminal_profiles_name').on(table.name)],
)

/**
 * One row per terminal per minute it checked in (#356), kept 30 days and then
 * rolled into `pos_device_health_daily`. Technical facts only: no staff, no
 * orders, no guests. `last_upload_at` is when the till last delivered an order
 * or shift; the drawer and printer columns are filled only when the till can
 * really report them (a browser cannot read either today).
 */
export const posDeviceHeartbeats = sqliteTable(
	'pos_device_heartbeats',
	{
		deviceId: text('device_id')
			.notNull()
			.references(() => posDevices.id, { onDelete: 'cascade' }),
		/** Epoch milliseconds floored to the minute. */
		minuteBucket: integer('minute_bucket').notNull(),
		appVersion: text('app_version'),
		browser: text('browser'),
		batteryPct: integer('battery_pct'),
		charging: integer('charging', { mode: 'boolean' }),
		storageUsedMb: integer('storage_used_mb'),
		storageQuotaMb: integer('storage_quota_mb'),
		pendingUploads: integer('pending_uploads'),
		lastUploadAt: integer('last_upload_at'),
		printerState: text('printer_state'),
		drawerOpenedAt: integer('drawer_opened_at'),
		drawerShiftId: text('drawer_shift_id'),
	},
	(table) => [
		primaryKey({ columns: [table.deviceId, table.minuteBucket] }),
		index('idx_pos_device_heartbeats_bucket').on(table.minuteBucket),
	],
)

/** A day of heartbeats summarized once the minutes are older than 30 days. */
export const posDeviceHealthDaily = sqliteTable(
	'pos_device_health_daily',
	{
		deviceId: text('device_id')
			.notNull()
			.references(() => posDevices.id, { onDelete: 'cascade' }),
		/** The UTC calendar day, `YYYY-MM-DD`. */
		day: text('day').notNull(),
		heartbeats: integer('heartbeats').notNull(),
		firstAt: integer('first_at').notNull(),
		lastAt: integer('last_at').notNull(),
		appVersion: text('app_version'),
		minBatteryPct: integer('min_battery_pct'),
		maxPendingUploads: integer('max_pending_uploads'),
	},
	(table) => [primaryKey({ columns: [table.deviceId, table.day] })],
)

export const POS_ORDER_STATUSES = ['open', 'paid', 'void', 'refunded'] as const

// Kitchen progress is separate from the bill and never changes a fiscal revision.
export const kdsLocationSettings = sqliteTable('kds_location_settings', {
	locationId: text('location_id').primaryKey(),
	version: integer('version').notNull(),
	config: text('config', { mode: 'json' }).notNull(),
	updatedAt: integer('updated_at').notNull(),
})

export const kdsTickets = sqliteTable(
	'kds_tickets',
	{
		source: text('source', { enum: ['pos', 'online'] }).notNull(),
		orderId: text('order_id').notNull(),
		locationId: text('location_id').notNull(),
		version: integer('version').notNull(),
		// Each dish's stage by id, plus `served:<id>`: when a ready dish left the pass.
		progress: text('progress', { mode: 'json' })
			.$type<Record<string, string | number>>()
			.notNull(),
		completedAt: integer('completed_at'),
		updatedAt: integer('updated_at').notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.source, table.orderId] }),
		index('idx_kds_tickets_location_done').on(
			table.locationId,
			table.completedAt,
		),
	],
)

export const kdsEvents = sqliteTable('kds_events', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => randomUUID()),
	locationId: text('location_id').notNull(),
	deviceId: text('device_id').notNull(),
	staffId: text('staff_id'),
	source: text('source'),
	orderId: text('order_id'),
	action: text('action').notNull(),
	at: integer('at').notNull(),
})

// What Station's Orders app did to an online order, and who did it: opening it
// (which silences the new-order alert on every tablet at the location),
// marking it ready, handing it over, taking payment at handoff, cancelling,
// recording a refund, revealing the guest's contact and reprinting. Append-only
// (migration triggers); no guest data, only ids, a reason code and an amount.
export const posOnlineOrderEvents = sqliteTable(
	'pos_online_order_events',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id').notNull(),
		locationId: text('location_id').notNull(),
		deviceId: text('device_id').notNull(),
		staffId: text('staff_id'),
		action: text('action', {
			enum: [
				'opened',
				'ready',
				'handed_over',
				'paid',
				'cancelled',
				'refunded',
				'contact_viewed',
				'reprinted',
				// A search by the phone's last digits (order_id 'search'): counted
				// per person and hour, never tied to an order.
				'phone_searched',
				// Manual acceptance (#107): accepted, or turned down (reason =
				// the reject reason). No CHECK on the column: no migration.
				'accepted',
				'rejected',
			],
		}).notNull(),
		reason: text('reason'),
		amountCents: integer('amount_cents'),
		at: integer('at').notNull(),
	},
	(table) => [
		index('idx_pos_online_order_events_order').on(table.orderId, table.action),
		index('idx_pos_online_order_events_location').on(
			table.locationId,
			table.at,
		),
	],
)

export type PosOnlineOrderEvent = typeof posOnlineOrderEvents.$inferSelect

/** What became of an order's one ready text. */
export const POS_READY_TEXT_STATUSES = [
	'sent',
	'limit',
	'unavailable',
	'failed',
] as const
export type PosReadyTextStatus = (typeof POS_READY_TEXT_STATUSES)[number]

// `id` is the terminal's own UUID, which doubles as the idempotency key.
export const posOrders = sqliteTable(
	'pos_orders',
	{
		id: text('id').primaryKey(),
		// The terminal that owns the order now (a tab can be taken over by another).
		deviceId: text('device_id')
			.notNull()
			.references(() => posDevices.id),
		number: text('number').notNull(),
		// The business day (YYYY-MM-DD), which may run past midnight. Numbers restart daily.
		businessDate: text('business_date').notNull(),
		// Highest revision received. Replays and out-of-order uploads of a lower
		// revision change nothing.
		revision: integer('revision').notNull(),
		status: text('status', { enum: [...POS_ORDER_STATUSES] }).notNull(),
		orderType: text('order_type', {
			enum: ['dine_in', 'takeaway', 'drive_through', 'delivery'],
		}).notNull(),
		/** Lane or vehicle for a drive-through order (#404). Not a guest name. */
		driveThroughNote: text('drive_through_note'),
		orderSource: text('order_source', { enum: ['counter', 'phone'] })
			.notNull()
			.default('counter'),
		customerPhone: text('customer_phone'),
		pickupAt: integer('pickup_at'),
		pickupTimeZone: text('pickup_time_zone'),
		guestName: text('guest_name'),
		// "Text me when it's ready" on a counter order (contract 7): used for this
		// order's one ready text only, cleared by person erasure and with guest
		// names after 30 days. `ready_text_at` / `ready_text_status` record the one
		// attempt (sent, or why not) and survive erasure.
		readyTextPhone: text('ready_text_phone'),
		readyTextAt: integer('ready_text_sent_at'),
		readyTextStatus: text('ready_text_status', {
			enum: [...POS_READY_TEXT_STATUSES],
		}),
		tableLabel: text('table_label'),
		// Who rang the order up, as signed in at the till (id plus the name as it was
		// then, so history survives a rename or a departure). Null when the terminal
		// does not require sign-in. `signIn` says whether the PIN was checked by the
		// server (`online`) or only by the till (`offline`).
		staffId: text('staff_id'),
		staffName: text('staff_name'),
		signIn: text('sign_in', { enum: ['online', 'offline'] }),
		voidedByStaffId: text('voided_by_staff_id'),
		voidedByStaffName: text('voided_by_staff_name'),
		voidReason: text('void_reason'),
		voidApprovedByStaffId: text('void_approved_by_staff_id'),
		voidApprovedByStaffName: text('void_approved_by_staff_name'),
		locationId: text('location_id').notNull(),
		locationName: text('location_name'),
		currency: text('currency').notNull(),
		taxRatePercent: real('tax_rate_percent'),
		taxInclusive: integer('tax_inclusive', { mode: 'boolean' })
			.notNull()
			.default(false),
		// What the terminal rang up and collected: the money that changed hands.
		subtotalCents: integer('subtotal_cents').notNull(),
		adjustmentCents: integer('adjustment_cents').notNull().default(0),
		taxCents: integer('tax_cents').notNull(),
		tipCents: integer('tip_cents').notNull().default(0),
		totalCents: integer('total_cents').notNull(),
		refundedCents: integer('refunded_cents').notNull().default(0),
		// The live menu's total for the same lines, when it could be computed.
		serverTotalCents: integer('server_total_cents'),
		// Why a person should look at this sale. The first reason found sticks; every
		// revision's own verdict is kept on `pos_order_revisions`.
		reviewReason: text('review_reason'),
		lines: text('lines', { mode: 'json' }).notNull(),
		// The menu and category each dish sat under when it was sold (#227),
		// `{ [itemId]: { categoryId, categoryName, menuId, menuName } }`, stamped
		// by the region from the live menu at upload (the till sends none, so
		// the POS contract is unchanged). Null: a sale before this, or a menu
		// that could not be reached ("Earlier sales"). Names only, no guest data.
		lineCatalog: text('line_catalog', { mode: 'json' }),
		// Items taken off after the order was saved (append-only, see the contract).
		lineVoids: text('line_voids', { mode: 'json' })
			.notNull()
			.default(sql`'[]'`),
		adjustments: text('adjustments', { mode: 'json' }).notNull(),
		catalogFetchedAt: integer('catalog_fetched_at'),
		// The drawer shift it was rung up in, when the terminal tracks shifts.
		shiftId: text('shift_id'),
		rungUpAt: integer('rung_up_at').notNull(),
		receivedAt: integer('received_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		// Tax-exempt (#166), phone delivery (#164), service charge (#397) and
		// pay-link balance version (#163), migration 0072.
		taxExemptRef: text('tax_exempt_ref'),
		taxExemptOrg: text('tax_exempt_org'),
		deliveryAddress: text('delivery_address'),
		deliveryUnit: text('delivery_unit'),
		deliveryNotes: text('delivery_notes'),
		deliveryZoneId: text('delivery_zone_id'),
		deliveryZoneName: text('delivery_zone_name'),
		deliveryFeeCents: integer('delivery_fee_cents').notNull().default(0),
		deliveryLat: real('delivery_lat'),
		deliveryLng: real('delivery_lng'),
		deliveryPostalCode: text('delivery_postal_code'),
		deliveryMinOverrideByStaffId: text('delivery_min_override_by_staff_id'),
		deliveryMinOverrideByStaffName: text('delivery_min_override_by_staff_name'),
		partySize: integer('party_size'),
		serviceChargeCents: integer('service_charge_cents').notNull().default(0),
		serviceChargeTaxCents: integer('service_charge_tax_cents')
			.notNull()
			.default(0),
		serviceChargeLabel: text('service_charge_label'),
		serviceChargeRemovedByStaffId: text('service_charge_removed_by_staff_id'),
		serviceChargeRemovedByStaffName: text(
			'service_charge_removed_by_staff_name',
		),
		serviceChargeRemovedReason: text('service_charge_removed_reason'),
		serviceChargeRemovedAt: integer('service_charge_removed_at'),
		balanceVersion: integer('balance_version').notNull().default(1),
		paidAt: integer('paid_at'),
		voidedAt: integer('voided_at'),
		refundedAt: integer('refunded_at'),
	},
	(table) => [
		uniqueIndex('uniq_pos_orders_device_day_number').on(
			table.deviceId,
			table.businessDate,
			table.number,
		),
		index('idx_pos_orders_status_rung_up').on(table.status, table.rungUpAt),
		// The ready-text daily cap counts sent texts of the last 24 hours.
		index('idx_pos_orders_ready_text_sent')
			.on(table.readyTextAt)
			.where(sql`${table.readyTextStatus} = 'sent'`),
		index('idx_pos_orders_business_date').on(
			table.businessDate,
			table.locationId,
		),
		index('idx_pos_orders_review').on(table.reviewReason),
		// Guest names are cleared after a retention period; this finds the ones left.
		index('idx_pos_orders_guest_name')
			.on(table.updatedAt)
			.where(sql`${table.guestName} is not null`),
		// Phone delivery addresses are cleared 30 days after close (#164).
		index('idx_pos_orders_delivery_address')
			.on(table.updatedAt)
			.where(sql`${table.deliveryAddress} is not null`),
	],
)

// Payments and refunds. A refund is its own row (`kind = 'refund'`) pointing at
// the payment it gives money back from, so a day's takings are one sum.
export const posPayments = sqliteTable(
	'pos_payments',
	{
		// The terminal's payment or refund UUID: a replay can never insert it twice.
		id: text('id').primaryKey(),
		orderId: text('order_id')
			.notNull()
			.references(() => posOrders.id, { onDelete: 'restrict' }),
		deviceId: text('device_id').notNull(),
		kind: text('kind', { enum: ['payment', 'refund'] })
			.notNull()
			.default('payment'),
		refundOf: text('refund_of'),
		staffId: text('staff_id'),
		staffName: text('staff_name'),
		approvedByStaffId: text('approved_by_staff_id'),
		approvedByStaffName: text('approved_by_staff_name'),
		reason: text('reason'),
		method: text('method', {
			enum: ['cash', 'card', 'other', 'gift_card'],
		}).notNull(),
		amountCents: integer('amount_cents').notNull(),
		tenderedCents: integer('tendered_cents').notNull(),
		// Card terminal approval code or similar, for matching the processor's statement.
		reference: text('reference'),
		// The drawer shift the money moved in (a tab may be paid in a later shift).
		shiftId: text('shift_id'),
		// Split check by item (#289): which lines (and fractions) this payment covered,
		// its check number, per-check tip, and per-check loyalty customer.
		lineShares: text('line_shares', { mode: 'json' }),
		checkNumber: integer('check_number'),
		tipCents: integer('tip_cents').notNull().default(0),
		loyaltyCustomerId: text('loyalty_customer_id'),
		paidAt: integer('paid_at').notNull(),
		receivedAt: integer('received_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_pos_payments_order').on(table.orderId),
		index('idx_pos_payments_paid_at').on(table.paidAt),
		index('idx_pos_payments_shift').on(table.shiftId),
	],
)

// A cash drawer session on one terminal, as the till reported it. The server's
// own expected figure is worked out from the payments it holds when a report is
// asked for, so payments that arrive after the close still count.
export const posShifts = sqliteTable(
	'pos_shifts',
	{
		id: text('id').primaryKey(),
		deviceId: text('device_id').notNull(),
		businessDate: text('business_date').notNull(),
		revision: integer('revision').notNull(),
		status: text('status', { enum: ['open', 'closed'] }).notNull(),
		openedAt: integer('opened_at').notNull(),
		openedByStaffId: text('opened_by_staff_id'),
		openedByStaffName: text('opened_by_staff_name'),
		openingFloatCents: integer('opening_float_cents').notNull(),
		closedAt: integer('closed_at'),
		closedByStaffId: text('closed_by_staff_id'),
		closedByStaffName: text('closed_by_staff_name'),
		/** App operator who closed this open shift remotely (#403). */
		closedRemotelyById: text('closed_remotely_by_id'),
		closedRemotelyByName: text('closed_remotely_by_name'),
		remoteCloseReason: text('remote_close_reason'),
		countedCashCents: integer('counted_cash_cents'),
		// The till's expected figure at the close.
		expectedCashCents: integer('expected_cash_cents'),
		receivedAt: integer('received_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		/** Automatic Z-report print (#278): queued, printed, dropped, skipped. */
		autoPrintJobId: text('auto_print_job_id'),
		autoPrintStatus: text('auto_print_status'),
		autoPrintedAt: integer('auto_printed_at'),
	},
	(table) => [
		index('idx_pos_shifts_device_opened').on(table.deviceId, table.openedAt),
		index('idx_pos_shifts_business_date').on(table.businessDate),
	],
)

// Cash put into or taken out of a drawer outside a sale. Append-only.
export const posCashMovements = sqliteTable(
	'pos_cash_movements',
	{
		id: text('id').primaryKey(),
		shiftId: text('shift_id')
			.notNull()
			.references(() => posShifts.id, { onDelete: 'restrict' }),
		kind: text('kind', { enum: ['pay_in', 'pay_out', 'drop'] }).notNull(),
		amountCents: integer('amount_cents').notNull(),
		note: text('note').notNull(),
		staffId: text('staff_id'),
		staffName: text('staff_name'),
		approvedByStaffId: text('approved_by_staff_id'),
		approvedByStaffName: text('approved_by_staff_name'),
		at: integer('at').notNull(),
		receivedAt: integer('received_at').notNull().default(nowMs),
	},
	(table) => [index('idx_pos_cash_movements_shift').on(table.shiftId)],
)

// Every accepted revision of every order, exactly as uploaded but with staff
// names and customer contact removed (ids only for staff).
export const posOrderRevisions = sqliteTable(
	'pos_order_revisions',
	{
		orderId: text('order_id').notNull(),
		revision: integer('revision').notNull(),
		deviceId: text('device_id').notNull(),
		reviewReason: text('review_reason'),
		snapshot: text('snapshot', { mode: 'json' }).notNull(),
		receivedAt: integer('received_at').notNull().default(nowMs),
	},
	(table) => [primaryKey({ columns: [table.orderId, table.revision] })],
)

// The current lines of each order, one row each, for item sales reports.
export const posOrderLines = sqliteTable(
	'pos_order_lines',
	{
		orderId: text('order_id')
			.notNull()
			.references(() => posOrders.id, { onDelete: 'cascade' }),
		lineIndex: integer('line_index').notNull(),
		itemId: text('item_id').notNull(),
		name: text('name').notNull(),
		variantId: text('variant_id'),
		quantity: integer('quantity').notNull(),
		unitCents: integer('unit_cents').notNull(),
		totalCents: integer('total_cents').notNull(),
		/** `'catalog'` or `'custom'` (#171). */
		kind: text('kind', { enum: ['catalog', 'custom'] })
			.notNull()
			.default('catalog'),
		/** Whether line base price carries VAT (#171). */
		taxable: integer('taxable', { mode: 'boolean' }).notNull().default(true),
		/** Destination Kitchen station id for custom lines (#171). */
		kitchenStationId: text('kitchen_station_id'),
		/** Dine-in course (#290). Null when the location does not use courses. */
		courseId: text('course_id'),
		courseName: text('course_name'),
		/** held | fired. Null when the line has no course. */
		courseState: text('course_state'),
	},
	(table) => [
		primaryKey({ columns: [table.orderId, table.lineIndex] }),
		index('idx_pos_order_lines_item').on(table.itemId),
	],
)

// A tab taken over by another terminal (the guest moved, or the shift ended).
export const posOrderTransfers = sqliteTable(
	'pos_order_transfers',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id').notNull(),
		fromDeviceId: text('from_device_id').notNull(),
		toDeviceId: text('to_device_id').notNull(),
		revision: integer('revision').notNull(),
		staffId: text('staff_id'),
		at: integer('at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_pos_order_transfers_from').on(table.fromDeviceId, table.at),
		index('idx_pos_order_transfers_order').on(table.orderId),
	],
)

// Uploads the server could not apply (an unreadable contract, a change to a closed
// bill, a tab that moved): kept verbatim for a person to settle, never dropped.
export const posHeldUploads = sqliteTable(
	'pos_held_uploads',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		deviceId: text('device_id').notNull(),
		orderId: text('order_id'),
		revision: integer('revision'),
		error: text('error').notNull(),
		message: text('message'),
		contractVersion: integer('contract_version'),
		payload: text('payload').notNull(),
		receivedAt: integer('received_at').notNull().default(nowMs),
		resolvedAt: integer('resolved_at'),
		resolvedBy: text('resolved_by'),
	},
	(table) => [
		index('idx_pos_held_uploads_device').on(table.deviceId, table.receivedAt),
		index('idx_pos_held_uploads_open').on(table.resolvedAt),
	],
)

// The till's fiscal chain (invoices and credit notes), as issued on the device.
// `pos-fiscal.ts` in @repo/common defines the hash.
export const posFiscalDocuments = sqliteTable(
	'pos_fiscal_documents',
	{
		docId: text('doc_id').primaryKey(),
		chainId: text('chain_id').notNull(),
		counter: integer('counter').notNull(),
		kind: text('kind', { enum: ['invoice', 'credit_note'] }).notNull(),
		orderId: text('order_id').notNull(),
		deviceId: text('device_id').notNull(),
		issuedAt: integer('issued_at').notNull(),
		currency: text('currency').notNull(),
		totalCents: integer('total_cents').notNull(),
		taxCents: integer('tax_cents').notNull(),
		previousHash: text('previous_hash').notNull(),
		hash: text('hash').notNull(),
		// Null when the document checks out; otherwise why it does not.
		problem: text('problem'),
		receivedAt: integer('received_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_pos_fiscal_chain_counter').on(table.chainId, table.counter),
		index('idx_pos_fiscal_order').on(table.orderId),
	],
)

// ZATCA e-invoicing (Phase 2) for walk-in sales. One settings row per
// organization (the seller as ZATCA knows it), one EGS unit per terminal (its
// signing key and CSIDs, secrets sealed), and every signed document waiting to
// be, or already, reported to ZATCA.
export const posZatcaSettings = sqliteTable('pos_zatca_settings', {
	id: text('id').primaryKey(),
	environment: text('environment', {
		enum: ['sandbox', 'simulation', 'production'],
	}).notNull(),
	sellerName: text('seller_name').notNull(),
	vatNumber: text('vat_number').notNull(),
	crNumber: text('cr_number').notNull(),
	street: text('street').notNull(),
	buildingNumber: text('building_number').notNull(),
	district: text('district').notNull(),
	city: text('city').notNull(),
	postalCode: text('postal_code').notNull(),
	businessCategory: text('business_category').notNull(),
	branchName: text('branch_name').notNull(),
	updatedBy: text('updated_by').notNull(),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

export const posZatcaUnits = sqliteTable('pos_zatca_units', {
	deviceId: text('device_id')
		.primaryKey()
		.references(() => posDevices.id, { onDelete: 'restrict' }),
	environment: text('environment', {
		enum: ['sandbox', 'simulation', 'production'],
	}).notNull(),
	// `revoked`: the terminal was removed; the unit never signs or reports again
	// (documents it uploaded before then are still reported).
	status: text('status', {
		enum: ['onboarding', 'active', 'failed', 'revoked'],
	}).notNull(),
	// Sealed (AES-256-GCM); the till receives the key to sign offline.
	privateKeySealed: text('private_key_sealed').notNull(),
	complianceRequestId: text('compliance_request_id'),
	complianceToken: text('compliance_token'),
	complianceSecretSealed: text('compliance_secret_sealed'),
	productionToken: text('production_token'),
	productionSecretSealed: text('production_secret_sealed'),
	lastError: text('last_error'),
	onboardedAt: integer('onboarded_at'),
	// The seller as it was when the unit was onboarded: its certificate was
	// issued for these details, so a later settings change does not alter what
	// the till signs until the unit is onboarded again.
	seller: text('seller', { mode: 'json' }).$type<{
		name: string
		vatNumber: string
		crNumber: string
		street: string
		buildingNumber: string
		district: string
		city: string
		postalCode: string
	}>(),
	// When ZATCA last refused the production CSID (401): revoked or expired. A
	// manager has to onboard the unit again; reporting backs off meanwhile.
	authFailedAt: integer('auth_failed_at'),
	revokedAt: integer('revoked_at'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

export const posZatcaSubmissions = sqliteTable(
	'pos_zatca_submissions',
	{
		docId: text('doc_id').primaryKey(),
		deviceId: text('device_id').notNull(),
		orderId: text('order_id').notNull(),
		kind: text('kind', { enum: ['invoice', 'credit_note'] }).notNull(),
		counter: integer('counter').notNull(),
		uuid: text('uuid').notNull(),
		invoiceHash: text('invoice_hash').notNull(),
		xmlBase64: text('xml_base64').notNull(),
		status: text('status', {
			enum: ['pending', 'reported', 'warning', 'rejected'],
		}).notNull(),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull().default(0),
		// ZATCA's answer (validation results), kept for the record.
		response: text('response', { mode: 'json' }),
		lastError: text('last_error'),
		issuedAt: integer('issued_at').notNull(),
		reportedAt: integer('reported_at'),
		receivedAt: integer('received_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_pos_zatca_submissions_due').on(
			table.status,
			table.nextAttemptAt,
		),
		// One document per invoice counter value (ICV) of a unit.
		uniqueIndex('idx_pos_zatca_submissions_counter').on(
			table.deviceId,
			table.counter,
		),
	],
)

// PIN sign-in failure counters for a POS terminal (same escalating backoff as
// kiosks: a device is never locked out, only slowed). In the organization's
// database because in-process limiters reset per isolate.
export const posPinAttempts = sqliteTable('pos_pin_attempts', {
	deviceId: text('device_id')
		.primaryKey()
		.references(() => posDevices.id, { onDelete: 'cascade' }),
	failures: integer('failures').notNull().default(0),
	lastFailureAt: integer('last_failure_at'),
	blockedUntil: integer('blocked_until'),
	hourStartedAt: integer('hour_started_at'),
	hourFailures: integer('hour_failures').notNull().default(0),
	hourAlertedAt: integer('hour_alerted_at'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

// Staff who may manage a till (change its settings, and later approve voids and
// refunds). Everyone else with a PIN is a cashier.
export const posManagers = sqliteTable('pos_managers', {
	staffId: text('staff_id')
		.primaryKey()
		.references(() => staffMembers.id, { onDelete: 'cascade' }),
	addedBy: text('added_by').notNull(),
	addedAt: integer('added_at').notNull().default(nowMs),
})

/**
 * Till roles (#230). The two built-in rows cannot be deleted. `permissions`
 * is a JSON array of keys from `@repo/common/pos-roles`. No pay rates.
 */
export const posRoles = sqliteTable(
	'pos_roles',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		builtIn: integer('built_in', { mode: 'boolean' }).notNull().default(false),
		permissions: text('permissions').notNull(),
		createdBy: text('created_by').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [uniqueIndex('uniq_pos_roles_name').on(table.name)],
)

// People who may run the host stand on a Station terminal (book, seat, walk-ins,
// waitlist), set by someone who manages reservations. Everyone else with a PIN
// takes orders and punches the clock, nothing more. `guestDetails` also opens
// guests' full phone numbers, emails, allergies and private notes.
export const posHosts = sqliteTable('pos_hosts', {
	staffId: text('staff_id')
		.primaryKey()
		.references(() => staffMembers.id, { onDelete: 'cascade' }),
	guestDetails: integer('guest_details', { mode: 'boolean' })
		.notNull()
		.default(false),
	addedBy: text('added_by').notNull(),
	addedAt: integer('added_at').notNull().default(nowMs),
})

// Per-device PIN failure counters (escalating backoff, never a device lock).
// Stored in the org database because the in-process rate limiter resets per
// isolate and is not shared across Durable Objects or processes.
export const kioskAttempts = sqliteTable('kiosk_attempts', {
	deviceId: text('device_id')
		.primaryKey()
		.references(() => kioskDevices.id, { onDelete: 'cascade' }),
	failures: integer('failures').notNull().default(0),
	lastFailureAt: integer('last_failure_at'),
	blockedUntil: integer('blocked_until'),
	hourStartedAt: integer('hour_started_at'),
	hourFailures: integer('hour_failures').notNull().default(0),
	hourAlertedAt: integer('hour_alerted_at'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

export const timeEntries = sqliteTable(
	'time_entries',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id),
		scopeId: text('scope_id').notNull(),
		// The pay row and position the person clocked in under (null when the
		// person has no job at the scope).
		jobId: text('job_id'),
		positionId: text('position_id'),
		// Nullable: the schedule is independent of the clock.
		shiftId: text('shift_id'),
		clockInAt: integer('clock_in_at').notNull(),
		clockOutAt: integer('clock_out_at'),
		// Scope time zone and business date, fixed when the entry is created.
		timeZone: text('time_zone').notNull(),
		localDate: text('local_date').notNull(),
		status: text('status', { enum: [...TIME_ENTRY_STATUS_VALUES] })
			.notNull()
			.default('open'),
		// JSON array of issue codes (see `@repo/staffing` ENTRY_ISSUE_CODES).
		issues: text('issues', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		// Rate snapshot at clock-in, so a later raise never reprices history.
		rateMinor: integer('rate_minor'),
		currency: text('currency'),
		overtimeExempt: integer('overtime_exempt', { mode: 'boolean' })
			.notNull()
			.default(false),
		breakWaived: integer('break_waived', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Cached from the shared time math whenever the card changes.
		regularMinutes: integer('regular_minutes').notNull().default(0),
		overtimeMinutes: integer('overtime_minutes').notNull().default(0),
		doubleTimeMinutes: integer('double_time_minutes').notNull().default(0),
		holidayMinutes: integer('holiday_minutes').notNull().default(0),
		paidMinutes: integer('paid_minutes').notNull().default(0),
		unpaidBreakMinutes: integer('unpaid_break_minutes').notNull().default(0),
		cashTipsMinor: integer('cash_tips_minor').notNull().default(0),
		creditTipsMinor: integer('credit_tips_minor').notNull().default(0),
		// How the entry was closed: kiosk, manager, auto.
		clockOutKind: text('clock_out_kind'),
		approvedBy: text('approved_by'),
		/** Automatic clock slip (#278). Never stores a pay rate. */
		slipPrintJobId: text('slip_print_job_id'),
		slipPrintStatus: text('slip_print_status'),
		slipPrintedAt: integer('slip_printed_at'),
		approvedAt: integer('approved_at'),
		lockedBy: text('locked_by'),
		lockedAt: integer('locked_at'),
		// A manager's "looked at it" for a card whose issues are not errors. It
		// takes the card out of the needs-review queue until the next edit.
		reviewedBy: text('reviewed_by'),
		reviewedAt: integer('reviewed_at'),
		// Free text for the manager; never shown on a kiosk.
		managerNote: text('manager_note'),
		voidedAt: integer('voided_at'),
		voidedBy: text('voided_by'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		// One open entry per person, across every scope.
		uniqueIndex('uniq_time_entries_open_staff')
			.on(table.staffId)
			.where(sql`${table.clockOutAt} is null and ${table.voidedAt} is null`),
		index('idx_time_entries_staff_in').on(table.staffId, table.clockInAt),
		index('idx_time_entries_scope_date').on(table.scopeId, table.localDate),
		index('idx_time_entries_status').on(table.status),
		index('idx_time_entries_local_date').on(table.localDate),
	],
)

export const timeBreaks = sqliteTable(
	'time_breaks',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		entryId: text('entry_id')
			.notNull()
			.references(() => timeEntries.id),
		kind: text('kind', { enum: [...TIME_BREAK_KIND_VALUES] })
			.notNull()
			.default('meal'),
		paid: integer('paid', { mode: 'boolean' }).notNull().default(false),
		startAt: integer('start_at').notNull(),
		endAt: integer('end_at'),
		startPunchId: text('start_punch_id'),
		endPunchId: text('end_punch_id'),
		voidedAt: integer('voided_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_time_breaks_entry').on(table.entryId, table.startAt),
		uniqueIndex('uniq_time_breaks_open_entry')
			.on(table.entryId)
			.where(sql`${table.endAt} is null and ${table.voidedAt} is null`),
	],
)

// Append-only (triggers reject update and delete). The client-generated id is
// the idempotency key: replaying the same id returns the stored result.
export const timePunches = sqliteTable(
	'time_punches',
	{
		id: text('id').primaryKey(),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id),
		scopeId: text('scope_id').notNull(),
		entryId: text('entry_id'),
		kind: text('kind', { enum: [...PUNCH_KIND_VALUES] }).notNull(),
		// What the device said, what the server saw, and what the punch counts as.
		clientAt: integer('client_at').notNull(),
		serverAt: integer('server_at').notNull(),
		effectiveAt: integer('effective_at'),
		source: text('source', { enum: [...PUNCH_SOURCE_VALUES] }).notNull(),
		deviceId: text('device_id'),
		outcome: text('outcome', { enum: [...PUNCH_OUTCOME_VALUES] }).notNull(),
		rejectCode: text('reject_code'),
		flags: text('flags', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		positionId: text('position_id'),
		timeZone: text('time_zone').notNull(),
		localDate: text('local_date').notNull(),
		// GPS and geofence result are reserved for the personal clock; nullable.
		latitude: real('latitude'),
		longitude: real('longitude'),
		accuracyMeters: real('accuracy_meters'),
		geofenceResult: text('geofence_result'),
		// Keyed hash, never the raw address.
		ipHash: text('ip_hash'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_time_punches_staff').on(table.staffId, table.serverAt),
		index('idx_time_punches_entry').on(table.entryId),
		index('idx_time_punches_scope').on(table.scopeId, table.serverAt),
		index('idx_time_punches_device').on(table.deviceId, table.serverAt),
	],
)

// Append-only edit log for time cards. A reason is required (a trigger rejects
// blank ones). Employee-visible history and the dispute path build on it.
export const timeEntryEdits = sqliteTable(
	'time_entry_edits',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		entryId: text('entry_id')
			.notNull()
			.references(() => timeEntries.id),
		staffId: text('staff_id').notNull(),
		scopeId: text('scope_id').notNull(),
		// Opaque operator user id, or a system actor id.
		editorId: text('editor_id').notNull(),
		// manager, system, auto_clock_out, kiosk.
		via: text('via').notNull(),
		// create, update, void, approve, lock, unlock, auto_clock_out, dispute.
		action: text('action').notNull(),
		reason: text('reason').notNull(),
		before: text('before', { mode: 'json' }),
		after: text('after', { mode: 'json' }),
		// Change in paid minutes this edit made to the card on its own (negative
		// when it reduced the person's hours); null for actions that do not move
		// time, such as an approval.
		hoursDeltaMinutes: integer('hours_delta_minutes'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_time_entry_edits_entry').on(table.entryId, table.createdAt),
		index('idx_time_entry_edits_staff').on(table.staffId, table.createdAt),
	],
)

export const timesheetPeriods = sqliteTable(
	'timesheet_periods',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Null covers every scope.
		scopeId: text('scope_id'),
		// The scope id, or '*' for every scope.
		scopeKey: text('scope_key').notNull(),
		startDate: text('start_date').notNull(),
		endDate: text('end_date').notNull(),
		status: text('status').notNull().default('open'),
		closedAt: integer('closed_at'),
		closedBy: text('closed_by'),
		lockedAt: integer('locked_at'),
		lockedBy: text('locked_by'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_timesheet_periods_range').on(
			table.scopeKey,
			table.startDate,
			table.endDate,
		),
	],
)

// Messages tenant-api owes staff (for example "your time card was edited"). A
// row is written in the same transaction as the change that caused it, so a
// delivery tick can send it later and never twice (`dedupe_key` is unique).
// The payload names ids and a few facts, never pay.
export const NOTIFICATION_OUTBOX_STATUS_VALUES = [
	'pending',
	'sent',
	'failed',
	'skipped',
] as const

export const notificationOutbox = sqliteTable(
	'notification_outbox',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Event name, for example `time_card_edited`.
		kind: text('kind').notNull(),
		staffId: text('staff_id').notNull(),
		scopeId: text('scope_id'),
		dedupeKey: text('dedupe_key').notNull(),
		payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
		status: text('status', { enum: [...NOTIFICATION_OUTBOX_STATUS_VALUES] })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull().default(nowMs),
		lastError: text('last_error'),
		sentAt: integer('sent_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_notification_outbox_dedupe').on(table.dedupeKey),
		index('idx_notification_outbox_due').on(table.status, table.nextAttemptAt),
		index('idx_notification_outbox_staff').on(table.staffId, table.createdAt),
	],
)

export const timeEntriesRelations = relations(timeEntries, ({ one, many }) => ({
	staff: one(staffMembers, {
		fields: [timeEntries.staffId],
		references: [staffMembers.id],
	}),
	breaks: many(timeBreaks),
	edits: many(timeEntryEdits),
}))

export const timeBreaksRelations = relations(timeBreaks, ({ one }) => ({
	entry: one(timeEntries, {
		fields: [timeBreaks.entryId],
		references: [timeEntries.id],
	}),
}))

export const timeEntryEditsRelations = relations(timeEntryEdits, ({ one }) => ({
	entry: one(timeEntries, {
		fields: [timeEntryEdits.entryId],
		references: [timeEntries.id],
	}),
}))

// ==========================================
// 11d. SCHEDULING (weeks, shifts, templates, availability, time off, requests)
// ==========================================
// Same conventions as the staff tables: `*_at` epoch milliseconds (UTC),
// `*_date` as `YYYY-MM-DD` in the scope time zone, minutes as integers.
// Everything here is HR data and stays in the regional database.
//
// A shift is `draft` until its week is published. Editing a published shift
// never touches the published fields: the proposed change is written to
// `draft_patch` and applied when the week is published, so staff keep seeing
// the published version until then.

export const SHIFT_STATUS_VALUES = ['draft', 'published', 'cancelled'] as const
export const AVAILABILITY_KIND_VALUES = ['weekly', 'one_off'] as const
export const AVAILABILITY_WINDOW_VALUES = ['available', 'unavailable'] as const
export const SCHEDULE_REQUEST_STATUS_VALUES = [
	'pending',
	'approved',
	'rejected',
	'cancelled',
] as const
export const AVAILABILITY_STATUS_VALUES = [
	'pending',
	'approved',
	'rejected',
	'cancelled',
	'superseded',
] as const
export const TIME_OFF_CATEGORY_VALUES = ['unpaid', 'pto', 'sick'] as const
export const SCHEDULE_SOURCE_VALUES = ['manager', 'staff'] as const
export const SHIFT_REQUEST_KIND_VALUES = ['swap', 'cover', 'drop'] as const
export const SCHEDULE_NOTIFY_MODE_VALUES = [
	'everyone',
	'changed',
	'nobody',
] as const

/** A proposed change to a published shift, applied at publish time. */
export type ShiftDraftPatch = {
	/** `null` makes the shift open; absent leaves the person unchanged. */
	staffId?: string | null
	positionId?: string | null
	startsAt?: number
	endsAt?: number
	localDate?: string
	unpaidBreakMinutes?: number
	notes?: string | null
	/** Delete: the shift is cancelled when the week is published. */
	cancel?: boolean
}

/** Shift times a swap, cover or drop request was made against (epoch ms). */
export type ShiftRequestShiftTimes = {
	startsAt: number
	endsAt: number
	/** Swap only: the other shift. */
	target?: { startsAt: number; endsAt: number }
}

/** One slot of a shift template, relative to a weekday rather than a date. */
export type ShiftTemplateSlot = {
	/** 0 = Sunday ... 6 = Saturday. */
	weekday: number
	startMinute: number
	/** Whole days after the start day the shift ends on (1 for an overnight). */
	endDayOffset: number
	endMinute: number
	positionId: string | null
	staffId: string | null
	unpaidBreakMinutes: number
	notes: string | null
}

/** Who a publication meant to tell. Ids and counts only. */
export type SchedulePublicationNotification = {
	mode: (typeof SCHEDULE_NOTIFY_MODE_VALUES)[number]
	recipients: number
	queued: number
	notReached: Array<{
		staffId: string
		reason: 'no_email' | 'inactive' | 'email_disabled'
	}>
}

export type SchedulePublicationChange = {
	shiftId: string
	kind: 'created' | 'changed' | 'cancelled'
	staffId: string | null
	/** Person the shift belonged to before a change, when it moved. */
	previousStaffId?: string | null
}

// One row per organization (`id = 'org'`).
export const scheduleSettings = sqliteTable('schedule_settings', {
	id: text('id').primaryKey().default('org'),
	// Shortest rest between a shift ending and the person's next shift on
	// another day. Zero switches the warning off.
	minRestMinutes: integer('min_rest_minutes').notNull().default(480),
	// Days of notice a time-off request should give; a shorter notice is a
	// warning for the approver, never a refusal.
	timeOffMinNoticeDays: integer('time_off_min_notice_days')
		.notNull()
		.default(0),
	// Whether staff see an estimate of their pay on My schedule and the Station
	// "My week" view (#514). Off until the organization turns it on.
	showStaffPayEstimate: integer('show_staff_pay_estimate', { mode: 'boolean' })
		.notNull()
		.default(false),
	updatedBy: text('updated_by'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

// A person's own hour limits (#527): replace the scope's daily and weekly caps
// (part-time, minors) and say whether the person follows the Ramadan limit. The
// Ramadan flag is optional and private to managers who may see private staff
// details; no staff-facing route returns it.
export const staffHourLimits = sqliteTable('staff_hour_limits', {
	staffId: text('staff_id')
		.primaryKey()
		.references(() => staffMembers.id),
	dailyCapMinutes: integer('daily_cap_minutes'),
	weeklyCapMinutes: integer('weekly_cap_minutes'),
	followsRamadan: integer('follows_ramadan', { mode: 'boolean' })
		.notNull()
		.default(false),
	updatedBy: text('updated_by'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

// One row per scope and workweek; carries the publish counter. Shifts are
// found by `local_date`, not by a foreign key, so changing the scope's week
// start never orphans a shift.
export const scheduleWeeks = sqliteTable(
	'schedule_weeks',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		scopeId: text('scope_id').notNull(),
		weekStartDate: text('week_start_date').notNull(),
		// Number of times the week was published.
		version: integer('version').notNull().default(0),
		lastPublishedAt: integer('last_published_at'),
		lastPublishedBy: text('last_published_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_schedule_weeks_scope_week').on(
			table.scopeId,
			table.weekStartDate,
		),
	],
)

export const shifts = sqliteTable(
	'shifts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Opaque control-plane scope id.
		scopeId: text('scope_id').notNull(),
		// Null means an open shift nobody holds yet.
		staffId: text('staff_id').references(() => staffMembers.id),
		positionId: text('position_id').references(() => staffPositions.id),
		startsAt: integer('starts_at').notNull(),
		endsAt: integer('ends_at').notNull(),
		// Business date of the start in the scope time zone, and the zone
		// itself, fixed when the shift is written.
		localDate: text('local_date').notNull(),
		timeZone: text('time_zone').notNull(),
		unpaidBreakMinutes: integer('unpaid_break_minutes').notNull().default(0),
		notes: text('notes'),
		status: text('status', { enum: [...SHIFT_STATUS_VALUES] })
			.notNull()
			.default('draft'),
		draftPatch: text('draft_patch', { mode: 'json' }).$type<ShiftDraftPatch>(),
		publishedAt: integer('published_at'),
		// `schedule_weeks.version` of the publication that last changed it.
		publishedVersion: integer('published_version'),
		cancelledAt: integer('cancelled_at'),
		createdBy: text('created_by'),
		updatedBy: text('updated_by'),
		// Client-chosen id of the create request that wrote this shift (one
		// suffix per shift), so a retried create returns these rows instead of
		// adding the shifts again.
		clientRequestId: text('client_request_id'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_shifts_scope_date').on(table.scopeId, table.localDate),
		index('idx_shifts_staff_start').on(table.staffId, table.startsAt),
		index('idx_shifts_range').on(table.startsAt, table.endsAt),
		index('idx_shifts_status').on(table.status),
		uniqueIndex('uniq_shifts_client_request')
			.on(table.createdBy, table.clientRequestId)
			.where(sql`${table.clientRequestId} IS NOT NULL`),
	],
)

// Append-only (triggers reject update and delete): publish history.
export const schedulePublications = sqliteTable(
	'schedule_publications',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		scopeId: text('scope_id').notNull(),
		weekStartDate: text('week_start_date').notNull(),
		version: integer('version').notNull(),
		notifyMode: text('notify_mode', { enum: [...SCHEDULE_NOTIFY_MODE_VALUES] })
			.notNull()
			.default('changed'),
		// Counts only: created, changed, cancelled, shifts and open shifts.
		summary: text('summary', { mode: 'json' })
			.$type<Record<string, number>>()
			.notNull(),
		// Shift and staff ids only, never names or times.
		changes: text('changes', { mode: 'json' })
			.$type<SchedulePublicationChange[]>()
			.notNull()
			.default(sql`'[]'`),
		// Who the publication meant to tell and who could not be reached (ids and
		// counts). Written with the row: the table is append-only. Null on rows
		// published before notifications existed.
		notification: text('notification', {
			mode: 'json',
		}).$type<SchedulePublicationNotification>(),
		publishedBy: text('published_by').notNull(),
		publishedAt: integer('published_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_schedule_publications_version').on(
			table.scopeId,
			table.weekStartDate,
			table.version,
		),
		index('idx_schedule_publications_scope').on(
			table.scopeId,
			table.publishedAt,
		),
	],
)

// A person's read-only "my schedule" capability. The token itself is derived
// (HMAC of the link and the person, from AUTH_HMAC_SECRET) so the same email can
// be sent again; only a keyed hash of it is stored. At most one live link per
// person. Revoking sets `revoked_at`; the row is kept as history.
export const scheduleLinks = sqliteTable(
	'schedule_links',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id),
		tokenHash: text('token_hash').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		// Extended each time an email carries the link.
		expiresAt: integer('expires_at').notNull(),
		lastUsedAt: integer('last_used_at'),
		revokedAt: integer('revoked_at'),
		// Opaque operator user id, or `system` (left the roster).
		revokedBy: text('revoked_by'),
	},
	(table) => [
		uniqueIndex('uniq_schedule_links_token_hash').on(table.tokenHash),
		uniqueIndex('uniq_schedule_links_live')
			.on(table.staffId)
			.where(sql`${table.revokedAt} is null`),
		index('idx_schedule_links_staff').on(table.staffId),
	],
)

export const shiftTemplates = sqliteTable(
	'shift_templates',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		scopeId: text('scope_id').notNull(),
		name: text('name').notNull(),
		slots: text('slots', { mode: 'json' })
			.$type<ShiftTemplateSlot[]>()
			.notNull(),
		slotCount: integer('slot_count').notNull().default(0),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_shift_templates_scope_name').on(
			table.scopeId,
			sql`lower(${table.name})`,
		),
	],
)

// Weekly or one-off windows when a person can or cannot work. Only approved
// rows count. A one-off row for a date replaces that weekday's weekly rows for
// the date. A person with approved "available" windows on a day can work only
// inside them; "unavailable" windows always rule time out.
export const staffAvailability = sqliteTable(
	'staff_availability',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id),
		kind: text('kind', { enum: [...AVAILABILITY_KIND_VALUES] }).notNull(),
		// 0 = Sunday ... 6 = Saturday (weekly rows).
		weekday: integer('weekday'),
		// `YYYY-MM-DD` (one-off rows).
		date: text('date'),
		availability: text('availability', {
			enum: [...AVAILABILITY_WINDOW_VALUES],
		})
			.notNull()
			.default('unavailable'),
		allDay: integer('all_day', { mode: 'boolean' }).notNull().default(true),
		// Minutes after local midnight; the end is exclusive and at most 1440.
		startMinute: integer('start_minute'),
		endMinute: integer('end_minute'),
		effectiveFrom: text('effective_from'),
		effectiveTo: text('effective_to'),
		note: text('note'),
		status: text('status', { enum: [...AVAILABILITY_STATUS_VALUES] })
			.notNull()
			.default('pending'),
		source: text('source', { enum: [...SCHEDULE_SOURCE_VALUES] })
			.notNull()
			.default('manager'),
		// Opaque operator id for manager-entered rows.
		requestedBy: text('requested_by'),
		decidedBy: text('decided_by'),
		decidedAt: integer('decided_at'),
		decisionNote: text('decision_note'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_staff_availability_staff').on(table.staffId, table.status),
		index('idx_staff_availability_status').on(table.status, table.createdAt),
	],
)

export const timeOffRequests = sqliteTable(
	'time_off_requests',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id),
		category: text('category', { enum: [...TIME_OFF_CATEGORY_VALUES] })
			.notNull()
			.default('unpaid'),
		// Inclusive calendar dates in the person's working time zone.
		startDate: text('start_date').notNull(),
		endDate: text('end_date').notNull(),
		allDay: integer('all_day', { mode: 'boolean' }).notNull().default(true),
		// A partial day (single date only): minutes after local midnight, end exclusive.
		startMinute: integer('start_minute'),
		endMinute: integer('end_minute'),
		note: text('note'),
		status: text('status', { enum: [...SCHEDULE_REQUEST_STATUS_VALUES] })
			.notNull()
			.default('pending'),
		source: text('source', { enum: [...SCHEDULE_SOURCE_VALUES] })
			.notNull()
			.default('manager'),
		requestedBy: text('requested_by'),
		decidedBy: text('decided_by'),
		decidedAt: integer('decided_at'),
		decisionNote: text('decision_note'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_time_off_staff').on(table.staffId, table.startDate),
		index('idx_time_off_status').on(table.status, table.startDate),
	],
)

// A swap, cover or drop asked for a shift, waiting for a manager. Approval
// changes the shift through the same draft mechanics as any edit.
export const shiftRequests = sqliteTable(
	'shift_requests',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		kind: text('kind', { enum: [...SHIFT_REQUEST_KIND_VALUES] }).notNull(),
		shiftId: text('shift_id')
			.notNull()
			.references(() => shifts.id),
		requesterStaffId: text('requester_staff_id')
			.notNull()
			.references(() => staffMembers.id),
		// Swap: the person trading shifts. Cover: the person taking the shift.
		targetStaffId: text('target_staff_id').references(() => staffMembers.id),
		// Swap only: the shift the requester gets in return.
		targetShiftId: text('target_shift_id').references(() => shifts.id),
		note: text('note'),
		status: text('status', { enum: [...SCHEDULE_REQUEST_STATUS_VALUES] })
			.notNull()
			.default('pending'),
		source: text('source', { enum: [...SCHEDULE_SOURCE_VALUES] })
			.notNull()
			.default('manager'),
		requestedBy: text('requested_by'),
		decidedBy: text('decided_by'),
		decidedAt: integer('decided_at'),
		decisionNote: text('decision_note'),
		// The published times of the shift (and, for a swap, of the other
		// shift) when the request was made. Approval refuses the request as
		// stale when they moved since; an edit to notes or position does not.
		// Null on requests made before this was recorded.
		shiftTimes: text('shift_times', {
			mode: 'json',
		}).$type<ShiftRequestShiftTimes>(),
		// The publication that put an approved request on the live schedule
		// (#528). Null for a request that was rejected, cancelled or approved
		// before approval applied the change itself.
		appliedPublicationId: text('applied_publication_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		// One open request per shift keeps approvals unambiguous.
		uniqueIndex('uniq_shift_requests_pending_shift')
			.on(table.shiftId)
			.where(sql`${table.status} = 'pending'`),
		index('idx_shift_requests_status').on(table.status, table.createdAt),
		index('idx_shift_requests_requester').on(table.requesterStaffId),
	],
)

// A person's "Something's wrong" on one of their own time cards (#514). It
// flags the card for the manager's Needs review list (the `correction_requested`
// issue) and says nothing else: the manager fixes the card with a reason, as for
// any edit, and that resolves the request. The note is the person's own words
// about their own hours and stays in the regional database.
export const TIME_CORRECTION_STATUS_VALUES = ['open', 'resolved'] as const

export const timeCorrectionRequests = sqliteTable(
	'time_correction_requests',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		entryId: text('entry_id')
			.notNull()
			.references(() => timeEntries.id),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id),
		scopeId: text('scope_id').notNull(),
		note: text('note'),
		status: text('status', { enum: [...TIME_CORRECTION_STATUS_VALUES] })
			.notNull()
			.default('open'),
		resolvedBy: text('resolved_by'),
		resolvedAt: integer('resolved_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		// One open request per card: a second tap is a repeat, not a new request.
		uniqueIndex('uniq_time_correction_open_entry')
			.on(table.entryId)
			.where(sql`${table.status} = 'open'`),
		index('idx_time_correction_staff').on(table.staffId, table.createdAt),
	],
)

// Announcements to staff (#486): a short notice for everyone, one position or
// one scope, shown on My schedule and on Station after the next punch, with a
// "Got it" that is recorded. Not a chat: there are no replies. An announcement
// stops showing at `expires_at`; it is never deleted, so the record of who read
// it stays. Staff data: it never leaves the regional database.
export const ANNOUNCEMENT_AUDIENCE_VALUES = [
	'everyone',
	'position',
	'scope',
] as const
export const ANNOUNCEMENT_READ_SOURCE_VALUES = ['schedule', 'station'] as const

export const staffAnnouncements = sqliteTable(
	'staff_announcements',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		title: text('title').notNull(),
		body: text('body').notNull(),
		audience: text('audience', { enum: [...ANNOUNCEMENT_AUDIENCE_VALUES] })
			.notNull()
			.default('everyone'),
		// A position id or a scope id, by `audience`; null for everyone.
		audienceId: text('audience_id'),
		startsAt: integer('starts_at').notNull(),
		expiresAt: integer('expires_at').notNull(),
		createdBy: text('created_by').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		// A manager can take it down early; the reads stay.
		withdrawnAt: integer('withdrawn_at'),
		withdrawnBy: text('withdrawn_by'),
	},
	(table) => [
		index('idx_staff_announcements_expires').on(table.expiresAt),
		index('idx_staff_announcements_audience').on(
			table.audience,
			table.audienceId,
		),
	],
)

export const staffAnnouncementReads = sqliteTable(
	'staff_announcement_reads',
	{
		announcementId: text('announcement_id')
			.notNull()
			.references(() => staffAnnouncements.id),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id),
		source: text('source', { enum: [...ANNOUNCEMENT_READ_SOURCE_VALUES] })
			.notNull()
			.default('schedule'),
		readAt: integer('read_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({
			columns: [table.announcementId, table.staffId],
			name: 'staff_announcement_reads_pk',
		}),
		index('idx_staff_announcement_reads_staff').on(table.staffId),
	],
)

// ==========================================
// LABOR SUMMARY: SALES, TIP POOL AND STAFFING STANDARDS (labor_daily is
// derived on read from time entries, rate snapshots and orders; nothing is
// stored for it)
// ==========================================

export const SALES_SOURCE_VALUES = [
	'online_orders',
	'online_only',
	'manual',
] as const
export const SALES_ENTRY_SOURCE_VALUES = ['manual', 'csv'] as const
export const TIP_SPLIT_BASIS_VALUES = ['hours', 'position_percent'] as const
export const TIP_CADENCE_VALUES = ['period', 'daily'] as const

// One row per scope. Where the scope's sales for the labor share come
// from, and how many orders one person in a position handles per hour (the
// standard behind the forecast gap in the schedule).
export const laborScopeSettings = sqliteTable('labor_scope_settings', {
	scopeId: text('scope_id').primaryKey(),
	salesSource: text('sales_source', { enum: [...SALES_SOURCE_VALUES] })
		.notNull()
		.default('manual'),
	// JSON object: position id -> orders per labor hour (one decimal).
	ordersPerLaborHour: text('orders_per_labor_hour', { mode: 'json' })
		.$type<Record<string, number>>()
		.notNull()
		.default(sql`'{}'`),
	// JSON object: demand source id (`orders`, `visits`) -> position id ->
	// units one person in the position handles per hour. `orders` mirrors
	// `orders_per_labor_hour`, which older code still reads.
	demandPerLaborHour: text('demand_per_labor_hour', { mode: 'json' })
		.$type<Record<string, Record<string, number>>>()
		.notNull()
		.default(sql`'{}'`),
	updatedBy: text('updated_by'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

// Net sales a team enters by hand or uploads as a file, one row per scope
// and business date. Money is integer minor units with an explicit currency.
export const salesManualEntries = sqliteTable(
	'sales_manual_entries',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		scopeId: text('scope_id').notNull(),
		// `YYYY-MM-DD`, the scope's business date.
		businessDate: text('business_date').notNull(),
		netSalesMinor: integer('net_sales_minor').notNull(),
		currency: text('currency').notNull(),
		source: text('source', { enum: [...SALES_ENTRY_SOURCE_VALUES] })
			.notNull()
			.default('manual'),
		note: text('note'),
		createdBy: text('created_by'),
		updatedBy: text('updated_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_sales_manual_entries_day').on(
			table.scopeId,
			table.businessDate,
		),
		index('idx_sales_manual_entries_date').on(table.businessDate),
	],
)

// One row per scope. How the tip-pool report splits tips: a report to help
// a manager, never a payout.
export const tipPoolSettings = sqliteTable('tip_pool_settings', {
	scopeId: text('scope_id').primaryKey(),
	splitBasis: text('split_basis', { enum: [...TIP_SPLIT_BASIS_VALUES] })
		.notNull()
		.default('hours'),
	cadence: text('cadence', { enum: [...TIP_CADENCE_VALUES] })
		.notNull()
		.default('period'),
	// Share of online-order tips withheld for card fees, in basis points.
	cardFeeBp: integer('card_fee_bp').notNull().default(0),
	// JSON array of fulfillment types whose online tips join the pool.
	fulfillment: text('fulfillment', { mode: 'json' })
		.$type<string[]>()
		.notNull()
		.default(sql`'["pickup"]'`),
	// JSON object: position id -> share of the pool in basis points.
	positionPercentBp: text('position_percent_bp', { mode: 'json' })
		.$type<Record<string, number>>()
		.notNull()
		.default(sql`'{}'`),
	updatedBy: text('updated_by'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

// ==========================================
// 11f. HIRING (applicants, notes, interviews, timeline) AND ONBOARDING TASKS
// ==========================================
// Applicants are people who have not been hired: their contact details and
// answers are personal data and stay in the regional database. A posting is
// referred to by its opaque control-plane id plus a snapshot of its title, so a
// posting edited or deleted later never changes what an applicant applied to.
//
// `*_at` columns are epoch milliseconds (UTC). Declined applicants are purged
// when `retention_expires_at` passes; the audit log is never touched and holds
// ids only.

export const HIRING_STAGE_VALUES = [
	'new',
	'screening',
	'interview',
	'offer',
	'hired',
	'declined',
] as const
export const HIRING_SOURCE_VALUES = [
	'careers_page',
	'qr',
	'share_link',
] as const
export const HIRING_INTERVIEW_MODE_VALUES = [
	'in_person',
	'phone',
	'video',
] as const
export const HIRING_INTERVIEW_STATUS_VALUES = [
	'scheduled',
	'completed',
	'cancelled',
	'no_show',
] as const
export const HIRING_INVITE_STATUS_VALUES = [
	'not_sent',
	'sent',
	'failed',
	'no_email',
	'email_disabled',
] as const
export const HIRING_EVENT_KIND_VALUES = [
	'applied',
	'stage_changed',
	'note_added',
	'interview_scheduled',
	'interview_updated',
	'invite_sent',
	'declined',
	'reopened',
	'decline_email_sent',
	'hired',
] as const
export const ONBOARDING_TASK_STATUS_VALUES = [
	'todo',
	'done',
	'skipped',
] as const
export const ONBOARDING_TASK_SOURCE_VALUES = [
	'hire',
	'manual',
	'template',
] as const
export const ONBOARDING_TASK_TYPE_VALUES = [
	'review_profile',
	'acknowledge_policy',
	'form_link',
	'custom',
] as const
export const ONBOARDING_ASSIGNEE_VALUES = [
	'manager',
	'staff',
	'member',
] as const
export const CERTIFICATE_KIND_VALUES = [
	'food_handler',
	'health_card',
	'alcohol_service',
	'first_aid',
	'fire_safety',
	'other',
] as const

/** One answer as it was asked and given (see `@repo/staffing` screener). */
export type StoredApplicantAnswer =
	| {
			id: string
			kind: 'yes_no'
			prompt: string
			category: string
			answer: 'yes' | 'no'
			requiredAnswer: 'yes' | 'no'
			dealbreaker: boolean
	  }
	| { id: string; kind: 'open'; prompt: string; answer: string }

export const hiringApplications = sqliteTable(
	'hiring_applications',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Opaque control-plane id of the posting, with a snapshot of what it said.
		postingId: text('posting_id').notNull(),
		postingSlug: text('posting_slug').notNull(),
		postingTitle: text('posting_title').notNull(),
		positionName: text('position_name'),
		// The scope the person is applying at (opaque id, no foreign key). Null is
		// organization-wide.
		scopeId: text('scope_id'),
		// Every scope they said they would work at, the primary included. Empty for
		// an application that named only one.
		interestedScopeIds: text('interested_scope_ids', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		source: text('source', { enum: [...HIRING_SOURCE_VALUES] })
			.notNull()
			.default('careers_page'),
		firstName: text('first_name').notNull(),
		lastName: text('last_name').notNull(),
		email: text('email'),
		// E.164.
		phone: text('phone'),
		// Keyed hashes of the contact details, for dedupe only (never reversible
		// without the node's secret).
		emailHash: text('email_hash'),
		phoneHash: text('phone_hash'),
		locale: text('locale').notNull().default('en'),
		answers: text('answers', { mode: 'json' })
			.$type<StoredApplicantAnswer[]>()
			.notNull()
			.default(sql`'[]'`),
		screenerScore: integer('screener_score'),
		// Question ids of dealbreakers whose answer differed from the wanted one.
		screenerFlags: text('screener_flags', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		stage: text('stage', { enum: [...HIRING_STAGE_VALUES] })
			.notNull()
			.default('new'),
		stageChangedAt: integer('stage_changed_at').notNull().default(nowMs),
		declinedReason: text('declined_reason'),
		declinedAt: integer('declined_at'),
		// Consent to hold the application, recorded when it was submitted.
		consentAt: integer('consent_at').notNull(),
		consentVersion: text('consent_version').notNull(),
		// Set when declined; the retention job purges the row after it passes.
		retentionExpiresAt: integer('retention_expires_at'),
		hiredStaffId: text('hired_staff_id').references(() => staffMembers.id, {
			onDelete: 'set null',
		}),
		hiredAt: integer('hired_at'),
		// Keyed hash of the client address, for the per-address limit only.
		ipHash: text('ip_hash'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		// One live application per person per posting. A declined one does not
		// block applying again.
		uniqueIndex('uniq_hiring_applications_email')
			.on(table.postingId, table.emailHash)
			.where(
				sql`${table.emailHash} is not null and ${table.stage} <> 'declined'`,
			),
		uniqueIndex('uniq_hiring_applications_phone')
			.on(table.postingId, table.phoneHash)
			.where(
				sql`${table.phoneHash} is not null and ${table.stage} <> 'declined'`,
			),
		index('idx_hiring_applications_stage').on(table.stage, table.createdAt),
		index('idx_hiring_applications_posting').on(table.postingId),
		index('idx_hiring_applications_scope').on(table.scopeId),
		index('idx_hiring_applications_retention')
			.on(table.retentionExpiresAt)
			.where(sql`${table.retentionExpiresAt} is not null`),
		index('idx_hiring_applications_ip').on(table.ipHash, table.createdAt),
		index('idx_hiring_applications_hired_staff')
			.on(table.hiredStaffId)
			.where(sql`${table.hiredStaffId} is not null`),
	],
)

export const hiringNotes = sqliteTable(
	'hiring_notes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		applicationId: text('application_id')
			.notNull()
			.references(() => hiringApplications.id, { onDelete: 'cascade' }),
		// Opaque operator user id.
		authorId: text('author_id').notNull(),
		body: text('body').notNull(),
		deletedAt: integer('deleted_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_hiring_notes_application').on(
			table.applicationId,
			table.createdAt,
		),
	],
)

export const hiringInterviews = sqliteTable(
	'hiring_interviews',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		applicationId: text('application_id')
			.notNull()
			.references(() => hiringApplications.id, { onDelete: 'cascade' }),
		scopeId: text('scope_id'),
		scheduledAt: integer('scheduled_at').notNull(),
		durationMinutes: integer('duration_minutes').notNull().default(30),
		mode: text('mode', { enum: [...HIRING_INTERVIEW_MODE_VALUES] })
			.notNull()
			.default('in_person'),
		// Address, call-in details or a meeting link; shown to the applicant.
		details: text('details'),
		status: text('status', { enum: [...HIRING_INTERVIEW_STATUS_VALUES] })
			.notNull()
			.default('scheduled'),
		// The manager's private notes on how it went.
		outcome: text('outcome'),
		inviteStatus: text('invite_status', {
			enum: [...HIRING_INVITE_STATUS_VALUES],
		})
			.notNull()
			.default('not_sent'),
		inviteSentAt: integer('invite_sent_at'),
		createdBy: text('created_by').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_hiring_interviews_application').on(
			table.applicationId,
			table.scheduledAt,
		),
	],
)

// The candidate's timeline: what happened and when. Codes only, never free
// text, so it can be shown to anyone who may open the candidate.
export const hiringEvents = sqliteTable(
	'hiring_events',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		applicationId: text('application_id')
			.notNull()
			.references(() => hiringApplications.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: [...HIRING_EVENT_KIND_VALUES] }).notNull(),
		// Opaque operator user id; null for the applicant or the system.
		actorId: text('actor_id'),
		fromStage: text('from_stage', { enum: [...HIRING_STAGE_VALUES] }),
		toStage: text('to_stage', { enum: [...HIRING_STAGE_VALUES] }),
		detail: text('detail'),
		at: integer('at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_hiring_events_application').on(table.applicationId, table.at),
	],
)

// Checklist templates are organization-wide recipes (no personal data). A hire
// or a manual "apply template" copies the template's tasks onto the person, so
// editing or archiving a template never changes a checklist already in flight.
export const onboardingTemplates = sqliteTable(
	'onboarding_templates',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		// At most one live default: it is attached automatically on hire.
		isDefault: integer('is_default', { mode: 'boolean' })
			.notNull()
			.default(false),
		archivedAt: integer('archived_at'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_onboarding_templates_default')
			.on(table.isDefault)
			.where(sql`${table.isDefault} = 1 AND ${table.archivedAt} IS NULL`),
	],
)

export const onboardingTemplateTasks = sqliteTable(
	'onboarding_template_tasks',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		templateId: text('template_id')
			.notNull()
			.references(() => onboardingTemplates.id, { onDelete: 'cascade' }),
		type: text('type', { enum: [...ONBOARDING_TASK_TYPE_VALUES] })
			.notNull()
			.default('custom'),
		title: text('title').notNull(),
		// The policy text to acknowledge, or what to do for a custom task.
		instructions: text('instructions'),
		// An https link to a form the organization hosts (`form_link` only).
		linkUrl: text('link_url'),
		dueInDays: integer('due_in_days').notNull().default(3),
		assignee: text('assignee', { enum: [...ONBOARDING_ASSIGNEE_VALUES] })
			.notNull()
			.default('manager'),
		// Opaque control-plane user id when `assignee` is `member`.
		assigneeUserId: text('assignee_user_id'),
		sortOrder: integer('sort_order').notNull().default(0),
	},
	(table) => [
		index('idx_onboarding_template_tasks_template').on(
			table.templateId,
			table.sortOrder,
		),
	],
)

// A new hire's checklist. Titles are not stored for the built-in tasks: the App
// renders the label for `task_key` in the viewer's language. A custom task
// carries its own `title`. Document upload is deliberately not a task type: it
// needs in-region object storage (ADR 047), which the Durable Object runtime
// does not have.
export const onboardingTasks = sqliteTable(
	'onboarding_tasks',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id, { onDelete: 'cascade' }),
		taskKey: text('task_key'),
		title: text('title'),
		type: text('type', { enum: [...ONBOARDING_TASK_TYPE_VALUES] })
			.notNull()
			.default('custom'),
		instructions: text('instructions'),
		linkUrl: text('link_url'),
		assignee: text('assignee', { enum: [...ONBOARDING_ASSIGNEE_VALUES] })
			.notNull()
			.default('manager'),
		assigneeUserId: text('assignee_user_id'),
		// Set null (not cascade) so deleting a template keeps checklists intact.
		templateId: text('template_id').references(() => onboardingTemplates.id, {
			onDelete: 'set null',
		}),
		status: text('status', { enum: [...ONBOARDING_TASK_STATUS_VALUES] })
			.notNull()
			.default('todo'),
		// `YYYY-MM-DD`.
		dueDate: text('due_date'),
		sortOrder: integer('sort_order').notNull().default(0),
		source: text('source', { enum: [...ONBOARDING_TASK_SOURCE_VALUES] })
			.notNull()
			.default('hire'),
		// 0 none, 1 due-day reminder queued, 2 overdue reminder queued.
		remindedStage: integer('reminded_stage').notNull().default(0),
		completedAt: integer('completed_at'),
		completedBy: text('completed_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_onboarding_tasks_staff').on(table.staffId, table.sortOrder),
		index('idx_onboarding_tasks_open')
			.on(table.status, table.dueDate)
			.where(sql`${table.status} = 'todo'`),
	],
)

// Certificates with an expiry (food-handler cards and the like). Dates are
// `YYYY-MM-DD` in the person's scope. No certificate number, no document:
// only that a person holds one and when it lapses.
export const staffCertificates = sqliteTable(
	'staff_certificates',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: [...CERTIFICATE_KIND_VALUES] }).notNull(),
		// Free label, used when `kind` is `other`.
		label: text('label'),
		issuedOn: text('issued_on'),
		expiresOn: text('expires_on'),
		note: text('note'),
		// 0 none, 1 expiring-soon alert queued, 2 expired alert queued.
		alertStage: integer('alert_stage').notNull().default(0),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_staff_certificates_staff').on(table.staffId),
		index('idx_staff_certificates_expiry')
			.on(table.expiresOn)
			.where(sql`${table.expiresOn} IS NOT NULL`),
	],
)

export const hiringApplicationsRelations = relations(
	hiringApplications,
	({ many }) => ({
		notes: many(hiringNotes),
		interviews: many(hiringInterviews),
		events: many(hiringEvents),
	}),
)

export const hiringNotesRelations = relations(hiringNotes, ({ one }) => ({
	application: one(hiringApplications, {
		fields: [hiringNotes.applicationId],
		references: [hiringApplications.id],
	}),
}))

export const hiringInterviewsRelations = relations(
	hiringInterviews,
	({ one }) => ({
		application: one(hiringApplications, {
			fields: [hiringInterviews.applicationId],
			references: [hiringApplications.id],
		}),
	}),
)

export const hiringEventsRelations = relations(hiringEvents, ({ one }) => ({
	application: one(hiringApplications, {
		fields: [hiringEvents.applicationId],
		references: [hiringApplications.id],
	}),
}))

// ==========================================
// 12. RESERVATIONS
// ==========================================
// Regional customer & operational reservations tables (rsv_*). Guest PII
// (names, phones, emails, allergy/dietary notes, free-form notes) stays in
// this regional SQLite database. Cross-plane events emitted through rsv_outbox
// carry only opaque IDs, counts, and money amounts — never guest PII.

export const RSV_LARGE_PARTY_MODE_VALUES = [
	'contact',
	'request',
	'disabled',
	'call_only',
] as const
export type RsvLargePartyMode = (typeof RSV_LARGE_PARTY_MODE_VALUES)[number]

export const RSV_SEATING_PREF_MODE_VALUES = [
	'off',
	'preferred',
	'strict',
	'preference',
] as const
export type RsvSeatingPrefMode = (typeof RSV_SEATING_PREF_MODE_VALUES)[number]

export const RSV_VOICE_MODE_VALUES = ['hold_link', 'confirm_on_call'] as const
export type RsvVoiceMode = (typeof RSV_VOICE_MODE_VALUES)[number]

export const RSV_TABLE_SHAPE_VALUES = [
	'round',
	'square',
	'rect',
	'booth',
	'bar',
] as const
export type RsvTableShape = (typeof RSV_TABLE_SHAPE_VALUES)[number]

export const RSV_FLOOR_ELEMENT_KIND_VALUES = [
	'wall',
	'bar',
	'door',
	'window',
	'label',
	'plant',
	'zone',
] as const
export type RsvFloorElementKind = (typeof RSV_FLOOR_ELEMENT_KIND_VALUES)[number]

export const RSV_SERVICE_AVAILABILITY_MODE_VALUES = [
	'online',
	'staff_only',
	'walk_in_only',
	'unavailable',
] as const
export type RsvServiceAvailabilityMode =
	(typeof RSV_SERVICE_AVAILABILITY_MODE_VALUES)[number]

export const RSV_PACING_CHANNEL_VALUES = ['all', 'online'] as const
export type RsvPacingChannel = (typeof RSV_PACING_CHANNEL_VALUES)[number]

export const RSV_SPECIAL_DAY_KIND_VALUES = [
	'closed',
	'online_closed',
	'modified',
	'replace',
] as const
export type RsvSpecialDayKind = (typeof RSV_SPECIAL_DAY_KIND_VALUES)[number]

export const RSV_POLICY_KIND_VALUES = [
	'none',
	'card_guarantee',
	'card_hold',
	'deposit',
	'prepay',
] as const
export type RsvPolicyKind = (typeof RSV_POLICY_KIND_VALUES)[number]

export const RSV_POLICY_REFUND_RULE_VALUES = [
	'full_before_window',
	'none',
	'partial',
] as const
export type RsvPolicyRefundRule = (typeof RSV_POLICY_REFUND_RULE_VALUES)[number]

/** The site content languages: the organization enables a subset in Website settings. */
export const RSV_MESSAGE_LOCALE_VALUES = SITE_CONTENT_LOCALES
export type RsvMessageLocale = (typeof RSV_MESSAGE_LOCALE_VALUES)[number]

export const RSV_MESSAGE_KIND_VALUES = [
	'confirmation',
	'modification',
	'cancellation',
	'cancellation_guest',
	'cancellation_restaurant',
	'reminder',
	'reconfirm_request',
	'request_received',
	'request_approved',
	'request_declined',
	'waitlist_joined',
	'waitlist_ready',
	'waitlist_called',
	'notify_available',
	'notify_me_available',
	'payment_required',
	'payment_received',
	'payment_failed',
	'payment_refunded',
	'refund_issued',
	'fee_charged',
	'fee_action_required',
	'late_payment_refunded',
] as const
export type RsvMessageKind = (typeof RSV_MESSAGE_KIND_VALUES)[number]

export const RSV_EXPERIENCE_KIND_VALUES = ['ticketed', 'prix_fixe'] as const
export type RsvExperienceKind = (typeof RSV_EXPERIENCE_KIND_VALUES)[number]

export const RSV_EXPERIENCE_STATUS_VALUES = [
	'draft',
	'published',
	'archived',
] as const
export type RsvExperienceStatus = (typeof RSV_EXPERIENCE_STATUS_VALUES)[number]

export const RSV_TAG_SCOPE_VALUES = ['guest', 'reservation'] as const
export type RsvTagScope = (typeof RSV_TAG_SCOPE_VALUES)[number]

export const RSV_TAG_CATEGORY_VALUES = [
	'vip',
	'dietary',
	'occasion',
	'seating',
	'regular',
	'custom',
	'system',
] as const
export type RsvTagCategory = (typeof RSV_TAG_CATEGORY_VALUES)[number]

export const RSV_TAG_SYSTEM_KEY_VALUES = [
	'first_visit',
	'frequent_no_show',
	'birthday',
	'anniversary',
] as const
export type RsvTagSystemKey = (typeof RSV_TAG_SYSTEM_KEY_VALUES)[number]

export const RSV_RESERVATION_STATUS_VALUES = [
	'requested',
	'pending_payment',
	'pending_approval',
	'booked',
	'confirmed',
	'arrived',
	'partially_arrived',
	'partially_seated',
	'seated',
	'finished',
	'cancelled',
	'no_show',
	'declined',
	'expired',
	'disputed',
] as const
export type RsvReservationStatus =
	(typeof RSV_RESERVATION_STATUS_VALUES)[number]

export const RSV_CONTACT_STATUS_VALUES = [
	'not_contacted',
	'left_message',
	'no_answer',
	'wrong_number',
	'confirmed',
	'confirmed_by_phone',
	'confirmed_phone',
	'confirmed_sms',
] as const
export type RsvContactStatus = (typeof RSV_CONTACT_STATUS_VALUES)[number]

export const RSV_COURSE_STATUS_VALUES = [
	'Ordered',
	'ordered',
	'appetizer',
	'apps',
	'starters',
	'entree',
	'mains',
	'dessert',
	'check_dropped',
	'check_presented',
	'check',
	'paid',
	'bussing',
] as const
export type RsvCourseStatus = (typeof RSV_COURSE_STATUS_VALUES)[number]

export const RSV_RESERVATION_CHANNEL_VALUES = [
	'online',
	'native',
	'voice_agent',
	'phone',
	'host',
	'walk_in',
	'waitlist',
] as const
export type RsvReservationChannel =
	(typeof RSV_RESERVATION_CHANNEL_VALUES)[number]

export const RSV_ASSIGNMENT_MODE_VALUES = ['soft', 'locked'] as const
export type RsvAssignmentMode = (typeof RSV_ASSIGNMENT_MODE_VALUES)[number]

export const RSV_PAYMENT_STATUS_VALUES = [
	'none',
	'pending',
	'guaranteed',
	'paid',
	'refund_pending',
	'refunded',
	'partially_refunded',
	'fee_pending',
	'fee_charged',
	'fee_failed',
	'review',
	'disputed',
] as const
export type RsvPaymentStatus = (typeof RSV_PAYMENT_STATUS_VALUES)[number]

export const RSV_CANCELLED_BY_VALUES = [
	'guest',
	'restaurant',
	'system',
] as const
export type RsvCancelledBy = (typeof RSV_CANCELLED_BY_VALUES)[number]

export const RSV_ACTOR_KIND_VALUES = [
	'guest',
	'operator',
	'system',
	'voice_agent',
] as const
export type RsvActorKind = (typeof RSV_ACTOR_KIND_VALUES)[number]

export const RSV_OCCUPANCY_KIND_VALUES = [
	'reservation',
	'hold',
	'block',
] as const
export type RsvOccupancyKind = (typeof RSV_OCCUPANCY_KIND_VALUES)[number]

export const RSV_HOLD_SOURCE_VALUES = ['web', 'native', 'voice_agent'] as const
export type RsvHoldSource = (typeof RSV_HOLD_SOURCE_VALUES)[number]

export const RSV_HOLD_STATUS_VALUES = [
	'active',
	'converted',
	'released',
	'expired',
] as const
export type RsvHoldStatus = (typeof RSV_HOLD_STATUS_VALUES)[number]

export const RSV_WAITLIST_CHANNEL_VALUES = ['walk_in', 'remote'] as const
export type RsvWaitlistChannel = (typeof RSV_WAITLIST_CHANNEL_VALUES)[number]

export const RSV_WAITLIST_STATUS_VALUES = [
	'waiting',
	'notified',
	'on_the_way',
	'seated',
	'cancelled',
	'left',
	'no_response',
] as const
export type RsvWaitlistStatus = (typeof RSV_WAITLIST_STATUS_VALUES)[number]

export const RSV_NOTIFY_STATUS_VALUES = [
	'active',
	'notified',
	'booked',
	'expired',
	'cancelled',
] as const
export type RsvNotifyStatus = (typeof RSV_NOTIFY_STATUS_VALUES)[number]

export const RSV_MESSAGE_CHANNEL_VALUES = ['email', 'sms'] as const
export type RsvMessageChannel = (typeof RSV_MESSAGE_CHANNEL_VALUES)[number]

export const RSV_MESSAGE_CATEGORY_VALUES = ['transactional'] as const
export type RsvMessageCategory = (typeof RSV_MESSAGE_CATEGORY_VALUES)[number]

export const RSV_MESSAGE_STATUS_VALUES = [
	'pending',
	'sending',
	'sent',
	'failed',
	'cancelled',
	'suppressed',
	'dropped',
] as const
export type RsvMessageStatus = (typeof RSV_MESSAGE_STATUS_VALUES)[number]

export const RSV_PAYMENT_PROVIDER_VALUES = ['stripe', 'checkout'] as const
export type RsvPaymentProvider = (typeof RSV_PAYMENT_PROVIDER_VALUES)[number]

export const RSV_PAYMENT_KIND_VALUES = [
	'card_setup',
	'hold_auth',
	'deposit_charge',
	'prepay_charge',
	'cancel_fee_charge',
	'no_show_fee_charge',
	'refund',
	'release',
] as const
export type RsvPaymentKind = (typeof RSV_PAYMENT_KIND_VALUES)[number]

export const RSV_PAYMENT_RECORD_STATUS_VALUES = [
	// `created`: row exists, no provider session bound yet. `charging`: a fee
	// or refund claimed by the App and in flight. `requested`: a refund waiting
	// for the App. `refund_pending`: the provider accepted a refund that has not
	// settled. `refunded` / `partially_refunded` live on the original payment.
	'created',
	'pending',
	'charging',
	'requires_action',
	'succeeded',
	'failed',
	'cancelled',
	'expired',
	'requested',
	'refund_pending',
	'refunded',
	'partially_refunded',
	'disputed',
	'review',
] as const
export type RsvPaymentRecordStatus =
	(typeof RSV_PAYMENT_RECORD_STATUS_VALUES)[number]

export const RSV_OUTBOX_STATUS_VALUES = ['pending', 'sent', 'failed'] as const
export type RsvOutboxStatus = (typeof RSV_OUTBOX_STATUS_VALUES)[number]

export const RSV_OUTBOX_KIND_VALUES = [
	'manager_alert',
	'payment_command',
	'refund_request',
	'checkout_expire',
] as const
export type RsvOutboxKind = (typeof RSV_OUTBOX_KIND_VALUES)[number]

// The two dotted values predate the journey triggers and stay valid; the four
// `reservation_*` values are the journey trigger types and the dedupe key.
export const RSV_JOURNEY_EVENT_TYPE_VALUES = [
	'reservation.visited',
	'reservation.no_show',
	'reservation_booked',
	'reservation_completed',
	'reservation_no_show',
	'reservation_cancelled',
] as const
export type RsvJourneyEventType = (typeof RSV_JOURNEY_EVENT_TYPE_VALUES)[number]

export const RSV_AUDIT_ACTOR_KIND_VALUES = [
	'operator',
	'system',
	'guest',
	'voice_agent',
] as const
export type RsvAuditActorKind = (typeof RSV_AUDIT_ACTOR_KIND_VALUES)[number]

// 4.1 Configuration

export const rsvLocationSettings = sqliteTable('rsv_location_settings', {
	locationId: text('location_id').primaryKey(),
	enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
	onlineEnabled: integer('online_enabled', { mode: 'boolean' })
		.notNull()
		.default(false),
	timeZone: text('time_zone').notNull().default('UTC'),
	tzSyncedAt: integer('tz_synced_at').notNull().default(nowMs),
	currency: text('currency').notNull().default('USD'),
	dayStartMin: integer('day_start_min').notNull().default(240),
	intervalMin: integer('interval_min').notNull().default(15),
	horizonDays: integer('horizon_days').notNull().default(30),
	releaseLocalMin: integer('release_local_min'),
	minNoticeMin: integer('min_notice_min').notNull().default(60),
	sameDayCutoffMin: integer('same_day_cutoff_min'),
	onlinePartyMin: integer('online_party_min').notNull().default(1),
	onlinePartyMax: integer('online_party_max').notNull().default(8),
	partyMax: integer('party_max').notNull().default(30),
	largePartyMode: text('large_party_mode', {
		enum: RSV_LARGE_PARTY_MODE_VALUES,
	})
		.notNull()
		.default('contact'),
	largePartyNoteI18n: text('large_party_note_i18n', { mode: 'json' }).$type<
		Record<string, string>
	>(),
	requestHoldsCapacity: integer('request_holds_capacity', { mode: 'boolean' })
		.notNull()
		.default(true),
	requestDeadlineHours: integer('request_deadline_hours').notNull().default(24),
	seatingPrefMode: text('seating_pref_mode', {
		enum: RSV_SEATING_PREF_MODE_VALUES,
	})
		.notNull()
		.default('off'),
	holdMinutes: integer('hold_minutes').notNull().default(7),
	paymentHoldMinutes: integer('payment_hold_minutes').notNull().default(20),
	voiceHoldMinutes: integer('voice_hold_minutes').notNull().default(15),
	voiceMode: text('voice_mode', { enum: RSV_VOICE_MODE_VALUES })
		.notNull()
		.default('hold_link'),
	freezeMin: integer('freeze_min').notNull().default(30),
	lateGraceMin: integer('late_grace_min').notNull().default(15),
	autoNoShowAfterMin: integer('auto_no_show_after_min'),
	maxActivePerPhone: integer('max_active_per_phone').notNull().default(3),
	blockSamePhoneOverlap: integer('block_same_phone_overlap', {
		mode: 'boolean',
	})
		.notNull()
		.default(true),
	guestModifyCutoffMin: integer('guest_modify_cutoff_min')
		.notNull()
		.default(120),
	contactStatusesEnabled: integer('contact_statuses_enabled', {
		mode: 'boolean',
	})
		.notNull()
		.default(true),
	courseStatusesEnabled: integer('course_statuses_enabled', {
		mode: 'boolean',
	})
		.notNull()
		.default(false),
	defaultPolicyId: text('default_policy_id').references(
		(): AnySQLiteColumn => rsvPolicies.id,
		{ onDelete: 'set null' },
	),
	waitlistEnabled: integer('waitlist_enabled', { mode: 'boolean' })
		.notNull()
		.default(false),
	waitlistOnline: integer('waitlist_online', { mode: 'boolean' })
		.notNull()
		.default(false),
	notifyMeEnabled: integer('notify_me_enabled', { mode: 'boolean' })
		.notNull()
		.default(false),
	waitlistResponseMin: integer('waitlist_response_min').notNull().default(10),
	waitlistMaxParties: integer('waitlist_max_parties'),
	messaging: text('messaging', { mode: 'json' })
		.$type<Record<string, unknown>>()
		.notNull()
		.default(sql`'{}'`),
	publicNoteI18n: text('public_note_i18n', { mode: 'json' }).$type<
		Record<string, string>
	>(),
	contactPhone: text('contact_phone'),
	floorPlanVersion: integer('floor_plan_version').notNull().default(1),
	version: integer('version').notNull().default(1),
	updatedAt: integer('updated_at').notNull().default(nowMs),
	updatedBy: text('updated_by'),
})

export const rsvAreas = sqliteTable(
	'rsv_areas',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		name: text('name').notNull(),
		nameI18n: text('name_i18n', { mode: 'json' }).$type<
			Record<string, string>
		>(),
		sort: integer('sort').notNull().default(0),
		onlineBookable: integer('online_bookable', { mode: 'boolean' })
			.notNull()
			.default(true),
		guestSelectable: integer('guest_selectable', { mode: 'boolean' })
			.notNull()
			.default(true),
		canvasW: integer('canvas_w').notNull().default(1200),
		canvasH: integer('canvas_h').notNull().default(800),
		archivedAt: integer('archived_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_areas_location_sort').on(table.locationId, table.sort),
	],
)

export const rsvTables = sqliteTable(
	'rsv_tables',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		areaId: text('area_id')
			.notNull()
			.references(() => rsvAreas.id, { onDelete: 'cascade' }),
		label: text('label').notNull(),
		minCovers: integer('min_covers').notNull().default(1),
		maxCovers: integer('max_covers').notNull().default(2),
		onlineBookable: integer('online_bookable', { mode: 'boolean' })
			.notNull()
			.default(true),
		combinable: integer('combinable', { mode: 'boolean' })
			.notNull()
			.default(false),
		priority: integer('priority').notNull().default(0),
		resetBufferMin: integer('reset_buffer_min').notNull().default(0),
		shape: text('shape', { enum: RSV_TABLE_SHAPE_VALUES })
			.notNull()
			.default('square'),
		x: integer('x').notNull().default(0),
		y: integer('y').notNull().default(0),
		w: integer('w').notNull().default(60),
		h: integer('h').notNull().default(60),
		rotation: integer('rotation').notNull().default(0),
		archivedAt: integer('archived_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_tables_area_id').on(table.areaId),
		index('idx_rsv_tables_location_area').on(table.locationId, table.areaId),
		uniqueIndex('uniq_rsv_tables_location_label')
			.on(table.locationId, table.label)
			.where(sql`${table.archivedAt} IS NULL`),
		check(
			'chk_rsv_tables_covers',
			sql`${table.minCovers} >= 1 AND ${table.minCovers} <= ${table.maxCovers} AND ${table.maxCovers} <= 99`,
		),
		check(
			'chk_rsv_tables_reset_buffer',
			sql`${table.resetBufferMin} BETWEEN 0 AND 120`,
		),
	],
)

export const rsvTableCombos = sqliteTable(
	'rsv_table_combos',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		label: text('label').notNull(),
		minCovers: integer('min_covers').notNull(),
		maxCovers: integer('max_covers').notNull(),
		onlineBookable: integer('online_bookable', { mode: 'boolean' })
			.notNull()
			.default(true),
		priority: integer('priority').notNull().default(0),
		archivedAt: integer('archived_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_table_combos_location').on(table.locationId),
		check(
			'chk_rsv_table_combos_covers',
			sql`${table.minCovers} >= 1 AND ${table.minCovers} <= ${table.maxCovers} AND ${table.maxCovers} <= 99`,
		),
	],
)

export const rsvTableComboMembers = sqliteTable(
	'rsv_table_combo_members',
	{
		comboId: text('combo_id')
			.notNull()
			.references(() => rsvTableCombos.id, { onDelete: 'cascade' }),
		tableId: text('table_id')
			.notNull()
			.references(() => rsvTables.id, { onDelete: 'cascade' }),
	},
	(table) => [
		primaryKey({ columns: [table.comboId, table.tableId] }),
		index('idx_rsv_table_combo_members_table').on(table.tableId),
	],
)

export const rsvFloorElements = sqliteTable(
	'rsv_floor_elements',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		areaId: text('area_id')
			.notNull()
			.references(() => rsvAreas.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: RSV_FLOOR_ELEMENT_KIND_VALUES }).notNull(),
		label: text('label'),
		x: integer('x').notNull().default(0),
		y: integer('y').notNull().default(0),
		w: integer('w').notNull().default(60),
		h: integer('h').notNull().default(20),
		rotation: integer('rotation').notNull().default(0),
	},
	(table) => [index('idx_rsv_floor_elements_area').on(table.areaId)],
)

export const rsvServices = sqliteTable(
	'rsv_services',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		name: text('name').notNull(),
		nameI18n: text('name_i18n', { mode: 'json' }).$type<
			Record<string, string>
		>(),
		daysMask: integer('days_mask').notNull().default(127),
		firstSeatingMin: integer('first_seating_min').notNull(),
		lastSeatingMin: integer('last_seating_min').notNull(),
		endMin: integer('end_min').notNull(),
		intervalMin: integer('interval_min'),
		effectiveFrom: text('effective_from'),
		effectiveTo: text('effective_to'),
		priority: integer('priority').notNull().default(0),
		specialDayId: text('special_day_id').references(
			(): AnySQLiteColumn => rsvSpecialDays.id,
			{ onDelete: 'cascade' },
		),
		onlineEnabled: integer('online_enabled', { mode: 'boolean' })
			.notNull()
			.default(true),
		onlineFromMin: integer('online_from_min'),
		onlineToMin: integer('online_to_min'),
		maxParty: integer('max_party'),
		onlinePartyMax: integer('online_party_max'),
		onlineCapPerInterval: integer('online_cap_per_interval'),
		concurrentCoversCap: integer('concurrent_covers_cap'),
		policyId: text('policy_id').references(
			(): AnySQLiteColumn => rsvPolicies.id,
			{ onDelete: 'set null' },
		),
		sectionLayoutId: text('section_layout_id').references(
			(): AnySQLiteColumn => rsvSectionLayouts.id,
			{ onDelete: 'set null' },
		),
		allowOverrunPastEnd: integer('allow_overrun_past_end', {
			mode: 'boolean',
		})
			.notNull()
			.default(true),
		colorToken: text('color_token').notNull().default('neutral'),
		sort: integer('sort').notNull().default(0),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_services_section_layout_id').on(table.sectionLayoutId),
		index('idx_rsv_services_policy_id').on(table.policyId),
		index('idx_rsv_services_special_day_id').on(table.specialDayId),
		index('idx_rsv_services_location_archived').on(
			table.locationId,
			table.archivedAt,
		),
		check(
			'chk_rsv_services_seating_order',
			sql`${table.firstSeatingMin} <= ${table.lastSeatingMin} AND ${table.lastSeatingMin} <= ${table.endMin}`,
		),
		check(
			'chk_rsv_services_max_span',
			sql`${table.endMin} - ${table.firstSeatingMin} <= 1440`,
		),
	],
)

export const rsvServiceAvailability = sqliteTable(
	'rsv_service_availability',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		serviceId: text('service_id')
			.notNull()
			.references(() => rsvServices.id, { onDelete: 'cascade' }),
		areaId: text('area_id').references(() => rsvAreas.id, {
			onDelete: 'cascade',
		}),
		tableId: text('table_id').references(() => rsvTables.id, {
			onDelete: 'cascade',
		}),
		comboId: text('combo_id').references(() => rsvTableCombos.id, {
			onDelete: 'cascade',
		}),
		mode: text('mode', {
			enum: RSV_SERVICE_AVAILABILITY_MODE_VALUES,
		}).notNull(),
		fromMin: integer('from_min'),
		toMin: integer('to_min'),
	},
	(table) => [
		index('idx_rsv_service_availability_combo_id').on(table.comboId),
		index('idx_rsv_service_availability_table_id').on(table.tableId),
		index('idx_rsv_service_availability_area_id').on(table.areaId),
		index('idx_rsv_service_availability_service').on(table.serviceId),
		check(
			'chk_rsv_service_availability_target',
			sql`((${table.areaId} IS NOT NULL) + (${table.tableId} IS NOT NULL) + (${table.comboId} IS NOT NULL)) = 1`,
		),
	],
)

export const rsvTurnTimes = sqliteTable(
	'rsv_turn_times',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		serviceId: text('service_id').references(() => rsvServices.id, {
			onDelete: 'cascade',
		}),
		partyMin: integer('party_min').notNull(),
		partyMax: integer('party_max').notNull(),
		minutes: integer('minutes').notNull(),
		daysMask: integer('days_mask'),
	},
	(table) => [
		index('idx_rsv_turn_times_service_id').on(table.serviceId),
		uniqueIndex('uniq_rsv_turn_times_bucket').on(
			table.locationId,
			table.serviceId,
			table.partyMin,
			table.daysMask,
		),
	],
)

export const rsvPacingRules = sqliteTable(
	'rsv_pacing_rules',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		serviceId: text('service_id')
			.notNull()
			.references(() => rsvServices.id, { onDelete: 'cascade' }),
		fromMin: integer('from_min'),
		toMin: integer('to_min'),
		bucketMin: integer('bucket_min').notNull().default(15),
		maxCovers: integer('max_covers'),
		maxParties: integer('max_parties'),
		rollingMin: integer('rolling_min'),
		rollingMaxCovers: integer('rolling_max_covers'),
		channel: text('channel', { enum: RSV_PACING_CHANNEL_VALUES })
			.notNull()
			.default('all'),
	},
	(table) => [index('idx_rsv_pacing_rules_service').on(table.serviceId)],
)

export const rsvSpecialDays = sqliteTable(
	'rsv_special_days',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		fromDate: text('from_date').notNull(),
		toDate: text('to_date').notNull(),
		kind: text('kind', { enum: RSV_SPECIAL_DAY_KIND_VALUES }).notNull(),
		serviceId: text('service_id').references(
			(): AnySQLiteColumn => rsvServices.id,
			{ onDelete: 'set null' },
		),
		patch: text('patch', { mode: 'json' }).$type<Record<string, unknown>>(),
		name: text('name'),
		publicNoteI18n: text('public_note_i18n', { mode: 'json' }).$type<
			Record<string, string>
		>(),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_special_days_service_id').on(table.serviceId),
		index('idx_rsv_special_days_location_dates').on(
			table.locationId,
			table.fromDate,
			table.toDate,
		),
	],
)

export const rsvBlocks = sqliteTable(
	'rsv_blocks',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		tableId: text('table_id').references(() => rsvTables.id, {
			onDelete: 'cascade',
		}),
		areaId: text('area_id').references(() => rsvAreas.id, {
			onDelete: 'cascade',
		}),
		businessDate: text('business_date').notNull(),
		startAt: integer('start_at').notNull(),
		endAt: integer('end_at').notNull(),
		reason: text('reason'),
		note: text('note'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_blocks_area_id').on(table.areaId),
		index('idx_rsv_blocks_table_id').on(table.tableId),
		index('idx_rsv_blocks_location_date').on(
			table.locationId,
			table.businessDate,
		),
		check(
			'chk_rsv_blocks_target',
			sql`((${table.tableId} IS NOT NULL) + (${table.areaId} IS NOT NULL)) = 1`,
		),
		check('chk_rsv_blocks_time_range', sql`${table.endAt} > ${table.startAt}`),
	],
)

export const rsvPolicies = sqliteTable(
	'rsv_policies',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		name: text('name').notNull(),
		kind: text('kind', { enum: RSV_POLICY_KIND_VALUES })
			.notNull()
			.default('none'),
		amountMinor: integer('amount_minor').notNull().default(0),
		perCover: integer('per_cover', { mode: 'boolean' })
			.notNull()
			.default(false),
		currency: text('currency').notNull().default('USD'),
		freeCancelUntilMin: integer('free_cancel_until_min').notNull().default(0),
		lateCancelFeeMinor: integer('late_cancel_fee_minor').notNull().default(0),
		noShowFeeMinor: integer('no_show_fee_minor').notNull().default(0),
		feePerCover: integer('fee_per_cover', { mode: 'boolean' })
			.notNull()
			.default(false),
		feeCapMinor: integer('fee_cap_minor'),
		refundRule: text('refund_rule', { enum: RSV_POLICY_REFUND_RULE_VALUES })
			.notNull()
			.default('full_before_window'),
		partialRefundBp: integer('partial_refund_bp'),
		appliesPartyMin: integer('applies_party_min'),
		termsI18n: text('terms_i18n', { mode: 'json' }).$type<
			Record<string, string>
		>(),
		termsVersion: integer('terms_version').notNull().default(1),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
	},
	(table) => [index('idx_rsv_policies_location').on(table.locationId)],
)

export const rsvSectionLayouts = sqliteTable(
	'rsv_section_layouts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		name: text('name').notNull(),
		archivedAt: integer('archived_at'),
	},
	(table) => [index('idx_rsv_section_layouts_location').on(table.locationId)],
)

export const rsvSections = sqliteTable(
	'rsv_sections',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		layoutId: text('layout_id')
			.notNull()
			.references(() => rsvSectionLayouts.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		colorToken: text('color_token').notNull().default('neutral'),
		sort: integer('sort').notNull().default(0),
	},
	(table) => [
		index('idx_rsv_sections_layout_sort').on(table.layoutId, table.sort),
	],
)

export const rsvSectionTables = sqliteTable(
	'rsv_section_tables',
	{
		sectionId: text('section_id')
			.notNull()
			.references(() => rsvSections.id, { onDelete: 'cascade' }),
		tableId: text('table_id')
			.notNull()
			.references(() => rsvTables.id, { onDelete: 'cascade' }),
		layoutId: text('layout_id')
			.notNull()
			.references(() => rsvSectionLayouts.id, { onDelete: 'cascade' }),
	},
	(table) => [
		index('idx_rsv_section_tables_table_id').on(table.tableId),
		primaryKey({ columns: [table.sectionId, table.tableId] }),
		uniqueIndex('uniq_rsv_section_tables_layout_table').on(
			table.layoutId,
			table.tableId,
		),
	],
)

export const rsvSectionAssignments = sqliteTable(
	'rsv_section_assignments',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		businessDate: text('business_date').notNull(),
		serviceId: text('service_id').notNull(),
		sectionId: text('section_id')
			.notNull()
			.references(() => rsvSections.id, { onDelete: 'cascade' }),
		staffId: text('staff_id'),
		serverLabel: text('server_label'),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_section_assignments_section_id').on(table.sectionId),
		uniqueIndex('uniq_rsv_section_assignments_day_service_section').on(
			table.businessDate,
			table.serviceId,
			table.sectionId,
		),
		index('idx_rsv_section_assignments_location_date').on(
			table.locationId,
			table.businessDate,
		),
	],
)

export const rsvMessageTexts = sqliteTable(
	'rsv_message_texts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id'),
		kind: text('kind', { enum: RSV_MESSAGE_KIND_VALUES }).notNull(),
		locale: text('locale', { enum: RSV_MESSAGE_LOCALE_VALUES }).notNull(),
		customNote: text('custom_note').notNull().default(''),
		updatedBy: text('updated_by'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_rsv_message_texts_loc_kind_locale').on(
			table.locationId,
			table.kind,
			table.locale,
		),
		uniqueIndex('uniq_rsv_message_texts_org_kind_locale')
			.on(table.kind, table.locale)
			.where(sql`${table.locationId} IS NULL`),
	],
)

export const rsvExperiences = sqliteTable(
	'rsv_experiences',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		slug: text('slug').notNull(),
		kind: text('kind', { enum: RSV_EXPERIENCE_KIND_VALUES }).notNull(),
		nameI18n: text('name_i18n', { mode: 'json' })
			.$type<Record<string, string>>()
			.notNull()
			.default(sql`'{}'`),
		descriptionI18n: text('description_i18n', { mode: 'json' }).$type<
			Record<string, string>
		>(),
		imageUrl: text('image_url'),
		priceMinor: integer('price_minor'),
		pricePerCover: integer('price_per_cover', { mode: 'boolean' })
			.notNull()
			.default(true),
		currency: text('currency').notNull().default('USD'),
		policyId: text('policy_id').references(() => rsvPolicies.id, {
			onDelete: 'set null',
		}),
		partyMin: integer('party_min').notNull().default(1),
		partyMax: integer('party_max').notNull().default(8),
		usesTables: integer('uses_tables', { mode: 'boolean' })
			.notNull()
			.default(true),
		exclusive: integer('exclusive', { mode: 'boolean' })
			.notNull()
			.default(false),
		status: text('status', { enum: RSV_EXPERIENCE_STATUS_VALUES })
			.notNull()
			.default('draft'),
		sort: integer('sort').notNull().default(0),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_experiences_policy_id').on(table.policyId),
		uniqueIndex('uniq_rsv_experiences_location_slug')
			.on(table.locationId, table.slug)
			.where(sql`${table.status} <> 'archived'`),
		index('idx_rsv_experiences_location_status').on(
			table.locationId,
			table.status,
			table.sort,
		),
	],
)

export const rsvExperienceSchedules = sqliteTable(
	'rsv_experience_schedules',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		experienceId: text('experience_id')
			.notNull()
			.references(() => rsvExperiences.id, { onDelete: 'cascade' }),
		fromDate: text('from_date').notNull(),
		toDate: text('to_date').notNull(),
		daysMask: integer('days_mask').notNull().default(127),
		seatingMins: text('seating_mins', { mode: 'json' }).$type<number[]>(),
		startMin: integer('start_min'),
		endMin: integer('end_min'),
		intervalMin: integer('interval_min'),
		turnMin: integer('turn_min').notNull().default(90),
		coversCapPerSeating: integer('covers_cap_per_seating'),
		coversCapPerDay: integer('covers_cap_per_day'),
		areaIds: text('area_ids', { mode: 'json' }).$type<string[]>(),
		serviceId: text('service_id').references(() => rsvServices.id, {
			onDelete: 'set null',
		}),
	},
	(table) => [
		index('idx_rsv_experience_schedules_service_id').on(table.serviceId),
		index('idx_rsv_experience_schedules_experience').on(table.experienceId),
	],
)

// 4.2 Guests

export const rsvGuests = sqliteTable(
	'rsv_guests',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		marketingCustomerId: text('marketing_customer_id').references(
			() => customers.id,
			{ onDelete: 'set null' },
		),
		firstName: text('first_name').notNull(),
		lastName: text('last_name').notNull().default(''),
		phoneE164: text('phone_e164'),
		emailNorm: text('email_norm'),
		locale: text('locale').notNull().default('en'),
		allergyNotes: text('allergy_notes'),
		// DEPRECATED, never read or written (ADR 048, "Single consent source").
		// `customer_subscriptions` is the only marketing consent store; these
		// columns only hold evidence for rows written before that decision and
		// are dropped in a later release. Do not add readers or writers.
		marketingEmailConsentAt: integer('marketing_email_consent_at'),
		marketingSmsConsentAt: integer('marketing_sms_consent_at'),
		consentSource: text('consent_source'),
		consentTextVersion: text('consent_text_version'),
		visits: integer('visits').notNull().default(0),
		covers: integer('covers').notNull().default(0),
		noShows: integer('no_shows').notNull().default(0),
		lateCancels: integer('late_cancels').notNull().default(0),
		cancels: integer('cancels').notNull().default(0),
		firstVisitAt: integer('first_visit_at'),
		lastVisitAt: integer('last_visit_at'),
		mergedIntoId: text('merged_into_id'),
		erasedAt: integer('erased_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_guests_marketing_customer_id').on(table.marketingCustomerId),
		uniqueIndex('uniq_rsv_guests_customer_id')
			.on(table.customerId)
			.where(sql`${table.customerId} IS NOT NULL`),
		index('idx_rsv_guests_phone').on(table.phoneE164),
		index('idx_rsv_guests_email').on(table.emailNorm),
		index('idx_rsv_guests_last_name').on(table.lastName),
		index('idx_rsv_guests_last_visit_at').on(table.lastVisitAt),
	],
)

export const rsvTags = sqliteTable(
	'rsv_tags',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		scope: text('scope', { enum: RSV_TAG_SCOPE_VALUES }).notNull(),
		category: text('category', { enum: RSV_TAG_CATEGORY_VALUES }).notNull(),
		name: text('name').notNull(),
		nameI18n: text('name_i18n', { mode: 'json' }).$type<
			Record<string, string>
		>(),
		colorToken: text('color_token').notNull().default('neutral'),
		sensitive: integer('sensitive', { mode: 'boolean' })
			.notNull()
			.default(false),
		systemKey: text('system_key', { enum: RSV_TAG_SYSTEM_KEY_VALUES }),
		guestSelectable: integer('guest_selectable', { mode: 'boolean' })
			.notNull()
			.default(false),
		archivedAt: integer('archived_at'),
	},
	(table) => [
		uniqueIndex('uniq_rsv_tags_system_key')
			.on(table.systemKey)
			.where(sql`${table.systemKey} IS NOT NULL`),
		index('idx_rsv_tags_scope_category').on(table.scope, table.category),
	],
)

export const rsvGuestTags = sqliteTable(
	'rsv_guest_tags',
	{
		guestId: text('guest_id')
			.notNull()
			.references(() => rsvGuests.id, { onDelete: 'cascade' }),
		tagId: text('tag_id')
			.notNull()
			.references(() => rsvTags.id, { onDelete: 'cascade' }),
	},
	(table) => [
		primaryKey({ columns: [table.guestId, table.tagId] }),
		index('idx_rsv_guest_tags_tag').on(table.tagId),
	],
)

export const rsvGuestNotes = sqliteTable(
	'rsv_guest_notes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		guestId: text('guest_id')
			.notNull()
			.references(() => rsvGuests.id, { onDelete: 'cascade' }),
		body: text('body').notNull(),
		pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
		authorId: text('author_id').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		deletedAt: integer('deleted_at'),
	},
	(table) => [
		index('idx_rsv_guest_notes_guest').on(table.guestId, table.createdAt),
	],
)

export const rsvGuestMerges = sqliteTable(
	'rsv_guest_merges',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		keptGuestId: text('kept_guest_id')
			.notNull()
			.references(() => rsvGuests.id),
		mergedGuestId: text('merged_guest_id')
			.notNull()
			.references(() => rsvGuests.id),
		actorId: text('actor_id').notNull(),
		at: integer('at').notNull().default(nowMs),
		movedCounts: text('moved_counts', { mode: 'json' })
			.$type<Record<string, number>>()
			.notNull()
			.default(sql`'{}'`),
	},
	(table) => [
		index('idx_rsv_guest_merges_merged_guest_id').on(table.mergedGuestId),
		index('idx_rsv_guest_merges_kept').on(table.keptGuestId, table.at),
	],
)

// 4.3 Reservations

export const rsvReservations = sqliteTable(
	'rsv_reservations',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		guestId: text('guest_id')
			.notNull()
			.references(() => rsvGuests.id),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		confirmationCode: text('confirmation_code').notNull(),
		businessDate: text('business_date').notNull(),
		localStartMin: integer('local_start_min').notNull(),
		timeZone: text('time_zone').notNull(),
		startAt: integer('start_at').notNull(),
		endAt: integer('end_at').notNull(),
		durationMin: integer('duration_min').notNull(),
		serviceId: text('service_id').references(() => rsvServices.id, {
			onDelete: 'set null',
		}),
		experienceId: text('experience_id').references(() => rsvExperiences.id, {
			onDelete: 'set null',
		}),
		partySize: integer('party_size').notNull(),
		arrivedCovers: integer('arrived_covers'),
		seatedCovers: integer('seated_covers'),
		coversActual: integer('covers_actual'),
		status: text('status', { enum: RSV_RESERVATION_STATUS_VALUES })
			.notNull()
			.default('booked'),
		contactStatus: text('contact_status', { enum: RSV_CONTACT_STATUS_VALUES }),
		runningLateMin: integer('running_late_min'),
		courseStatus: text('course_status', { enum: RSV_COURSE_STATUS_VALUES }),
		channel: text('channel', { enum: RSV_RESERVATION_CHANNEL_VALUES })
			.notNull()
			.default('online'),
		client: text('client'),
		assignment: text('assignment', { enum: RSV_ASSIGNMENT_MODE_VALUES })
			.notNull()
			.default('soft'),
		comboId: text('combo_id').references(() => rsvTableCombos.id, {
			onDelete: 'set null',
		}),
		overbooked: integer('overbooked', { mode: 'boolean' })
			.notNull()
			.default(false),
		areaPrefId: text('area_pref_id').references(() => rsvAreas.id, {
			onDelete: 'set null',
		}),
		areaPrefStrict: integer('area_pref_strict', { mode: 'boolean' })
			.notNull()
			.default(false),
		occasionTagId: text('occasion_tag_id').references(() => rsvTags.id, {
			onDelete: 'set null',
		}),
		guestRequests: text('guest_requests'),
		dietaryNotes: text('dietary_notes'),
		staffNotes: text('staff_notes'),
		policySnapshot: text('policy_snapshot', { mode: 'json' }).$type<
			Record<string, unknown>
		>(),
		policyAcceptedAt: integer('policy_accepted_at'),
		policyTextHash: text('policy_text_hash'),
		paymentStatus: text('payment_status', { enum: RSV_PAYMENT_STATUS_VALUES })
			.notNull()
			.default('none'),
		paymentExpiresAt: integer('payment_expires_at'),
		requestDeadlineAt: integer('request_deadline_at'),
		lateCancel: integer('late_cancel', { mode: 'boolean' })
			.notNull()
			.default(false),
		holdId: text('hold_id'),
		voiceCallId: text('voice_call_id'),
		manageTokenVersion: integer('manage_token_version').notNull().default(1),
		smsOptIn: integer('sms_opt_in', { mode: 'boolean' })
			.notNull()
			.default(false),
		guestLocale: text('guest_locale').notNull().default('en'),
		scheduleVersion: integer('schedule_version').notNull().default(1),
		version: integer('version').notNull().default(1),
		arrivedAt: integer('arrived_at'),
		seatedAt: integer('seated_at'),
		finishedAt: integer('finished_at'),
		cancelledAt: integer('cancelled_at'),
		noShowAt: integer('no_show_at'),
		cancelledBy: text('cancelled_by', { enum: RSV_CANCELLED_BY_VALUES }),
		cancelReason: text('cancel_reason'),
		createdByKind: text('created_by_kind', { enum: RSV_ACTOR_KIND_VALUES })
			.notNull()
			.default('guest'),
		createdById: text('created_by_id'),
		ipHash: text('ip_hash'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_reservations_occasion_tag_id').on(table.occasionTagId),
		index('idx_rsv_reservations_area_pref_id').on(table.areaPrefId),
		index('idx_rsv_reservations_combo_id').on(table.comboId),
		index('idx_rsv_reservations_experience_id').on(table.experienceId),
		index('idx_rsv_reservations_service_id').on(table.serviceId),
		uniqueIndex('uniq_rsv_reservations_confirmation_code').on(
			table.confirmationCode,
		),
		uniqueIndex('uniq_rsv_reservations_hold_id').on(table.holdId),
		index('idx_rsv_reservations_location_date_status').on(
			table.locationId,
			table.businessDate,
			table.status,
		),
		index('idx_rsv_reservations_location_start').on(
			table.locationId,
			table.startAt,
		),
		index('idx_rsv_reservations_guest_start').on(table.guestId, table.startAt),
		index('idx_rsv_reservations_status_start').on(table.status, table.startAt),
		index('idx_rsv_reservations_customer_start').on(
			table.customerId,
			table.startAt,
		),
		check(
			'chk_rsv_reservations_time_range',
			sql`${table.endAt} > ${table.startAt}`,
		),
		check(
			'chk_rsv_reservations_party_size',
			sql`${table.partySize} BETWEEN 1 AND 99`,
		),
	],
)

export const rsvReservationTags = sqliteTable(
	'rsv_reservation_tags',
	{
		reservationId: text('reservation_id')
			.notNull()
			.references(() => rsvReservations.id, { onDelete: 'cascade' }),
		tagId: text('tag_id')
			.notNull()
			.references(() => rsvTags.id, { onDelete: 'cascade' }),
	},
	(table) => [
		primaryKey({ columns: [table.reservationId, table.tagId] }),
		index('idx_rsv_reservation_tags_tag').on(table.tagId),
	],
)

export const rsvHolds = sqliteTable(
	'rsv_holds',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		tokenHash: text('token_hash').notNull(),
		businessDate: text('business_date').notNull(),
		localStartMin: integer('local_start_min').notNull(),
		startAt: integer('start_at').notNull(),
		endAt: integer('end_at').notNull(),
		partySize: integer('party_size').notNull(),
		serviceId: text('service_id').references(() => rsvServices.id, {
			onDelete: 'set null',
		}),
		experienceId: text('experience_id').references(() => rsvExperiences.id, {
			onDelete: 'set null',
		}),
		areaPrefId: text('area_pref_id').references(() => rsvAreas.id, {
			onDelete: 'set null',
		}),
		comboId: text('combo_id').references(() => rsvTableCombos.id, {
			onDelete: 'set null',
		}),
		source: text('source', { enum: RSV_HOLD_SOURCE_VALUES })
			.notNull()
			.default('web'),
		voiceCallId: text('voice_call_id'),
		status: text('status', { enum: RSV_HOLD_STATUS_VALUES })
			.notNull()
			.default('active'),
		expiresAt: integer('expires_at').notNull(),
		extendedForPayment: integer('extended_for_payment', { mode: 'boolean' })
			.notNull()
			.default(false),
		ipHash: text('ip_hash'),
		reservationId: text('reservation_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_holds_combo_id').on(table.comboId),
		index('idx_rsv_holds_area_pref_id').on(table.areaPrefId),
		index('idx_rsv_holds_experience_id').on(table.experienceId),
		index('idx_rsv_holds_service_id').on(table.serviceId),
		uniqueIndex('uniq_rsv_holds_token_hash').on(table.tokenHash),
		index('idx_rsv_holds_location_date_status_expires').on(
			table.locationId,
			table.businessDate,
			table.status,
			table.expiresAt,
		),
		index('idx_rsv_holds_ip_created').on(table.ipHash, table.createdAt),
		check('chk_rsv_holds_time_range', sql`${table.endAt} > ${table.startAt}`),
		check('chk_rsv_holds_party_size', sql`${table.partySize} BETWEEN 1 AND 99`),
	],
)

export const rsvTableOccupancies = sqliteTable(
	'rsv_table_occupancies',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		tableId: text('table_id')
			.notNull()
			.references(() => rsvTables.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: RSV_OCCUPANCY_KIND_VALUES }).notNull(),
		reservationId: text('reservation_id').references(() => rsvReservations.id, {
			onDelete: 'cascade',
		}),
		holdId: text('hold_id').references(() => rsvHolds.id, {
			onDelete: 'cascade',
		}),
		blockId: text('block_id').references(() => rsvBlocks.id, {
			onDelete: 'cascade',
		}),
		startAt: integer('start_at').notNull(),
		endAt: integer('end_at').notNull(),
		active: integer('active', { mode: 'boolean' }).notNull().default(true),
		overbook: integer('overbook', { mode: 'boolean' }).notNull().default(false),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_table_occupancies_table_active_start').on(
			table.tableId,
			table.active,
			table.startAt,
		),
		index('idx_rsv_table_occupancies_location_active_end').on(
			table.locationId,
			table.active,
			table.endAt,
		),
		index('idx_rsv_table_occupancies_reservation').on(table.reservationId),
		index('idx_rsv_table_occupancies_hold').on(table.holdId),
		index('idx_rsv_table_occupancies_block').on(table.blockId),
		check(
			'chk_rsv_table_occupancies_owner',
			sql`((${table.kind} = 'reservation' AND ${table.reservationId} IS NOT NULL AND ${table.holdId} IS NULL AND ${table.blockId} IS NULL) OR (${table.kind} = 'hold' AND ${table.holdId} IS NOT NULL AND ${table.reservationId} IS NULL AND ${table.blockId} IS NULL) OR (${table.kind} = 'block' AND ${table.blockId} IS NOT NULL AND ${table.reservationId} IS NULL AND ${table.holdId} IS NULL))`,
		),
		check(
			'chk_rsv_table_occupancies_time_range',
			sql`${table.endAt} > ${table.startAt}`,
		),
	],
)

export const rsvReservationEvents = sqliteTable(
	'rsv_reservation_events',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		reservationId: text('reservation_id')
			.notNull()
			.references(() => rsvReservations.id, { onDelete: 'cascade' }),
		at: integer('at').notNull().default(nowMs),
		actorKind: text('actor_kind', { enum: RSV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		type: text('type').notNull(),
		fromStatus: text('from_status', { enum: RSV_RESERVATION_STATUS_VALUES }),
		toStatus: text('to_status', { enum: RSV_RESERVATION_STATUS_VALUES }),
		data: text('data', { mode: 'json' }).$type<Record<string, unknown>>(),
	},
	(table) => [
		index('idx_rsv_reservation_events_reservation_at').on(
			table.reservationId,
			table.at,
		),
	],
)

export const rsvServiceNotes = sqliteTable(
	'rsv_service_notes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		businessDate: text('business_date').notNull(),
		serviceId: text('service_id').references(() => rsvServices.id, {
			onDelete: 'cascade',
		}),
		body: text('body').notNull().default(''),
		updatedBy: text('updated_by'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_service_notes_service_id').on(table.serviceId),
		uniqueIndex('uniq_rsv_service_notes_loc_date_service').on(
			table.locationId,
			table.businessDate,
			table.serviceId,
		),
		uniqueIndex('uniq_rsv_service_notes_loc_date_day')
			.on(table.locationId, table.businessDate)
			.where(sql`${table.serviceId} IS NULL`),
	],
)

// 4.4 Waitlist and notify-me

export const rsvWaitlistEntries = sqliteTable(
	'rsv_waitlist_entries',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		businessDate: text('business_date').notNull(),
		guestId: text('guest_id').references(() => rsvGuests.id, {
			onDelete: 'set null',
		}),
		displayName: text('display_name').notNull(),
		phoneE164: text('phone_e164'),
		emailNorm: text('email_norm'),
		partySize: integer('party_size').notNull(),
		areaPrefId: text('area_pref_id').references(() => rsvAreas.id, {
			onDelete: 'set null',
		}),
		channel: text('channel', { enum: RSV_WAITLIST_CHANNEL_VALUES })
			.notNull()
			.default('walk_in'),
		joinedAt: integer('joined_at').notNull().default(nowMs),
		quotedMin: integer('quoted_min'),
		quotedReadyAt: integer('quoted_ready_at'),
		status: text('status', { enum: RSV_WAITLIST_STATUS_VALUES })
			.notNull()
			.default('waiting'),
		notifiedAt: integer('notified_at'),
		responseDeadlineAt: integer('response_deadline_at'),
		reservationId: text('reservation_id').references(() => rsvReservations.id, {
			onDelete: 'set null',
		}),
		statusTokenVersion: integer('status_token_version').notNull().default(1),
		sortKey: real('sort_key').notNull().default(0),
		notes: text('notes'),
		smsOptIn: integer('sms_opt_in', { mode: 'boolean' })
			.notNull()
			.default(false),
		locale: text('locale').notNull().default('en'),
		ipHash: text('ip_hash'),
		createdAt: integer('created_at').notNull().default(nowMs),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		index('idx_rsv_waitlist_entries_reservation_id').on(table.reservationId),
		index('idx_rsv_waitlist_entries_area_pref_id').on(table.areaPrefId),
		index('idx_rsv_waitlist_entries_guest_id').on(table.guestId),
		index('idx_rsv_waitlist_entries_loc_date_status_sort').on(
			table.locationId,
			table.businessDate,
			table.status,
			table.sortKey,
		),
		index('idx_rsv_waitlist_entries_loc_date_phone').on(
			table.locationId,
			table.businessDate,
			table.phoneE164,
		),
		check(
			'chk_rsv_waitlist_entries_party_size',
			sql`${table.partySize} BETWEEN 1 AND 99`,
		),
	],
)

export const rsvNotifyRequests = sqliteTable(
	'rsv_notify_requests',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		businessDate: text('business_date').notNull(),
		partySize: integer('party_size').notNull(),
		fromLocalMin: integer('from_local_min').notNull(),
		toLocalMin: integer('to_local_min').notNull(),
		areaPrefId: text('area_pref_id').references(() => rsvAreas.id, {
			onDelete: 'set null',
		}),
		experienceId: text('experience_id').references(() => rsvExperiences.id, {
			onDelete: 'set null',
		}),
		contactPhoneE164: text('contact_phone_e164'),
		contactEmailNorm: text('contact_email_norm'),
		guestId: text('guest_id').references(() => rsvGuests.id, {
			onDelete: 'set null',
		}),
		locale: text('locale').notNull().default('en'),
		status: text('status', { enum: RSV_NOTIFY_STATUS_VALUES })
			.notNull()
			.default('active'),
		notifiedCount: integer('notified_count').notNull().default(0),
		lastNotifiedAt: integer('last_notified_at'),
		/** Local start minute of the opening the last notification offered. */
		lastNotifiedSlotMin: integer('last_notified_slot_min'),
		expiresAt: integer('expires_at').notNull(),
		tokenVersion: integer('token_version').notNull().default(1),
		ipHash: text('ip_hash'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_notify_requests_guest_id').on(table.guestId),
		index('idx_rsv_notify_requests_experience_id').on(table.experienceId),
		index('idx_rsv_notify_requests_area_pref_id').on(table.areaPrefId),
		index('idx_rsv_notify_requests_loc_date_status').on(
			table.locationId,
			table.businessDate,
			table.status,
		),
		check(
			'chk_rsv_notify_requests_party_size',
			sql`${table.partySize} BETWEEN 1 AND 99`,
		),
	],
)

// 4.5 Messages, payments, cross-plane outbox, journeys

export const rsvMessages = sqliteTable(
	'rsv_messages',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		reservationId: text('reservation_id').references(() => rsvReservations.id, {
			onDelete: 'set null',
		}),
		waitlistEntryId: text('waitlist_entry_id').references(
			() => rsvWaitlistEntries.id,
			{ onDelete: 'set null' },
		),
		notifyRequestId: text('notify_request_id').references(
			() => rsvNotifyRequests.id,
			{ onDelete: 'set null' },
		),
		kind: text('kind', { enum: RSV_MESSAGE_KIND_VALUES }).notNull(),
		channel: text('channel', { enum: RSV_MESSAGE_CHANNEL_VALUES }).notNull(),
		category: text('category', { enum: RSV_MESSAGE_CATEGORY_VALUES })
			.notNull()
			.default('transactional'),
		locale: text('locale').notNull().default('en'),
		sendAt: integer('send_at').notNull(),
		status: text('status', { enum: RSV_MESSAGE_STATUS_VALUES })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull().default(nowMs),
		dedupeKey: text('dedupe_key').notNull(),
		providerMessageId: text('provider_message_id'),
		lastErrorCode: text('last_error_code'),
		sentAt: integer('sent_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_rsv_messages_notify_request_id').on(table.notifyRequestId),
		index('idx_rsv_messages_waitlist_entry_id').on(table.waitlistEntryId),
		uniqueIndex('uniq_rsv_messages_dedupe_key').on(table.dedupeKey),
		index('idx_rsv_messages_status_next_attempt').on(
			table.status,
			table.nextAttemptAt,
		),
		index('idx_rsv_messages_reservation').on(table.reservationId),
	],
)

export const rsvPayments = sqliteTable(
	'rsv_payments',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		reservationId: text('reservation_id')
			.notNull()
			.references(() => rsvReservations.id, { onDelete: 'cascade' }),
		provider: text('provider', { enum: RSV_PAYMENT_PROVIDER_VALUES }).notNull(),
		kind: text('kind', { enum: RSV_PAYMENT_KIND_VALUES }).notNull(),
		amountMinor: integer('amount_minor').notNull().default(0),
		currency: text('currency').notNull().default('USD'),
		platformFeeMinor: integer('platform_fee_minor').notNull().default(0),
		status: text('status', { enum: RSV_PAYMENT_RECORD_STATUS_VALUES })
			.notNull()
			.default('pending'),
		providerRef: text('provider_ref'),
		paymentMethodRef: text('payment_method_ref'),
		customerRef: text('customer_ref'),
		cardBrand: text('card_brand'),
		cardLast4: text('card_last4'),
		idempotencyKey: text('idempotency_key').notNull(),
		failureCode: text('failure_code'),
		failureMessage: text('failure_message'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		// Payments contract columns.
		purpose: text('purpose'),
		providerSessionId: text('provider_session_id'),
		refundedMinor: integer('refunded_minor').notNull().default(0),
		platformFeeBp: integer('platform_fee_bp').notNull().default(0),
		attempt: integer('attempt').notNull().default(1),
		declineCode: text('decline_code'),
		previousPaymentRef: text('previous_payment_ref'),
		cardExpMonth: integer('card_exp_month'),
		cardExpYear: integer('card_exp_year'),
		disputeStatus: text('dispute_status'),
		disputeRef: text('dispute_ref'),
		parentPaymentId: text('parent_payment_id'),
		refundRef: text('refund_ref'),
		version: integer('version').notNull().default(1),
	},
	(table) => [
		uniqueIndex('uniq_rsv_payments_provider_session')
			.on(table.providerSessionId)
			.where(sql`${table.providerSessionId} IS NOT NULL`),
		index('idx_rsv_payments_parent').on(table.parentPaymentId),
		uniqueIndex('uniq_rsv_payments_idempotency_key').on(table.idempotencyKey),
		uniqueIndex('uniq_rsv_payments_provider_ref')
			.on(table.provider, table.providerRef)
			.where(sql`${table.providerRef} IS NOT NULL`),
		index('idx_rsv_payments_reservation').on(table.reservationId),
	],
)

export const rsvOutbox = sqliteTable(
	'rsv_outbox',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		kind: text('kind', { enum: RSV_OUTBOX_KIND_VALUES }).notNull(),
		dedupeKey: text('dedupe_key').notNull(),
		payload: text('payload', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		status: text('status', { enum: RSV_OUTBOX_STATUS_VALUES })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull().default(nowMs),
		deliveredAt: integer('delivered_at'),
		lastError: text('last_error'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_rsv_outbox_dedupe_key').on(table.dedupeKey),
		index('idx_rsv_outbox_pending').on(table.deliveredAt, table.nextAttemptAt),
	],
)

export const rsvJourneyEmissions = sqliteTable(
	'rsv_journey_emissions',
	{
		reservationId: text('reservation_id')
			.notNull()
			.references(() => rsvReservations.id, { onDelete: 'cascade' }),
		eventType: text('event_type', {
			enum: RSV_JOURNEY_EVENT_TYPE_VALUES,
		}).notNull(),
		emittedAt: integer('emitted_at').notNull().default(nowMs),
	},
	(table) => [primaryKey({ columns: [table.reservationId, table.eventType] })],
)

// 4.6 Operational

export const rsvIdempotencyKeys = sqliteTable(
	'rsv_idempotency_keys',
	{
		scope: text('scope').notNull(),
		key: text('key').notNull(),
		requestHash: text('request_hash').notNull(),
		statusCode: integer('status_code').notNull(),
		responseJson: text('response_json').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		expiresAt: integer('expires_at').notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.scope, table.key] }),
		index('idx_rsv_idempotency_keys_expires').on(table.expiresAt),
	],
)

export const rsvDayVersions = sqliteTable(
	'rsv_day_versions',
	{
		locationId: text('location_id').notNull(),
		businessDate: text('business_date').notNull(),
		version: integer('version').notNull().default(1),
		availabilityIncreasedAt: integer('availability_increased_at'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [primaryKey({ columns: [table.locationId, table.businessDate] })],
)

export const rsvRateCounters = sqliteTable(
	'rsv_rate_counters',
	{
		bucket: text('bucket').notNull(),
		subjectHash: text('subject_hash').notNull(),
		windowStart: integer('window_start').notNull(),
		count: integer('count').notNull().default(1),
	},
	(table) => [
		primaryKey({
			columns: [table.bucket, table.subjectHash, table.windowStart],
		}),
	],
)

export const rsvAuditLog = sqliteTable(
	'rsv_audit_log',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		at: integer('at').notNull().default(nowMs),
		actorKind: text('actor_kind', {
			enum: RSV_AUDIT_ACTOR_KIND_VALUES,
		}).notNull(),
		actorId: text('actor_id'),
		locationId: text('location_id'),
		action: text('action').notNull(),
		entityType: text('entity_type').notNull(),
		entityId: text('entity_id').notNull(),
		changes: text('changes', { mode: 'json' }).$type<Record<string, unknown>>(),
	},
	(table) => [
		index('idx_rsv_audit_log_location_at').on(table.locationId, table.at),
	],
)

// ==========================================
// 12b. QR ORDERING (tables, open tabs, settings)
// ==========================================

// Table registry for dine-in QR codes. Table tokens are derived from
// `token_version` by HMAC and never stored; bumping the version burns every
// printed code. An imported row remembers its floor-plan table for re-sync.
export const qrTables = sqliteTable(
	'qr_tables',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		label: text('label').notNull(),
		tokenVersion: integer('token_version').notNull().default(1),
		importedRsvTableId: text('imported_rsv_table_id'),
		sortOrder: integer('sort_order').notNull().default(0),
		archivedAt: integer('archived_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('qr_tables_location_label_live')
			.on(table.locationId, table.label)
			.where(sql`${table.archivedAt} is null`),
		uniqueIndex('qr_tables_imported_rsv_live')
			.on(table.importedRsvTableId)
			.where(
				sql`${table.importedRsvTableId} is not null and ${table.archivedAt} is null`,
			),
		index('idx_qr_tables_location').on(table.locationId, table.sortOrder),
	],
)

// An open tab groups a table's rounds (`restaurant_orders.tab_id`) until the
// guest pays once. Running totals are computed from rounds; the money columns
// are the snapshot taken when the tab closes. Guest name and phone are PII
// (covered by person erasure).
export const qrTabs = sqliteTable(
	'qr_tabs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		tableId: text('table_id')
			.notNull()
			.references(() => qrTables.id),
		locationId: text('location_id').notNull(),
		tableLabel: text('table_label').notNull(),
		status: text('status', { enum: [...QR_TAB_STATUS_VALUES] })
			.notNull()
			.default('open'),
		tabNumber: text('tab_number').notNull(),
		openedDay: text('opened_day').notNull(),
		tabTokenVersion: integer('tab_token_version').notNull().default(1),
		guestName: text('guest_name'),
		guestPhone: text('guest_phone'),
		currency: text('currency').notNull(),
		subtotalCents: integer('subtotal_cents').notNull().default(0),
		taxCents: integer('tax_cents').notNull().default(0),
		tipCents: integer('tip_cents').notNull().default(0),
		// The service fee of a tab paid from the phone (#123), as for an order:
		// before its tax, which is part of `tax_cents` (the tab's own tax plus the
		// fee's) and of the total when prices exclude tax.
		serviceFeeCents: integer('service_fee_cents').notNull().default(0),
		serviceFeeTaxCents: integer('service_fee_tax_cents').notNull().default(0),
		serviceFeeLabel: text('service_fee_label'),
		totalCents: integer('total_cents').notNull().default(0),
		// A loyalty reward's discount on a tab paid from the phone (before tax).
		loyaltyDiscountCents: integer('loyalty_discount_cents')
			.notNull()
			.default(0),
		// Closed at the counter and rung up on a till: the till sale earns, not the tab.
		rungUpOnStation: integer('rung_up_on_station', { mode: 'boolean' })
			.notNull()
			.default(false),
		paymentMethod: text('payment_method', { enum: ['counter', 'online'] }),
		paymentStatus: text('payment_status', {
			enum: [...QR_TAB_PAYMENT_STATUS_VALUES],
		})
			.notNull()
			.default('unpaid'),
		paymentProcessor: text('payment_processor', {
			enum: ['connect', 'checkout'],
		}),
		paymentSessionId: text('payment_session_id'),
		paymentTokenHash: text('payment_token_hash'),
		/** Amount the bound online session charges (subtotal + tax + tip). */
		paymentAmountCents: integer('payment_amount_cents'),
		paymentTipCents: integer('payment_tip_cents'),
		// The fee the bound session charges, fixed at the pay request like the tip.
		paymentServiceFeeCents: integer('payment_service_fee_cents'),
		paymentServiceFeeTaxCents: integer('payment_service_fee_tax_cents'),
		paymentServiceFeeLabel: text('payment_service_fee_label'),
		paymentEventAt: integer('payment_event_at'),
		voidReason: text('void_reason'),
		/** Staff locked the tab: guests can neither add rounds nor pay. */
		lockedAt: integer('locked_at'),
		closedBy: text('closed_by'),
		// A payment dispute on the tab's settling payment or one of its review
		// payments (#80). Epoch ms; `open` and `lost` block tab refunds.
		disputedAt: integer('disputed_at'),
		disputeStatus: text('dispute_status', {
			enum: [...ORDER_DISPUTE_STATUSES],
		}),
		version: integer('version').notNull().default(1),
		openedAt: integer('opened_at').notNull().default(nowMs),
		closedAt: integer('closed_at'),
		paidAt: integer('paid_at'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		/** Last round placed (#424). Null falls back to `opened_at`. */
		lastRoundAt: integer('last_round_at'),
		/** Who or what closed the tab: a staff id, `guest`, or `auto`. */
		closedByActor: text('closed_by_actor'),
		/** Set when auto-close had no card and a manager must collect (#424). */
		managerFlaggedAt: integer('manager_flagged_at'),
		/** Opaque saved-payment reference. Never a card number. */
		heldPaymentRef: text('held_payment_ref'),
	},
	(table) => [
		uniqueIndex('qr_tabs_one_open_per_table')
			.on(table.tableId)
			.where(sql`${table.status} = 'open'`),
		uniqueIndex('qr_tabs_day_number').on(table.openedDay, table.tabNumber),
		uniqueIndex('qr_tabs_payment_session_unique').on(table.paymentSessionId),
		index('idx_qr_tabs_status_opened').on(table.status, table.openedAt),
		index('idx_qr_tabs_location_status').on(table.locationId, table.status),
	],
)

// Online money for a tab that did not settle it (a stopped or replaced
// session, a changed total, a tab already closed). Append-only: every such
// payment is kept for staff to refund or keep, never overwritten by the next.
export const qrTabPayments = sqliteTable(
	'qr_tab_payments',
	{
		id: text('id').primaryKey(),
		tabId: text('tab_id')
			.notNull()
			.references(() => qrTabs.id, { onDelete: 'cascade' }),
		sessionId: text('session_id').notNull(),
		processor: text('processor').notNull(),
		amountCents: integer('amount_cents').notNull(),
		currency: text('currency').notNull(),
		receivedAt: integer('received_at').notNull().default(nowMs),
		/**
		 * A guest split of this tab (#389). Null on a review payment. Append-only:
		 * a failed split is its own row with `split_status` `failed`.
		 */
		splitIndex: integer('split_index'),
		splitStatus: text('split_status'),
	},
	(table) => [
		uniqueIndex('qr_tab_payments_session_unique').on(
			table.processor,
			table.sessionId,
		),
		index('idx_qr_tab_payments_tab').on(table.tabId),
	],
)

// Provider refunds of online money a tab took (#80): the tab's own settling
// payment (`tab_payment_id` null: `qr_tabs.payment_session_id`) or one
// `qr_tab_payments` row. A tab is refunded per payment, never per round.
// Same rules as provider rows of `restaurant_order_refunds`: inserted
// `pending`, one pending per tab, settled once to `succeeded` / `failed`, no
// delete. What a payment has had back is the sum of its `succeeded` rows
// (`qr_tab_payments` stays strictly append-only). Times are epoch ms.
export const qrTabRefunds = sqliteTable(
	'qr_tab_refunds',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		tabId: text('tab_id')
			.notNull()
			.references(() => qrTabs.id),
		tabPaymentId: text('tab_payment_id').references(() => qrTabPayments.id),
		amountCents: integer('amount_cents').notNull(),
		currency: text('currency').notNull(),
		// This refund brought the payment's refunded total up to its amount.
		full: integer('full', { mode: 'boolean' }).notNull().default(false),
		note: text('note'),
		actorId: text('actor_id').notNull(),
		origin: text('origin', { enum: [...ORDER_REFUND_ORIGINS] }).notNull(),
		status: text('status', { enum: [...ORDER_REFUND_STATUSES] })
			.notNull()
			.default('pending'),
		processor: text('processor', {
			enum: [...ORDER_PAYMENT_PROCESSORS],
		}).notNull(),
		sessionId: text('session_id').notNull(),
		providerRefundId: text('provider_refund_id'),
		failureCode: text('failure_code'),
		idempotencyKey: text('idempotency_key').notNull(),
		requestHash: text('request_hash').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		settledAt: integer('settled_at'),
		updatedAt: integer('updated_at'),
		// A `succeeded` refund the provider reported failed afterwards (0044):
		// when and why. The amount is refundable again; set once.
		reversedAt: integer('reversed_at'),
		reversalCode: text('reversal_code'),
	},
	(table) => [
		uniqueIndex('qr_tab_refunds_idempotency_unique').on(
			table.tabId,
			table.idempotencyKey,
		),
		uniqueIndex('qr_tab_refunds_one_pending')
			.on(table.tabId)
			.where(sql`${table.status} = 'pending'`),
		uniqueIndex('qr_tab_refunds_provider_refund_unique')
			.on(table.providerRefundId)
			.where(sql`${table.providerRefundId} is not null`),
		index('idx_qr_tab_refunds_tab').on(table.tabId, table.createdAt),
		index('idx_qr_tab_refunds_pending')
			.on(table.createdAt)
			.where(sql`${table.status} = 'pending'`),
		check('chk_qr_tab_refunds_amount', sql`${table.amountCents} > 0`),
	],
)

// One row per organization (`id = 'default'`); absent means the defaults in
// `QR_SETTINGS_DEFAULTS`.
export const qrSettings = sqliteTable('qr_settings', {
	id: text('id').primaryKey(),
	requireGuestName: integer('require_guest_name', { mode: 'boolean' })
		.notNull()
		.default(false),
	requireGuestPhone: integer('require_guest_phone', { mode: 'boolean' })
		.notNull()
		.default(false),
	allowOnlineTabPay: integer('allow_online_tab_pay', { mode: 'boolean' })
		.notNull()
		.default(true),
	perTableLimitPerHour: integer('per_table_limit_per_hour')
		.notNull()
		.default(12),
	/** Hours after the last round before an open tab auto-closes (#424). 0 is off. */
	autoCloseHours: integer('auto_close_hours').notNull().default(0),
	/** Minimum share of a guest split, in cents (#389). 0 means no minimum. */
	splitMinBasketCents: integer('split_min_basket_cents').notNull().default(0),
	/** Maximum number of payers. 0 means splits are off. */
	splitMaxParts: integer('split_max_parts').notNull().default(0),
	/** Guests pay before more rounds when this is on. */
	splitRequirePaymentFirst: integer('split_require_payment_first', {
		mode: 'boolean',
	})
		.notNull()
		.default(false),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

/** Tab history (#424, #389): who closed it, a split, a flag. No guest PII. */
export const qrTabEvents = sqliteTable(
	'qr_tab_events',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		tabId: text('tab_id')
			.notNull()
			.references(() => qrTabs.id, { onDelete: 'cascade' }),
		kind: text('kind').notNull(),
		actor: text('actor').notNull(),
		detail: text('detail'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [index('idx_qr_tab_events_tab').on(table.tabId, table.createdAt)],
)

export const qrTablesRelations = relations(qrTables, ({ many }) => ({
	tabs: many(qrTabs),
}))

export const qrTabsRelations = relations(qrTabs, ({ one }) => ({
	table: one(qrTables, {
		fields: [qrTabs.tableId],
		references: [qrTables.id],
	}),
}))

// ==========================================
// 12c. LOYALTY (one program per organization: points, rewards, members)
// ==========================================
// The value lists mirror `@repo/loyalty` (a tenant-api test keeps them in
// step). One program row (`id = 'default'`). Every program or reward change is
// a new immutable version row, and purchases and redemptions keep the version
// they used. The ledger is append-only; a balance row is a projection updated
// in the same transaction as each entry and can be rebuilt from the ledger plus
// the redemptions still holding points. Member codes, till bindings and
// one-time codes are stored as HMACs only. Person erasure nulls the member's
// customer link, marks the member erased, deletes its codes, bindings and
// stored idempotent responses, cancels its pending approvals and clears the
// operator notes about it; the anonymous ledger, purchases, redemptions and
// approvals remain as the financial trail. Money is integer minor units with a
// currency.
//
// Append-only and fixed-fact guarantees are triggers in the migration. SQLite
// does not fire DELETE triggers for `INSERT OR REPLACE` (unless
// `recursive_triggers` is on), so never write these tables with it: use
// `onConflictDoNothing` or an explicit update.

export const LOYALTY_PROGRAM_STATUS_VALUES = [
	'draft',
	'active',
	'paused',
] as const
export const LOYALTY_EARNING_METHOD_VALUES = [
	'spend',
	'visit',
	'items',
	'categories',
] as const
export const LOYALTY_REWARD_KIND_VALUES = [
	'order',
	'categories',
	'items',
	'free_item',
] as const
export const LOYALTY_REWARD_STATUS_VALUES = ['active', 'archived'] as const
export const LOYALTY_MEMBER_STATUS_VALUES = [
	'active',
	'suspended',
	'erased',
] as const
export const LOYALTY_LEDGER_TYPE_VALUES = [
	'earn',
	'earn_reversal',
	'redeem',
	'redeem_restore',
	'adjust',
	'welcome',
	'welcome_reversal',
	'expired',
	'referral',
	'referral_reversal',
] as const

export const LOYALTY_WELCOME_TRIGGER_VALUES = ['join', 'first_order'] as const

export const LOYALTY_NOTICE_KIND_VALUES = [
	'tier_downgrade_warning',
	'expiry_30d',
	'expiry_7d',
	'expiry_enabled',
] as const

export const LOYALTY_NOTICE_CHANNEL_VALUES = ['email', 'sms', 'none'] as const

export const LOYALTY_REFERRAL_STATUS_VALUES = [
	'claimed',
	'pending_order',
	'holding',
	'credited',
	'cancelled',
	'reversed',
] as const
export const LOYALTY_ADJUSTMENT_REASON_VALUES = [
	'goodwill',
	'correction',
	'service_recovery',
	'fraud',
	'other',
] as const
export const LOYALTY_ACTOR_KIND_VALUES = [
	'system',
	'operator',
	'customer',
	'station',
] as const
export const LOYALTY_CHANNEL_VALUES = ['web', 'pos', 'qr', 'native'] as const
export const LOYALTY_SOURCE_TYPE_VALUES = [
	'restaurant_order',
	'qr_tab',
	'pos_order',
] as const
export const LOYALTY_PURCHASE_STATE_VALUES = [
	'open',
	'completed',
	'review',
	'excluded',
] as const
export const LOYALTY_REDEMPTION_STATE_VALUES = [
	'reserved',
	'bound',
	'consumed',
	'released',
	'review',
	'restored',
] as const
export const LOYALTY_APPROVAL_STATUS_VALUES = [
	'pending',
	'approved',
	'declined',
	'expired',
	'cancelled',
] as const
export const LOYALTY_APPROVAL_METHOD_VALUES = ['wallet', 'otp'] as const
export const LOYALTY_OUTBOX_STATUS_VALUES = [
	'pending',
	'done',
	'failed',
] as const

// Drizzle's `enum` is a TypeScript type only. These checks put the same values
// in SQL, so a write that bypasses Drizzle cannot store an unknown one. NULL
// passes a check, so a nullable enum column stays nullable.
const oneOf = (column: AnySQLiteColumn, values: readonly string[]) =>
	sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(', '))})`

export type LoyaltyAllocationLine = {
	lineId: string
	discountMinor: number
	rewardUnits: number
}

export const loyaltyPrograms = sqliteTable(
	'loyalty_programs',
	{
		id: text('id').primaryKey(),
		status: text('status', { enum: LOYALTY_PROGRAM_STATUS_VALUES })
			.notNull()
			.default('draft'),
		// Optimistic concurrency: every save or status change bumps it.
		version: integer('version').notNull().default(1),
		// The program version in force now (`loyalty_program_versions.version`).
		currentVersion: integer('current_version').notNull(),
		currency: text('currency').notNull(),
		// First activation. From then on the currency cannot change (trigger).
		activatedAt: integer('activated_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		check('chk_loyalty_programs_singleton', sql`${table.id} = 'default'`),
		check(
			'chk_loyalty_programs_status',
			oneOf(table.status, LOYALTY_PROGRAM_STATUS_VALUES),
		),
	],
)

export const loyaltyProgramVersions = sqliteTable(
	'loyalty_program_versions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		programId: text('program_id')
			.notNull()
			.references(() => loyaltyPrograms.id),
		version: integer('version').notNull(),
		status: text('status', { enum: LOYALTY_PROGRAM_STATUS_VALUES }).notNull(),
		method: text('method', { enum: LOYALTY_EARNING_METHOD_VALUES }).notNull(),
		currency: text('currency').notNull(),
		// `LoyaltyProgramConfig` as saved: rule, minimum spend, time zone, terms.
		config: text('config', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		// Sales finishing at or after this instant earn under this version.
		effectiveAt: integer('effective_at').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		createdBy: text('created_by'),
	},
	(table) => [
		uniqueIndex('loyalty_program_versions_version').on(
			table.programId,
			table.version,
		),
		index('idx_loyalty_program_versions_effective').on(
			table.programId,
			table.effectiveAt,
		),
		check(
			'chk_loyalty_program_versions_status',
			oneOf(table.status, LOYALTY_PROGRAM_STATUS_VALUES),
		),
		check(
			'chk_loyalty_program_versions_method',
			oneOf(table.method, LOYALTY_EARNING_METHOD_VALUES),
		),
	],
)

export const loyaltyRewards = sqliteTable(
	'loyalty_rewards',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		status: text('status', { enum: LOYALTY_REWARD_STATUS_VALUES })
			.notNull()
			.default('active'),
		// The version in force now; doubles as the optimistic concurrency version.
		version: integer('version').notNull().default(1),
		kind: text('kind', { enum: LOYALTY_REWARD_KIND_VALUES }).notNull(),
		name: text('name').notNull(),
		pointsCost: integer('points_cost').notNull(),
		currency: text('currency').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_loyalty_rewards_status_cost').on(table.status, table.pointsCost),
		check('chk_loyalty_rewards_cost', sql`${table.pointsCost} >= 1`),
		check(
			'chk_loyalty_rewards_status',
			oneOf(table.status, LOYALTY_REWARD_STATUS_VALUES),
		),
		check(
			'chk_loyalty_rewards_kind',
			oneOf(table.kind, LOYALTY_REWARD_KIND_VALUES),
		),
	],
)

export const loyaltyRewardVersions = sqliteTable(
	'loyalty_reward_versions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		rewardId: text('reward_id')
			.notNull()
			.references(() => loyaltyRewards.id),
		version: integer('version').notNull(),
		status: text('status', { enum: LOYALTY_REWARD_STATUS_VALUES }).notNull(),
		currency: text('currency').notNull(),
		// `LoyaltyRewardDefinition` as saved.
		definition: text('definition', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		createdBy: text('created_by'),
	},
	(table) => [
		uniqueIndex('loyalty_reward_versions_version').on(
			table.rewardId,
			table.version,
		),
		check(
			'chk_loyalty_reward_versions_status',
			oneOf(table.status, LOYALTY_REWARD_STATUS_VALUES),
		),
	],
)

export const loyaltyMembers = sqliteTable(
	'loyalty_members',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Null once the person is erased. The row stays as the anonymous owner of
		// the ledger and can never be used again (trigger).
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		status: text('status', { enum: LOYALTY_MEMBER_STATUS_VALUES })
			.notNull()
			.default('active'),
		// The day the points account was opened (automatically, when a verified
		// customer is first linked to the program).
		createdAt: integer('created_at').notNull().default(nowMs),
		lastPurchaseAt: integer('last_purchase_at'),
		suspendedAt: integer('suspended_at'),
		erasedAt: integer('erased_at'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		imported: integer('imported', { mode: 'boolean' }).notNull().default(false),
		tierId: text('tier_id'),
		tierReviewAt: integer('tier_review_at'),
		tierGraceUntil: integer('tier_grace_until'),
		tierUpdatedAt: integer('tier_updated_at'),
	},
	(table) => [
		uniqueIndex('loyalty_members_customer_unique')
			.on(table.customerId)
			.where(sql`${table.customerId} is not null`),
		index('idx_loyalty_members_last_purchase').on(table.lastPurchaseAt),
		index('idx_loyalty_members_tier').on(table.tierId),
		index('idx_loyalty_members_tier_review').on(table.tierReviewAt),
		check(
			'chk_loyalty_members_status',
			oneOf(table.status, LOYALTY_MEMBER_STATUS_VALUES),
		),
	],
)

export const loyaltyBalances = sqliteTable(
	'loyalty_balances',
	{
		memberId: text('member_id')
			.primaryKey()
			.references(() => loyaltyMembers.id),
		// Sum of the member's ledger deltas; negative while the member owes points.
		points: integer('points').notNull().default(0),
		// Points held by redemptions that are reserved, bound or in review.
		reserved: integer('reserved').notNull().default(0),
		lifetimeEarned: integer('lifetime_earned').notNull().default(0),
		lifetimeRedeemed: integer('lifetime_redeemed').notNull().default(0),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		check('chk_loyalty_balances_reserved', sql`${table.reserved} >= 0`),
	],
)

// One row per order, QR tab or till sale a member is credited for. The source
// pair is unique, so a sale can never earn twice; a tab's rounds are never
// purchases of their own.
export const loyaltyPurchases = sqliteTable(
	'loyalty_purchases',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id),
		sourceType: text('source_type', {
			enum: LOYALTY_SOURCE_TYPE_VALUES,
		}).notNull(),
		sourceId: text('source_id').notNull(),
		channel: text('channel', { enum: LOYALTY_CHANNEL_VALUES }).notNull(),
		locationId: text('location_id'),
		currency: text('currency').notNull(),
		state: text('state', { enum: LOYALTY_PURCHASE_STATE_VALUES })
			.notNull()
			.default('open'),
		reviewReason: text('review_reason'),
		excludedReason: text('excluded_reason'),
		skipReason: text('skip_reason'),
		// The program version in force at `occurred_at`.
		programVersion: integer('program_version'),
		// When the sale finished (paid and complete).
		occurredAt: integer('occurred_at'),
		// Organization-local day of `occurred_at`, for one visit award per day.
		visitDate: text('visit_date'),
		visitAwarded: integer('visit_awarded', { mode: 'boolean' })
			.notNull()
			.default(false),
		// `LoyaltyPurchaseSnapshot`: lines with their catalog facts and net
		// merchandise, and what was paid. Catalog ids and amounts only.
		snapshot: text('snapshot', { mode: 'json' }).$type<
			Record<string, unknown>
		>(),
		eligibleMinor: integer('eligible_minor').notNull().default(0),
		totalPaidMinor: integer('total_paid_minor').notNull().default(0),
		// Everything the purchase earned, promotion bonus included.
		awardedPoints: integer('awarded_points').notNull().default(0),
		// The part of `awarded_points` that promotions gave (never above it, kept
		// in code), and which promotions: ids, names and points only, frozen when
		// the purchase settled so a later edit never changes a past award.
		bonusPoints: integer('bonus_points').notNull().default(0),
		appliedPromotions: text('applied_promotions', {
			mode: 'json',
		}).$type<Array<{ id: string; name: string; points: number }>>(),
		reversedPoints: integer('reversed_points').notNull().default(0),
		// Cumulative money returned; each refund recomputes from the total.
		refundedMinor: integer('refunded_minor').notNull().default(0),
		tierId: text('tier_id'),
		tierMultiplierBp: integer('tier_multiplier_bp').notNull().default(10_000),
		qualifyingPoints: integer('qualifying_points').notNull().default(0),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_purchases_source_unique').on(
			table.sourceType,
			table.sourceId,
		),
		uniqueIndex('loyalty_purchases_one_visit_per_day')
			.on(table.memberId, table.visitDate)
			.where(sql`${table.visitAwarded} = 1`),
		index('idx_loyalty_purchases_member_occurred').on(
			table.memberId,
			table.occurredAt,
		),
		index('idx_loyalty_purchases_state_updated').on(
			table.state,
			table.updatedAt,
		),
		index('idx_loyalty_purchases_occurred').on(table.occurredAt),
		index('idx_loyalty_purchases_state_occurred').on(
			table.state,
			table.occurredAt,
		),
		check(
			'chk_loyalty_purchases_points',
			sql`${table.awardedPoints} >= 0 AND ${table.reversedPoints} >= 0 AND ${table.reversedPoints} <= ${table.awardedPoints}`,
		),
		check(
			'chk_loyalty_purchases_money',
			sql`${table.eligibleMinor} >= 0 AND ${table.totalPaidMinor} >= 0 AND ${table.refundedMinor} >= 0`,
		),
		// The one-visit-per-day index ignores a NULL date, so a visit award
		// must carry the day it was awarded for.
		check(
			'chk_loyalty_purchases_visit_date',
			sql`${table.visitAwarded} = 0 or ${table.visitDate} is not null`,
		),
		check(
			'chk_loyalty_purchases_source_type',
			oneOf(table.sourceType, LOYALTY_SOURCE_TYPE_VALUES),
		),
		check(
			'chk_loyalty_purchases_channel',
			oneOf(table.channel, LOYALTY_CHANNEL_VALUES),
		),
		check(
			'chk_loyalty_purchases_state',
			oneOf(table.state, LOYALTY_PURCHASE_STATE_VALUES),
		),
	],
)

// Which loyalty journey triggers already fired for a member, so each fires once
// per crossing: `ref` is the reward id for the reward triggers (`state` flips to
// 'armed' when the member drops back below, and fires again on the next
// crossing) and the last purchase time for `loyalty_inactive` (one per quiet
// spell). Ids and timestamps only.
export const loyaltyJourneyEmissions = sqliteTable(
	'loyalty_journey_emissions',
	{
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id),
		trigger: text('trigger', {
			enum: [
				'loyalty_reward_available',
				'loyalty_near_reward',
				'loyalty_inactive',
			],
		}).notNull(),
		ref: text('ref').notNull(),
		state: text('state', { enum: ['fired', 'armed'] })
			.notNull()
			.default('fired'),
		emittedAt: integer('emitted_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.memberId, table.trigger, table.ref] }),
	],
)

// A reward being spent. Points are held (balance `reserved`) while reserved,
// bound or in review; consuming posts the `redeem` entry, a confirmed full
// refund posts `redeem_restore`. Transitions and the bound facts are enforced
// by triggers.
export const loyaltyRedemptions = sqliteTable(
	'loyalty_redemptions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id),
		rewardId: text('reward_id')
			.notNull()
			.references(() => loyaltyRewards.id),
		rewardVersion: integer('reward_version').notNull(),
		rewardName: text('reward_name').notNull(),
		// `LoyaltyRewardSnapshot` of the version used; never rewritten.
		rewardSnapshot: text('reward_snapshot', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		points: integer('points').notNull(),
		state: text('state', { enum: LOYALTY_REDEMPTION_STATE_VALUES })
			.notNull()
			.default('reserved'),
		reviewReason: text('review_reason'),
		releaseReason: text('release_reason'),
		channel: text('channel', { enum: LOYALTY_CHANNEL_VALUES }).notNull(),
		sourceType: text('source_type', { enum: LOYALTY_SOURCE_TYPE_VALUES }),
		sourceId: text('source_id'),
		locationId: text('location_id'),
		deviceId: text('device_id'),
		approvalId: text('approval_id'),
		currency: text('currency').notNull(),
		cartHash: text('cart_hash').notNull(),
		discountMinor: integer('discount_minor').notNull(),
		// How the discount splits over the cart lines (largest remainder).
		allocation: text('allocation', { mode: 'json' })
			.$type<LoyaltyAllocationLine[]>()
			.notNull(),
		targetLineId: text('target_line_id'),
		// An unbound hold may be released after this.
		expiresAt: integer('expires_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		boundAt: integer('bound_at'),
		consumedAt: integer('consumed_at'),
		releasedAt: integer('released_at'),
		restoredAt: integer('restored_at'),
		reviewAt: integer('review_at'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		// One reward per order, tab or sale.
		uniqueIndex('loyalty_redemptions_one_per_source')
			.on(table.sourceType, table.sourceId)
			.where(
				sql`${table.sourceId} is not null and ${table.state} <> 'released'`,
			),
		uniqueIndex('loyalty_redemptions_approval_unique')
			.on(table.approvalId)
			.where(sql`${table.approvalId} is not null`),
		index('idx_loyalty_redemptions_member_state').on(
			table.memberId,
			table.state,
		),
		index('idx_loyalty_redemptions_state_updated').on(
			table.state,
			table.updatedAt,
		),
		index('idx_loyalty_redemptions_state_expires').on(
			table.state,
			table.expiresAt,
		),
		index('idx_loyalty_redemptions_state_consumed').on(
			table.state,
			table.consumedAt,
		),
		index('idx_loyalty_redemptions_state_restored').on(
			table.state,
			table.restoredAt,
		),
		index('idx_loyalty_redemptions_state_released').on(
			table.state,
			table.releasedAt,
		),
		// Lookups by source that include released rows, which the partial
		// unique index above cannot serve.
		index('idx_loyalty_redemptions_source').on(
			table.sourceType,
			table.sourceId,
		),
		check('chk_loyalty_redemptions_points', sql`${table.points} >= 1`),
		check('chk_loyalty_redemptions_discount', sql`${table.discountMinor} >= 0`),
		check(
			'chk_loyalty_redemptions_bound_source',
			sql`${table.state} in ('reserved', 'released') or ${table.sourceId} is not null`,
		),
		check(
			'chk_loyalty_redemptions_state',
			oneOf(table.state, LOYALTY_REDEMPTION_STATE_VALUES),
		),
		check(
			'chk_loyalty_redemptions_channel',
			oneOf(table.channel, LOYALTY_CHANNEL_VALUES),
		),
		check(
			'chk_loyalty_redemptions_source_type',
			oneOf(table.sourceType, LOYALTY_SOURCE_TYPE_VALUES),
		),
	],
)

// The signed point deltas. Append-only (triggers): the only change allowed
// is erasure clearing an operator note.
export const loyaltyLedger = sqliteTable(
	'loyalty_ledger',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id),
		type: text('type', { enum: LOYALTY_LEDGER_TYPE_VALUES }).notNull(),
		delta: integer('delta').notNull(),
		// One fact, one entry: `earn:<purchase>`, `reverse:<purchase>:<refunded>`,
		// `redeem:<redemption>`, `restore:<redemption>`, `adjust:<member>:<key>`.
		eventKey: text('event_key').notNull(),
		purchaseId: text('purchase_id').references(() => loyaltyPurchases.id),
		redemptionId: text('redemption_id').references(() => loyaltyRedemptions.id),
		channel: text('channel', { enum: LOYALTY_CHANNEL_VALUES }),
		locationId: text('location_id'),
		programVersion: integer('program_version'),
		reason: text('reason', { enum: LOYALTY_ADJUSTMENT_REASON_VALUES }),
		note: text('note'),
		actorKind: text('actor_kind', {
			enum: LOYALTY_ACTOR_KIND_VALUES,
		}).notNull(),
		actorId: text('actor_id'),
		at: integer('at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_ledger_event_key_unique').on(table.eventKey),
		index('idx_loyalty_ledger_member_at').on(table.memberId, table.at),
		index('idx_loyalty_ledger_at').on(table.at),
		index('idx_loyalty_ledger_purchase').on(table.purchaseId),
		index('idx_loyalty_ledger_redemption').on(table.redemptionId),
		index('idx_loyalty_ledger_location_at').on(table.locationId, table.at),
		check(
			'chk_loyalty_ledger_delta_sign',
			sql`(${table.type} in ('earn', 'redeem_restore', 'welcome', 'referral') and ${table.delta} > 0) or (${table.type} in ('earn_reversal', 'redeem', 'welcome_reversal', 'expired', 'referral_reversal') and ${table.delta} < 0) or (${table.type} = 'adjust' and ${table.delta} <> 0)`,
		),
		check(
			'chk_loyalty_ledger_adjust_reason',
			sql`${table.type} <> 'adjust' or ${table.reason} is not null`,
		),
		check(
			'chk_loyalty_ledger_type',
			oneOf(table.type, LOYALTY_LEDGER_TYPE_VALUES),
		),
		check(
			'chk_loyalty_ledger_channel',
			oneOf(table.channel, LOYALTY_CHANNEL_VALUES),
		),
		check(
			'chk_loyalty_ledger_reason',
			oneOf(table.reason, LOYALTY_ADJUSTMENT_REASON_VALUES),
		),
		check(
			'chk_loyalty_ledger_actor_kind',
			oneOf(table.actorKind, LOYALTY_ACTOR_KIND_VALUES),
		),
	],
)

// Money an operator recorded as returned for a QR tab paid from the phone (no
// provider refund event reaches the region; an online order's refunds are
// `restaurant_order_refunds`). Append-only; erasure may clear the note.
export const loyaltyRefunds = sqliteTable(
	'loyalty_refunds',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		sourceType: text('source_type', {
			enum: ['restaurant_order', 'qr_tab'],
		}).notNull(),
		sourceId: text('source_id').notNull(),
		purchaseId: text('purchase_id').references(() => loyaltyPurchases.id),
		amountMinor: integer('amount_minor').notNull(),
		currency: text('currency').notNull(),
		full: integer('full', { mode: 'boolean' }).notNull().default(false),
		note: text('note'),
		actorId: text('actor_id'),
		idempotencyKey: text('idempotency_key').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_refunds_idempotency_unique').on(table.idempotencyKey),
		index('idx_loyalty_refunds_source').on(table.sourceType, table.sourceId),
		index('idx_loyalty_refunds_created').on(table.createdAt),
		check('chk_loyalty_refunds_amount', sql`${table.amountMinor} >= 0`),
		check(
			'chk_loyalty_refunds_source_type',
			oneOf(table.sourceType, ['restaurant_order', 'qr_tab']),
		),
	],
)

// A short-lived, single-use code a signed-in member shows at the till. It
// identifies the member and never authorizes spending.
export const loyaltyMemberCodes = sqliteTable(
	'loyalty_member_codes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id),
		codeHash: text('code_hash').notNull(),
		expiresAt: integer('expires_at').notNull(),
		usedAt: integer('used_at'),
		usedByDeviceId: text('used_by_device_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_member_codes_hash_unique').on(table.codeHash),
		index('idx_loyalty_member_codes_member').on(table.memberId),
		index('idx_loyalty_member_codes_expires').on(table.expiresAt),
	],
)

// What a till keeps after identifying a member online, so a sale it finishes
// offline later can still be credited. Opaque, one terminal, expires.
export const loyaltyMemberBindings = sqliteTable(
	'loyalty_member_bindings',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id),
		deviceId: text('device_id').notNull(),
		tokenHash: text('token_hash').notNull(),
		expiresAt: integer('expires_at').notNull(),
		revokedAt: integer('revoked_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_member_bindings_hash_unique').on(table.tokenHash),
		index('idx_loyalty_member_bindings_member').on(table.memberId),
		index('idx_loyalty_member_bindings_device').on(
			table.deviceId,
			table.expiresAt,
		),
	],
)

// A till's request to spend a member's points on one sale. Approved in the
// member's signed-in wallet or with a one-time code sent to their verified
// phone; approving reserves the points and binds them to the sale.
export const loyaltyApprovals = sqliteTable(
	'loyalty_approvals',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id),
		deviceId: text('device_id').notNull(),
		locationId: text('location_id'),
		// The till's order id the discount will be recorded on.
		saleId: text('sale_id').notNull(),
		rewardId: text('reward_id').notNull(),
		rewardVersion: integer('reward_version').notNull(),
		rewardName: text('reward_name').notNull(),
		pointsCost: integer('points_cost').notNull(),
		currency: text('currency').notNull(),
		discountMinor: integer('discount_minor').notNull(),
		allocation: text('allocation', { mode: 'json' })
			.$type<LoyaltyAllocationLine[]>()
			.notNull(),
		// The `LoyaltyCart` the till sent; the redemption binds to its hash.
		cart: text('cart', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		cartHash: text('cart_hash').notNull(),
		targetLineId: text('target_line_id'),
		status: text('status', { enum: LOYALTY_APPROVAL_STATUS_VALUES })
			.notNull()
			.default('pending'),
		method: text('method', { enum: LOYALTY_APPROVAL_METHOD_VALUES }),
		otpHash: text('otp_hash'),
		otpSentAt: integer('otp_sent_at'),
		otpAttempts: integer('otp_attempts').notNull().default(0),
		redemptionId: text('redemption_id'),
		expiresAt: integer('expires_at').notNull(),
		decidedAt: integer('decided_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_approvals_one_pending_per_sale')
			.on(table.saleId)
			.where(sql`${table.status} = 'pending'`),
		index('idx_loyalty_approvals_member_status').on(
			table.memberId,
			table.status,
		),
		index('idx_loyalty_approvals_expires').on(table.expiresAt),
		index('idx_loyalty_approvals_sale').on(table.saleId),
		index('idx_loyalty_approvals_status_updated').on(
			table.status,
			table.updatedAt,
		),
		check('chk_loyalty_approvals_points', sql`${table.pointsCost} >= 1`),
		check('chk_loyalty_approvals_discount', sql`${table.discountMinor} >= 0`),
		check(
			'chk_loyalty_approvals_status',
			oneOf(table.status, LOYALTY_APPROVAL_STATUS_VALUES),
		),
		check(
			'chk_loyalty_approvals_method',
			oneOf(table.method, LOYALTY_APPROVAL_METHOD_VALUES),
		),
	],
)

// Sources (orders, tabs, till sales) waiting to be reconciled. One row per
// source: queueing again resets it to pending, and the worker always reads
// the authoritative source, so repeated or out-of-order events coalesce.
export const loyaltyOutbox = sqliteTable(
	'loyalty_outbox',
	{
		sourceType: text('source_type', {
			enum: LOYALTY_SOURCE_TYPE_VALUES,
		}).notNull(),
		sourceId: text('source_id').notNull(),
		status: text('status', { enum: LOYALTY_OUTBOX_STATUS_VALUES })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull().default(nowMs),
		// An error code only, never a payload.
		lastError: text('last_error'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		doneAt: integer('done_at'),
		// A driver (tick, alarm, settle) reconciling the row holds it until
		// then, so overlapping drivers neither repeat the work nor both count
		// one failure.
		claimedUntil: integer('claimed_until'),
	},
	(table) => [
		primaryKey({ columns: [table.sourceType, table.sourceId] }),
		index('idx_loyalty_outbox_due').on(table.status, table.nextAttemptAt),
		check(
			'chk_loyalty_outbox_source_type',
			oneOf(table.sourceType, LOYALTY_SOURCE_TYPE_VALUES),
		),
		check(
			'chk_loyalty_outbox_status',
			oneOf(table.status, LOYALTY_OUTBOX_STATUS_VALUES),
		),
	],
)

export const loyaltyIdempotencyKeys = sqliteTable(
	'loyalty_idempotency_keys',
	{
		scope: text('scope').notNull(),
		key: text('key').notNull(),
		requestHash: text('request_hash').notNull(),
		statusCode: integer('status_code').notNull(),
		responseJson: text('response_json').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		expiresAt: integer('expires_at').notNull(),
		// The member the stored response is about (it can hold their name, phone
		// digits or an operator note); erasing the member deletes the row.
		memberId: text('member_id'),
	},
	(table) => [
		primaryKey({ columns: [table.scope, table.key] }),
		index('idx_loyalty_idempotency_keys_expires').on(table.expiresAt),
		index('idx_loyalty_idempotency_keys_member').on(table.memberId),
	],
)

export const loyaltyRateCounters = sqliteTable(
	'loyalty_rate_counters',
	{
		bucket: text('bucket').notNull(),
		subjectHash: text('subject_hash').notNull(),
		windowStart: integer('window_start').notNull(),
		count: integer('count').notNull().default(1),
	},
	(table) => [
		primaryKey({
			columns: [table.bucket, table.subjectHash, table.windowStart],
		}),
		index('idx_loyalty_rate_counters_window').on(table.windowStart),
	],
)

// Operator and system actions on the program (saves, reward changes, refunds,
// review decisions, member status). Ids and amounts, never customer data.
// Append-only; erasure may redact `changes`.
export const loyaltyAuditLog = sqliteTable(
	'loyalty_audit_log',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		at: integer('at').notNull().default(nowMs),
		actorKind: text('actor_kind', {
			enum: LOYALTY_ACTOR_KIND_VALUES,
		}).notNull(),
		actorId: text('actor_id'),
		locationId: text('location_id'),
		action: text('action').notNull(),
		entityType: text('entity_type').notNull(),
		entityId: text('entity_id').notNull(),
		changes: text('changes', { mode: 'json' }).$type<Record<string, unknown>>(),
	},
	(table) => [
		index('idx_loyalty_audit_log_at').on(table.at),
		index('idx_loyalty_audit_log_entity').on(table.entityType, table.entityId),
		check(
			'chk_loyalty_audit_log_actor_kind',
			oneOf(table.actorKind, LOYALTY_ACTOR_KIND_VALUES),
		),
	],
)

// Abuse-prevention record keyed by verified phone HMAC so re-joining after
// erasure or re-registering a phone never awards a second welcome bonus.
export const loyaltyWelcomeGrants = sqliteTable(
	'loyalty_welcome_grants',
	{
		phoneHash: text('phone_hash').primaryKey(),
		memberId: text('member_id'),
		purchaseId: text('purchase_id'),
		points: integer('points').notNull(),
		trigger: text('trigger', {
			enum: LOYALTY_WELCOME_TRIGGER_VALUES,
		}).notNull(),
		grantedAt: integer('granted_at').notNull().default(nowMs),
		reversedAt: integer('reversed_at'),
		reversedPurchaseId: text('reversed_purchase_id'),
	},
	(table) => [
		index('idx_loyalty_welcome_grants_member').on(table.memberId),
		index('idx_loyalty_welcome_grants_purchase').on(table.purchaseId),
		check('chk_loyalty_welcome_grants_points', sql`${table.points} >= 1`),
		check(
			'chk_loyalty_welcome_grants_trigger',
			oneOf(table.trigger, LOYALTY_WELCOME_TRIGGER_VALUES),
		),
	],
)

// Deduplicated loyalty notifications sent to members (expiry 30d/7d, expiry enabled,
// and pre-downgrade tier warnings). Deleted when a person is erased.
export const loyaltyNotices = sqliteTable(
	'loyalty_notices',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		memberId: text('member_id')
			.notNull()
			.references(() => loyaltyMembers.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: LOYALTY_NOTICE_KIND_VALUES }).notNull(),
		dedupeKey: text('dedupe_key').notNull(),
		channel: text('channel', { enum: LOYALTY_NOTICE_CHANNEL_VALUES }).notNull(),
		payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
		sentAt: integer('sent_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_notices_member_kind_dedupe').on(
			table.memberId,
			table.kind,
			table.dedupeKey,
		),
		index('idx_loyalty_notices_member').on(table.memberId),
		check(
			'chk_loyalty_notices_kind',
			oneOf(table.kind, LOYALTY_NOTICE_KIND_VALUES),
		),
		check(
			'chk_loyalty_notices_channel',
			oneOf(table.channel, LOYALTY_NOTICE_CHANNEL_VALUES),
		),
	],
)

// Unique share code per active loyalty member for the unified referral program.
export const loyaltyReferralCodes = sqliteTable(
	'loyalty_referral_codes',
	{
		memberId: text('member_id')
			.primaryKey()
			.references(() => loyaltyMembers.id, { onDelete: 'cascade' }),
		code: text('code').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [uniqueIndex('loyalty_referral_codes_code_unique').on(table.code)],
)

// Refer-a-friend claims and lifecycle states (link or code checkout).
export const loyaltyReferrals = sqliteTable(
	'loyalty_referrals',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		referrerMemberId: text('referrer_member_id').references(
			() => loyaltyMembers.id,
			{ onDelete: 'set null' },
		),
		referralCode: text('referral_code').notNull(),
		friendCustomerId: text('friend_customer_id').references(
			() => customers.id,
			{ onDelete: 'set null' },
		),
		friendMemberId: text('friend_member_id').references(
			() => loyaltyMembers.id,
			{ onDelete: 'set null' },
		),
		friendPhoneHash: text('friend_phone_hash').notNull(),
		deviceHash: text('device_hash'),
		issuedDiscountCodeId: text('issued_discount_code_id'),
		orderId: text('order_id'),
		status: text('status', { enum: LOYALTY_REFERRAL_STATUS_VALUES })
			.notNull()
			.default('claimed'),
		referrerPoints: integer('referrer_points').notNull().default(0),
		friendPoints: integer('friend_points').notNull().default(0),
		friendDiscountMinor: integer('friend_discount_minor').notNull().default(0),
		holdUntil: integer('hold_until'),
		creditedAt: integer('credited_at'),
		reversedAt: integer('reversed_at'),
		cancelledReason: text('cancelled_reason'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('loyalty_referrals_order_unique')
			.on(table.orderId)
			.where(sql`${table.orderId} is not null`),
		uniqueIndex('loyalty_referrals_friend_phone_active')
			.on(table.friendPhoneHash)
			.where(sql`${table.status} <> 'cancelled'`),
		index('idx_loyalty_referrals_referrer_status').on(
			table.referrerMemberId,
			table.status,
			table.createdAt,
		),
		index('idx_loyalty_referrals_friend_phone').on(table.friendPhoneHash),
		index('idx_loyalty_referrals_friend_customer').on(table.friendCustomerId),
		index('idx_loyalty_referrals_device').on(table.deviceHash),
		index('idx_loyalty_referrals_status_hold').on(
			table.status,
			table.holdUntil,
		),
		index('idx_loyalty_referrals_discount_code').on(table.issuedDiscountCodeId),
		check(
			'chk_loyalty_referrals_status',
			oneOf(table.status, LOYALTY_REFERRAL_STATUS_VALUES),
		),
	],
)
// ==========================================
// 13. INFERRED TYPES
// ==========================================
export type Customer = typeof customers.$inferSelect
export type NewCustomer = typeof customers.$inferInsert

export type MarketingJourney = typeof marketingJourneys.$inferSelect
export type NewMarketingJourney = typeof marketingJourneys.$inferInsert

export type JourneyRun = typeof journeyRuns.$inferSelect
export type NewJourneyRun = typeof journeyRuns.$inferInsert

export type JourneyStepExecution = typeof journeyStepExecutions.$inferSelect
export type NewJourneyStepExecution = typeof journeyStepExecutions.$inferInsert

export type MarketingCampaign = typeof marketingCampaigns.$inferSelect
export type NewMarketingCampaign = typeof marketingCampaigns.$inferInsert

export type MarketingMessage = typeof marketingMessages.$inferSelect
export type NewMarketingMessage = typeof marketingMessages.$inferInsert

export type CustomerSubscription = typeof customerSubscriptions.$inferSelect
export type NewCustomerSubscription = typeof customerSubscriptions.$inferInsert

export type ShopOrder = typeof shopOrders.$inferSelect
export type NewShopOrder = typeof shopOrders.$inferInsert

export type CustomerPaymentMethod = typeof customerPaymentMethods.$inferSelect
export type NewCustomerPaymentMethod =
	typeof customerPaymentMethods.$inferInsert
export type WebsiteForm = typeof websiteForms.$inferSelect
export type SiteEventsDailyRow = typeof siteEventsDaily.$inferSelect
export type WebsiteFormSubmission = typeof websiteFormSubmissions.$inferSelect

export type RestaurantOrder = typeof restaurantOrders.$inferSelect
export type NewRestaurantOrder = typeof restaurantOrders.$inferInsert
export type RestaurantOrderRevision =
	typeof restaurantOrderRevisions.$inferSelect
export type NewRestaurantOrderRevision =
	typeof restaurantOrderRevisions.$inferInsert
export type RestaurantOrderRefund = typeof restaurantOrderRefunds.$inferSelect
export type CateringQuote = typeof cateringQuotes.$inferSelect
export type NewCateringQuote = typeof cateringQuotes.$inferInsert
export type CateringPayment = typeof cateringPayments.$inferSelect
export type QrTabRefund = typeof qrTabRefunds.$inferSelect
export type RestaurantOrderReservation =
	typeof restaurantOrderReservations.$inferSelect
export type NewRestaurantOrderReservation =
	typeof restaurantOrderReservations.$inferInsert
export type VoiceCall = typeof voiceCalls.$inferSelect
export type VoiceLinkHandoff = typeof voiceLinkHandoffs.$inferSelect
export type VoiceCallRequest = typeof voiceCallRequests.$inferSelect
export type VoiceSmsSend = typeof voiceSmsSends.$inferSelect
export type VoiceRecordingDeletion = typeof voiceRecordingDeletions.$inferSelect
export type VoiceLineVerification = typeof voiceLineVerifications.$inferSelect

export type StaffMember = typeof staffMembers.$inferSelect
export type StaffAnnouncement = typeof staffAnnouncements.$inferSelect
export type StaffAnnouncementRead = typeof staffAnnouncementReads.$inferSelect
export type TimeCorrectionRequest = typeof timeCorrectionRequests.$inferSelect
export type StaffHourLimitsRow = typeof staffHourLimits.$inferSelect
export type NewStaffMember = typeof staffMembers.$inferInsert
export type StaffPrivate = typeof staffPrivate.$inferSelect
export type StaffPosition = typeof staffPositions.$inferSelect
export type StaffScopeAssignment = typeof staffScopeAssignments.$inferSelect
export type StaffJob = typeof staffJobs.$inferSelect
export type StaffNote = typeof staffNotes.$inferSelect
export type StaffingSettings = typeof staffingSettings.$inferSelect
export type StaffAuditLogEntry = typeof staffAuditLog.$inferSelect
export type NewStaffAuditLogEntry = typeof staffAuditLog.$inferInsert

export type LaborPolicyRow = typeof laborPolicies.$inferSelect
export type PosDevice = typeof posDevices.$inferSelect
export type PosTerminalProfile = typeof posTerminalProfiles.$inferSelect
export type PosDeviceHeartbeat = typeof posDeviceHeartbeats.$inferSelect
export type PosPairingCode = typeof posPairingCodes.$inferSelect
export type PosOrderRow = typeof posOrders.$inferSelect
export type PosPaymentRow = typeof posPayments.$inferSelect
export type PosPinAttempt = typeof posPinAttempts.$inferSelect
export type PosManager = typeof posManagers.$inferSelect
export type PosOrderRevision = typeof posOrderRevisions.$inferSelect
export type PosHeldUpload = typeof posHeldUploads.$inferSelect
export type PosFiscalDocumentRow = typeof posFiscalDocuments.$inferSelect
export type PosShiftRow = typeof posShifts.$inferSelect
export type PosZatcaSettingsRow = typeof posZatcaSettings.$inferSelect
export type PosZatcaUnitRow = typeof posZatcaUnits.$inferSelect
export type PosZatcaSubmissionRow = typeof posZatcaSubmissions.$inferSelect
export type PosCashMovementRow = typeof posCashMovements.$inferSelect
export type KioskDevice = typeof kioskDevices.$inferSelect
export type KioskPairingCode = typeof kioskPairingCodes.$inferSelect
export type KioskAttempt = typeof kioskAttempts.$inferSelect
export type TimeEntry = typeof timeEntries.$inferSelect
export type TimeBreakRow = typeof timeBreaks.$inferSelect
export type TimePunch = typeof timePunches.$inferSelect
export type TimeEntryEdit = typeof timeEntryEdits.$inferSelect
export type TimesheetPeriod = typeof timesheetPeriods.$inferSelect
export type NotificationOutboxRow = typeof notificationOutbox.$inferSelect

export type ScheduleSettingsRow = typeof scheduleSettings.$inferSelect
export type ScheduleWeekRow = typeof scheduleWeeks.$inferSelect
export type ShiftRow = typeof shifts.$inferSelect
export type NewShiftRow = typeof shifts.$inferInsert
export type SchedulePublicationRow = typeof schedulePublications.$inferSelect
export type ScheduleLinkRow = typeof scheduleLinks.$inferSelect
export type ShiftTemplateRow = typeof shiftTemplates.$inferSelect
export type StaffAvailabilityRow = typeof staffAvailability.$inferSelect
export type TimeOffRequestRow = typeof timeOffRequests.$inferSelect
export type ShiftRequestRow = typeof shiftRequests.$inferSelect

export type VoiceCallActionRow = typeof voiceCallActions.$inferSelect
export type LaborScopeSettingsRow = typeof laborScopeSettings.$inferSelect
export type SalesManualEntryRow = typeof salesManualEntries.$inferSelect
export type TipPoolSettingsRow = typeof tipPoolSettings.$inferSelect

export type HiringApplicationRow = typeof hiringApplications.$inferSelect
export type NewHiringApplicationRow = typeof hiringApplications.$inferInsert
export type HiringNoteRow = typeof hiringNotes.$inferSelect
export type HiringInterviewRow = typeof hiringInterviews.$inferSelect
export type HiringEventRow = typeof hiringEvents.$inferSelect
export type OnboardingTaskRow = typeof onboardingTasks.$inferSelect
export type OnboardingTemplateRow = typeof onboardingTemplates.$inferSelect
export type OnboardingTemplateTaskRow =
	typeof onboardingTemplateTasks.$inferSelect
export type StaffCertificateRow = typeof staffCertificates.$inferSelect

export type RsvLocationSettingsRow = typeof rsvLocationSettings.$inferSelect
export type NewRsvLocationSettingsRow = typeof rsvLocationSettings.$inferInsert
export type RsvAreaRow = typeof rsvAreas.$inferSelect
export type NewRsvAreaRow = typeof rsvAreas.$inferInsert
export type RsvTableRow = typeof rsvTables.$inferSelect
export type NewRsvTableRow = typeof rsvTables.$inferInsert
export type RsvTableComboRow = typeof rsvTableCombos.$inferSelect
export type NewRsvTableComboRow = typeof rsvTableCombos.$inferInsert
export type RsvTableComboMemberRow = typeof rsvTableComboMembers.$inferSelect
export type NewRsvTableComboMemberRow = typeof rsvTableComboMembers.$inferInsert
export type RsvFloorElementRow = typeof rsvFloorElements.$inferSelect
export type NewRsvFloorElementRow = typeof rsvFloorElements.$inferInsert
export type RsvServiceRow = typeof rsvServices.$inferSelect
export type NewRsvServiceRow = typeof rsvServices.$inferInsert
export type RsvServiceAvailabilityRow =
	typeof rsvServiceAvailability.$inferSelect
export type NewRsvServiceAvailabilityRow =
	typeof rsvServiceAvailability.$inferInsert
export type RsvTurnTimeRow = typeof rsvTurnTimes.$inferSelect
export type NewRsvTurnTimeRow = typeof rsvTurnTimes.$inferInsert
export type RsvPacingRuleRow = typeof rsvPacingRules.$inferSelect
export type NewRsvPacingRuleRow = typeof rsvPacingRules.$inferInsert
export type RsvSpecialDayRow = typeof rsvSpecialDays.$inferSelect
export type NewRsvSpecialDayRow = typeof rsvSpecialDays.$inferInsert
export type RsvBlockRow = typeof rsvBlocks.$inferSelect
export type NewRsvBlockRow = typeof rsvBlocks.$inferInsert
export type RsvPolicyRow = typeof rsvPolicies.$inferSelect
export type NewRsvPolicyRow = typeof rsvPolicies.$inferInsert
export type RsvSectionLayoutRow = typeof rsvSectionLayouts.$inferSelect
export type NewRsvSectionLayoutRow = typeof rsvSectionLayouts.$inferInsert
export type RsvSectionRow = typeof rsvSections.$inferSelect
export type NewRsvSectionRow = typeof rsvSections.$inferInsert
export type RsvSectionTableRow = typeof rsvSectionTables.$inferSelect
export type NewRsvSectionTableRow = typeof rsvSectionTables.$inferInsert
export type RsvSectionAssignmentRow = typeof rsvSectionAssignments.$inferSelect
export type NewRsvSectionAssignmentRow =
	typeof rsvSectionAssignments.$inferInsert
export type RsvMessageTextRow = typeof rsvMessageTexts.$inferSelect
export type NewRsvMessageTextRow = typeof rsvMessageTexts.$inferInsert
export type RsvExperienceRow = typeof rsvExperiences.$inferSelect
export type NewRsvExperienceRow = typeof rsvExperiences.$inferInsert
export type RsvExperienceScheduleRow =
	typeof rsvExperienceSchedules.$inferSelect
export type NewRsvExperienceScheduleRow =
	typeof rsvExperienceSchedules.$inferInsert
export type RsvGuestRow = typeof rsvGuests.$inferSelect
export type NewRsvGuestRow = typeof rsvGuests.$inferInsert
export type RsvTagRow = typeof rsvTags.$inferSelect
export type NewRsvTagRow = typeof rsvTags.$inferInsert
export type RsvGuestTagRow = typeof rsvGuestTags.$inferSelect
export type NewRsvGuestTagRow = typeof rsvGuestTags.$inferInsert
export type RsvGuestNoteRow = typeof rsvGuestNotes.$inferSelect
export type NewRsvGuestNoteRow = typeof rsvGuestNotes.$inferInsert
export type RsvGuestMergeRow = typeof rsvGuestMerges.$inferSelect
export type NewRsvGuestMergeRow = typeof rsvGuestMerges.$inferInsert
export type RsvReservationRow = typeof rsvReservations.$inferSelect
export type NewRsvReservationRow = typeof rsvReservations.$inferInsert
export type RsvReservationTagRow = typeof rsvReservationTags.$inferSelect
export type NewRsvReservationTagRow = typeof rsvReservationTags.$inferInsert
export type RsvHoldRow = typeof rsvHolds.$inferSelect
export type NewRsvHoldRow = typeof rsvHolds.$inferInsert
export type RsvTableOccupancyRow = typeof rsvTableOccupancies.$inferSelect
export type NewRsvTableOccupancyRow = typeof rsvTableOccupancies.$inferInsert
export type RsvReservationEventRow = typeof rsvReservationEvents.$inferSelect
export type NewRsvReservationEventRow = typeof rsvReservationEvents.$inferInsert
export type RsvServiceNoteRow = typeof rsvServiceNotes.$inferSelect
export type NewRsvServiceNoteRow = typeof rsvServiceNotes.$inferInsert
export type RsvWaitlistEntryRow = typeof rsvWaitlistEntries.$inferSelect
export type NewRsvWaitlistEntryRow = typeof rsvWaitlistEntries.$inferInsert
export type RsvNotifyRequestRow = typeof rsvNotifyRequests.$inferSelect
export type NewRsvNotifyRequestRow = typeof rsvNotifyRequests.$inferInsert
export type RsvMessageRow = typeof rsvMessages.$inferSelect
export type NewRsvMessageRow = typeof rsvMessages.$inferInsert
export type RsvPaymentRow = typeof rsvPayments.$inferSelect
export type NewRsvPaymentRow = typeof rsvPayments.$inferInsert
export type RsvOutboxRow = typeof rsvOutbox.$inferSelect
export type NewRsvOutboxRow = typeof rsvOutbox.$inferInsert
export type RsvJourneyEmissionRow = typeof rsvJourneyEmissions.$inferSelect
export type NewRsvJourneyEmissionRow = typeof rsvJourneyEmissions.$inferInsert
export type RsvIdempotencyKeyRow = typeof rsvIdempotencyKeys.$inferSelect
export type NewRsvIdempotencyKeyRow = typeof rsvIdempotencyKeys.$inferInsert
export type RsvDayVersionRow = typeof rsvDayVersions.$inferSelect
export type NewRsvDayVersionRow = typeof rsvDayVersions.$inferInsert
export type RsvRateCounterRow = typeof rsvRateCounters.$inferSelect
export type NewRsvRateCounterRow = typeof rsvRateCounters.$inferInsert
export type RsvAuditLogRow = typeof rsvAuditLog.$inferSelect
export type NewRsvAuditLogRow = typeof rsvAuditLog.$inferInsert
export type QrTableRow = typeof qrTables.$inferSelect
export type NewQrTableRow = typeof qrTables.$inferInsert
export type QrTabRow = typeof qrTabs.$inferSelect
export type NewQrTabRow = typeof qrTabs.$inferInsert
export type QrSettingsRow = typeof qrSettings.$inferSelect

export type LoyaltyProgramRow = typeof loyaltyPrograms.$inferSelect
export type LoyaltyProgramVersionRow =
	typeof loyaltyProgramVersions.$inferSelect
export type LoyaltyRewardRow = typeof loyaltyRewards.$inferSelect
export type LoyaltyRewardVersionRow = typeof loyaltyRewardVersions.$inferSelect
export type LoyaltyMemberRow = typeof loyaltyMembers.$inferSelect
export type LoyaltyBalanceRow = typeof loyaltyBalances.$inferSelect
export type LoyaltyPurchaseRow = typeof loyaltyPurchases.$inferSelect
export type LoyaltyJourneyEmissionRow =
	typeof loyaltyJourneyEmissions.$inferSelect
export type NewLoyaltyPurchaseRow = typeof loyaltyPurchases.$inferInsert
export type LoyaltyRedemptionRow = typeof loyaltyRedemptions.$inferSelect
export type NewLoyaltyRedemptionRow = typeof loyaltyRedemptions.$inferInsert
export type LoyaltyLedgerRow = typeof loyaltyLedger.$inferSelect
export type NewLoyaltyLedgerRow = typeof loyaltyLedger.$inferInsert
export type LoyaltyRefundRow = typeof loyaltyRefunds.$inferSelect
export type LoyaltyMemberCodeRow = typeof loyaltyMemberCodes.$inferSelect
export type LoyaltyMemberBindingRow = typeof loyaltyMemberBindings.$inferSelect
export type LoyaltyApprovalRow = typeof loyaltyApprovals.$inferSelect
export type LoyaltyOutboxRow = typeof loyaltyOutbox.$inferSelect
export type LoyaltyAuditLogRow = typeof loyaltyAuditLog.$inferSelect

// ==========================================
// DISCOUNTS AND COUPONS (migration 0026_discounts)
// Definitions live in the control plane (App D1); only usage lives here.
// ==========================================

export const DISCOUNT_REDEMPTION_STATE_VALUES = [
	'reserved',
	'consumed',
	'released',
	'refunded',
] as const
export const DISCOUNT_SOURCE_TYPE_VALUES = ['order', 'tab', 'pos'] as const

export type DiscountRedemptionAllocationLine = {
	lineId: string
	amountMinor: number
	units: number
}

// One row per discount applied to an order. It counts toward a discount's
// limits while `reserved` or `consumed`. The snapshot, amounts and allocation
// never change; erasing a person clears `customer_id` and keeps the amounts.
export const discountRedemptions = sqliteTable(
	'discount_redemptions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		discountId: text('discount_id').notNull(),
		discountVersion: integer('discount_version').notNull(),
		codeId: text('code_id'),
		normalizedCode: text('normalized_code'),
		sourceType: text('source_type', {
			enum: DISCOUNT_SOURCE_TYPE_VALUES,
		}).notNull(),
		sourceId: text('source_id').notNull(),
		customerId: text('customer_id'),
		state: text('state', { enum: DISCOUNT_REDEMPTION_STATE_VALUES })
			.notNull()
			.default('reserved'),
		amountMinor: integer('amount_minor').notNull(),
		deliveryAmountMinor: integer('delivery_amount_minor').notNull().default(0),
		allocation: text('allocation', { mode: 'json' })
			.$type<DiscountRedemptionAllocationLine[]>()
			.notNull(),
		// A frozen copy of the discount's rules when it applied.
		snapshot: text('snapshot', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		// Calendar keys in the location's time zone, for per-customer limits.
		localDay: text('local_day').notNull(),
		localWeek: text('local_week').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('discount_redemptions_one_per_source').on(
			table.sourceType,
			table.sourceId,
			table.discountId,
		),
		index('idx_discount_redemptions_discount_state').on(
			table.discountId,
			table.state,
		),
		index('idx_discount_redemptions_discount_customer_state').on(
			table.discountId,
			table.customerId,
			table.state,
		),
		index('idx_discount_redemptions_code_state').on(table.codeId, table.state),
		index('idx_discount_redemptions_source').on(
			table.sourceType,
			table.sourceId,
		),
		index('idx_discount_redemptions_customer').on(table.customerId),
		check(
			'chk_discount_redemptions_state',
			oneOf(table.state, DISCOUNT_REDEMPTION_STATE_VALUES),
		),
		check(
			'chk_discount_redemptions_amounts',
			sql`${table.amountMinor} >= 0 and ${table.deliveryAmountMinor} >= 0`,
		),
		check(
			'chk_discount_redemptions_source_type',
			oneOf(table.sourceType, DISCOUNT_SOURCE_TYPE_VALUES),
		),
		check(
			'chk_discount_redemptions_json',
			sql`json_valid(${table.allocation}) and json_valid(${table.snapshot})`,
		),
	],
)

export const DISCOUNT_ISSUED_SOURCE_TYPE_VALUES = [
	'campaign',
	'journey',
	'loyalty_referral',
	// A credit given to settle a guest's order problem (#191, migration 0077).
	'order_problem',
] as const

// Single-use coupon codes minted for one recipient of a marketing message (a
// broadcast or an automation step), so `{{couponCode}}` can be unique per
// person. The discount itself lives in the control plane; this row only links
// a code to it. A code is used up while a redemption of it (`code_id` = this
// id) is reserved or consumed. One row per message and recipient, so a retried
// send reuses its code. Erasing a person clears `customer_id`.
export const discountIssuedCodes = sqliteTable(
	'discount_issued_codes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		discountId: text('discount_id').notNull(),
		code: text('code').notNull(),
		normalizedCode: text('normalized_code').notNull(),
		sourceType: text('source_type', {
			enum: DISCOUNT_ISSUED_SOURCE_TYPE_VALUES,
		}).notNull(),
		sourceId: text('source_id').notNull(),
		customerId: text('customer_id'),
		expiresAt: integer('expires_at').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('discount_issued_codes_normalized').on(table.normalizedCode),
		uniqueIndex('discount_issued_codes_one_per_recipient').on(
			table.sourceType,
			table.sourceId,
			table.customerId,
		),
		index('idx_discount_issued_codes_discount').on(table.discountId),
		index('idx_discount_issued_codes_customer').on(table.customerId),
		check(
			'chk_discount_issued_codes_source_type',
			oneOf(table.sourceType, DISCOUNT_ISSUED_SOURCE_TYPE_VALUES),
		),
	],
)

// Durable rate counters for coupon-code attempts, keyed by an HMAC of the
// subject (an address, or the organization), like `loyalty_rate_counters`.
export const discountCodeAttempts = sqliteTable(
	'discount_code_attempts',
	{
		bucket: text('bucket').notNull(),
		subjectHash: text('subject_hash').notNull(),
		windowStart: integer('window_start').notNull(),
		count: integer('count').notNull().default(1),
	},
	(table) => [
		primaryKey({
			columns: [table.bucket, table.subjectHash, table.windowStart],
		}),
		index('idx_discount_code_attempts_window').on(table.windowStart),
	],
)

// ==========================================
// GIFT CARDS (migration 0047_gift_cards)
// A card is a ledger: the balance is the sum of its `gift_card_ledger` rows,
// never a stored number. Codes are HMACs; only the last four characters are
// readable. Purchaser and recipient details are PII and live only here.
// ==========================================

export const GIFT_CARD_PAYMENT_STATUS_VALUES = [
	'not_required',
	'unpaid',
	'pending',
	'paid',
	'failed',
	'expired',
	'review',
] as const

export const giftCardBatches = sqliteTable(
	'gift_card_batches',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Stock is counted per location only; an activated card works everywhere.
		locationId: text('location_id').notNull(),
		count: integer('count').notNull(),
		// The Print shop order the numbers were printed for (an id, never a number).
		printOrderRef: text('print_order_ref'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_gift_card_batches_location').on(table.locationId),
		check(
			'chk_gift_card_batches_count',
			sql`${table.count} between 1 and 1000`,
		),
	],
)

export const giftCardImportRuns = sqliteTable(
	'gift_card_import_runs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		actorId: text('actor_id'),
		actorName: text('actor_name'),
		status: text('status', {
			enum: ['running', 'finished', 'failed'],
		})
			.notNull()
			.default('running'),
		// Counts only: imported, skipped, reissued, failed.
		counts: text('counts').notNull().default('{}'),
		totalMinor: integer('total_minor').notNull().default(0),
		createdAt: integer('created_at').notNull().default(nowMs),
		finishedAt: integer('finished_at'),
	},
	(table) => [
		check('chk_gift_card_import_runs_json', sql`json_valid(${table.counts})`),
	],
)

export const giftCards = sqliteTable(
	'gift_cards',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// HMAC of the normalized Menuza code. Null only for an imported card that
		// keeps just its original number.
		codeHash: text('code_hash'),
		last4: text('last4').notNull(),
		// HMAC of an original card number from another system (16-32 digits).
		externalNumberHash: text('external_number_hash'),
		externalLast4: text('external_last4'),
		currency: text('currency').notNull(),
		status: text('status', { enum: GIFT_CARD_STATUSES }).notNull(),
		source: text('source', { enum: GIFT_CARD_SOURCES }).notNull(),
		expiresAt: integer('expires_at'),
		// The selling location (reports); an activated card works everywhere.
		locationId: text('location_id'),
		batchId: text('batch_id').references(() => giftCardBatches.id),
		batchSeq: integer('batch_seq'),
		designKey: text('design_key'),
		purchaserCustomerId: text('purchaser_customer_id').references(
			() => customers.id,
			{ onDelete: 'set null' },
		),
		purchaserName: text('purchaser_name'),
		purchaserEmail: text('purchaser_email'),
		recipientName: text('recipient_name'),
		recipientEmail: text('recipient_email'),
		senderName: text('sender_name'),
		message: text('message'),
		sendToSelf: integer('send_to_self', { mode: 'boolean' })
			.notNull()
			.default(false),
		// The code, sealed with a key derived from the node secret, kept only
		// until the recipient email has gone out (an online purchase), then
		// cleared: afterwards only the hash and the last four remain.
		sealedCode: text('sealed_code'),
		// The language of the emails to the buyer and the recipient.
		locale: text('locale'),
		deliverAt: integer('deliver_at'),
		deliveredAt: integer('delivered_at'),
		receiptSentAt: integer('receipt_sent_at'),
		deliveryAttempts: integer('delivery_attempts').notNull().default(0),
		// Saved to a guest's account (a convenience, never a lock).
		holderCustomerId: text('holder_customer_id').references(
			() => customers.id,
			{ onDelete: 'set null' },
		),
		heldAt: integer('held_at'),
		// Fraud holds (#218): `held` until `hold_until` or a review; `frozen` by a dispute.
		holdUntil: integer('hold_until'),
		holdReason: text('hold_reason', { enum: GIFT_CARD_HOLD_REASONS }),
		frozenAt: integer('frozen_at'),
		freezeReason: text('freeze_reason'),
		// The hosted purchase (online): value, own-line fee, provider state.
		purchaseAmountMinor: integer('purchase_amount_minor'),
		feeMinor: integer('fee_minor').notNull().default(0),
		paymentStatus: text('payment_status', {
			enum: GIFT_CARD_PAYMENT_STATUS_VALUES,
		})
			.notNull()
			.default('not_required'),
		paymentProcessor: text('payment_processor', {
			enum: ['connect', 'checkout'],
		}),
		paymentSessionId: text('payment_session_id'),
		paymentId: text('payment_id'),
		paymentEventAt: integer('payment_event_at'),
		paymentHoldExpiresAt: integer('payment_hold_expires_at'),
		paidAt: integer('paid_at'),
		activatedAt: integer('activated_at'),
		lastUsedAt: integer('last_used_at'),
		importRunId: text('import_run_id').references(() => giftCardImportRuns.id),
		erasedAt: integer('erased_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('gift_cards_code_hash_unique').on(table.codeHash),
		uniqueIndex('gift_cards_external_hash_unique').on(table.externalNumberHash),
		uniqueIndex('gift_cards_batch_seq_unique').on(
			table.batchId,
			table.batchSeq,
		),
		index('idx_gift_cards_status').on(table.status),
		index('idx_gift_cards_location').on(table.locationId),
		index('idx_gift_cards_holder').on(table.holderCustomerId),
		index('idx_gift_cards_purchaser').on(table.purchaserCustomerId),
		index('idx_gift_cards_deliver').on(table.deliverAt),
		index('idx_gift_cards_hold_until').on(table.holdUntil),
		index('idx_gift_cards_created').on(table.createdAt),
		check('chk_gift_cards_status', oneOf(table.status, GIFT_CARD_STATUSES)),
		check('chk_gift_cards_source', oneOf(table.source, GIFT_CARD_SOURCES)),
		check(
			'chk_gift_cards_number',
			sql`${table.codeHash} is not null or ${table.externalNumberHash} is not null`,
		),
		check('chk_gift_cards_fee', sql`${table.feeMinor} >= 0`),
		check(
			'chk_gift_cards_payment_status',
			oneOf(table.paymentStatus, GIFT_CARD_PAYMENT_STATUS_VALUES),
		),
	],
)

// One row per money fact. Append-only (triggers): the only change allowed is
// erasure clearing the operator note.
export const giftCardLedger = sqliteTable(
	'gift_card_ledger',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		cardId: text('card_id')
			.notNull()
			.references(() => giftCards.id),
		kind: text('kind', { enum: GIFT_CARD_LEDGER_KINDS }).notNull(),
		// Signed: money in is positive, money out is negative.
		amountMinor: integer('amount_minor').notNull(),
		sourceType: text('source_type', {
			enum: GIFT_CARD_SOURCE_TYPES,
		}).notNull(),
		sourceId: text('source_id'),
		channel: text('channel', { enum: GIFT_CARD_CHANNELS }).notNull(),
		// Where it happened: the selling location for money in, the place it was
		// spent for money out (the settlement report reads these).
		locationId: text('location_id'),
		actorId: text('actor_id'),
		actorName: text('actor_name'),
		reason: text('reason'),
		note: text('note'),
		// A refund points at the redemption it gives back.
		refEntryId: text('ref_entry_id'),
		idempotencyKey: text('idempotency_key').notNull(),
		at: integer('at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('gift_card_ledger_idempotency_unique').on(table.idempotencyKey),
		index('idx_gift_card_ledger_card_at').on(table.cardId, table.at),
		index('idx_gift_card_ledger_source').on(table.sourceType, table.sourceId),
		index('idx_gift_card_ledger_location_at').on(table.locationId, table.at),
		index('idx_gift_card_ledger_kind_at').on(table.kind, table.at),
		check(
			'chk_gift_card_ledger_kind',
			oneOf(table.kind, GIFT_CARD_LEDGER_KINDS),
		),
		check(
			'chk_gift_card_ledger_channel',
			oneOf(table.channel, GIFT_CARD_CHANNELS),
		),
		check(
			'chk_gift_card_ledger_source_type',
			oneOf(table.sourceType, GIFT_CARD_SOURCE_TYPES),
		),
		check(
			'chk_gift_card_ledger_sign',
			sql`(${table.kind} in ('issue', 'top_up', 'refund') and ${table.amountMinor} > 0) or (${table.kind} = 'import' and ${table.amountMinor} >= 0) or (${table.kind} in ('redeem', 'void', 'dispute_removal') and ${table.amountMinor} < 0) or (${table.kind} = 'adjust' and ${table.amountMinor} <> 0) or (${table.kind} = 'event' and ${table.amountMinor} = 0)`,
		),
		check(
			'chk_gift_card_ledger_adjust_reason',
			sql`${table.kind} <> 'adjust' or ${table.reason} is not null`,
		),
	],
)

// Wrong-code guesses, keyed by an HMAC of the subject (like coupons).
export const giftCardAttempts = sqliteTable(
	'gift_card_attempts',
	{
		bucket: text('bucket').notNull(),
		subjectHash: text('subject_hash').notNull(),
		windowStart: integer('window_start').notNull(),
		count: integer('count').notNull().default(1),
	},
	(table) => [
		primaryKey({
			columns: [table.bucket, table.subjectHash, table.windowStart],
		}),
		index('idx_gift_card_attempts_window').on(table.windowStart),
	],
)

// Purchase checks (#218): keyed hashes of the payment card, buyer email and
// device. Never raw card data, an address or a name.
export const giftCardPurchaseAttempts = sqliteTable(
	'gift_card_purchase_attempts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		cardId: text('card_id').references(() => giftCards.id),
		paymentHash: text('payment_hash'),
		emailHash: text('email_hash'),
		deviceHash: text('device_hash'),
		amountMinor: integer('amount_minor').notNull(),
		at: integer('at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_gift_card_purchase_attempts_at').on(table.at),
		index('idx_gift_card_purchase_attempts_payment').on(
			table.paymentHash,
			table.at,
		),
		index('idx_gift_card_purchase_attempts_email').on(
			table.emailHash,
			table.at,
		),
		index('idx_gift_card_purchase_attempts_device').on(
			table.deviceHash,
			table.at,
		),
		index('idx_gift_card_purchase_attempts_card').on(table.cardId),
	],
)

// The QR a guest shows at the till (#217): short-lived, single use, only a hash
// is stored, and it is not the card code.
export const giftCardShowTokens = sqliteTable(
	'gift_card_show_tokens',
	{
		tokenHash: text('token_hash').primaryKey(),
		cardId: text('card_id')
			.notNull()
			.references(() => giftCards.id),
		customerId: text('customer_id').notNull(),
		expiresAt: integer('expires_at').notNull(),
		usedAt: integer('used_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_gift_card_show_tokens_expires').on(table.expiresAt),
		index('idx_gift_card_show_tokens_card').on(table.cardId),
	],
)

export const giftCardIdempotencyKeys = sqliteTable(
	'gift_card_idempotency_keys',
	{
		scope: text('scope').notNull(),
		key: text('key').notNull(),
		requestHash: text('request_hash').notNull(),
		statusCode: integer('status_code').notNull(),
		responseJson: text('response_json').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		expiresAt: integer('expires_at').notNull(),
		// The card the stored response is about (it can hold recipient details);
		// erasing the person deletes the row.
		cardId: text('card_id'),
	},
	(table) => [
		primaryKey({ columns: [table.scope, table.key] }),
		index('idx_gift_card_idempotency_keys_expires').on(table.expiresAt),
		index('idx_gift_card_idempotency_keys_card').on(table.cardId),
	],
)

export type GiftCardRow = typeof giftCards.$inferSelect
export type NewGiftCardRow = typeof giftCards.$inferInsert
export type GiftCardLedgerRow = typeof giftCardLedger.$inferSelect
export type GiftCardBatchRow = typeof giftCardBatches.$inferSelect
export type GiftCardImportRunRow = typeof giftCardImportRuns.$inferSelect

// ==========================================
// INVENTORY (migrations 0033_inventory, 0034_inventory_orders,
// 0035_inventory_recipes)
// Phase 0 and 1 tables: setup, catalogue, per-location levels, the stock
// ledger, costs, counts, suppliers, deliveries, waste and the audit log.
// Phase 2 adds purchase orders, receiving against them, the Station app's
// terminal setting, waste from tablets and the notification dedupe log.
// Phase 3a adds recipes (versioned, kept for history), what each sale has
// deducted and the queue of sales waiting to be settled.
// One database per organization, so no org column. Location ids are the
// control plane's opaque ids (`main` when the organization has none).
//
// Units: every quantity is an integer number of THOUSANDTHS of the item's
// base unit (g, ml or piece): 1.5 kg is 1_500_000, a quarter piece is 250.
// Money is integer minor units with a `currency` beside it; rates are basis
// points. `*_at` is epoch milliseconds UTC; `*_date` is `YYYY-MM-DD` in the
// location's business day. The value lists below mirror `@repo/inventory`
// (kept equal by `inventory-schema-sync.test.ts` in tenant-api).
// ==========================================

export const INV_UNIT_SYSTEM_VALUES = ['metric', 'us'] as const
export const INV_LOCATION_CURRENCY_SOURCE_VALUES = ['app', 'delivery'] as const
export const INV_COST_EVENT_KIND_VALUES = [
	'delivery',
	'confirm',
	'batch',
] as const
export const INV_BASE_UNIT_VALUES = ['g', 'ml', 'piece'] as const
export const INV_ITEM_KIND_VALUES = ['bought', 'made'] as const
export const INV_ACTOR_KIND_VALUES = ['operator', 'staff', 'system'] as const
export const INV_MOVEMENT_KIND_VALUES = [
	'delivery',
	'sale',
	'waste',
	'count',
	'adjustment',
	'batch_made',
	'batch_used',
	'transfer_in',
	'transfer_out',
] as const
export const INV_COUNT_STATUS_VALUES = [
	'counting',
	'in_review',
	'approved',
	'cancelled',
] as const
// Count controls (0065_count_controls): a quick count is an ordinary count of
// kind `quick` (key items or a chosen list); only full counts set food-cost
// periods. `second_state` is the key-item second-person check (#525).
export const INV_COUNT_KIND_VALUES = ['full', 'quick'] as const
export const INV_COUNT_SECOND_STATE_VALUES = [
	'waiting',
	'settling',
	'done',
	'skipped',
] as const
export const INV_COUNT_RUN_STATUS_VALUES = [
	'due',
	'started',
	'not_finished',
] as const
export const INV_COUNT_LATE_STATUS_VALUES = [
	'open',
	'applied',
	'dismissed',
] as const
export const INV_WASTE_REASON_VALUES = [
	'expired',
	'spoiled',
	'over_prepped',
	'dropped',
	'returned',
	'staff_meal',
	'cancelled_after_cooking',
	'remade_at_till',
	'other',
] as const
export const INV_SUPPLIER_ORDER_CHANNEL_VALUES = [
	'email',
	'whatsapp',
	'phone',
	'other',
] as const
export const INV_DELIVERY_STATUS_VALUES = [
	'draft',
	'received',
	'cancelled',
] as const
export const INV_DELIVERY_SOURCE_VALUES = ['operator', 'station'] as const
// Phase 2 (0034_inventory_orders).
export const INV_ORDER_STATUS_VALUES = [
	'draft',
	'sent',
	'partly_received',
	'received',
	'cancelled',
] as const
export const INV_ORDER_SEND_CHANNEL_VALUES = [
	'email',
	'whatsapp',
	'copy',
	'pdf',
] as const
export const INV_WASTE_SOURCE_VALUES = ['operator', 'station'] as const
export const INV_WASTE_CORRECTION_KIND_VALUES = ['reverse', 'quantity'] as const
export const INV_WASTE_CORRECTION_STOCK_VALUES = [
	'applied',
	'covered_by_count',
	'none',
] as const
export const INV_ALERT_KIND_VALUES = [
	'inventory_low_stock',
	'inventory_count_review',
	'inventory_delivery_due',
	'inventory_price_rise',
] as const
export const INV_ALERT_STATUS_VALUES = ['sent', 'pending'] as const
// Phase 3a (0035_inventory_recipes).
export const INV_RECIPE_OWNER_KIND_VALUES = [
	'menu_item',
	'variant',
	'option',
	'made_item',
] as const
export const INV_RECIPE_LINE_MODE_VALUES = ['add', 'replace'] as const
export const INV_SALE_SOURCE_TYPE_VALUES = [
	'restaurant_order',
	'pos_order',
	'pos_void',
] as const
export const INV_INVOICE_PHOTO_CONTENT_TYPE_VALUES = [
	'image/jpeg',
	'image/png',
	'image/webp',
] as const
// Purchasing (0063_purchasing).
export const INV_PRICE_HISTORY_SOURCE_VALUES = [
	'price_list',
	'setup_import',
	'invoice',
	'delivery',
	'cash_purchase',
] as const
export const INV_SETUP_IMPORT_STATUS_VALUES = [
	'reading',
	'ready',
	'applied',
	'failed',
] as const
export const INV_SETUP_IMPORT_FILE_KIND_VALUES = [
	'image',
	'pdf',
	'csv',
	'xlsx',
] as const
export const INV_SETUP_IMPORT_FILE_STATUS_VALUES = [
	'pending',
	'reading',
	'done',
	'failed',
] as const
// Order planning and cost insight (0064_order_planning_cost_insight).
export const INV_REPEAT_ORDER_MODE_VALUES = ['fixed_lines', 'top_up'] as const
export const INV_REPEAT_ORDER_STATUS_VALUES = [
	'active',
	'paused',
	'cancelled',
] as const
export const INV_REPEAT_ORDER_RUN_STATUS_VALUES = [
	'skipped',
	'skipped_holiday',
	'drafted',
] as const
export const INV_ALERT_DELIVERY_STATUS_VALUES = ['pending', 'sent'] as const
export const INV_ORDER_APPROVAL_STATUS_VALUES = [
	'waiting_approval',
	'approved',
	'rejected',
] as const
// Kitchen freshness (0076_inventory_freshness).
export const INV_STOCK_LOT_SOURCE_VALUES = [
	'delivery',
	'batch',
	'confirm',
] as const
export const INV_LOT_TAKE_REASON_VALUES = [
	'expired_waste',
	'delivery_cancel',
] as const
export const INV_INVOICE_INBOX_SOURCE_VALUES = [
	'email',
	'upload',
	'station',
] as const
export const INV_INVOICE_INBOX_STATUS_VALUES = [
	'new',
	'matched',
	'delivered',
	'dismissed',
] as const
export const INV_INVOICE_SENDER_STATE_VALUES = [
	'known',
	'allowed',
	'unknown',
] as const
export const INV_INVOICE_READ_STATE_VALUES = [
	'pending',
	'read',
	'failed',
	'not_configured',
] as const
export const INV_ROUTINE_KEY_VALUES = [
	'count_low_stock',
	'weekly_waste',
	'morning_brief',
	'supplier_cutoff',
] as const
export const INV_ROUTINE_RUN_STATUS_VALUES = [
	'done',
	'nothing_to_do',
	'failed',
] as const

// Organization-wide settings: one row (`id = 'default'`), created on the first
// save. Until then the API answers defaults (version 0).
export const invSettings = sqliteTable(
	'inv_settings',
	{
		id: text('id').primaryKey().default('default'),
		targetFoodCostBp: integer('target_food_cost_bp').notNull().default(3000),
		unitSystem: text('unit_system', { enum: INV_UNIT_SYSTEM_VALUES }).notNull(),
		// 0 = Sunday … 6 = Saturday; null = no weekly count scheduled.
		countDayOfWeek: integer('count_day_of_week'),
		// Local time of the weekly count (`HH:MM`); null = no time set.
		countTime: text('count_time'),
		// When true any signed-in person on a Station tablet may receive a
		// delivery; otherwise it needs a till manager.
		anyStaffCanReceive: integer('any_staff_can_receive', { mode: 'boolean' })
			.notNull()
			.default(false),
		// The next human order number ("Order 12"), taken inside the write
		// that creates the order.
		nextOrderNumber: integer('next_order_number').notNull().default(1),
		version: integer('version').notNull().default(1),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		check('chk_inv_settings_singleton', sql`${table.id} = 'default'`),
		check(
			'chk_inv_settings_target',
			sql`${table.targetFoodCostBp} between 0 and 10000`,
		),
		check(
			'chk_inv_settings_unit_system',
			oneOf(table.unitSystem, INV_UNIT_SYSTEM_VALUES),
		),
		check(
			'chk_inv_settings_count_day',
			sql`${table.countDayOfWeek} is null or ${table.countDayOfWeek} between 0 and 6`,
		),
	],
)

// Where things are kept at a location (walk-in, freezer, dry store), in the
// order people walk them.
export const invStorageAreas = sqliteTable(
	'inv_storage_areas',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		name: text('name').notNull(),
		sortOrder: integer('sort_order').notNull().default(0),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_storage_areas_active_name')
			.on(table.locationId, sql`lower(${table.name})`)
			.where(sql`${table.archivedAt} is null`),
		index('idx_inv_storage_areas_location').on(
			table.locationId,
			table.sortOrder,
		),
	],
)

// The organization's item catalogue: everything that is counted, bought or
// made in house. Archived, never deleted (the ledger references it).
export const invItems = sqliteTable(
	'inv_items',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		// A built-in key (`meat`, `dairy`, …) or `custom:<typed text>`.
		category: text('category').notNull().default('other'),
		kind: text('kind', { enum: INV_ITEM_KIND_VALUES })
			.notNull()
			.default('bought'),
		// Fixed once the item has a movement (trigger): history is in this unit.
		baseUnit: text('base_unit', { enum: INV_BASE_UNIT_VALUES }).notNull(),
		notes: text('notes'),
		/**
		 * Confirmed allergens (#496), JSON array of the menu's allergen keys.
		 * Names are not translated here; the menu's list supplies the words.
		 */
		allergens: text('allergens').notNull().default('[]'),
		/**
		 * False while the list is a name suggestion the operator has not
		 * confirmed ("Suggested, check the label"). Unconfirmed values never
		 * roll up onto a dish.
		 */
		allergensConfirmed: integer('allergens_confirmed', { mode: 'boolean' })
			.notNull()
			.default(false),
		// "We make this in batches and count it" (made items only, trigger):
		// off, a sale uses the item's ingredients; on, a sale uses the made
		// item itself and recording a batch adds it and uses its ingredients.
		batchCounted: integer('batch_counted', { mode: 'boolean' })
			.notNull()
			.default(false),
		// "Mark dishes sold out when this runs out" (opt-in).
		autoSoldOut: integer('auto_sold_out', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Typed on a cash purchase (#466) and queued for the office to tidy.
		isDraft: integer('is_draft', { mode: 'boolean' }).notNull().default(false),
		// A key item (a star, #490): in every quick count, filterable in Stock.
		isKey: integer('is_key', { mode: 'boolean' }).notNull().default(false),
		// "Counted by bottle" (#470): millilitre items only (checked in the
		// service). Whole bottles plus the open bottle in tenths or by weight.
		countedByBottle: integer('counted_by_bottle', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Millilitres in one full bottle.
		bottleSizeMl: integer('bottle_size_ml'),
		// Grams of a full and of an empty bottle, for counting by weight.
		fullBottleWeightG: integer('full_bottle_weight_g'),
		emptyBottleWeightG: integer('empty_bottle_weight_g'),
		// Use-by dates (#479): receiving asks for the date (or derives it from the
		// shelf life) and stock is shown, and used, oldest date first.
		trackByDate: integer('track_by_date', { mode: 'boolean' })
			.notNull()
			.default(false),
		// How long the item keeps, in hours (#479 stock items, #523 made items).
		// Whole days are stored as a multiple of 24.
		shelfLifeHours: integer('shelf_life_hours'),
		// "Keep refrigerated at 4 C or below" and the like, printed on labels.
		storageNote: text('storage_note'),
		// The name printed on a label beside the English one (#523). Optional and
		// used only on labels: inventory screens keep one plain name per item.
		nameAr: text('name_ar'),
		// Set when this duplicate was merged into another item (#493): history
		// stays here, readers follow the link. Cleared by an undo.
		mergedIntoId: text('merged_into_id'),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_items_active_name')
			.on(sql`lower(${table.name})`)
			.where(sql`${table.archivedAt} is null`),
		index('idx_inv_items_category').on(table.category),
		check('chk_inv_items_kind', oneOf(table.kind, INV_ITEM_KIND_VALUES)),
		check(
			'chk_inv_items_base_unit',
			oneOf(table.baseUnit, INV_BASE_UNIT_VALUES),
		),
	],
)

// Named units of one item ("Box" = 10 kg). Once a unit has been used
// (`used_at`), its size never changes (trigger): a new size is a new unit.
export const invItemUnits = sqliteTable(
	'inv_item_units',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		name: text('name').notNull(),
		// Base thousandths in one of this unit.
		baseQuantity: integer('base_quantity').notNull(),
		archivedAt: integer('archived_at'),
		usedAt: integer('used_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_item_units_active_name')
			.on(table.itemId, sql`lower(${table.name})`)
			.where(sql`${table.archivedAt} is null`),
		check('chk_inv_item_units_size', sql`${table.baseQuantity} > 0`),
	],
)

// An item at a location: how it is counted there and its levels.
export const invItemPlaces = sqliteTable(
	'inv_item_places',
	{
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		locationId: text('location_id').notNull(),
		// A standard unit key (`kg`, `l`, `piece`, …) or an `inv_item_units` id;
		// null counts in the base unit's usual display unit.
		countUnit: text('count_unit'),
		// "Order more when below" and "Fill up to", in base thousandths.
		orderBelowQuantity: integer('order_below_quantity'),
		fillUpToQuantity: integer('fill_up_to_quantity'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.itemId, table.locationId] }),
		index('idx_inv_item_places_location').on(table.locationId),
		check(
			'chk_inv_item_places_levels',
			sql`(${table.orderBelowQuantity} is null or ${table.orderBelowQuantity} >= 0) and (${table.fillUpToQuantity} is null or ${table.fillUpToQuantity} >= 0)`,
		),
	],
)

// The storage areas an item is kept in at a location (it may be in several),
// with its shelf position in each.
export const invItemPlaceAreas = sqliteTable(
	'inv_item_place_areas',
	{
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		locationId: text('location_id').notNull(),
		areaId: text('area_id')
			.notNull()
			.references(() => invStorageAreas.id),
		sortOrder: integer('sort_order').notNull().default(0),
	},
	(table) => [
		primaryKey({ columns: [table.itemId, table.locationId, table.areaId] }),
		index('idx_inv_item_place_areas_area').on(
			table.locationId,
			table.areaId,
			table.sortOrder,
		),
	],
)

// Saved count lists ("Proteins daily") at a location.
export const invCountLists = sqliteTable(
	'inv_count_lists',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		name: text('name').notNull(),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_count_lists_active_name')
			.on(table.locationId, sql`lower(${table.name})`)
			.where(sql`${table.archivedAt} is null`),
	],
)

export const invCountListItems = sqliteTable(
	'inv_count_list_items',
	{
		listId: text('list_id')
			.notNull()
			.references(() => invCountLists.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		sortOrder: integer('sort_order').notNull().default(0),
	},
	(table) => [
		primaryKey({ columns: [table.listId, table.itemId] }),
		index('idx_inv_count_list_items_item').on(table.itemId),
	],
)

// The stock ledger. Append-only (triggers): on hand of an item at a location
// is the sum of `quantity`. Every stock change is one row, pointing at what
// caused it (`source_type` / `source_id`: a delivery line, a waste entry, a
// count, a sale…). `source_type` is an open set on purpose, so later phases
// add sources without rebuilding this table.
export const invMovements = sqliteTable(
	'inv_movements',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		// Signed base thousandths: stock in is positive, stock out negative.
		quantity: integer('quantity').notNull(),
		// Signed value of the change at the cost used for it; null when unknown.
		valueMinor: integer('value_minor'),
		currency: text('currency'),
		kind: text('kind', { enum: INV_MOVEMENT_KIND_VALUES }).notNull(),
		// Why, for adjustments (`@repo/inventory` ADJUSTMENT_REASONS) and waste.
		reason: text('reason'),
		sourceType: text('source_type').notNull(),
		sourceId: text('source_id').notNull(),
		// Optional de-duplication key: one movement per event, ever.
		eventKey: text('event_key'),
		businessDate: text('business_date').notNull(),
		actorKind: text('actor_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		note: text('note'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_movements_location_item_created').on(
			table.locationId,
			table.itemId,
			table.createdAt,
		),
		index('idx_inv_movements_source').on(table.sourceType, table.sourceId),
		index('idx_inv_movements_item_created').on(table.itemId, table.createdAt),
		index('idx_inv_movements_location_date').on(
			table.locationId,
			table.businessDate,
			table.kind,
		),
		uniqueIndex('uniq_inv_movements_event_key')
			.on(table.eventKey)
			.where(sql`${table.eventKey} is not null`),
		check(
			'chk_inv_movements_kind',
			oneOf(table.kind, INV_MOVEMENT_KIND_VALUES),
		),
		check(
			'chk_inv_movements_actor_kind',
			oneOf(table.actorKind, INV_ACTOR_KIND_VALUES),
		),
		check(
			'chk_inv_movements_value_currency',
			sql`${table.valueMinor} is null or ${table.currency} is not null`,
		),
	],
)

// What one base unit of an item costs, updated on each delivery.
//
// Cost unit: MICRO-MINOR UNITS PER BASE UNIT, an integer. One micro-minor is
// a millionth of a minor unit (a millionth of a halala or a cent), and the
// base unit is one gram, one millilitre or one piece. So SAR 28.00/kg chicken
// is 2.8 halalas per gram = 2_800_000; a SAR 10 pack of 10,000 napkins is
// 0.1 halala each = 100_000; salt at SAR 2/kg is 200_000. Why: per-base-unit
// prices of bulk goods are fractions of a minor unit, which an integer minor
// column would round to zero, and a REAL would drift. A millionth keeps six
// significant decimals for the cheapest goods while the dearest (saffron at
// SAR 20,000/kg = 2e9) stays far from 2^53. Value of a stored quantity `q`
// (thousandths) is `q * cost / 1e9` minor units, computed with BigInt and
// rounded half up (`inventoryValueMinor` in `@repo/inventory`).
//
// `last_cost_micro`: the last delivered price (plate cost, price alerts).
// `avg_cost_micro`: the moving weighted average (stock value, food cost).
// Both are before VAT. One currency per organization's inventory.
export const invItemCosts = sqliteTable(
	'inv_item_costs',
	{
		itemId: text('item_id')
			.primaryKey()
			.references(() => invItems.id),
		currency: text('currency').notNull(),
		lastCostMicro: integer('last_cost_micro'),
		lastPricedAt: integer('last_priced_at'),
		avgCostMicro: integer('avg_cost_micro'),
		version: integer('version').notNull().default(1),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		check(
			'chk_inv_item_costs_non_negative',
			sql`(${table.lastCostMicro} is null or ${table.lastCostMicro} >= 0) and (${table.avgCostMicro} is null or ${table.avgCostMicro} >= 0)`,
		),
	],
)

// A stock count at one location for one business date. Approved and
// cancelled counts are closed for good (trigger).
export const invCounts = sqliteTable(
	'inv_counts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		// Null counts everything at the location.
		listId: text('list_id').references(() => invCountLists.id),
		status: text('status', { enum: INV_COUNT_STATUS_VALUES })
			.notNull()
			.default('counting'),
		businessDate: text('business_date').notNull(),
		startedByKind: text('started_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		startedById: text('started_by_id'),
		sentForReviewAt: integer('sent_for_review_at'),
		approvedById: text('approved_by_id'),
		approvedAt: integer('approved_at'),
		cancelledAt: integer('cancelled_at'),
		// `full` (the default) or `quick` (#490): a quick count with no list is
		// the location's key items; it never sets a food-cost period.
		kind: text('kind', { enum: INV_COUNT_KIND_VALUES })
			.notNull()
			.default('full'),
		// The scheduled run this count answers, when it was started for one.
		scheduleRunId: text('schedule_run_id'),
		// The second-person check of key items (#525); null = not required.
		secondState: text('second_state', { enum: INV_COUNT_SECOND_STATE_VALUES }),
		// When the count began waiting for the second person; entries made by the
		// first counters before it still belong to the first pass.
		secondStartedAt: integer('second_started_at'),
		secondSkipReason: text('second_skip_reason'),
		secondSkippedBy: text('second_skipped_by'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_counts_location_status').on(table.locationId, table.status),
		index('idx_inv_counts_location_date').on(
			table.locationId,
			table.businessDate,
		),
		check(
			'chk_inv_counts_status',
			oneOf(table.status, INV_COUNT_STATUS_VALUES),
		),
		check(
			'chk_inv_counts_started_by_kind',
			oneOf(table.startedByKind, INV_ACTOR_KIND_VALUES),
		),
		check(
			'chk_inv_counts_approved',
			sql`${table.status} <> 'approved' or ${table.approvedAt} is not null`,
		),
	],
)

// What people counted. Append-only (triggers), and only while the count is
// open. A correction is a new entry: the live entry for an item is the latest
// per (count, item, area, counter, entered unit), so "2 boxes and 3 kg" is two
// live entries, and the same item counted in two areas adds up. `client_id`
// is the device's id for the entry, so a resend after a dropped signal is
// stored once.
export const invCountEntries = sqliteTable(
	'inv_count_entries',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		countId: text('count_id')
			.notNull()
			.references(() => invCounts.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		areaId: text('area_id').references(() => invStorageAreas.id),
		// Base thousandths.
		quantity: integer('quantity').notNull(),
		// The amount as typed (a decimal string, e.g. "2.5") and its unit (a
		// standard unit key or an `inv_item_units` id).
		enteredAmount: text('entered_amount').notNull(),
		enteredUnit: text('entered_unit').notNull(),
		counterKind: text('counter_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		counterId: text('counter_id'),
		clientId: text('client_id').notNull(),
		// 1 = the count; 2 = the second person's blind count of key items (#525),
		// never summed into the counted quantity.
		pass: integer('pass').notNull().default(1),
		// What was said, for an entry that came from the microphone (#488). Only
		// the words are kept; the audio is never stored.
		transcript: text('transcript'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_count_entries_client').on(table.clientId),
		index('idx_inv_count_entries_live').on(
			table.countId,
			table.itemId,
			table.areaId,
			table.counterKind,
			table.counterId,
			table.enteredUnit,
			table.createdAt,
		),
		check('chk_inv_count_entries_quantity', sql`${table.quantity} >= 0`),
		check(
			'chk_inv_count_entries_counter_kind',
			oneOf(table.counterKind, INV_ACTOR_KIND_VALUES),
		),
	],
)

// Count schedules (#490, #491): "daily at opening", "daily at close", chosen
// weekdays, per location, for a full count, a quick count (key items) or a
// count list, with the person responsible. The older single weekly count day in
// `inv_settings` keeps working beside these. A change applies from
// `effective_from` (tomorrow), never to a day already materialized as a run.
export const invCountSchedules = sqliteTable(
	'inv_count_schedules',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		kind: text('kind', { enum: INV_COUNT_KIND_VALUES }).notNull(),
		// A saved count list; null = everything (full) or key items (quick).
		listId: text('list_id').references(() => invCountLists.id),
		// `opening`, `close` or `custom` (a label only; the time is `time_local`).
		slot: text('slot').notNull().default('custom'),
		// Local `HH:MM` at the location.
		timeLocal: text('time_local').notNull(),
		// JSON array of weekdays, 0 (Sunday) to 6.
		weekdays: text('weekdays', { mode: 'json' })
			.$type<number[]>()
			.notNull()
			.default(sql`'[0,1,2,3,4,5,6]'`),
		// Who is responsible: a staff member of the roster or a member with a login.
		assigneeKind: text('assignee_kind'),
		assigneeId: text('assignee_id'),
		effectiveFrom: text('effective_from').notNull(),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_count_schedules_location').on(
			table.locationId,
			table.archivedAt,
		),
		check(
			'chk_inv_count_schedules_kind',
			oneOf(table.kind, INV_COUNT_KIND_VALUES),
		),
		check(
			'chk_inv_count_schedules_weekdays',
			sql`json_valid(${table.weekdays})`,
		),
	],
)

// One scheduled occurrence on one business day: the assignee frozen when the
// day was materialized, the count started for it, and the overdue alert claim
// (once per count). Unique per schedule and day.
export const invCountScheduleRuns = sqliteTable(
	'inv_count_schedule_runs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		scheduleId: text('schedule_id')
			.notNull()
			.references(() => invCountSchedules.id),
		locationId: text('location_id').notNull(),
		runDate: text('run_date').notNull(),
		dueAt: integer('due_at').notNull(),
		kind: text('kind', { enum: INV_COUNT_KIND_VALUES }).notNull(),
		listId: text('list_id'),
		slot: text('slot').notNull().default('custom'),
		assigneeKind: text('assignee_kind'),
		assigneeId: text('assignee_id'),
		countId: text('count_id'),
		status: text('status', { enum: INV_COUNT_RUN_STATUS_VALUES })
			.notNull()
			.default('due'),
		// Set once the overdue alert reached the App (or was given up on).
		overdueAlertedAt: integer('overdue_alerted_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_count_schedule_runs_day').on(
			table.scheduleId,
			table.runDate,
		),
		index('idx_inv_count_schedule_runs_location').on(
			table.locationId,
			table.runDate,
		),
		check(
			'chk_inv_count_schedule_runs_status',
			oneOf(table.status, INV_COUNT_RUN_STATUS_VALUES),
		),
	],
)

// Each device and person that joined a count (#474), with the last sync and the
// number of entries the device said it still holds unsent. A device is "not
// responding" after two hours without a sync (read, not stored).
export const invCountDevices = sqliteTable(
	'inv_count_devices',
	{
		countId: text('count_id')
			.notNull()
			.references(() => invCounts.id),
		// A Station terminal id, or a browser / phone id the app generated.
		deviceId: text('device_id').notNull(),
		deviceKind: text('device_kind').notNull().default('station'),
		// A label the device sent (a terminal name); no guest data.
		deviceName: text('device_name'),
		personKind: text('person_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		personId: text('person_id'),
		joinedAt: integer('joined_at').notNull().default(nowMs),
		lastSyncAt: integer('last_sync_at').notNull().default(nowMs),
		// Entries the device reported still waiting to be sent; null = unknown.
		unsentCount: integer('unsent_count'),
		// The device said it is done counting.
		doneAt: integer('done_at'),
	},
	(table) => [
		primaryKey({ columns: [table.countId, table.deviceId] }),
		index('idx_inv_count_devices_count').on(table.countId),
	],
)

// Entries that reached a count after it was approved (#474): kept and listed,
// never merged or dropped. A manager adds one to a correction in one tap (a
// stock adjustment), or dismisses it.
export const invCountLateEntries = sqliteTable(
	'inv_count_late_entries',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		countId: text('count_id')
			.notNull()
			.references(() => invCounts.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		areaId: text('area_id'),
		// Base thousandths.
		quantity: integer('quantity').notNull(),
		enteredAmount: text('entered_amount').notNull(),
		enteredUnit: text('entered_unit').notNull(),
		counterKind: text('counter_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		counterId: text('counter_id'),
		deviceId: text('device_id'),
		clientId: text('client_id').notNull(),
		// When the person counted it (device clock, bounded) and when it arrived.
		countedAt: integer('counted_at').notNull(),
		receivedAt: integer('received_at').notNull().default(nowMs),
		status: text('status', { enum: INV_COUNT_LATE_STATUS_VALUES })
			.notNull()
			.default('open'),
		resolvedAt: integer('resolved_at'),
		resolvedById: text('resolved_by_id'),
		// The adjustment movement an applied entry posted.
		movementId: text('movement_id'),
	},
	(table) => [
		uniqueIndex('uniq_inv_count_late_entries_client').on(table.clientId),
		index('idx_inv_count_late_entries_count').on(table.countId, table.status),
		check(
			'chk_inv_count_late_entries_status',
			oneOf(table.status, INV_COUNT_LATE_STATUS_VALUES),
		),
		check('chk_inv_count_late_entries_quantity', sql`${table.quantity} >= 0`),
	],
)

// The second person's count of a key item beside the first (#525): shown side
// by side and settled (the first or the second figure stands) before review.
export const invCountSecondChecks = sqliteTable(
	'inv_count_second_checks',
	{
		countId: text('count_id')
			.notNull()
			.references(() => invCounts.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		firstQuantity: integer('first_quantity'),
		secondQuantity: integer('second_quantity'),
		// When the second person counted it (as-of instant if their figure stands).
		secondCountedAt: integer('second_counted_at'),
		resolution: text('resolution'),
		resolvedById: text('resolved_by_id'),
		resolvedAt: integer('resolved_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.countId, table.itemId] }),
		check(
			'chk_inv_count_second_checks_resolution',
			sql`${table.resolution} is null or ${table.resolution} in ('first', 'second')`,
		),
	],
)

// Suppliers: businesses, organization-wide. Contact fields are a business
// contact the operator typed.
export const invSuppliers = sqliteTable(
	'inv_suppliers',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		contactName: text('contact_name'),
		phone: text('phone'),
		email: text('email'),
		orderChannel: text('order_channel', {
			enum: INV_SUPPLIER_ORDER_CHANNEL_VALUES,
		})
			.notNull()
			.default('email'),
		// Weekdays the supplier delivers on, a JSON array of 0 (Sunday) … 6.
		deliveryDays: text('delivery_days', { mode: 'json' })
			.$type<number[]>()
			.notNull()
			.default(sql`'[]'`),
		// Order cut-off as local `HH:MM`, `cutoff_days_before` days before a
		// delivery day (1 = the day before).
		cutoffTime: text('cutoff_time'),
		cutoffDaysBefore: integer('cutoff_days_before').notNull().default(1),
		minimumOrderMinor: integer('minimum_order_minor'),
		currency: text('currency'),
		paymentTerms: text('payment_terms'),
		vatNumber: text('vat_number'),
		notes: text('notes'),
		// Built-in "Market / cash" supplier (#466).
		isMarketCash: integer('is_market_cash', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Set when this duplicate supplier was merged into another (#493).
		mergedIntoId: text('merged_into_id'),
		// Paused supplier pauses its repeat orders (#499).
		pausedAt: integer('paused_at'),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_suppliers_active_name')
			.on(sql`lower(${table.name})`)
			.where(sql`${table.archivedAt} is null`),
		uniqueIndex('uniq_inv_suppliers_market_cash')
			.on(table.isMarketCash)
			.where(sql`${table.isMarketCash} = 1 and ${table.archivedAt} is null`),
		check(
			'chk_inv_suppliers_order_channel',
			oneOf(table.orderChannel, INV_SUPPLIER_ORDER_CHANNEL_VALUES),
		),
		check(
			'chk_inv_suppliers_minimum',
			sql`${table.minimumOrderMinor} is null or (${table.minimumOrderMinor} >= 0 and ${table.currency} is not null)`,
		),
		check(
			'chk_inv_suppliers_cutoff_days',
			sql`${table.cutoffDaysBefore} between 0 and 14`,
		),
		check(
			'chk_inv_suppliers_delivery_days',
			sql`json_valid(${table.deliveryDays})`,
		),
	],
)

// How an item is bought from a supplier: one pack size and its price.
// `price_minor` is the price of one pack of `pack_base_quantity` base
// thousandths, before VAT. Priced by weight: the invoice line is the real
// weight times `price_minor / pack_base_quantity`.
export const invSupplierProducts = sqliteTable(
	'inv_supplier_products',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		supplierId: text('supplier_id')
			.notNull()
			.references(() => invSuppliers.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		packName: text('pack_name').notNull(),
		packBaseQuantity: integer('pack_base_quantity').notNull(),
		priceMinor: integer('price_minor'),
		currency: text('currency'),
		pricedByWeight: integer('priced_by_weight', { mode: 'boolean' })
			.notNull()
			.default(false),
		sku: text('sku'),
		preferred: integer('preferred', { mode: 'boolean' })
			.notNull()
			.default(false),
		archivedAt: integer('archived_at'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_supplier_products_item').on(table.itemId),
		index('idx_inv_supplier_products_supplier').on(table.supplierId),
		// At most one preferred way to buy an item.
		uniqueIndex('uniq_inv_supplier_products_preferred')
			.on(table.itemId)
			.where(sql`${table.preferred} = 1 and ${table.archivedAt} is null`),
		check('chk_inv_supplier_products_pack', sql`${table.packBaseQuantity} > 0`),
		check(
			'chk_inv_supplier_products_price',
			sql`${table.priceMinor} is null or (${table.priceMinor} >= 0 and ${table.currency} is not null)`,
		),
	],
)

// A purchase order to one supplier for one location. `number` is the human
// number, unique per organization and taken from `inv_settings.next_order_number`.
// `client_id` makes create idempotent. Lines are replaced wholesale while the
// order is a draft and frozen after (triggers); a closed order (`received`,
// `cancelled`) never changes. What was received is derived from delivery
// lines, never stored here.
export const invOrders = sqliteTable(
	'inv_orders',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		number: integer('number').notNull(),
		clientId: text('client_id').notNull(),
		locationId: text('location_id').notNull(),
		supplierId: text('supplier_id')
			.notNull()
			.references(() => invSuppliers.id),
		status: text('status', { enum: INV_ORDER_STATUS_VALUES })
			.notNull()
			.default('draft'),
		// Local date the delivery is expected (`YYYY-MM-DD`).
		expectedDate: text('expected_date'),
		note: text('note'),
		currency: text('currency'),
		createdByKind: text('created_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		createdById: text('created_by_id'),
		// First send only; `sent_via` is the channel of that first send.
		sentAt: integer('sent_at'),
		sentVia: text('sent_via', { enum: INV_ORDER_SEND_CHANNEL_VALUES }),
		// When it became `received` or `cancelled`.
		closedAt: integer('closed_at'),
		// Set while a send is in flight (taken under the lock before the email
		// goes out, cleared after); a second send meanwhile answers 409.
		sendClaimAt: integer('send_claim_at'),
		// Manual supplier confirmation (#502).
		confirmedAt: integer('confirmed_at'),
		confirmedByKind: text('confirmed_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}),
		confirmedById: text('confirmed_by_id'),
		// Repeat-order link (#499) and spending-limit approval (#500).
		repeatOrderId: text('repeat_order_id'),
		approvalStatus: text('approval_status', {
			enum: INV_ORDER_APPROVAL_STATUS_VALUES,
		}),
		requestedSendChannel: text('requested_send_channel', {
			enum: INV_ORDER_SEND_CHANNEL_VALUES,
		}),
		requestedSendLocale: text('requested_send_locale'),
		approvalRequestedAt: integer('approval_requested_at'),
		approvalRequestedByKind: text('approval_requested_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}),
		approvalRequestedById: text('approval_requested_by_id'),
		approvalBreachedOrderLimit: integer('approval_breached_order_limit', {
			mode: 'boolean',
		})
			.notNull()
			.default(false),
		approvalBreachedMonthlyLimit: integer('approval_breached_monthly_limit', {
			mode: 'boolean',
		})
			.notNull()
			.default(false),
		approvedAt: integer('approved_at'),
		approvedByKind: text('approved_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}),
		approvedById: text('approved_by_id'),
		rejectedAt: integer('rejected_at'),
		rejectedByKind: text('rejected_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}),
		rejectedById: text('rejected_by_id'),
		rejectionReason: text('rejection_reason'),
		approvalAlertStatus: text('approval_alert_status', {
			enum: INV_ALERT_DELIVERY_STATUS_VALUES,
		}),
		approvalAlertAttempts: integer('approval_alert_attempts')
			.notNull()
			.default(0),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_orders_number').on(table.number),
		uniqueIndex('uniq_inv_orders_client').on(table.clientId),
		index('idx_inv_orders_location_status').on(
			table.locationId,
			table.status,
			table.createdAt,
		),
		index('idx_inv_orders_supplier').on(table.supplierId),
		index('idx_inv_orders_approval').on(table.locationId, table.approvalStatus),
		check(
			'chk_inv_orders_status',
			oneOf(table.status, INV_ORDER_STATUS_VALUES),
		),
		check(
			'chk_inv_orders_created_by_kind',
			oneOf(table.createdByKind, INV_ACTOR_KIND_VALUES),
		),
		check(
			'chk_inv_orders_sent_via',
			sql`${table.sentVia} is null or ${table.sentVia} in ('email', 'whatsapp', 'copy', 'pdf')`,
		),
		check('chk_inv_orders_number', sql`${table.number} >= 1`),
		check(
			'chk_inv_orders_closed',
			sql`${table.status} not in ('received', 'cancelled') or ${table.closedAt} is not null`,
		),
	],
)

// One ordered line. Pack name, size and price are snapshots of the supplier
// product when the line was added. `packs` is in thousandths of a pack and
// `quantity` is `packs` times the pack size in base thousandths. `price_minor`
// is the pack price before VAT, null when the product has none.
export const invOrderLines = sqliteTable(
	'inv_order_lines',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => invOrders.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		supplierProductId: text('supplier_product_id').references(
			() => invSupplierProducts.id,
		),
		packName: text('pack_name').notNull(),
		packBaseQuantity: integer('pack_base_quantity').notNull(),
		pricedByWeight: integer('priced_by_weight', { mode: 'boolean' })
			.notNull()
			.default(false),
		packs: integer('packs').notNull(),
		quantity: integer('quantity').notNull(),
		priceMinor: integer('price_minor'),
		// The packs the suggestion proposed, when the line came from one.
		suggestedPacks: integer('suggested_packs'),
		// Region-computed suggestion explanation snapshot (#497).
		suggestionExplanationJson: text('suggestion_explanation_json'),
		sortOrder: integer('sort_order').notNull().default(0),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_order_lines_order').on(table.orderId, table.sortOrder),
		index('idx_inv_order_lines_item').on(table.itemId),
		check(
			'chk_inv_order_lines_amounts',
			sql`${table.packs} > 0 and ${table.quantity} > 0 and ${table.packBaseQuantity} > 0 and (${table.priceMinor} is null or ${table.priceMinor} >= 0) and (${table.suggestedPacks} is null or ${table.suggestedPacks} >= 0)`,
		),
	],
)

// A delivery received at a location, with the supplier's invoice facts. VAT
// is kept here, never folded into item costs. Lines are written once, when
// the delivery is received.
export const invDeliveries = sqliteTable(
	'inv_deliveries',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		supplierId: text('supplier_id').references(() => invSuppliers.id),
		status: text('status', { enum: INV_DELIVERY_STATUS_VALUES })
			.notNull()
			.default('received'),
		invoiceNumber: text('invoice_number'),
		invoiceDate: text('invoice_date'),
		vatMinor: integer('vat_minor'),
		// The invoice total as printed (VAT included), to check the lines against.
		totalMinor: integer('total_minor'),
		currency: text('currency').notNull(),
		// The supplier's ZATCA invoice reference (text or scanned QR value).
		zatcaReference: text('zatca_reference'),
		// Storage key of the invoice photo (phase 2).
		photoKey: text('photo_key'),
		photoContentType: text('photo_content_type', {
			enum: INV_INVOICE_PHOTO_CONTENT_TYPE_VALUES,
		}),
		photoUploadedAt: integer('photo_uploaded_at'),
		// The order this was received against, when it was.
		orderId: text('order_id').references(() => invOrders.id),
		// A quantity-only delivery (the tablet, or a person without the
		// purchasing grant) is `pricesPending` until `prices_confirmed_at` is set.
		quantityOnly: integer('quantity_only', { mode: 'boolean' })
			.notNull()
			.default(false),
		pricesConfirmedAt: integer('prices_confirmed_at'),
		// Made on a tablet long before it arrived (flagged for a manager).
		lateSync: integer('late_sync', { mode: 'boolean' })
			.notNull()
			.default(false),
		paidAt: integer('paid_at'),
		receivedByKind: text('received_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		receivedById: text('received_by_id'),
		receivedAt: integer('received_at'),
		businessDate: text('business_date').notNull(),
		// The client-made id of the request that recorded it (the idempotency
		// key). Kept for good, so a replay after the 48 hour key window is still
		// recognised. Null on deliveries recorded before migration 0039.
		clientId: text('client_id'),
		source: text('source', { enum: INV_DELIVERY_SOURCE_VALUES })
			.notNull()
			.default('operator'),
		// "Yes, as ordered" 1-tap receive (#501), undoable until `undo_until` (24h).
		asOrdered: integer('as_ordered', { mode: 'boolean' })
			.notNull()
			.default(false),
		undoUntil: integer('undo_until'),
		// Credit note / return (#507): appears as negative amounts in exports and reports.
		isCredit: integer('is_credit', { mode: 'boolean' })
			.notNull()
			.default(false),
		creditForDeliveryId: text('credit_for_delivery_id'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_deliveries_location_received').on(
			table.locationId,
			table.receivedAt,
		),
		index('idx_inv_deliveries_location_date').on(
			table.locationId,
			table.businessDate,
		),
		index('idx_inv_deliveries_supplier_paid').on(
			table.supplierId,
			table.paidAt,
		),
		index('idx_inv_deliveries_order').on(table.orderId),
		uniqueIndex('uniq_inv_deliveries_client').on(
			table.locationId,
			table.clientId,
		),
		check(
			'chk_inv_deliveries_status',
			oneOf(table.status, INV_DELIVERY_STATUS_VALUES),
		),
		check(
			'chk_inv_deliveries_source',
			oneOf(table.source, INV_DELIVERY_SOURCE_VALUES),
		),
		check(
			'chk_inv_deliveries_received_by_kind',
			oneOf(table.receivedByKind, INV_ACTOR_KIND_VALUES),
		),
		check(
			'chk_inv_deliveries_money',
			sql`(${table.vatMinor} is null or ${table.vatMinor} >= 0) and (${table.totalMinor} is null or ${table.totalMinor} >= 0)`,
		),
	],
)

// One received line. Append-only (triggers). `quantity` is what went into
// stock (base thousandths); `packs` is how many packs, also in thousandths
// (2.5 boxes = 2500), of `pack_base_quantity` each. `price_minor` is per pack
// before VAT, in the delivery's currency. A priced-by-weight line carries the
// real weight from the invoice in `real_weight_quantity`.
export const invDeliveryLines = sqliteTable(
	'inv_delivery_lines',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		deliveryId: text('delivery_id')
			.notNull()
			.references(() => invDeliveries.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		supplierProductId: text('supplier_product_id').references(
			() => invSupplierProducts.id,
		),
		quantity: integer('quantity').notNull(),
		packName: text('pack_name'),
		packBaseQuantity: integer('pack_base_quantity'),
		packs: integer('packs'),
		priceMinor: integer('price_minor'),
		lineTotalMinor: integer('line_total_minor').notNull(),
		realWeightQuantity: integer('real_weight_quantity'),
		// The order line this was received against. Received per order line is the
		// sum of `quantity` over the lines pointing at it.
		orderLineId: text('order_line_id').references(() => invOrderLines.id),
		// When the price was set. Null on a quantity-only line (stored with a zero
		// total) until `confirm-prices` fills it, the one update the trigger allows.
		pricedAt: integer('priced_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_delivery_lines_order_line').on(table.orderLineId),
		index('idx_inv_delivery_lines_delivery').on(table.deliveryId),
		index('idx_inv_delivery_lines_item_created').on(
			table.itemId,
			table.createdAt,
		),
		check(
			'chk_inv_delivery_lines_amounts',
			sql`${table.quantity} >= 0 and ${table.lineTotalMinor} >= 0 and (${table.priceMinor} is null or ${table.priceMinor} >= 0) and (${table.packs} is null or ${table.packs} >= 0) and (${table.packBaseQuantity} is null or ${table.packBaseQuantity} > 0) and (${table.realWeightQuantity} is null or ${table.realWeightQuantity} >= 0)`,
		),
	],
)

// Waste. Append-only (triggers). An item, or (phase 3) a dish (`dish_ref`, a
// menu item id) whose recipe says what it used. `quantity` is base
// thousandths of the item, or thousandths of a portion for a dish. Undo is a
// new row with `reverses_id` set that cancels the original; a row can be
// undone once.
export const invWaste = sqliteTable(
	'inv_waste',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		itemId: text('item_id').references(() => invItems.id),
		dishRef: text('dish_ref'),
		quantity: integer('quantity').notNull(),
		reason: text('reason', { enum: INV_WASTE_REASON_VALUES }).notNull(),
		note: text('note'),
		valueMinor: integer('value_minor'),
		currency: text('currency'),
		actorKind: text('actor_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		clientId: text('client_id').notNull(),
		reversesId: text('reverses_id').references(
			(): AnySQLiteColumn => invWaste.id,
		),
		businessDate: text('business_date').notNull(),
		// Where it was logged. A Station tablet records its terminal (`device_id`),
		// which feeds that terminal's recent-items chips; `late_sync` flags waste
		// that arrived long after it happened.
		source: text('source', { enum: INV_WASTE_SOURCE_VALUES })
			.notNull()
			.default('operator'),
		deviceId: text('device_id'),
		lateSync: integer('late_sync', { mode: 'boolean' })
			.notNull()
			.default(false),
		// A whole dish logged as waste (#517): every ingredient row of the dish
		// shares the id of its `inv_waste_dishes` header, so the log shows one
		// grouped line and an undo takes the whole group back.
		groupId: text('group_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_waste_client').on(table.clientId),
		index('idx_inv_waste_group').on(table.groupId),
		uniqueIndex('uniq_inv_waste_reverses')
			.on(table.reversesId)
			.where(sql`${table.reversesId} is not null`),
		index('idx_inv_waste_location_date').on(
			table.locationId,
			table.businessDate,
		),
		index('idx_inv_waste_item_created').on(table.itemId, table.createdAt),
		index('idx_inv_waste_device_created').on(table.deviceId, table.createdAt),
		check('chk_inv_waste_reason', oneOf(table.reason, INV_WASTE_REASON_VALUES)),
		check(
			'chk_inv_waste_actor_kind',
			oneOf(table.actorKind, INV_ACTOR_KIND_VALUES),
		),
		check(
			'chk_inv_waste_what',
			sql`${table.itemId} is not null or ${table.dishRef} is not null`,
		),
		check('chk_inv_waste_quantity', sql`${table.quantity} > 0`),
		check(
			'chk_inv_waste_value',
			sql`${table.valueMinor} is null or (${table.valueMinor} >= 0 and ${table.currency} is not null)`,
		),
	],
)

// The header of a whole dish logged as waste (#517). The region keeps ids
// only (never menu names): the App and Station join the dish name. Rows of
// `inv_waste` with this `group_id` are its ingredients. Append-only (triggers).
export const invWasteDishes = sqliteTable(
	'inv_waste_dishes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		clientId: text('client_id').notNull(),
		locationId: text('location_id').notNull(),
		// Menu item id, size (variant) id and chosen option ids with quantities.
		menuItemId: text('menu_item_id').notNull(),
		variantId: text('variant_id'),
		options: text('options'),
		// How many dishes were thrown away.
		quantity: integer('quantity').notNull(),
		// 'typed': no recipe, the dish's typed cost was used and there are no ingredient rows.
		basis: text('basis', { enum: ['recipe', 'typed'] }).notNull(),
		reason: text('reason', { enum: INV_WASTE_REASON_VALUES }).notNull(),
		note: text('note'),
		actorKind: text('actor_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		businessDate: text('business_date').notNull(),
		source: text('source', { enum: INV_WASTE_SOURCE_VALUES })
			.notNull()
			.default('operator'),
		deviceId: text('device_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_waste_dishes_client').on(table.clientId),
		index('idx_inv_waste_dishes_location_date').on(
			table.locationId,
			table.businessDate,
		),
		check('chk_inv_waste_dishes_quantity', sql`${table.quantity} > 0`),
		check(
			'chk_inv_waste_dishes_reason',
			oneOf(table.reason, INV_WASTE_REASON_VALUES),
		),
	],
)

// A later correction of a waste entry (#522). The original row never changes:
// a correction says "this entry is now worth `new_quantity`" (0 reverses it)
// with a reason, and readers show the latest correction's figure. Stock is
// moved by a `waste` movement for the difference, unless an approved count
// already covers the entry (`covered_by_count`): then only the waste figures
// change. Append-only (triggers).
export const invWasteCorrections = sqliteTable(
	'inv_waste_corrections',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		clientId: text('client_id').notNull(),
		wasteId: text('waste_id')
			.notNull()
			.references(() => invWaste.id),
		// The dish group it belongs to, when the whole dish was corrected.
		groupId: text('group_id'),
		kind: text('kind', { enum: INV_WASTE_CORRECTION_KIND_VALUES }).notNull(),
		previousQuantity: integer('previous_quantity').notNull(),
		newQuantity: integer('new_quantity').notNull(),
		// Money change of the entry (negative: the waste figure went down).
		valueDeltaMinor: integer('value_delta_minor'),
		currency: text('currency'),
		stockEffect: text('stock_effect', {
			enum: INV_WASTE_CORRECTION_STOCK_VALUES,
		}).notNull(),
		reason: text('reason').notNull(),
		actorKind: text('actor_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		businessDate: text('business_date').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_waste_corrections_client').on(table.clientId),
		index('idx_inv_waste_corrections_waste').on(table.wasteId, table.createdAt),
		index('idx_inv_waste_corrections_group').on(table.groupId),
		check(
			'chk_inv_waste_corrections_kind',
			oneOf(table.kind, INV_WASTE_CORRECTION_KIND_VALUES),
		),
		check(
			'chk_inv_waste_corrections_quantity',
			sql`${table.previousQuantity} > 0 and ${table.newQuantity} >= 0`,
		),
	],
)

// Durable idempotency records for inventory writes (`withInventoryWrite`).
export const invIdempotencyKeys = sqliteTable(
	'inv_idempotency_keys',
	{
		scope: text('scope').notNull(),
		key: text('key').notNull(),
		requestHash: text('request_hash').notNull(),
		statusCode: integer('status_code').notNull(),
		responseJson: text('response_json').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		expiresAt: integer('expires_at').notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.scope, table.key] }),
		index('idx_inv_idempotency_keys_expires').on(table.expiresAt),
	],
)

// Where a location's inventory money and days come from. The App (control
// plane) knows each location's time zone and tax settings; it tells the region
// through the inventory context and the region keeps a copy here, so the tick,
// Station and sale work read it with no network call. `location_id = '*'` is
// the organization default (hints only). `currency` is the ONE currency of the
// location's inventory money: set from the App, else by the first priced
// delivery, and never changed once the location has valued movements.
export const invLocationSettings = sqliteTable(
	'inv_location_settings',
	{
		locationId: text('location_id').primaryKey(),
		currency: text('currency'),
		currencySource: text('currency_source', {
			enum: INV_LOCATION_CURRENCY_SOURCE_VALUES,
		}),
		timeZone: text('time_zone'),
		// Minutes after local midnight when the business day starts.
		dayStartMinutes: integer('day_start_minutes').notNull().default(240),
		pricesIncludeTax: integer('prices_include_tax', { mode: 'boolean' })
			.notNull()
			.default(false),
		// Tax rate in basis points (1500 = 15%); null when unknown.
		taxRateBp: integer('tax_rate_bp'),
		// Special hours synced from the location (closed dates skip repeat runs, #499).
		specialHours: text('special_hours'),
		// Per-location purchasing spending limits in org currency minor units (#500).
		orderLimitMinor: integer('order_limit_minor'),
		monthlyLimitMinor: integer('monthly_limit_minor'),
		// Key items need a second person's count (#525).
		secondCountRequired: integer('second_count_required', {
			mode: 'boolean',
		})
			.notNull()
			.default(false),
		/**
		 * Portions at or below which Station shows "N left" (#473). Default 5.
		 * Nothing is shown unless the ingredients were counted in the last 7 days.
		 */
		fewLeftThreshold: integer('few_left_threshold').notNull().default(5),
		version: integer('version').notNull().default(1),
		syncedAt: integer('synced_at'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		check(
			'chk_inv_location_settings_day_start',
			sql`${table.dayStartMinutes} between 0 and 1439`,
		),
		check(
			'chk_inv_location_settings_tax',
			sql`${table.taxRateBp} is null or ${table.taxRateBp} between 0 and 10000`,
		),
		check(
			'chk_inv_location_settings_source',
			sql`${table.currencySource} is null or ${table.currencySource} in ('app', 'delivery')`,
		),
	],
)

// The steps of an item's weighted average cost, so cancelling a delivery can
// rewind the average exactly. One row per priced delivery line (when it was
// priced) and per recorded batch of a made item. Append-only (triggers).
export const invCostEvents = sqliteTable(
	'inv_cost_events',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		kind: text('kind', { enum: INV_COST_EVENT_KIND_VALUES }).notNull(),
		// The delivery line that priced it (`delivery`, `confirm`); null for a batch.
		deliveryLineId: text('delivery_line_id').references(
			() => invDeliveryLines.id,
		),
		locationId: text('location_id').notNull(),
		quantity: integer('quantity').notNull(),
		costMicro: integer('cost_micro').notNull(),
		onHandBefore: integer('on_hand_before').notNull(),
		avgBeforeMicro: integer('avg_before_micro'),
		avgAfterMicro: integer('avg_after_micro').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_cost_events_item').on(table.itemId, table.createdAt),
		index('idx_inv_cost_events_line').on(table.deliveryLineId),
		check(
			'chk_inv_cost_events_kind',
			oneOf(table.kind, INV_COST_EVENT_KIND_VALUES),
		),
		check(
			'chk_inv_cost_events_amounts',
			sql`${table.quantity} >= 0 and ${table.costMicro} >= 0 and ${table.avgAfterMicro} >= 0 and (${table.avgBeforeMicro} is null or ${table.avgBeforeMicro} >= 0)`,
		),
	],
)

// Who changed what in inventory setup and records. Append-only (triggers).
// Ids and facts only: `detail` never holds a person's name, phone or email.
export const invAuditLog = sqliteTable(
	'inv_audit_log',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		actorKind: text('actor_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		action: text('action').notNull(),
		resourceType: text('resource_type').notNull(),
		resourceId: text('resource_id').notNull(),
		locationId: text('location_id'),
		detail: text('detail', { mode: 'json' }).$type<Record<string, unknown>>(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_audit_log_created').on(table.createdAt),
		index('idx_inv_audit_log_resource').on(
			table.resourceType,
			table.resourceId,
		),
		check(
			'chk_inv_audit_log_actor_kind',
			oneOf(table.actorKind, INV_ACTOR_KIND_VALUES),
		),
	],
)

// Notification dedupe and retry for the inventory tick. One row per thing that
// can happen once (`dedupe_key`: a business date for digests and due
// deliveries, a count id for review, a delivery id for a price rise). `pending`
// rows are retried by the next tick; counts and ids only, never a name or an
// amount.
export const invAlertLog = sqliteTable(
	'inv_alert_log',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		kind: text('kind', { enum: INV_ALERT_KIND_VALUES }).notNull(),
		locationId: text('location_id').notNull(),
		dedupeKey: text('dedupe_key').notNull(),
		count: integer('count').notNull(),
		status: text('status', { enum: INV_ALERT_STATUS_VALUES })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		sentAt: integer('sent_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_alert_log_event').on(
			table.kind,
			table.locationId,
			table.dedupeKey,
		),
		index('idx_inv_alert_log_status').on(table.status, table.createdAt),
		check('chk_inv_alert_log_kind', oneOf(table.kind, INV_ALERT_KIND_VALUES)),
		check(
			'chk_inv_alert_log_status',
			oneOf(table.status, INV_ALERT_STATUS_VALUES),
		),
		check('chk_inv_alert_log_count', sql`${table.count} >= 1`),
		check('chk_inv_alert_log_attempts', sql`${table.attempts} >= 0`),
	],
)

// ---------------------------------------------------------------------------
// Recipes (0035_inventory_recipes)
// ---------------------------------------------------------------------------

// A recipe is VERSIONED and kept: a change inserts a new row (version + 1,
// its own `effective_from`) and stamps the old one `superseded_at`; nothing is
// updated in place and nothing is deleted. A sale is costed and deducted with
// the version in force at the sale's time (the newest row whose
// `effective_from` is at or before it), so history never moves when an owner
// edits a dish. At most one row per owner is unsuperseded (the current one).
//
// Owners are opaque ids from the control plane (a menu item, variant or
// option id) or an `inv_items.id` for a made item. Menu NAMES are never
// copied here: the App joins them. `owner_id` is polymorphic, so it has no
// foreign key; a trigger checks that a made item's owner exists and is made.
//
// Variants (sizes): a variant recipe is EITHER a multiple of its item's
// current recipe (`multiplier_bp`, 10000 = 1x, no lines of its own) OR its own
// complete recipe (`multiplier_bp` null, its own lines, the item's recipe is
// not used). One rule, never mixed: a half of the base plus extras is an
// option. Other owners keep `multiplier_bp` null.
//
// Typed cost: a dish the owner will not break down (a bought-in dessert, a
// can) carries a fixed cost per dish in minor units of `typed_cost_currency`,
// shown as typed. It has no lines (trigger). On a multiplier variant it
// scales like a recipe. Made items have no typed cost.
//
// Made items: `makes_quantity` is how much one batch makes, in base
// thousandths of the made item; lines are the ingredients of one batch.
// Cycles are detected in `@repo/inventory` and the service; the trigger here
// only refuses the direct self-reference.
export const invRecipes = sqliteTable(
	'inv_recipes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		ownerKind: text('owner_kind', {
			enum: INV_RECIPE_OWNER_KIND_VALUES,
		}).notNull(),
		ownerId: text('owner_id').notNull(),
		// 1 for the first recipe of an owner, then +1 per change.
		version: integer('version').notNull().default(1),
		makesQuantity: integer('makes_quantity'),
		multiplierBp: integer('multiplier_bp'),
		typedCostMinor: integer('typed_cost_minor'),
		typedCostCurrency: text('typed_cost_currency'),
		// How it is made (free text from the operator). Named `method`, not
		// `notes`, which the person-erasure column guard treats as personal data.
		method: text('method'),
		// Epoch ms the recipe starts to apply to sales.
		effectiveFrom: integer('effective_from').notNull().default(nowMs),
		// When a newer version replaced it; null on the current one.
		supersededAt: integer('superseded_at'),
		createdByKind: text('created_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		createdById: text('created_by_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_recipes_owner_version').on(
			table.ownerKind,
			table.ownerId,
			table.version,
		),
		uniqueIndex('uniq_inv_recipes_current')
			.on(table.ownerKind, table.ownerId)
			.where(sql`${table.supersededAt} is null`),
		index('idx_inv_recipes_owner_effective').on(
			table.ownerKind,
			table.ownerId,
			table.effectiveFrom,
		),
		check(
			'chk_inv_recipes_owner_kind',
			oneOf(table.ownerKind, INV_RECIPE_OWNER_KIND_VALUES),
		),
		check(
			'chk_inv_recipes_created_by_kind',
			oneOf(table.createdByKind, INV_ACTOR_KIND_VALUES),
		),
		check('chk_inv_recipes_version', sql`${table.version} >= 1`),
		check(
			'chk_inv_recipes_makes',
			sql`(${table.ownerKind} = 'made_item' and ${table.makesQuantity} > 0) or (${table.ownerKind} <> 'made_item' and ${table.makesQuantity} is null)`,
		),
		check(
			'chk_inv_recipes_multiplier',
			sql`${table.multiplierBp} is null or (${table.ownerKind} = 'variant' and ${table.multiplierBp} between 1 and 1000000)`,
		),
		check(
			'chk_inv_recipes_typed_cost',
			sql`(${table.typedCostMinor} is null and ${table.typedCostCurrency} is null) or (${table.typedCostMinor} >= 0 and ${table.typedCostCurrency} is not null and ${table.ownerKind} <> 'made_item')`,
		),
		check(
			'chk_inv_recipes_effective',
			sql`${table.effectiveFrom} >= 0 and (${table.supersededAt} is null or ${table.supersededAt} >= 0)`,
		),
	],
)

// One ingredient of a recipe version: `quantity` is what ends up in the dish
// (or in one option, or in one batch), in base thousandths of the ingredient
// item. `usable_bp` is the usable yield after trim and cooking loss, so the
// raw quantity needed is `quantity * 10000 / usable_bp`. On an option recipe
// `mode = 'replace'` swaps the named base ingredient (oat milk replaces
// milk); everywhere else every line is `add`. One line per ingredient per
// recipe. Lines of a superseded recipe never change (trigger).
export const invRecipeLines = sqliteTable(
	'inv_recipe_lines',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		recipeId: text('recipe_id')
			.notNull()
			.references(() => invRecipes.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		quantity: integer('quantity').notNull(),
		usableBp: integer('usable_bp').notNull().default(10000),
		mode: text('mode', { enum: INV_RECIPE_LINE_MODE_VALUES })
			.notNull()
			.default('add'),
		replacesItemId: text('replaces_item_id').references(() => invItems.id),
		sortOrder: integer('sort_order').notNull().default(0),
	},
	(table) => [
		uniqueIndex('uniq_inv_recipe_lines_item').on(table.recipeId, table.itemId),
		index('idx_inv_recipe_lines_recipe').on(table.recipeId, table.sortOrder),
		index('idx_inv_recipe_lines_item').on(table.itemId),
		check(
			'chk_inv_recipe_lines_mode',
			oneOf(table.mode, INV_RECIPE_LINE_MODE_VALUES),
		),
		check(
			'chk_inv_recipe_lines_amounts',
			sql`${table.quantity} between 1 and 9000000000 and ${table.usableBp} between 1 and 10000`,
		),
		check(
			'chk_inv_recipe_lines_replaces',
			sql`(${table.mode} = 'add' and ${table.replacesItemId} is null) or (${table.mode} = 'replace' and ${table.replacesItemId} is not null and ${table.replacesItemId} <> ${table.itemId})`,
		),
	],
)

// What each sale source has deducted so far, per item and location, in base
// thousandths (usage is positive; the matching movements are negative).
// Settling a source computes the desired usage from its current lines and the
// recipes in force at the sale, diffs it against these rows and posts only the
// difference, so a replay, a revision or a cancellation converges. Written in
// the same transaction as the movements it explains. `source_type` is
// `restaurant_order` (web and QR rounds), `pos_order` (a Station sale) or
// `pos_void` (a line voided as quality waste; `source_id` is the void's id).
export const invSaleUsage = sqliteTable(
	'inv_sale_usage',
	{
		sourceType: text('source_type', {
			enum: INV_SALE_SOURCE_TYPE_VALUES,
		}).notNull(),
		sourceId: text('source_id').notNull(),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		locationId: text('location_id').notNull(),
		quantity: integer('quantity').notNull(),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({
			columns: [
				table.sourceType,
				table.sourceId,
				table.itemId,
				table.locationId,
			],
		}),
		index('idx_inv_sale_usage_item_location').on(
			table.itemId,
			table.locationId,
		),
		check(
			'chk_inv_sale_usage_source_type',
			oneOf(table.sourceType, INV_SALE_SOURCE_TYPE_VALUES),
		),
		check('chk_inv_sale_usage_quantity', sql`${table.quantity} >= 0`),
	],
)

// Sales waiting to be settled, queued in the sale's own transaction (like the
// loyalty settle queue) and settled after commit. One unsettled row per
// source; a source queued again after settling gets a new row. Ids and a short
// machine reason only: `last_error` never holds a name, phone or amount.
export const invOutbox = sqliteTable(
	'inv_outbox',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		sourceType: text('source_type', {
			enum: INV_SALE_SOURCE_TYPE_VALUES,
		}).notNull(),
		sourceId: text('source_id').notNull(),
		locationId: text('location_id').notNull(),
		queuedAt: integer('queued_at').notNull().default(nowMs),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: integer('next_attempt_at').notNull().default(nowMs),
		lastError: text('last_error'),
		settledAt: integer('settled_at'),
	},
	(table) => [
		uniqueIndex('uniq_inv_outbox_unsettled')
			.on(table.sourceType, table.sourceId)
			.where(sql`${table.settledAt} is null`),
		index('idx_inv_outbox_due')
			.on(table.nextAttemptAt)
			.where(sql`${table.settledAt} is null`),
		index('idx_inv_outbox_settled').on(table.settledAt),
		check(
			'chk_inv_outbox_source_type',
			oneOf(table.sourceType, INV_SALE_SOURCE_TYPE_VALUES),
		),
		check('chk_inv_outbox_attempts', sql`${table.attempts} >= 0`),
		check(
			'chk_inv_outbox_error',
			sql`${table.lastError} is null or length(${table.lastError}) <= 200`,
		),
	],
)

// Dishes and options taken off the menu because an ingredient ran out (phase
// 3 "auto sold out"). One row per location and menu entity while the sold-out
// state stands: `out` until stock comes back (the region then gives the dish
// back and deletes the row), or `undone` when a manager put the dish back with
// the stock still at zero (so it is not sold out again until the ingredient
// has been back in stock). `entity_id` is a control-plane menu id (opaque, no
// names); `cause_item_id` is the inventory item that ran out.
export const INV_SOLD_OUT_ENTITY_VALUES = ['item', 'modifier_option'] as const
export const INV_SOLD_OUT_STATE_VALUES = ['out', 'undone'] as const
export const invSoldOut = sqliteTable(
	'inv_sold_out',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		entityType: text('entity_type', {
			enum: INV_SOLD_OUT_ENTITY_VALUES,
		}).notNull(),
		entityId: text('entity_id').notNull(),
		causeItemId: text('cause_item_id')
			.notNull()
			.references(() => invItems.id),
		state: text('state', { enum: INV_SOLD_OUT_STATE_VALUES })
			.notNull()
			.default('out'),
		soldAt: integer('sold_at').notNull().default(nowMs),
		undoneAt: integer('undone_at'),
		undoneByKind: text('undone_by_kind', { enum: INV_ACTOR_KIND_VALUES }),
		undoneById: text('undone_by_id'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_sold_out_entity').on(
			table.locationId,
			table.entityType,
			table.entityId,
		),
		index('idx_inv_sold_out_cause').on(table.causeItemId),
		check(
			'chk_inv_sold_out_entity_type',
			oneOf(table.entityType, INV_SOLD_OUT_ENTITY_VALUES),
		),
		check(
			'chk_inv_sold_out_state',
			oneOf(table.state, INV_SOLD_OUT_STATE_VALUES),
		),
	],
)

/** Append-only manual availability changes for sold-out history (#368). Ids only. */
export const MENU_AVAILABILITY_EVENT_VALUES = [
	'unavailable',
	'available',
] as const
export const menuAvailabilityEvents = sqliteTable(
	'menu_availability_events',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		entityType: text('entity_type', {
			enum: INV_SOLD_OUT_ENTITY_VALUES,
		}).notNull(),
		entityId: text('entity_id').notNull(),
		event: text('event', {
			enum: MENU_AVAILABILITY_EVENT_VALUES,
		}).notNull(),
		occurredAt: integer('occurred_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date()),
	},
	(table) => [
		index('idx_menu_availability_events_lookup').on(
			table.locationId,
			table.entityId,
			table.occurredAt,
		),
	],
)

// ── Phase 4: prep ───────────────────────────────────────────────────────────

export const INV_PREP_STATUS_VALUES = [
	'todo',
	'in_progress',
	'done',
	'skipped',
] as const

// Which kitchen station makes a made item at a location. The stations are the
// ones the location already named in Kitchen setup (an opaque id here); a
// made item with no row (or no station) shows on every board.
export const invPrepItems = sqliteTable(
	'inv_prep_items',
	{
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		locationId: text('location_id').notNull(),
		stationId: text('station_id'),
		version: integer('version').notNull().default(1),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [primaryKey({ columns: [table.itemId, table.locationId] })],
)

// "Fill up to" per weekday (0 = Sunday ... 6 = Saturday, as `dayOfWeek`) for a
// made item at a location, in base thousandths. A weekday without a row uses
// the item's place level (`inv_item_places.fill_up_to_quantity`).
export const invPrepLevels = sqliteTable(
	'inv_prep_levels',
	{
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		locationId: text('location_id').notNull(),
		weekday: integer('weekday').notNull(),
		fillUpToQuantity: integer('fill_up_to_quantity').notNull(),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.itemId, table.locationId, table.weekday] }),
		check('chk_inv_prep_levels_weekday', sql`${table.weekday} between 0 and 6`),
		check(
			'chk_inv_prep_levels_quantity',
			sql`${table.fillUpToQuantity} between 0 and 9000000000`,
		),
	],
)

// One prep task: make `planned_quantity` of a made item at a location on a
// business date. One per item and day (the plan updates it until it is
// started). The numbers behind the suggestion are kept so the screen can
// explain itself. Done records a batch: `batch_source_id` is the movement
// source of what was made.
export const invPrepTasks = sqliteTable(
	'inv_prep_tasks',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		businessDate: text('business_date').notNull(),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		stationId: text('station_id'),
		plannedQuantity: integer('planned_quantity').notNull(),
		// What the plan was worked out from, base thousandths and basis points.
		fillUpToQuantity: integer('fill_up_to_quantity').notNull(),
		onHandQuantity: integer('on_hand_quantity').notNull(),
		demandBp: integer('demand_bp').notNull().default(10000),
		status: text('status', { enum: INV_PREP_STATUS_VALUES })
			.notNull()
			.default('todo'),
		startedAt: integer('started_at'),
		startedByKind: text('started_by_kind', { enum: INV_ACTOR_KIND_VALUES }),
		startedById: text('started_by_id'),
		doneAt: integer('done_at'),
		doneByKind: text('done_by_kind', { enum: INV_ACTOR_KIND_VALUES }),
		doneById: text('done_by_id'),
		madeQuantity: integer('made_quantity'),
		batchSourceId: text('batch_source_id'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_prep_tasks_day_item').on(
			table.locationId,
			table.businessDate,
			table.itemId,
		),
		index('idx_inv_prep_tasks_day').on(
			table.locationId,
			table.businessDate,
			table.status,
		),
		check(
			'chk_inv_prep_tasks_status',
			oneOf(table.status, INV_PREP_STATUS_VALUES),
		),
		check(
			'chk_inv_prep_tasks_quantities',
			sql`${table.plannedQuantity} >= 0 and ${table.fillUpToQuantity} >= 0 and (${table.madeQuantity} is null or ${table.madeQuantity} >= 0)`,
		),
		check(
			'chk_inv_prep_tasks_done',
			sql`${table.status} <> 'done' or (${table.doneAt} is not null and ${table.madeQuantity} is not null)`,
		),
	],
)

// ── Phase 5: transfers ──────────────────────────────────────────────────────

export const INV_TRANSFER_KIND_VALUES = ['transfer', 'request'] as const
// Where a sent line's transfer price came from (#526): the item's fixed price,
// its cost plus a percentage, or none (valued at cost).
export const INV_TRANSFER_PRICE_SOURCE_VALUES = [
	'fixed',
	'cost_plus',
	'cost',
] as const
export const INV_TRANSFER_PRICE_MODE_VALUES = [
	'none',
	'fixed',
	'cost_plus',
] as const
export const INV_TRANSFER_STATUS_VALUES = [
	'requested',
	'draft',
	'sent',
	'received',
	'cancelled',
] as const

// Stock moving between two locations of the organization, or a branch asking a
// central kitchen for stock (`kind = 'request'`). Stock leaves the sender when
// the transfer is sent (`transfer_out` movements) and enters the receiver when
// it is received (`transfer_in`); the difference is missing in transit and
// stays on the record. A closed transfer (received, cancelled) never changes
// (trigger).
export const invTransfers = sqliteTable(
	'inv_transfers',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		number: integer('number').notNull(),
		kind: text('kind', { enum: INV_TRANSFER_KIND_VALUES }).notNull(),
		status: text('status', { enum: INV_TRANSFER_STATUS_VALUES }).notNull(),
		fromLocationId: text('from_location_id').notNull(),
		toLocationId: text('to_location_id').notNull(),
		note: text('note'),
		clientId: text('client_id').notNull(),
		createdByKind: text('created_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		createdById: text('created_by_id'),
		sentAt: integer('sent_at'),
		sentByKind: text('sent_by_kind', { enum: INV_ACTOR_KIND_VALUES }),
		sentById: text('sent_by_id'),
		receivedAt: integer('received_at'),
		receivedByKind: text('received_by_kind', { enum: INV_ACTOR_KIND_VALUES }),
		receivedById: text('received_by_id'),
		cancelledAt: integer('cancelled_at'),
		// The last edit of the lines while the transfer was still open (#477),
		// and the place that made it, so a request the sender changed shows as
		// changed to the branch that asked.
		editedAt: integer('edited_at'),
		editedByLocationId: text('edited_by_location_id'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_transfers_number').on(table.number),
		uniqueIndex('uniq_inv_transfers_client').on(table.clientId),
		index('idx_inv_transfers_from').on(table.fromLocationId, table.status),
		index('idx_inv_transfers_to').on(table.toLocationId, table.status),
		check(
			'chk_inv_transfers_kind',
			oneOf(table.kind, INV_TRANSFER_KIND_VALUES),
		),
		check(
			'chk_inv_transfers_status',
			oneOf(table.status, INV_TRANSFER_STATUS_VALUES),
		),
		check(
			'chk_inv_transfers_places',
			sql`${table.fromLocationId} <> ${table.toLocationId}`,
		),
		check(
			'chk_inv_transfers_start',
			sql`(${table.kind} = 'request' and ${table.status} <> 'draft') or (${table.kind} = 'transfer' and ${table.status} <> 'requested')`,
		),
	],
)

export const invTransferLines = sqliteTable(
	'inv_transfer_lines',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		transferId: text('transfer_id')
			.notNull()
			.references(() => invTransfers.id),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		requestedQuantity: integer('requested_quantity').notNull(),
		sentQuantity: integer('sent_quantity'),
		receivedQuantity: integer('received_quantity'),
		// Average cost per base unit (micro-minor) when it was sent, so what
		// arrives is valued at what left. Null when the item had no cost.
		unitCostMicro: integer('unit_cost_micro'),
		costCurrency: text('cost_currency'),
		// What the line asked for before the other place changed it (#477);
		// null until it was.
		askedQuantity: integer('asked_quantity'),
		// The transfer price per base unit (micro-minor), fixed when the
		// transfer was sent (#526) and never changed after. Null: no price was
		// set for the item, so the receiver is charged the cost above.
		priceMicro: integer('price_micro'),
		priceSource: text('price_source', {
			enum: INV_TRANSFER_PRICE_SOURCE_VALUES,
		}),
		sortOrder: integer('sort_order').notNull().default(0),
	},
	(table) => [
		uniqueIndex('uniq_inv_transfer_lines_item').on(
			table.transferId,
			table.itemId,
		),
		index('idx_inv_transfer_lines_item').on(table.itemId),
		check(
			'chk_inv_transfer_lines_quantities',
			sql`${table.requestedQuantity} >= 0 and (${table.sentQuantity} is null or ${table.sentQuantity} >= 0) and (${table.receivedQuantity} is null or ${table.receivedQuantity} >= 0)`,
		),
	],
)

// Per item at the SENDING location (#526): the transfer price a branch is
// charged and whether branches may ask for it. A row is only made when an
// owner sets something; no row means "no price, branches may request it".
// The price in force is read when a transfer is sent and copied onto its lines.
export const invTransferTerms = sqliteTable(
	'inv_transfer_terms',
	{
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		locationId: text('location_id').notNull(),
		branchRequestable: integer('branch_requestable', { mode: 'boolean' })
			.notNull()
			.default(true),
		priceMode: text('price_mode', { enum: INV_TRANSFER_PRICE_MODE_VALUES })
			.notNull()
			.default('none'),
		// Per base unit, micro-minor (as costs), with the currency it is in.
		fixedPriceMicro: integer('fixed_price_micro'),
		currency: text('currency'),
		// Cost plus this many basis points (1000 = cost + 10%).
		markupBp: integer('markup_bp'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.itemId, table.locationId] }),
		index('idx_inv_transfer_terms_location').on(table.locationId),
		check(
			'chk_inv_transfer_terms_mode',
			oneOf(table.priceMode, INV_TRANSFER_PRICE_MODE_VALUES),
		),
		check(
			'chk_inv_transfer_terms_price',
			sql`(${table.fixedPriceMicro} is null or ${table.fixedPriceMicro} >= 0) and (${table.markupBp} is null or (${table.markupBp} >= 0 and ${table.markupBp} <= 100000)) and (${table.priceMode} <> 'fixed' or (${table.fixedPriceMicro} is not null and ${table.currency} is not null)) and (${table.priceMode} <> 'cost_plus' or ${table.markupBp} is not null)`,
		),
	],
)

// ── Setup: unit change, groups, merge, checks, sold-out alerts ──────────────
// (tenant migration 0062_inventory_setup; #494, #495, #493, #510, #478)

// An item's base unit changed (#494). The ledger is NOT rewritten: older
// rows stay in the unit they were written in and readers convert them with
// this record (`new = old * factor_num / factor_den`). The row is inserted
// open (`completed_at` null) in the same transaction that changes the item,
// which is what the triggers look for before they allow a base unit or a used
// unit size to change; the transaction closes it before it commits.
export const invUnitChanges = sqliteTable(
	'inv_unit_changes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		fromUnit: text('from_unit', { enum: INV_BASE_UNIT_VALUES }).notNull(),
		toUnit: text('to_unit', { enum: INV_BASE_UNIT_VALUES }).notNull(),
		// New thousandths in one old thousandth, as a fraction of two integers.
		factorNum: integer('factor_num').notNull(),
		factorDen: integer('factor_den').notNull(),
		actorKind: text('actor_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
		completedAt: integer('completed_at'),
	},
	(table) => [
		index('idx_inv_unit_changes_item').on(table.itemId, table.createdAt),
		check(
			'chk_inv_unit_changes_factor',
			sql`${table.factorNum} > 0 and ${table.factorDen} > 0`,
		),
	],
)

// An ingredient group (#495): the group IS an item (`inv_items` row, never
// counted, bought or stocked itself); recipes name it like any item and the
// engine takes stock from its members, primary first. A group has no
// movements and no costs of its own: its stock is the members' total and its
// cost is the primary's.
export const invItemGroups = sqliteTable('inv_item_groups', {
	itemId: text('item_id')
		.primaryKey()
		.references(() => invItems.id),
	createdAt: integer('created_at').notNull().default(nowMs),
})

// `member_quantity` member thousandths equal `group_quantity` group
// thousandths (a bottle counted in pieces is 1 piece = 1000 ml). `rank` 0 is
// the primary. An item belongs to at most one group.
export const invItemGroupMembers = sqliteTable(
	'inv_item_group_members',
	{
		groupItemId: text('group_item_id')
			.notNull()
			.references(() => invItemGroups.itemId),
		memberItemId: text('member_item_id')
			.notNull()
			.references(() => invItems.id),
		rank: integer('rank').notNull(),
		memberQuantity: integer('member_quantity').notNull().default(1),
		groupQuantity: integer('group_quantity').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.groupItemId, table.memberItemId] }),
		uniqueIndex('uniq_inv_item_group_members_member').on(table.memberItemId),
		uniqueIndex('uniq_inv_item_group_members_rank').on(
			table.groupItemId,
			table.rank,
		),
		check(
			'chk_inv_item_group_members_amounts',
			sql`${table.rank} >= 0 and ${table.memberQuantity} > 0 and ${table.groupQuantity} > 0`,
		),
	],
)

export const INV_MERGE_KIND_VALUES = ['item', 'supplier'] as const
export const INV_MERGE_STATUS_VALUES = ['done', 'undone'] as const

// A merge of a duplicate into the item or supplier to keep (#493), with what
// moved so an undo within 24 hours puts it back as it was. Ids and numbers
// only (`snapshot`).
export const invMerges = sqliteTable(
	'inv_merges',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		kind: text('kind', { enum: INV_MERGE_KIND_VALUES }).notNull(),
		keptId: text('kept_id').notNull(),
		mergedId: text('merged_id').notNull(),
		status: text('status', { enum: INV_MERGE_STATUS_VALUES })
			.notNull()
			.default('done'),
		snapshot: text('snapshot', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		actorKind: text('actor_kind', { enum: INV_ACTOR_KIND_VALUES }).notNull(),
		actorId: text('actor_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
		undoUntil: integer('undo_until').notNull(),
		undoneAt: integer('undone_at'),
	},
	(table) => [
		index('idx_inv_merges_kept').on(table.kind, table.keptId),
		index('idx_inv_merges_merged').on(table.kind, table.mergedId),
		check('chk_inv_merges_kind', oneOf(table.kind, INV_MERGE_KIND_VALUES)),
		check(
			'chk_inv_merges_status',
			oneOf(table.status, INV_MERGE_STATUS_VALUES),
		),
	],
)

// A "Check your setup" finding the owner dismissed (#510). `fingerprint` is
// the evidence the finding rested on when it was dismissed; the finding
// comes back when the data (so the fingerprint) changes.
export const invSetupDismissals = sqliteTable('inv_setup_dismissals', {
	key: text('key').primaryKey(),
	fingerprint: text('fingerprint').notNull(),
	dismissedByKind: text('dismissed_by_kind', {
		enum: INV_ACTOR_KIND_VALUES,
	}).notNull(),
	dismissedById: text('dismissed_by_id'),
	dismissedAt: integer('dismissed_at').notNull().default(nowMs),
})

export const INV_SOLD_OUT_ALERT_KIND_VALUES = ['out', 'back'] as const

// Outbox of sold-out and come-back alerts (#478): one row per dish taken off
// the menu or given back because of stock. The dispatcher groups unsent rows
// per location and kind into one alert per 15 minutes and marks them sent.
// Ids only: the App joins dish names, the ingredient name is read from
// `cause_item_id` when the alert is built.
export const invSoldOutAlerts = sqliteTable(
	'inv_sold_out_alerts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		kind: text('kind', { enum: INV_SOLD_OUT_ALERT_KIND_VALUES }).notNull(),
		entityType: text('entity_type', {
			enum: INV_SOLD_OUT_ENTITY_VALUES,
		}).notNull(),
		entityId: text('entity_id').notNull(),
		causeItemId: text('cause_item_id')
			.notNull()
			.references(() => invItems.id),
		createdAt: integer('created_at').notNull().default(nowMs),
		sentAt: integer('sent_at'),
		eventId: text('event_id'),
	},
	(table) => [
		index('idx_inv_sold_out_alerts_pending').on(
			table.locationId,
			table.kind,
			table.sentAt,
		),
		check(
			'chk_inv_sold_out_alerts_kind',
			oneOf(table.kind, INV_SOLD_OUT_ALERT_KIND_VALUES),
		),
	],
)

// ── Purchasing (#505, #506, #504, #502, #501, #507, #466) ───────────────────
// (tenant migration 0063_purchasing)

// Append-only price history for supplier products and market buys, with the
// import or delivery effective date. Reused across #505 price-list imports,
// #506 setup imports, #504 invoice confirmation and #466 cash market buys.
export const invSupplierProductPrices = sqliteTable(
	'inv_supplier_product_prices',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		supplierId: text('supplier_id')
			.notNull()
			.references(() => invSuppliers.id),
		supplierProductId: text('supplier_product_id').references(
			() => invSupplierProducts.id,
		),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		packName: text('pack_name'),
		packBaseQuantity: integer('pack_base_quantity').notNull(),
		priceMinor: integer('price_minor').notNull(),
		currency: text('currency').notNull(),
		source: text('source', { enum: INV_PRICE_HISTORY_SOURCE_VALUES }).notNull(),
		deliveryLineId: text('delivery_line_id').references(
			() => invDeliveryLines.id,
		),
		effectiveAt: integer('effective_at').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_supplier_product_prices_product').on(
			table.supplierProductId,
			table.effectiveAt,
		),
		index('idx_inv_supplier_product_prices_item').on(
			table.itemId,
			table.effectiveAt,
		),
		index('idx_inv_supplier_product_prices_supplier').on(
			table.supplierId,
			table.itemId,
			table.effectiveAt,
		),
		check(
			'chk_inv_supplier_product_prices_source',
			oneOf(table.source, INV_PRICE_HISTORY_SOURCE_VALUES),
		),
		check(
			'chk_inv_supplier_product_prices_amounts',
			sql`${table.priceMinor} >= 0 and ${table.packBaseQuantity} > 0`,
		),
	],
)

// Resumable background import session for "Start from your invoices" (#506).
// Holds up to 50 uploaded invoices or price lists and the grouped proposal
// while the owner reviews; nothing writes to suppliers, items or products
// until the apply step.
export const invSetupImports = sqliteTable(
	'inv_setup_imports',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		status: text('status', { enum: INV_SETUP_IMPORT_STATUS_VALUES })
			.notNull()
			.default('reading'),
		totalFiles: integer('total_files').notNull(),
		completedFiles: integer('completed_files').notNull().default(0),
		failedFiles: integer('failed_files').notNull().default(0),
		proposalJson: text('proposal_json', { mode: 'json' }).$type<
			Record<string, unknown>
		>(),
		createdByKind: text('created_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		createdById: text('created_by_id'),
		appliedAt: integer('applied_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_setup_imports_status').on(table.status, table.createdAt),
		check(
			'chk_inv_setup_imports_status',
			oneOf(table.status, INV_SETUP_IMPORT_STATUS_VALUES),
		),
		check(
			'chk_inv_setup_imports_actor',
			oneOf(table.createdByKind, INV_ACTOR_KIND_VALUES),
		),
		check(
			'chk_inv_setup_imports_counts',
			sql`${table.totalFiles} > 0 and ${table.completedFiles} >= 0 and ${table.failedFiles} >= 0`,
		),
	],
)

export const invSetupImportFiles = sqliteTable(
	'inv_setup_import_files',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		importId: text('import_id')
			.notNull()
			.references(() => invSetupImports.id, { onDelete: 'cascade' }),
		fileName: text('file_name').notNull(),
		contentType: text('content_type').notNull(),
		fileKind: text('file_kind', {
			enum: INV_SETUP_IMPORT_FILE_KIND_VALUES,
		}).notNull(),
		storageKey: text('storage_key'),
		inlineContent: text('inline_content'),
		status: text('status', { enum: INV_SETUP_IMPORT_FILE_STATUS_VALUES })
			.notNull()
			.default('pending'),
		errorCode: text('error_code'),
		readJson: text('read_json', { mode: 'json' }).$type<
			Record<string, unknown>
		>(),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_setup_import_files_import').on(table.importId, table.status),
		check(
			'chk_inv_setup_import_files_kind',
			oneOf(table.fileKind, INV_SETUP_IMPORT_FILE_KIND_VALUES),
		),
		check(
			'chk_inv_setup_import_files_status',
			oneOf(table.status, INV_SETUP_IMPORT_FILE_STATUS_VALUES),
		),
	],
)

// ── Order planning (#498, #497, #499, #500, #508, #520) ────────────────────
// (tenant migration 0064_order_planning_cost_insight)

export type InvRepeatOrderFixedLine = {
	itemId: string
	supplierProductId: string | null
	packs: number
}

// Recurring draft schedule for a supplier at one location (#499).
// Always produces drafts (never sends automatically); runs on the hourly tick.
export const invRepeatOrders = sqliteTable(
	'inv_repeat_orders',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		clientId: text('client_id').notNull(),
		locationId: text('location_id').notNull(),
		supplierId: text('supplier_id')
			.notNull()
			.references(() => invSuppliers.id),
		sourceOrderId: text('source_order_id').references(() => invOrders.id),
		cadenceWeeks: integer('cadence_weeks').notNull(),
		// JSON array of weekdays (0 = Sunday … 6 = Saturday).
		weekdays: text('weekdays', { mode: 'json' })
			.$type<number[]>()
			.notNull()
			.default(sql`'[]'`),
		mode: text('mode', { enum: INV_REPEAT_ORDER_MODE_VALUES })
			.notNull()
			.default('fixed_lines'),
		// Local anchor date (`YYYY-MM-DD`) used for 2-week and 4-week cadence math.
		anchorDate: text('anchor_date').notNull(),
		// Snapshot of fixed lines when mode = 'fixed_lines'.
		linesJson: text('lines_json', { mode: 'json' })
			.$type<InvRepeatOrderFixedLine[]>()
			.notNull()
			.default(sql`'[]'`),
		note: text('note'),
		status: text('status', { enum: INV_REPEAT_ORDER_STATUS_VALUES })
			.notNull()
			.default('active'),
		createdByKind: text('created_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		createdById: text('created_by_id'),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_repeat_orders_client').on(table.clientId),
		index('idx_inv_repeat_orders_location_status').on(
			table.locationId,
			table.status,
		),
		index('idx_inv_repeat_orders_supplier').on(table.supplierId),
		check(
			'chk_inv_repeat_orders_cadence',
			sql`${table.cadenceWeeks} in (1, 2, 4)`,
		),
		check('chk_inv_repeat_orders_weekdays', sql`json_valid(${table.weekdays})`),
		check(
			'chk_inv_repeat_orders_mode',
			oneOf(table.mode, INV_REPEAT_ORDER_MODE_VALUES),
		),
		check('chk_inv_repeat_orders_lines', sql`json_valid(${table.linesJson})`),
		check(
			'chk_inv_repeat_orders_status',
			oneOf(table.status, INV_REPEAT_ORDER_STATUS_VALUES),
		),
		check(
			'chk_inv_repeat_orders_actor',
			oneOf(table.createdByKind, INV_ACTOR_KIND_VALUES),
		),
	],
)

// Individual occurrences of a repeat order: skipped by operator, skipped for a
// closed holiday (special hours), or drafted before the supplier's cut-off.
export const invRepeatOrderRuns = sqliteTable(
	'inv_repeat_order_runs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		repeatOrderId: text('repeat_order_id')
			.notNull()
			.references(() => invRepeatOrders.id, { onDelete: 'cascade' }),
		deliveryDate: text('delivery_date').notNull(),
		cutoffDate: text('cutoff_date').notNull(),
		cutoffTime: text('cutoff_time').notNull(),
		status: text('status', {
			enum: INV_REPEAT_ORDER_RUN_STATUS_VALUES,
		}).notNull(),
		orderId: text('order_id').references(() => invOrders.id),
		note: text('note'),
		alertStatus: text('alert_status', {
			enum: INV_ALERT_DELIVERY_STATUS_VALUES,
		})
			.notNull()
			.default('sent'),
		alertAttempts: integer('alert_attempts').notNull().default(0),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_repeat_order_runs_date').on(
			table.repeatOrderId,
			table.deliveryDate,
		),
		index('idx_inv_repeat_order_runs_alert').on(
			table.alertStatus,
			table.createdAt,
		),
		check(
			'chk_inv_repeat_order_runs_status',
			oneOf(table.status, INV_REPEAT_ORDER_RUN_STATUS_VALUES),
		),
		check(
			'chk_inv_repeat_order_runs_alert',
			oneOf(table.alertStatus, INV_ALERT_DELIVERY_STATUS_VALUES),
		),
	],
)

// ==========================================
// KITCHEN FRESHNESS (#479 #523 #521 #488 #503 #529, 0076_inventory_freshness)
// ==========================================

// A quantity received (or made) with a use-by date (#479). Append-only
// (triggers): the ledger stays the one stock record. What is left of a lot is
// read, never stored: stock is used oldest date first, so the dated stock that
// remains is the newest lots up to the ledger's on-hand figure (see
// `remainingLots` in `@repo/inventory`). `confirm` lots (a person checked the
// dates on the shelf) start a new baseline: older lots no longer count.
export const invStockLots = sqliteTable(
	'inv_stock_lots',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		itemId: text('item_id')
			.notNull()
			.references(() => invItems.id),
		// `YYYY-MM-DD` in the location's calendar: the last day to use it.
		useByDate: text('use_by_date').notNull(),
		// Base thousandths received with this date.
		quantity: integer('quantity').notNull(),
		sourceType: text('source_type', {
			enum: INV_STOCK_LOT_SOURCE_VALUES,
		}).notNull(),
		// A delivery line or batch id; `<confirm id>:<date>` for a confirmation.
		sourceId: text('source_id').notNull(),
		baseline: integer('baseline', { mode: 'boolean' }).notNull().default(false),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_stock_lots_source').on(
			table.sourceType,
			table.sourceId,
		),
		index('idx_inv_stock_lots_item').on(
			table.locationId,
			table.itemId,
			table.useByDate,
		),
		check('chk_inv_stock_lots_quantity', sql`${table.quantity} > 0`),
		check(
			'chk_inv_stock_lots_source',
			oneOf(table.sourceType, INV_STOCK_LOT_SOURCE_VALUES),
		),
		check(
			'chk_inv_stock_lots_date',
			sql`${table.useByDate} glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
		),
	],
)

// Stock taken from one lot on purpose (waste of expired stock, a cancelled
// delivery) rather than oldest first. Append-only (triggers).
export const invLotTakes = sqliteTable(
	'inv_lot_takes',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		lotId: text('lot_id')
			.notNull()
			.references(() => invStockLots.id),
		quantity: integer('quantity').notNull(),
		reason: text('reason', { enum: INV_LOT_TAKE_REASON_VALUES }).notNull(),
		// The waste entry or delivery line the take belongs to.
		sourceId: text('source_id').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_lot_takes_source').on(table.lotId, table.sourceId),
		index('idx_inv_lot_takes_lot').on(table.lotId),
		check('chk_inv_lot_takes_quantity', sql`${table.quantity} > 0`),
		check(
			'chk_inv_lot_takes_reason',
			oneOf(table.reason, INV_LOT_TAKE_REASON_VALUES),
		),
	],
)

export type InvInvoiceReadLine = {
	/** The words on the invoice line. */
	description: string
	/** The matched item, when the reader's words matched one. */
	itemId: string | null
	quantity: number | null
	unit: string | null
	lineTotalMinor: number | null
}

// Supplier invoices waiting to be matched (#503): emailed to the location's
// invoice address, uploaded in the App, or photographed on Station. Files go to
// the region's storage; the control plane keeps only the location code.
export const invInvoiceInbox = sqliteTable(
	'inv_invoice_inbox',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		source: text('source', { enum: INV_INVOICE_INBOX_SOURCE_VALUES }).notNull(),
		// The mail's Message-ID: one row per message and location.
		messageId: text('message_id'),
		fromAddress: text('from_address'),
		subject: text('subject'),
		// A key of the stored email body (text), when there was one.
		bodyKey: text('body_key'),
		sizeBytes: integer('size_bytes').notNull().default(0),
		senderState: text('sender_state', {
			enum: INV_INVOICE_SENDER_STATE_VALUES,
		})
			.notNull()
			.default('known'),
		status: text('status', { enum: INV_INVOICE_INBOX_STATUS_VALUES })
			.notNull()
			.default('new'),
		readState: text('read_state', { enum: INV_INVOICE_READ_STATE_VALUES })
			.notNull()
			.default('not_configured'),
		// What the reader found (all optional; a person checks them).
		supplierId: text('supplier_id').references(() => invSuppliers.id),
		supplierName: text('supplier_name'),
		invoiceNumber: text('invoice_number'),
		invoiceDate: text('invoice_date'),
		totalMinor: integer('total_minor'),
		currency: text('currency'),
		linesJson: text('lines_json', { mode: 'json' }).$type<
			InvInvoiceReadLine[]
		>(),
		// Another inbox invoice with the same supplier and number.
		duplicateOfId: text('duplicate_of_id'),
		orderId: text('order_id').references(() => invOrders.id),
		deliveryId: text('delivery_id').references(() => invDeliveries.id),
		addedByKind: text('added_by_kind', { enum: INV_ACTOR_KIND_VALUES }),
		addedById: text('added_by_id'),
		receivedAt: integer('received_at').notNull().default(nowMs),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_invoice_inbox_message')
			.on(table.locationId, table.messageId)
			.where(sql`${table.messageId} is not null`),
		index('idx_inv_invoice_inbox_location').on(
			table.locationId,
			table.status,
			table.receivedAt,
		),
		index('idx_inv_invoice_inbox_number').on(
			table.supplierId,
			table.invoiceNumber,
		),
		check(
			'chk_inv_invoice_inbox_source',
			oneOf(table.source, INV_INVOICE_INBOX_SOURCE_VALUES),
		),
		check(
			'chk_inv_invoice_inbox_status',
			oneOf(table.status, INV_INVOICE_INBOX_STATUS_VALUES),
		),
		check(
			'chk_inv_invoice_inbox_sender',
			oneOf(table.senderState, INV_INVOICE_SENDER_STATE_VALUES),
		),
		check(
			'chk_inv_invoice_inbox_read',
			oneOf(table.readState, INV_INVOICE_READ_STATE_VALUES),
		),
	],
)

export const invInvoiceInboxFiles = sqliteTable(
	'inv_invoice_inbox_files',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		inboxId: text('inbox_id')
			.notNull()
			.references(() => invInvoiceInbox.id),
		storageKey: text('storage_key').notNull(),
		contentType: text('content_type').notNull(),
		sizeBytes: integer('size_bytes').notNull(),
		// The sender's file name with anything but letters, digits and . _ - removed.
		fileName: text('file_name'),
		position: integer('position').notNull().default(0),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_inv_invoice_inbox_files_inbox').on(
			table.inboxId,
			table.position,
		),
	],
)

// Senders the owner allowed to email invoices (#503), by address.
export const invInvoiceSenders = sqliteTable(
	'inv_invoice_senders',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		address: text('address').notNull(),
		supplierId: text('supplier_id').references(() => invSuppliers.id),
		allowedByKind: text('allowed_by_kind', {
			enum: INV_ACTOR_KIND_VALUES,
		}).notNull(),
		allowedById: text('allowed_by_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_invoice_senders_address').on(table.address),
	],
)

// A ready-made back-of-house routine, on or off at one location (#529).
export const invRoutines = sqliteTable(
	'inv_routines',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		key: text('key', { enum: INV_ROUTINE_KEY_VALUES }).notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
		version: integer('version').notNull().default(1),
		enabledAt: integer('enabled_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_routines_location_key').on(
			table.locationId,
			table.key,
		),
		check('chk_inv_routines_key', oneOf(table.key, INV_ROUTINE_KEY_VALUES)),
	],
)

// One run of a routine and what it did. `run_key` makes a run happen once: a
// count id, a date, or a date and supplier. A routine drafts and tells a person;
// it never sends anything itself.
export const invRoutineRuns = sqliteTable(
	'inv_routine_runs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		routineId: text('routine_id')
			.notNull()
			.references(() => invRoutines.id),
		locationId: text('location_id').notNull(),
		key: text('key', { enum: INV_ROUTINE_KEY_VALUES }).notNull(),
		runKey: text('run_key').notNull(),
		status: text('status', { enum: INV_ROUTINE_RUN_STATUS_VALUES }).notNull(),
		// Counts, ids and names of this region; never leaves it except as a count.
		summaryJson: text('summary_json', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull()
			.default(sql`'{}'`),
		alertStatus: text('alert_status', {
			enum: INV_ALERT_DELIVERY_STATUS_VALUES,
		})
			.notNull()
			.default('sent'),
		alertAttempts: integer('alert_attempts').notNull().default(0),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_inv_routine_runs_key').on(
			table.locationId,
			table.key,
			table.runKey,
		),
		index('idx_inv_routine_runs_routine').on(table.routineId, table.createdAt),
		index('idx_inv_routine_runs_alert').on(table.alertStatus, table.createdAt),
		check(
			'chk_inv_routine_runs_status',
			oneOf(table.status, INV_ROUTINE_RUN_STATUS_VALUES),
		),
		check(
			'chk_inv_routine_runs_summary',
			sql`json_valid(${table.summaryJson})`,
		),
	],
)

export type InvStockLotRow = typeof invStockLots.$inferSelect
export type InvLotTakeRow = typeof invLotTakes.$inferSelect
export type InvInvoiceInboxRow = typeof invInvoiceInbox.$inferSelect
export type InvInvoiceInboxFileRow = typeof invInvoiceInboxFiles.$inferSelect
export type InvRoutineRow = typeof invRoutines.$inferSelect
export type InvRoutineRunRow = typeof invRoutineRuns.$inferSelect

export type InvRepeatOrderRow = typeof invRepeatOrders.$inferSelect
export type InvRepeatOrderRunRow = typeof invRepeatOrderRuns.$inferSelect
export type InvSupplierProductPriceRow =
	typeof invSupplierProductPrices.$inferSelect
export type InvSetupImportRow = typeof invSetupImports.$inferSelect
export type InvSetupImportFileRow = typeof invSetupImportFiles.$inferSelect
export type InvUnitChangeRow = typeof invUnitChanges.$inferSelect
export type InvItemGroupMemberRow = typeof invItemGroupMembers.$inferSelect
export type InvMergeRow = typeof invMerges.$inferSelect
export type InvSoldOutAlertRow = typeof invSoldOutAlerts.$inferSelect

export type InvTransferRow = typeof invTransfers.$inferSelect
export type InvTransferLineRow = typeof invTransferLines.$inferSelect
export type InvPrepTaskRow = typeof invPrepTasks.$inferSelect
export type InvSoldOutRow = typeof invSoldOut.$inferSelect
export type InvSettingsRow = typeof invSettings.$inferSelect
export type InvStorageAreaRow = typeof invStorageAreas.$inferSelect
export type InvItemRow = typeof invItems.$inferSelect
export type InvItemUnitRow = typeof invItemUnits.$inferSelect
export type InvItemPlaceRow = typeof invItemPlaces.$inferSelect
export type InvCountListRow = typeof invCountLists.$inferSelect
export type InvMovementRow = typeof invMovements.$inferSelect
export type NewInvMovementRow = typeof invMovements.$inferInsert
export type InvItemCostRow = typeof invItemCosts.$inferSelect
export type InvCountRow = typeof invCounts.$inferSelect
export type InvCountEntryRow = typeof invCountEntries.$inferSelect
export type InvSupplierRow = typeof invSuppliers.$inferSelect
export type InvSupplierProductRow = typeof invSupplierProducts.$inferSelect
export type InvDeliveryRow = typeof invDeliveries.$inferSelect
export type InvDeliveryLineRow = typeof invDeliveryLines.$inferSelect
export type InvWasteRow = typeof invWaste.$inferSelect
export type InvAuditLogRow = typeof invAuditLog.$inferSelect
export type InvOrderRow = typeof invOrders.$inferSelect
export type InvOrderLineRow = typeof invOrderLines.$inferSelect
export type InvAlertLogRow = typeof invAlertLog.$inferSelect
export type InvRecipeRow = typeof invRecipes.$inferSelect
export type InvRecipeLineRow = typeof invRecipeLines.$inferSelect
export type InvSaleUsageRow = typeof invSaleUsage.$inferSelect
export type InvOutboxRow = typeof invOutbox.$inferSelect

// ==========================================
// MARKETING AUDIENCES, ORDER / BIRTHDAY / CART JOURNEY TRIGGERS (#98 #99 #100 #151 #150)
// ==========================================

/**
 * Saved audiences (#98): rules over orders, visits, loyalty and profile
 * (`@repo/common/marketing-audiences`). The definition holds numbers and ids
 * only, never a guest. Membership is evaluated at send time, never stored.
 * `system_key` marks a ready-made audience so a second first visit adds none.
 */
export const marketingAudiences = sqliteTable(
	'marketing_audiences',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		name: text('name').notNull(),
		definition: text('definition', { mode: 'json' }).notNull(),
		// Counts the saves; a broadcast or automation stores the one it used.
		version: integer('version').notNull().default(1),
		systemKey: text('system_key'),
		createdBy: text('created_by'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_marketing_audiences_name').on(sql`lower(${table.name})`),
		uniqueIndex('uniq_marketing_audiences_system_key')
			.on(table.systemKey)
			.where(sql`${table.systemKey} IS NOT NULL`),
	],
)

/**
 * Organization-wide marketing settings, one JSON row per key (`frequency_cap`:
 * at most N marketing messages per guest per 7 days; `cart_reminder`: the delay
 * and the smallest cart). No guest data.
 */
export const marketingSettings = sqliteTable('marketing_settings', {
	key: text('key').primaryKey(),
	value: text('value', { mode: 'json' }).notNull(),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

/**
 * What an order, birthday or cart trigger already started, so it fires once
 * (#99 #151 #150). `(customer, trigger, ref)` is the key: `order_first_placed`
 * ref `first`; `order_completed` ref the order; `guest_lapsed` ref
 * `<journey>:<last order ms>` (one per quiet spell, re-armed by the next
 * order); `birthday_coming_up` ref the year; `cart_left_behind` ref the cart's
 * version. A `pending` row is a claim: promoted to `fired` once the journey
 * started, retried when stale. No contact data.
 */
export const orderJourneyEmissions = sqliteTable(
	'order_journey_emissions',
	{
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		trigger: text('trigger').notNull(),
		ref: text('ref').notNull(),
		state: text('state', { enum: ['pending', 'fired'] })
			.notNull()
			.default('pending'),
		emittedAt: integer('emitted_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.customerId, table.trigger, table.ref] }),
		index('idx_order_journey_emissions_trigger').on(
			table.trigger,
			table.emittedAt,
		),
	],
)

/**
 * The cart a signed-in guest with marketing consent left at checkout (#150):
 * ids and quantities only, no contact, address or name. One row per customer;
 * every quote overwrites it, an order or an empty cart clears it, and it is
 * deleted after 7 days and on person erasure.
 */
export const customerCarts = sqliteTable(
	'customer_carts',
	{
		customerId: text('customer_id')
			.primaryKey()
			.references(() => customers.id, { onDelete: 'cascade' }),
		locationId: text('location_id').notNull(),
		currency: text('currency').notNull(),
		subtotalCents: integer('subtotal_cents').notNull(),
		items: text('items', { mode: 'json' }).notNull(),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		remindedAt: integer('reminded_at'),
	},
	(table) => [index('idx_customer_carts_updated').on(table.updatedAt)],
)

// ==========================================
// Guest push notifications (#105)
// ==========================================

export const CUSTOMER_PUSH_PLATFORMS = ['ios', 'android'] as const
/** Service categories (on by default once the OS allows push); marketing is a `push` subscription. */
export const CUSTOMER_PUSH_CATEGORIES = [
	'orders',
	'bookings',
	'rewards',
] as const
export type CustomerPushCategory = (typeof CUSTOMER_PUSH_CATEGORIES)[number]

/**
 * A guest's phone, registered for push by the branded customer app. The token
 * is sealed (`token_ciphertext`, AES-256-GCM) and only its HMAC (`token_hash`)
 * is searchable; at most 10 devices per customer (the oldest is dropped).
 * Signing out deletes the row; a token the push service reports invalid is
 * deleted. Regional data: included in person erasure.
 */
export const customerPushDevices = sqliteTable(
	'customer_push_devices',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		platform: text('platform', { enum: CUSTOMER_PUSH_PLATFORMS }).notNull(),
		tokenCiphertext: text('token_ciphertext').notNull(),
		tokenHash: text('token_hash').notNull(),
		appId: text('app_id'),
		locale: text('locale').notNull().default('en'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }).notNull(),
	},
	(table) => [
		uniqueIndex('uniq_customer_push_devices_token').on(table.tokenHash),
		index('idx_customer_push_devices_customer').on(
			table.customerId,
			table.lastSeenAt,
		),
	],
)

/** A guest's switch for one service category; a missing row means on. */
export const customerPushPreferences = sqliteTable(
	'customer_push_preferences',
	{
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		category: text('category', { enum: CUSTOMER_PUSH_CATEGORIES }).notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
	},
	(table) => [primaryKey({ columns: [table.customerId, table.category] })],
)

export const PUSH_MESSAGE_KINDS = [
	'order_status',
	'booking',
	'reward',
	'marketing',
] as const
export const PUSH_MESSAGE_STATUSES = [
	'queued',
	'sent',
	'delivered',
	'failed',
	'invalid_token',
	'skipped',
] as const

/**
 * The push send log: idempotency (one row per kind, reference and device, so a
 * retried hook never sends twice) and the broadcast metrics (sent, delivered,
 * opened). It holds ids and a status, never a title, body or any guest data.
 */
export const pushMessages = sqliteTable(
	'push_messages',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		kind: text('kind', { enum: PUSH_MESSAGE_KINDS }).notNull(),
		/** What the push is about: `<order id>:<status>`, a booking event key, a campaign id... */
		ref: text('ref').notNull(),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		deviceId: text('device_id').notNull(),
		campaignId: text('campaign_id'),
		status: text('status', { enum: PUSH_MESSAGE_STATUSES })
			.notNull()
			.default('queued'),
		/** A short machine reason (`push_token_invalid`, `provider_error`...). */
		errorCode: text('error_code'),
		/** The provider's receipt id, for the delivery check. */
		ticketId: text('ticket_id'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		sentAt: integer('sent_at', { mode: 'timestamp_ms' }),
		deliveredAt: integer('delivered_at', { mode: 'timestamp_ms' }),
		openedAt: integer('opened_at', { mode: 'timestamp_ms' }),
	},
	(table) => [
		uniqueIndex('uniq_push_messages_kind_ref_device').on(
			table.kind,
			table.ref,
			table.deviceId,
		),
		index('idx_push_messages_campaign').on(table.campaignId),
		index('idx_push_messages_customer').on(table.customerId),
		index('idx_push_messages_receipt').on(table.status, table.ticketId),
	],
)

// ==========================================
// Guest dish photo submissions (#148)
// ==========================================

export const GUEST_PHOTO_SUBMISSION_STATUSES = [
	'staged',
	'pending',
	'approved',
	'rejected',
	'added',
] as const
export type GuestPhotoSubmissionStatus =
	(typeof GUEST_PHOTO_SUBMISSION_STATUSES)[number]

/**
 * Guest-submitted dish photos awaiting or following operator moderation (#148).
 * Regional data: `staged`, `pending`, and `rejected` rows (and their R2 objects)
 * are deleted on person erasure; `approved`/`added` rows have `customer_id` and
 * `order_id` unlinked.
 */
export const guestPhotoSubmissions = sqliteTable(
	'guest_photo_submissions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orgId: text('org_id').notNull(),
		customerId: text('customer_id').references(() => customers.id, {
			onDelete: 'set null',
		}),
		orderId: text('order_id'),
		itemId: text('item_id').notNull(),
		objectKey: text('object_key').notNull(),
		contentType: text('content_type').notNull(),
		byteSize: integer('byte_size').notNull(),
		status: text('status', { enum: GUEST_PHOTO_SUBMISSION_STATUSES })
			.notNull()
			.default('pending'),
		consentText: text('consent_text'),
		consentVersion: text('consent_version'),
		consentedAt: integer('consented_at', { mode: 'timestamp_ms' }),
		decidedAt: integer('decided_at', { mode: 'timestamp_ms' }),
		/** Opaque control-plane operator user ID. */
		decidedByUserId: text('decided_by_user_id'),
		addedAt: integer('added_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(nowMs),
	},
	(table) => [
		index('idx_guest_photo_submissions_customer').on(table.customerId),
		index('idx_guest_photo_submissions_org_customer_created').on(
			table.orgId,
			table.customerId,
			table.createdAt,
		),
		index('idx_guest_photo_submissions_order_item').on(
			table.orderId,
			table.itemId,
		),
		index('idx_guest_photo_submissions_status_decided').on(
			table.status,
			table.decidedAt,
		),
		index('idx_guest_photo_submissions_status_created').on(
			table.status,
			table.createdAt,
		),
		index('idx_guest_photo_submissions_org_status_created').on(
			table.orgId,
			table.status,
			table.createdAt,
		),
	],
)

export type GuestPhotoSubmission = typeof guestPhotoSubmissions.$inferSelect
export type NewGuestPhotoSubmission = typeof guestPhotoSubmissions.$inferInsert

/**
 * Inbound text replies that were acted on (#75): one row per provider message,
 * so a provider retry is processed once. Holds the provider's message id, an
 * HMAC of the sender's number and the keyword matched, and nothing else: the
 * body is never stored beyond the keyword. Pruned after 90 days.
 */
export const SMS_INBOUND_KEYWORDS = ['stop', 'start', 'help'] as const
export const smsInboundEvents = sqliteTable(
	'sms_inbound_events',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		providerMessageId: text('provider_message_id').notNull(),
		phoneHash: text('phone_hash').notNull(),
		keyword: text('keyword', { enum: SMS_INBOUND_KEYWORDS }).notNull(),
		receivedAt: integer('received_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_sms_inbound_events_provider_message').on(
			table.providerMessageId,
		),
		index('idx_sms_inbound_events_received').on(table.receivedAt),
	],
)

export type SmsInboundEvent = typeof smsInboundEvents.$inferSelect

/**
 * Short links on the organization's own site (#159): `<site>/l/<code>` sends a
 * guest to a path of the same site with UTM values. Created by an operator
 * (`link`), for a print's QR code (`print`) or by a broadcast or automation
 * (`message`, one per `(ref, target)`). Targets are paths on the own site only,
 * never an external URL.
 */
export const SHORT_LINK_KINDS = ['link', 'print', 'message'] as const
export type ShortLinkKind = (typeof SHORT_LINK_KINDS)[number]
export const shortLinks = sqliteTable(
	'short_links',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		/** 7 random characters; the public part of the link. */
		code: text('code').notNull(),
		kind: text('kind', { enum: SHORT_LINK_KINDS }).notNull(),
		/** What made it: a print design id, a campaign id or a journey step. Opaque. */
		ref: text('ref'),
		label: text('label'),
		/** A path starting with `/` on the organization's own site, with its query. */
		targetPath: text('target_path').notNull(),
		utmSource: text('utm_source'),
		utmMedium: text('utm_medium'),
		utmCampaign: text('utm_campaign'),
		utmContent: text('utm_content'),
		/** The Menuza campaign id (`mzc`) a click carries, with the step id for journeys. */
		campaignId: text('campaign_id'),
		stepId: text('step_id'),
		disabledAt: integer('disabled_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_short_links_code').on(table.code),
		uniqueIndex('uniq_short_links_kind_ref_target')
			.on(table.kind, table.ref, table.targetPath)
			.where(sql`${table.ref} IS NOT NULL`),
		index('idx_short_links_kind').on(table.kind, table.createdAt),
	],
)

export type ShortLink = typeof shortLinks.$inferSelect

/**
 * Clicks per link per day (#159). Only a count: no address, no user agent, no
 * person. `day` is the UTC calendar date (`YYYY-MM-DD`).
 */
export const shortLinkClicksDaily = sqliteTable(
	'short_link_clicks_daily',
	{
		linkId: text('link_id')
			.notNull()
			.references(() => shortLinks.id, { onDelete: 'cascade' }),
		day: text('day').notNull(),
		clicks: integer('clicks').notNull().default(0),
	},
	(table) => [primaryKey({ columns: [table.linkId, table.day] })],
)

// ==========================================
// Order steps (#243)
// ==========================================
// When an online order was placed, accepted (or declined), started, ready,
// handed over or sent out, and delivered, written inside the existing status
// changes. Append-only (triggers in migration 0068): a step taken back is a
// new `undone` row and a step done again a new `done` row, so both stay and
// the latest counts. `at` is when it happened (the till's time for a Station
// step taken offline, with `offline` set); `recorded_at` is the server's.
// `actor_id` is an opaque member, device or staff id: never a name, and the
// row holds no guest data.
export const restaurantOrderSteps = sqliteTable(
	'restaurant_order_steps',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		// Deleted with its order (the order's own deletion), never on its own.
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		step: text('step', { enum: [...ORDER_STEP_VALUES] }).notNull(),
		event: text('event', { enum: [...ORDER_STEP_EVENT_VALUES] })
			.notNull()
			.default('done'),
		at: integer('at').notNull(),
		recordedAt: integer('recorded_at').notNull().default(nowMs),
		actorKind: text('actor_kind', {
			enum: [...ORDER_STEP_ACTOR_KIND_VALUES],
		}).notNull(),
		actorId: text('actor_id'),
		source: text('source', { enum: [...ORDER_STEP_SOURCE_VALUES] }).notNull(),
		offline: integer('offline', { mode: 'boolean' }).notNull().default(false),
	},
	(table) => [
		index('idx_restaurant_order_steps_order').on(
			table.orderId,
			table.recordedAt,
		),
		index('idx_restaurant_order_steps_step_at').on(table.step, table.at),
		check(
			'chk_restaurant_order_steps_step',
			oneOf(table.step, ORDER_STEP_VALUES),
		),
		check(
			'chk_restaurant_order_steps_event',
			oneOf(table.event, ORDER_STEP_EVENT_VALUES),
		),
	],
)
export type RestaurantOrderStepRecord = typeof restaurantOrderSteps.$inferSelect

// ---------------------------------------------------------------------------
// Cloud printers (#117, #426)
// ---------------------------------------------------------------------------

export const PRINT_PROTOCOLS = ['star_cloudprnt', 'epson_sdp'] as const
export type PrintProtocol = (typeof PRINT_PROTOCOLS)[number]
export const PRINT_JOB_KINDS = [
	'kitchen',
	'receipt',
	'test',
	'drawer',
	'label',
] as const
export type PrintJobKind = (typeof PRINT_JOB_KINDS)[number]
export const PRINT_JOB_STATUSES = [
	'queued',
	'offered',
	'printed',
	'failed',
	'flagged',
	'cancelled',
] as const
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number]

/**
 * A cloud-connected receipt or kitchen printer at one location. It polls this
 * node with a credential only it holds: the secret is shown to the operator
 * once and only a keyed hash is stored. A printer is not a tablet: no staff
 * session, no heartbeat; it may only poll for, fetch and acknowledge its own
 * jobs.
 */
export const printDevices = sqliteTable(
	'print_devices',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		name: text('name').notNull(),
		secretHash: text('secret_hash').notNull(),
		protocol: text('protocol', { enum: [...PRINT_PROTOCOLS] }).notNull(),
		widthMm: integer('width_mm').notNull().default(80),
		copies: integer('copies').notNull().default(1),
		// What it prints: `{ kitchen, receipts, stationIds, isDefault,
		// deliveryAddress, arabicFont }` (see `@repo/common/print-devices`).
		routes: text('routes', { mode: 'json' }).notNull().default({}),
		lastSeenAt: integer('last_seen_at'),
		// The latest status the printer reported: `ok`, `out_of_paper`,
		// `cover_open`, `offline` or `error`. Technical only.
		status: text('status').notNull().default('unknown'),
		statusAt: integer('status_at'),
		lastTestAt: integer('last_test_at'),
		lastTestResult: text('last_test_result'),
		revokedAt: integer('revoked_at'),
		revokedBy: text('revoked_by'),
		createdBy: text('created_by').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_print_devices_secret_hash').on(table.secretHash),
		index('idx_print_devices_location').on(table.locationId, table.revokedAt),
	],
)

/**
 * One thing for one printer to print. `payload` is the ticket document
 * (`@repo/common/print-ticket`) the node built when the job was queued: it
 * never holds a guest phone number or payment details. A job is offered,
 * acknowledged and finished once; an unacknowledged one is offered again after
 * 30 seconds, at most 5 times, then flagged.
 */
export const printJobs = sqliteTable(
	'print_jobs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		deviceId: text('device_id')
			.notNull()
			.references(() => printDevices.id, { onDelete: 'cascade' }),
		locationId: text('location_id').notNull(),
		sourceType: text('source_type').notNull(),
		sourceId: text('source_id').notNull(),
		kind: text('kind', { enum: [...PRINT_JOB_KINDS] }).notNull(),
		// What made this job: `accepted`, `sent:<round>`, `paid`, `reprint:<id>`.
		// Unique with the source, so a hook that runs twice queues one job.
		dedupeKey: text('dedupe_key').notNull(),
		payload: text('payload', { mode: 'json' }).notNull(),
		status: text('status', { enum: [...PRINT_JOB_STATUSES] })
			.notNull()
			.default('queued'),
		attempts: integer('attempts').notNull().default(0),
		offeredAt: integer('offered_at'),
		printedAt: integer('printed_at'),
		failedReason: text('failed_reason'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('uniq_print_jobs_dedupe').on(
			table.deviceId,
			table.sourceType,
			table.sourceId,
			table.kind,
			table.dedupeKey,
		),
		index('idx_print_jobs_device_status').on(
			table.deviceId,
			table.status,
			table.createdAt,
		),
		index('idx_print_jobs_source').on(table.sourceType, table.sourceId),
	],
)

export type PrintDevice = typeof printDevices.$inferSelect
export type PrintJob = typeof printJobs.$inferSelect

// ---------------------------------------------------------------------------
// Own-driver deliveries (#287, #324). The restaurant's own drivers take ready
// delivery orders as a run. Regional data only: a run names a driver (a staff
// member) and orders; guest names, phones and addresses are read from the order
// while a run is open and are never copied here. Reports read these tables with
// the order step rows and show zones, never an address.
// ---------------------------------------------------------------------------

export const DELIVERY_RUN_STATUS_VALUES = [
	'assigned',
	'on_the_road',
	'completed',
	'cancelled',
] as const
export type DeliveryRunStatus = (typeof DELIVERY_RUN_STATUS_VALUES)[number]

export const DELIVERY_STOP_STATUS_VALUES = [
	'pending',
	'picked_up',
	'delivered',
	'problem',
	'released',
] as const
export type DeliveryStopStatus = (typeof DELIVERY_STOP_STATUS_VALUES)[number]

/** A stop that still holds its order: one active stop per order, so no order has two drivers. */
export const DELIVERY_ACTIVE_STOP_STATUSES = [
	'pending',
	'picked_up',
	'problem',
] as const

export const DELIVERY_PROBLEM_KIND_VALUES = [
	'not_home',
	'wrong_address',
	'refused',
	'cannot_reach',
	'other',
] as const
export type DeliveryProblemKind = (typeof DELIVERY_PROBLEM_KIND_VALUES)[number]

export const DELIVERY_ACTOR_KIND_VALUES = ['manager', 'driver'] as const
export type DeliveryActorKind = (typeof DELIVERY_ACTOR_KIND_VALUES)[number]

// A driver who is unavailable gets no new assignments; current ones finish.
// No row means available.
export const deliveryDriverStatus = sqliteTable('delivery_driver_status', {
	staffId: text('staff_id')
		.primaryKey()
		.references(() => staffMembers.id, { onDelete: 'cascade' }),
	unavailable: integer('unavailable', { mode: 'boolean' })
		.notNull()
		.default(false),
	updatedBy: text('updated_by'),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

export const deliveryRuns = sqliteTable(
	'delivery_runs',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		driverStaffId: text('driver_staff_id')
			.notNull()
			.references(() => staffMembers.id),
		status: text('status', { enum: [...DELIVERY_RUN_STATUS_VALUES] })
			.notNull()
			.default('assigned'),
		// Who made the run: a manager assigned it, or the driver claimed it. An
		// opaque member id or `staff:<id>`, never a name.
		createdByKind: text('created_by_kind', {
			enum: [...DELIVERY_ACTOR_KIND_VALUES],
		}).notNull(),
		createdById: text('created_by_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
		pickedUpAt: integer('picked_up_at'),
		completedAt: integer('completed_at'),
		cancelledAt: integer('cancelled_at'),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_delivery_runs_driver').on(table.driverStaffId, table.status),
		index('idx_delivery_runs_location').on(
			table.locationId,
			table.status,
			table.createdAt,
		),
		check(
			'chk_delivery_runs_status',
			oneOf(table.status, DELIVERY_RUN_STATUS_VALUES),
		),
		check(
			'chk_delivery_runs_actor',
			oneOf(table.createdByKind, DELIVERY_ACTOR_KIND_VALUES),
		),
	],
)

export const deliveryRunStops = sqliteTable(
	'delivery_run_stops',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		runId: text('run_id')
			.notNull()
			.references(() => deliveryRuns.id, { onDelete: 'cascade' }),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id),
		stopNo: integer('stop_no').notNull(),
		status: text('status', { enum: [...DELIVERY_STOP_STATUS_VALUES] })
			.notNull()
			.default('pending'),
		// What the driver collects in cash on delivery (pay at handoff, unpaid),
		// worked out when the order is assigned; and what they say they collected.
		cashDueCents: integer('cash_due_cents').notNull().default(0),
		cashCollectedCents: integer('cash_collected_cents').notNull().default(0),
		// The order's delivery zone, copied for reports (a zone, never an address).
		zoneId: text('zone_id'),
		problemKind: text('problem_kind', {
			enum: [...DELIVERY_PROBLEM_KIND_VALUES],
		}),
		deliveredByKind: text('delivered_by_kind', {
			enum: [...DELIVERY_ACTOR_KIND_VALUES],
		}),
		createdAt: integer('created_at').notNull().default(nowMs),
		pickedUpAt: integer('picked_up_at'),
		deliveredAt: integer('delivered_at'),
		problemAt: integer('problem_at'),
		releasedAt: integer('released_at'),
	},
	(table) => [
		// An order cannot be held by two drivers: one active stop per order.
		uniqueIndex('uniq_delivery_stops_active_order')
			.on(table.orderId)
			.where(sql`${table.status} in ('pending', 'picked_up', 'problem')`),
		uniqueIndex('uniq_delivery_stops_run_no').on(table.runId, table.stopNo),
		index('idx_delivery_stops_run').on(table.runId),
		index('idx_delivery_stops_order').on(table.orderId),
		check(
			'chk_delivery_stops_status',
			oneOf(table.status, DELIVERY_STOP_STATUS_VALUES),
		),
		check(
			'chk_delivery_stops_problem',
			sql`${table.problemKind} is null or ${table.problemKind} in ('not_home', 'wrong_address', 'refused', 'cannot_reach', 'other')`,
		),
	],
)

// The driver's last shared position while a run is open (#287). Optional: only
// a driver who taps "Share my location" has one. Deleted when the run ends, so
// no coordinate outlives the run it was for.
export const deliveryRunPositions = sqliteTable('delivery_run_positions', {
	runId: text('run_id')
		.primaryKey()
		.references(() => deliveryRuns.id, { onDelete: 'cascade' }),
	lat: real('lat').notNull(),
	lng: real('lng').notNull(),
	updatedAt: integer('updated_at').notNull().default(nowMs),
})

// What a driver is told when a manager changes their deliveries (#287): given a
// run, had one taken away or handed to someone else, or had a stop taken back.
// The order number only: no guest name, phone or address. Read once by the
// driver's device, then kept a day for the audit.
export const DELIVERY_NOTICE_KIND_VALUES = [
	'assigned',
	'taken_away',
	'stop_released',
] as const
export type DeliveryNoticeKind = (typeof DELIVERY_NOTICE_KIND_VALUES)[number]

export const deliveryDriverNotices = sqliteTable(
	'delivery_driver_notices',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		staffId: text('staff_id')
			.notNull()
			.references(() => staffMembers.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: [...DELIVERY_NOTICE_KIND_VALUES] }).notNull(),
		runId: text('run_id'),
		// The order numbers the notice is about (a short list), never a guest.
		orderNumbers: text('order_numbers').notNull().default(''),
		createdAt: integer('created_at').notNull().default(nowMs),
		readAt: integer('read_at'),
	},
	(table) => [
		index('idx_delivery_notices_staff').on(table.staffId, table.readAt),
		check(
			'chk_delivery_notices_kind',
			oneOf(table.kind, DELIVERY_NOTICE_KIND_VALUES),
		),
	],
)

export type DeliveryRun = typeof deliveryRuns.$inferSelect
export type DeliveryRunStop = typeof deliveryRunStops.$inferSelect

// ==========================================
// GUEST ORDERING (migration 0077_guest_ordering)
// Saved addresses (#113), favorite dishes (#158), test order codes (#119),
// order problem reports (#191) and group orders (#170). Every row is guest data
// in the region; person erasure removes it (person-erasure-service.ts).
// ==========================================

// A delivery address saved on the guest account (#113). The point comes from a
// successful geocode (a signed delivery quote), never from free text, and is
// always re-quoted at checkout. Up to 10 per customer, one default.
export const customerAddresses = sqliteTable(
	'customer_addresses',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		label: text('label').notNull(),
		formatted: text('formatted').notNull(),
		line1: text('line1').notNull(),
		unit: text('unit'),
		city: text('city').notNull(),
		state: text('state'),
		postalCode: text('postal_code'),
		country: text('country'),
		// Gate code, buzzer: the guest's words, at most 280 characters.
		notes: text('notes'),
		lat: real('lat').notNull(),
		lng: real('lng').notNull(),
		isDefault: integer('is_default', { mode: 'boolean' })
			.notNull()
			.default(false),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_customer_addresses_customer').on(table.customerId),
		// One default per customer.
		uniqueIndex('customer_addresses_one_default')
			.on(table.customerId)
			.where(sql`${table.isDefault} = 1`),
		check(
			'chk_customer_addresses_notes',
			sql`${table.notes} is null or length(${table.notes}) <= 280`,
		),
	],
)
export type CustomerAddress = typeof customerAddresses.$inferSelect

// A favorite dish (#158): the dish id only; names and prices come from the menu.
export const customerFavorites = sqliteTable(
	'customer_favorites',
	{
		customerId: text('customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		itemId: text('item_id').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		primaryKey({ columns: [table.customerId, table.itemId] }),
		index('idx_customer_favorites_customer').on(
			table.customerId,
			table.createdAt,
		),
	],
)
export type CustomerFavorite = typeof customerFavorites.$inferSelect

// Test order codes (#119). The code itself is an HMAC and is never stored; this
// table holds its nonce: written when the code is minted (so the daily limit
// per location can be counted) and stamped when it is spent (one order per
// code). Pruned after a day by the regional tick.
export const testOrderNonces = sqliteTable(
	'test_order_nonces',
	{
		nonce: text('nonce').primaryKey(),
		locationId: text('location_id').notNull(),
		mintedAt: integer('minted_at').notNull().default(nowMs),
		usedAt: integer('used_at'),
	},
	(table) => [
		index('idx_test_order_nonces_location').on(
			table.locationId,
			table.mintedAt,
		),
	],
)

export type OrderProblemItemSnapshot = {
	lineIndex: number
	itemId: string
	name: string
	quantity: number
	amountCents: number
}

// A guest's report that something was wrong with an order (#191). One open
// report per order: a second submission adds to it. The thread
// (`order_problem_replies`) is append-only.
export const orderProblems = sqliteTable(
	'order_problems',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id),
		// Denormalised for the inbox and reports (ids, not guest data).
		locationId: text('location_id').notNull(),
		kind: text('kind', { enum: [...ORDER_PROBLEM_KINDS] }).notNull(),
		itemRefs: text('item_refs', { mode: 'json' })
			.$type<OrderProblemItemSnapshot[]>()
			.notNull()
			.default([]),
		note: text('note'),
		photoKey: text('photo_key'),
		photoContentType: text('photo_content_type'),
		status: text('status', { enum: [...ORDER_PROBLEM_STATUSES] })
			.notNull()
			.default('open'),
		resolution: text('resolution', { enum: [...ORDER_PROBLEM_RESOLUTIONS] }),
		resolvedBy: text('resolved_by'),
		resolvedAt: integer('resolved_at'),
		// What the answer gave: a provider or recorded refund row, or a credit code.
		refundId: text('refund_id'),
		refundCents: integer('refund_cents'),
		creditCodeId: text('credit_code_id'),
		creditCents: integer('credit_cents'),
		creditExpiresAt: integer('credit_expires_at'),
		// Manager alerts: the new-report event went out, the 24-hour one went out.
		notifiedAt: integer('notified_at'),
		unansweredNotifiedAt: integer('unanswered_notified_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		// One open report per order.
		uniqueIndex('order_problems_one_open')
			.on(table.orderId)
			.where(sql`${table.status} = 'open'`),
		index('idx_order_problems_order').on(table.orderId),
		index('idx_order_problems_status').on(table.status, table.createdAt),
		index('idx_order_problems_location').on(table.locationId, table.createdAt),
		check('chk_order_problems_kind', oneOf(table.kind, ORDER_PROBLEM_KINDS)),
		check(
			'chk_order_problems_status',
			oneOf(table.status, ORDER_PROBLEM_STATUSES),
		),
		check(
			'chk_order_problems_resolution',
			sql`${table.resolution} is null or ${table.resolution} in ('refund', 'credit', 'reply', 'closed')`,
		),
	],
)
export type OrderProblem = typeof orderProblems.$inferSelect

// The thread of a report: what the guest said, what the restaurant answered,
// and what the answer did. Append-only (triggers keep every column but a
// `body` the erasure empties).
export const orderProblemReplies = sqliteTable(
	'order_problem_replies',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		problemId: text('problem_id')
			.notNull()
			.references(() => orderProblems.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: [...ORDER_PROBLEM_ENTRY_KINDS] }).notNull(),
		authorKind: text('author_kind', {
			enum: [...ORDER_PROBLEM_AUTHOR_KINDS],
		}).notNull(),
		// The operator's user id, never a name; null for the guest and the system.
		authorId: text('author_id'),
		body: text('body'),
		// The guest's retry key (a UUID): a repeated submission is the same entry.
		idempotencyKey: text('idempotency_key'),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_order_problem_replies_problem').on(
			table.problemId,
			table.createdAt,
		),
		uniqueIndex('order_problem_replies_idempotency')
			.on(table.idempotencyKey)
			.where(sql`${table.idempotencyKey} is not null`),
		check(
			'chk_order_problem_replies_kind',
			oneOf(table.kind, ORDER_PROBLEM_ENTRY_KINDS),
		),
	],
)
export type OrderProblemReply = typeof orderProblemReplies.$inferSelect

// A group order (#170). The host is a signed-in customer; friends join with a
// first name and a link. `version` is bumped on every change so checkout can
// refuse a total the host did not see (409 `group_changed`).
export const groupCarts = sqliteTable(
	'group_carts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		locationId: text('location_id').notNull(),
		hostCustomerId: text('host_customer_id')
			.notNull()
			.references(() => customers.id, { onDelete: 'cascade' }),
		hostFirstName: text('host_first_name').notNull(),
		status: text('status', { enum: [...GROUP_STATUSES] })
			.notNull()
			.default('open'),
		deadlineAt: integer('deadline_at'),
		perPersonLimitMinor: integer('per_person_limit_minor'),
		totalLimitMinor: integer('total_limit_minor'),
		shareTokenVersion: integer('share_token_version').notNull().default(1),
		version: integer('version').notNull().default(1),
		orderId: text('order_id'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_group_carts_host').on(table.hostCustomerId),
		index('idx_group_carts_updated').on(table.updatedAt),
		check('chk_group_carts_status', oneOf(table.status, GROUP_STATUSES)),
	],
)
export type GroupCart = typeof groupCarts.$inferSelect

export const groupCartPeople = sqliteTable(
	'group_cart_people',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		groupId: text('group_id')
			.notNull()
			.references(() => groupCarts.id, { onDelete: 'cascade' }),
		firstName: text('first_name').notNull(),
		isHost: integer('is_host', { mode: 'boolean' }).notNull().default(false),
		doneAt: integer('done_at'),
		// The person's own token, 256 random bits; only its hash is stored.
		tokenHash: text('token_hash').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_group_cart_people_group').on(table.groupId),
		uniqueIndex('group_cart_people_token_unique').on(table.tokenHash),
		// One host per group.
		uniqueIndex('group_cart_people_one_host')
			.on(table.groupId)
			.where(sql`${table.isHost} = 1`),
	],
)
export type GroupCartPerson = typeof groupCartPeople.$inferSelect

export const groupCartLines = sqliteTable(
	'group_cart_lines',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		groupId: text('group_id')
			.notNull()
			.references(() => groupCarts.id, { onDelete: 'cascade' }),
		personId: text('person_id')
			.notNull()
			.references(() => groupCartPeople.id, { onDelete: 'cascade' }),
		// The cart line exactly as `POST /orders` takes it (dish, variant, options).
		line: text('line', { mode: 'json' }).notNull(),
		itemName: text('item_name').notNull(),
		// The line's price when it was added, for the limits; checkout re-prices.
		amountMinor: integer('amount_minor').notNull().default(0),
		version: integer('version').notNull().default(1),
		createdAt: integer('created_at').notNull().default(nowMs),
	},
	(table) => [
		index('idx_group_cart_lines_group').on(table.groupId),
		index('idx_group_cart_lines_person').on(table.personId),
	],
)
export type GroupCartLine = typeof groupCartLines.$inferSelect

// ==========================================
// Phone agent quality loop (#354, #200) and the unstarted-order call (#258)
// ==========================================

export const VOICE_CALL_REVIEW_VERDICT_VALUES = [
	'good',
	'needs_improvement',
] as const

/**
 * An operator's judgement of how the agent handled a call (#354). One row per
 * member per call (unique), editable. `note` is free text that may hold guest
 * details: it lives only here and is never sent to the control plane or logs.
 * A trigger (migration 0078) clears `call_id`, `note` and `transcript_offset`
 * when the call is deleted, so the reason counts stay for statistics and the
 * note goes with the call; the retention purge clears the same two fields when
 * it clears the transcript.
 */
export const voiceCallReviews = sqliteTable(
	'voice_call_reviews',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		callId: text('call_id').references(() => voiceCalls.id, {
			onDelete: 'set null',
		}),
		// The control-plane member who wrote it: an opaque id, never a name.
		reviewerUserId: text('reviewer_user_id').notNull(),
		verdict: text('verdict', {
			enum: [...VOICE_CALL_REVIEW_VERDICT_VALUES],
		}).notNull(),
		reasons: text('reasons', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		note: text('note'),
		// Index of the transcript turn the review refers to.
		transcriptOffset: integer('transcript_offset'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
	},
	(table) => [
		uniqueIndex('voice_call_reviews_call_reviewer_unique').on(
			table.callId,
			table.reviewerUserId,
		),
		index('idx_voice_call_reviews_call').on(table.callId),
		index('idx_voice_call_reviews_created').on(table.createdAt),
		check(
			'chk_voice_call_reviews_verdict',
			sql`${table.verdict} in ('good', 'needs_improvement')`,
		),
		check(
			'chk_voice_call_reviews_note',
			sql`${table.note} is null or length(${table.note}) <= 1000`,
		),
	],
)
export type VoiceCallReview = typeof voiceCallReviews.$inferSelect

export const PHONE_AGENT_SUGGESTION_KIND_VALUES = [
	'faq',
	'term',
	'rule',
] as const
export const PHONE_AGENT_SUGGESTION_STATUS_VALUES = [
	'open',
	'approved',
	'rejected',
	'expired',
] as const

/**
 * A change to the agent's knowledge drafted from real calls (#200): a question
 * and answer, a key term or a training rule. Drafted in this region from
 * transcripts with caller numbers and names removed, shown to an operator, and
 * applied only when approved (through the App's existing knowledge action).
 * `fingerprint` is a hash of the normalised subject, so a rejected one is not
 * proposed again for 90 days. `source_call_ids` are the calls it came from.
 */
export const phoneAgentSuggestions = sqliteTable(
	'phone_agent_suggestions',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		kind: text('kind', {
			enum: [...PHONE_AGENT_SUGGESTION_KIND_VALUES],
		}).notNull(),
		payload: text('payload', { mode: 'json' })
			.$type<Record<string, unknown>>()
			.notNull(),
		sourceCallIds: text('source_call_ids', { mode: 'json' })
			.$type<string[]>()
			.notNull()
			.default(sql`'[]'`),
		status: text('status', { enum: [...PHONE_AGENT_SUGGESTION_STATUS_VALUES] })
			.notNull()
			.default('open'),
		fingerprint: text('fingerprint').notNull(),
		createdAt: integer('created_at').notNull().default(nowMs),
		expiresAt: integer('expires_at').notNull(),
		decidedAt: integer('decided_at'),
		decidedByUserId: text('decided_by_user_id'),
	},
	(table) => [
		index('idx_phone_agent_suggestions_status').on(
			table.status,
			table.createdAt,
		),
		index('idx_phone_agent_suggestions_fingerprint').on(
			table.fingerprint,
			table.decidedAt,
		),
		check(
			'chk_phone_agent_suggestions_kind',
			oneOf(table.kind, PHONE_AGENT_SUGGESTION_KIND_VALUES),
		),
		check(
			'chk_phone_agent_suggestions_status',
			oneOf(table.status, PHONE_AGENT_SUGGESTION_STATUS_VALUES),
		),
	],
)
export type PhoneAgentSuggestion = typeof phoneAgentSuggestions.$inferSelect

/**
 * One row per week the training suggestions were drafted (#200): the claim that
 * keeps the daily job from drafting twice in a week. Counts only.
 */
export const phoneAgentLearningRuns = sqliteTable('phone_agent_learning_runs', {
	// ISO week, `2026-W48`.
	weekKey: text('week_key').primaryKey(),
	ranAt: integer('ran_at').notNull().default(nowMs),
	callsRead: integer('calls_read').notNull().default(0),
	drafted: integer('drafted').notNull().default(0),
})

export const ORDER_CALL_ATTEMPT_STATUS_VALUES = [
	// Asked for; the telephony provider has the call or is about to.
	'requested',
	// Held back (outside opening hours, location cap): tried again later.
	'deferred',
	// Never to be placed (paused location, order moved on, setting off).
	'skipped',
	'answered',
	'confirmed',
	'unanswered',
	'failed',
] as const

/**
 * One row per phone call placed (or held back) because an online order sat New
 * past its wait (#258), at most two per order. Holds ids, a status and times:
 * no guest data, no phone number. `call_ref` is the opaque id the signed
 * telephony webhooks carry back.
 */
export const orderCallAttempts = sqliteTable(
	'order_call_attempts',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => randomUUID()),
		orderId: text('order_id')
			.notNull()
			.references(() => restaurantOrders.id, { onDelete: 'cascade' }),
		locationId: text('location_id').notNull(),
		attempt: integer('attempt').notNull(),
		callRef: text('call_ref').notNull(),
		status: text('status', { enum: [...ORDER_CALL_ATTEMPT_STATUS_VALUES] })
			.notNull()
			.default('requested'),
		// The provider's call id, for the signed status callbacks.
		providerCallId: text('provider_call_id'),
		nextAttemptAt: integer('next_attempt_at'),
		createdAt: integer('created_at').notNull().default(nowMs),
		updatedAt: integer('updated_at').notNull().default(nowMs),
		endedAt: integer('ended_at'),
		confirmedAt: integer('confirmed_at'),
	},
	(table) => [
		uniqueIndex('order_call_attempts_order_attempt_unique').on(
			table.orderId,
			table.attempt,
		),
		uniqueIndex('order_call_attempts_call_ref_unique').on(table.callRef),
		index('idx_order_call_attempts_location').on(
			table.locationId,
			table.createdAt,
		),
		index('idx_order_call_attempts_status').on(
			table.status,
			table.nextAttemptAt,
		),
		check(
			'chk_order_call_attempts_status',
			oneOf(table.status, ORDER_CALL_ATTEMPT_STATUS_VALUES),
		),
		check('chk_order_call_attempts_attempt', sql`${table.attempt} in (1, 2)`),
	],
)
export type OrderCallAttempt = typeof orderCallAttempts.$inferSelect
