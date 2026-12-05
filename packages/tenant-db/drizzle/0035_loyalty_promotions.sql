CREATE TABLE `loyalty_promotions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`value` integer NOT NULL,
	`starts_at` integer,
	`ends_at` integer,
	`enabled` integer DEFAULT true NOT NULL,
	`max_points` integer,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`updated_by` text,
	CONSTRAINT "chk_loyalty_promotions_kind" CHECK("loyalty_promotions"."kind" IN ('multiplier', 'bonus')),
	CONSTRAINT "chk_loyalty_promotions_value" CHECK(typeof("loyalty_promotions"."value") = 'integer' AND (("loyalty_promotions"."kind" = 'multiplier' AND "loyalty_promotions"."value" BETWEEN 10001 AND 100000) OR ("loyalty_promotions"."kind" = 'bonus' AND "loyalty_promotions"."value" BETWEEN 1 AND 100000))),
	CONSTRAINT "chk_loyalty_promotions_window" CHECK(("loyalty_promotions"."starts_at" IS NULL OR typeof("loyalty_promotions"."starts_at") = 'integer') AND ("loyalty_promotions"."ends_at" IS NULL OR typeof("loyalty_promotions"."ends_at") = 'integer') AND ("loyalty_promotions"."starts_at" IS NULL OR "loyalty_promotions"."ends_at" IS NULL OR "loyalty_promotions"."ends_at" > "loyalty_promotions"."starts_at")),
	CONSTRAINT "chk_loyalty_promotions_max" CHECK("loyalty_promotions"."max_points" IS NULL OR (typeof("loyalty_promotions"."max_points") = 'integer' AND "loyalty_promotions"."max_points" BETWEEN 1 AND 100000))
);
--> statement-breakpoint
CREATE INDEX `idx_loyalty_promotions_enabled` ON `loyalty_promotions` (`enabled`,`starts_at`,`ends_at`);--> statement-breakpoint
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
	CONSTRAINT "chk_loyalty_ledger_type" CHECK("__new_loyalty_ledger"."type" IN ('adjustment', 'earn', 'welcome', 'redeem_hold', 'redeem_release', 'expire', 'referral', 'promotion'))
);
--> statement-breakpoint
INSERT INTO `__new_loyalty_ledger`("id", "customer_id", "type", "points", "balance_after", "reason", "source", "source_ref", "earn_day", "idempotency_key", "actor", "created_at") SELECT "id", "customer_id", "type", "points", "balance_after", "reason", "source", "source_ref", "earn_day", "idempotency_key", "actor", "created_at" FROM `loyalty_ledger`;--> statement-breakpoint
DROP TABLE `loyalty_ledger`;--> statement-breakpoint
ALTER TABLE `__new_loyalty_ledger` RENAME TO `loyalty_ledger`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_idempotency` ON `loyalty_ledger` (`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_loyalty_ledger_visit_day` ON `loyalty_ledger` (`customer_id`,`earn_day`) WHERE "loyalty_ledger"."earn_day" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_loyalty_ledger_customer` ON `loyalty_ledger` (`customer_id`,`created_at`,`id`);--> statement-breakpoint
-- Rebuilding the ledger (to widen its type CHECK with `promotion`) dropped its
-- append-only triggers with it; they are recreated here exactly as in 0029,
-- 0031, 0032, 0033 and 0034. loyalty-schema.test.ts asserts each one.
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
