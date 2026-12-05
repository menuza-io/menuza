CREATE TABLE `loyalty_referral_codes` (
	`customer_id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_loyalty_referral_codes_code" CHECK(length("loyalty_referral_codes"."code") = 8)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_referral_codes_code` ON `loyalty_referral_codes` (`code`);--> statement-breakpoint
CREATE TABLE `loyalty_referral_settings` (
	`id` text PRIMARY KEY DEFAULT 'default' NOT NULL,
	`referrer_points` integer DEFAULT 0 NOT NULL,
	`referee_points` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_by` text,
	CONSTRAINT "chk_loyalty_referral_settings_singleton" CHECK("loyalty_referral_settings"."id" = 'default'),
	CONSTRAINT "chk_loyalty_referral_settings_referrer" CHECK(typeof("loyalty_referral_settings"."referrer_points") = 'integer' AND "loyalty_referral_settings"."referrer_points" BETWEEN 0 AND 100000),
	CONSTRAINT "chk_loyalty_referral_settings_referee" CHECK(typeof("loyalty_referral_settings"."referee_points") = 'integer' AND "loyalty_referral_settings"."referee_points" BETWEEN 0 AND 100000)
);
--> statement-breakpoint
CREATE TABLE `loyalty_referrals` (
	`id` text PRIMARY KEY NOT NULL,
	`referrer_customer_id` text NOT NULL,
	`referee_customer_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`referrer_points` integer DEFAULT 0 NOT NULL,
	`referee_points` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`credited_at` integer,
	FOREIGN KEY (`referrer_customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`referee_customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_loyalty_referrals_not_self" CHECK("loyalty_referrals"."referrer_customer_id" <> "loyalty_referrals"."referee_customer_id"),
	CONSTRAINT "chk_loyalty_referrals_status" CHECK("loyalty_referrals"."status" IN ('pending', 'credited')),
	CONSTRAINT "chk_loyalty_referrals_points" CHECK("loyalty_referrals"."referrer_points" >= 0 AND "loyalty_referrals"."referee_points" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_referrals_referee` ON `loyalty_referrals` (`referee_customer_id`);--> statement-breakpoint
CREATE INDEX `idx_loyalty_referrals_referrer` ON `loyalty_referrals` (`referrer_customer_id`,`status`);--> statement-breakpoint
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
	CONSTRAINT "chk_loyalty_ledger_type" CHECK("__new_loyalty_ledger"."type" IN ('adjustment', 'earn', 'welcome', 'redeem_hold', 'redeem_release', 'expire', 'referral'))
);
--> statement-breakpoint
INSERT INTO `__new_loyalty_ledger`("id", "customer_id", "type", "points", "balance_after", "reason", "source", "source_ref", "earn_day", "idempotency_key", "actor", "created_at") SELECT "id", "customer_id", "type", "points", "balance_after", "reason", "source", "source_ref", "earn_day", "idempotency_key", "actor", "created_at" FROM `loyalty_ledger`;--> statement-breakpoint
DROP TABLE `loyalty_ledger`;--> statement-breakpoint
ALTER TABLE `__new_loyalty_ledger` RENAME TO `loyalty_ledger`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_idempotency` ON `loyalty_ledger` (`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_visit_day` ON `loyalty_ledger` (`customer_id`,`earn_day`) WHERE "loyalty_ledger"."earn_day" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_loyalty_ledger_customer` ON `loyalty_ledger` (`customer_id`,`created_at`,`id`);--> statement-breakpoint
-- Rebuilding the ledger (to widen its type CHECK with `referral`) dropped its
-- append-only triggers with it; they are recreated here exactly as in 0029,
-- 0031, 0032 and 0033. loyalty-schema.test.ts asserts each one.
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
-- A referrer brings in at most 100 friends. The service checks the count first;
-- this trigger makes the limit hold even when two claims race between that
-- count and the insert.
CREATE TRIGGER `loyalty_referrals_max` BEFORE INSERT ON `loyalty_referrals`
WHEN (SELECT count(*) FROM `loyalty_referrals` WHERE `referrer_customer_id` = NEW.`referrer_customer_id`) >= 100
BEGIN
	SELECT RAISE(ABORT, 'loyalty_referrals: referrer at limit');
END;
