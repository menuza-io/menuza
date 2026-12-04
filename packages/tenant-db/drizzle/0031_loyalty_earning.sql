-- foreign_keys=OFF is a no-op inside a transaction on some runners; that is
-- safe here because no table references loyalty_ledger or loyalty_program.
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
	CONSTRAINT "chk_loyalty_ledger_type" CHECK("__new_loyalty_ledger"."type" IN ('adjustment', 'earn', 'welcome'))
);
--> statement-breakpoint
INSERT INTO `__new_loyalty_ledger`("id", "customer_id", "type", "points", "balance_after", "reason", "idempotency_key", "actor", "created_at") SELECT "id", "customer_id", "type", "points", "balance_after", "reason", "idempotency_key", "actor", "created_at" FROM `loyalty_ledger`;--> statement-breakpoint
DROP TABLE `loyalty_ledger`;--> statement-breakpoint
ALTER TABLE `__new_loyalty_ledger` RENAME TO `loyalty_ledger`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_idempotency` ON `loyalty_ledger` (`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_visit_day` ON `loyalty_ledger` (`customer_id`,`earn_day`) WHERE "loyalty_ledger"."earn_day" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_loyalty_ledger_customer` ON `loyalty_ledger` (`customer_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `__new_loyalty_program` (
	`id` text PRIMARY KEY DEFAULT 'default' NOT NULL,
	`status` text DEFAULT 'paused' NOT NULL,
	`unit_label` text DEFAULT 'points' NOT NULL,
	`earn_method` text DEFAULT 'spend' NOT NULL,
	`earn_points` integer DEFAULT 1 NOT NULL,
	`earn_per_minor` integer DEFAULT 100 NOT NULL,
	`currency` text,
	`minimum_spend_minor` integer DEFAULT 0 NOT NULL,
	`time_zone` text DEFAULT 'UTC' NOT NULL,
	`welcome_points` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_by` text,
	CONSTRAINT "chk_loyalty_program_earn_method" CHECK("__new_loyalty_program"."earn_method" IN ('spend', 'visit')),
	CONSTRAINT "chk_loyalty_program_earn_points" CHECK("__new_loyalty_program"."earn_points" BETWEEN 1 AND 100000),
	CONSTRAINT "chk_loyalty_program_earn_per_minor" CHECK("__new_loyalty_program"."earn_per_minor" BETWEEN 1 AND 100000000),
	CONSTRAINT "chk_loyalty_program_min_spend" CHECK("__new_loyalty_program"."minimum_spend_minor" >= 0),
	CONSTRAINT "chk_loyalty_program_welcome" CHECK("__new_loyalty_program"."welcome_points" BETWEEN 0 AND 100000),
	CONSTRAINT "chk_loyalty_program_singleton" CHECK("__new_loyalty_program"."id" = 'default'),
	CONSTRAINT "chk_loyalty_program_status" CHECK("__new_loyalty_program"."status" IN ('paused', 'active')),
	CONSTRAINT "chk_loyalty_program_unit" CHECK("__new_loyalty_program"."unit_label" IN ('points', 'stars'))
);
--> statement-breakpoint
INSERT INTO `__new_loyalty_program`("id", "status", "unit_label", "updated_at", "updated_by") SELECT "id", "status", "unit_label", "updated_at", "updated_by" FROM `loyalty_program`;--> statement-breakpoint
DROP TABLE `loyalty_program`;--> statement-breakpoint
ALTER TABLE `__new_loyalty_program` RENAME TO `loyalty_program`;--> statement-breakpoint
-- Rebuilding the ledger (to widen its type CHECK) dropped its append-only
-- triggers with it; they are recreated here exactly as in 0029.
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
