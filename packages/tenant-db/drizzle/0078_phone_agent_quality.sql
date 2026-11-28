CREATE TABLE `order_call_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`location_id` text NOT NULL,
	`attempt` integer NOT NULL,
	`call_ref` text NOT NULL,
	`status` text DEFAULT 'requested' NOT NULL,
	`provider_call_id` text,
	`next_attempt_at` integer,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`ended_at` integer,
	`confirmed_at` integer,
	FOREIGN KEY (`order_id`) REFERENCES `restaurant_orders`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_order_call_attempts_status" CHECK("order_call_attempts"."status" in ('requested', 'deferred', 'skipped', 'answered', 'confirmed', 'unanswered', 'failed')),
	CONSTRAINT "chk_order_call_attempts_attempt" CHECK("order_call_attempts"."attempt" in (1, 2))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `order_call_attempts_order_attempt_unique` ON `order_call_attempts` (`order_id`,`attempt`);--> statement-breakpoint
CREATE UNIQUE INDEX `order_call_attempts_call_ref_unique` ON `order_call_attempts` (`call_ref`);--> statement-breakpoint
CREATE INDEX `idx_order_call_attempts_location` ON `order_call_attempts` (`location_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_order_call_attempts_status` ON `order_call_attempts` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `phone_agent_learning_runs` (
	`week_key` text PRIMARY KEY NOT NULL,
	`ran_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`calls_read` integer DEFAULT 0 NOT NULL,
	`drafted` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `phone_agent_suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`source_call_ids` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`fingerprint` text NOT NULL,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_at` integer,
	`decided_by_user_id` text,
	CONSTRAINT "chk_phone_agent_suggestions_kind" CHECK("phone_agent_suggestions"."kind" in ('faq', 'term', 'rule')),
	CONSTRAINT "chk_phone_agent_suggestions_status" CHECK("phone_agent_suggestions"."status" in ('open', 'approved', 'rejected', 'expired'))
);
--> statement-breakpoint
CREATE INDEX `idx_phone_agent_suggestions_status` ON `phone_agent_suggestions` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_phone_agent_suggestions_fingerprint` ON `phone_agent_suggestions` (`fingerprint`,`decided_at`);--> statement-breakpoint
CREATE TABLE `voice_call_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`call_id` text,
	`reviewer_user_id` text NOT NULL,
	`verdict` text NOT NULL,
	`reasons` text DEFAULT '[]' NOT NULL,
	`note` text,
	`transcript_offset` integer,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	FOREIGN KEY (`call_id`) REFERENCES `voice_calls`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chk_voice_call_reviews_verdict" CHECK("voice_call_reviews"."verdict" in ('good', 'needs_improvement')),
	CONSTRAINT "chk_voice_call_reviews_note" CHECK("voice_call_reviews"."note" is null or length("voice_call_reviews"."note") <= 1000)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voice_call_reviews_call_reviewer_unique` ON `voice_call_reviews` (`call_id`,`reviewer_user_id`);--> statement-breakpoint
CREATE INDEX `idx_voice_call_reviews_call` ON `voice_call_reviews` (`call_id`);--> statement-breakpoint
CREATE INDEX `idx_voice_call_reviews_created` ON `voice_call_reviews` (`created_at`);
--> statement-breakpoint
-- A review's note and transcript reference go with its call (#354). The row
-- stays, detached, so the reason counts survive for statistics. Hand-written:
-- drizzle-kit cannot express triggers, so regenerating this migration loses it.
CREATE TRIGGER `voice_calls_clear_reviews_on_delete`
BEFORE DELETE ON `voice_calls`
BEGIN
	UPDATE `voice_call_reviews`
	SET `call_id` = NULL, `note` = NULL, `transcript_offset` = NULL
	WHERE `call_id` = OLD.`id`;
END;
