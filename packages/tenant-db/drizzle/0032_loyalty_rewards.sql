CREATE TABLE `loyalty_redemptions` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`reward_id` text NOT NULL,
	`reward_name` text NOT NULL,
	`points` integer NOT NULL,
	`state` text DEFAULT 'held' NOT NULL,
	`initiator` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`created_by` text NOT NULL,
	`decided_by` text,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reward_id`) REFERENCES `loyalty_rewards`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_loyalty_redemptions_points" CHECK(typeof("loyalty_redemptions"."points") = 'integer' AND "loyalty_redemptions"."points" >= 1),
	CONSTRAINT "chk_loyalty_redemptions_state" CHECK("loyalty_redemptions"."state" IN ('held', 'confirmed', 'cancelled')),
	CONSTRAINT "chk_loyalty_redemptions_initiator" CHECK("loyalty_redemptions"."initiator" IN ('operator', 'member'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_redemptions_idempotency` ON `loyalty_redemptions` (`idempotency_key`);--> statement-breakpoint
CREATE INDEX `idx_loyalty_redemptions_customer` ON `loyalty_redemptions` (`customer_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `idx_loyalty_redemptions_state` ON `loyalty_redemptions` (`state`,`created_at`);--> statement-breakpoint
CREATE TABLE `loyalty_rewards` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`points_cost` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_by` text,
	CONSTRAINT "chk_loyalty_rewards_cost" CHECK(typeof("loyalty_rewards"."points_cost") = 'integer' AND "loyalty_rewards"."points_cost" BETWEEN 1 AND 10000000),
	CONSTRAINT "chk_loyalty_rewards_status" CHECK("loyalty_rewards"."status" IN ('active', 'archived'))
);
--> statement-breakpoint
CREATE INDEX `idx_loyalty_rewards_status` ON `loyalty_rewards` (`status`,`created_at`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_loyalty_ledger` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`type` text NOT NULL,
	`points` integer NOT NULL,
	`balance_after` integer NOT NULL,
	`reason` text,
	`source` text,
	`source_ref` text,
	`earn_day` text,
	`idempotency_key` text NOT NULL,
	`actor` text NOT NULL,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_loyalty_ledger_points" CHECK("__new_loyalty_ledger"."points" <> 0),
	CONSTRAINT "chk_loyalty_ledger_balance_after" CHECK("__new_loyalty_ledger"."balance_after" >= 0),
	CONSTRAINT "chk_loyalty_ledger_type" CHECK("__new_loyalty_ledger"."type" IN ('adjustment', 'earn', 'welcome', 'redeem_hold', 'redeem_release'))
);
--> statement-breakpoint
INSERT INTO `__new_loyalty_ledger`("id", "customer_id", "type", "points", "balance_after", "reason", "source", "source_ref", "earn_day", "idempotency_key", "actor", "created_at") SELECT "id", "customer_id", "type", "points", "balance_after", "reason", "source", "source_ref", "earn_day", "idempotency_key", "actor", "created_at" FROM `loyalty_ledger`;--> statement-breakpoint
DROP TABLE `loyalty_ledger`;--> statement-breakpoint
ALTER TABLE `__new_loyalty_ledger` RENAME TO `loyalty_ledger`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_idempotency` ON `loyalty_ledger` (`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_visit_day` ON `loyalty_ledger` (`customer_id`,`earn_day`) WHERE "loyalty_ledger"."earn_day" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_loyalty_ledger_customer` ON `loyalty_ledger` (`customer_id`,`created_at`,`id`);
--> statement-breakpoint
-- Rebuilding the ledger (to widen its type CHECK) dropped its append-only
-- triggers with it; they are recreated here exactly as in 0029 and 0031.
-- loyalty-schema.test.ts asserts each one.
CREATE TRIGGER `loyalty_ledger_no_update` BEFORE UPDATE ON `loyalty_ledger`
BEGIN
	SELECT RAISE(ABORT, 'loyalty_ledger is append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `loyalty_ledger_no_delete` BEFORE DELETE ON `loyalty_ledger`
WHEN NOT EXISTS (SELECT 1 FROM `loyalty_erasure_window`)
BEGIN
	SELECT RAISE(ABORT, 'loyalty_ledger is append-only');
END;
--> statement-breakpoint
-- A redemption is decided once: a held row may become confirmed or cancelled,
-- and nothing else about it ever changes. Deletes pass only during person
-- erasure (the marker row in loyalty_erasure_window).
CREATE TRIGGER `loyalty_redemptions_guard` BEFORE UPDATE ON `loyalty_redemptions`
WHEN OLD.`state` <> 'held'
	OR NEW.`state` = 'held'
	OR NEW.`decided_by` IS NULL
	OR NEW.`decided_at` IS NULL
	OR NEW.`id` <> OLD.`id`
	OR NEW.`customer_id` <> OLD.`customer_id`
	OR NEW.`reward_id` <> OLD.`reward_id`
	OR NEW.`reward_name` <> OLD.`reward_name`
	OR NEW.`points` <> OLD.`points`
	OR NEW.`initiator` <> OLD.`initiator`
	OR NEW.`idempotency_key` <> OLD.`idempotency_key`
	OR NEW.`created_by` <> OLD.`created_by`
	OR NEW.`created_at` <> OLD.`created_at`
BEGIN
	SELECT RAISE(ABORT, 'loyalty_redemptions: a held row is decided once');
END;
--> statement-breakpoint
CREATE TRIGGER `loyalty_redemptions_no_delete` BEFORE DELETE ON `loyalty_redemptions`
WHEN NOT EXISTS (SELECT 1 FROM `loyalty_erasure_window`)
BEGIN
	SELECT RAISE(ABORT, 'loyalty_redemptions are never deleted');
END;
--> statement-breakpoint
-- A redemption starts held: the hold is what takes the points, so a row
-- cannot be inserted already decided.
CREATE TRIGGER `loyalty_redemptions_insert_held` BEFORE INSERT ON `loyalty_redemptions`
WHEN NEW.`state` <> 'held' OR NEW.`decided_by` IS NOT NULL OR NEW.`decided_at` IS NOT NULL
BEGIN
	SELECT RAISE(ABORT, 'loyalty_redemptions: a redemption starts held');
END;
