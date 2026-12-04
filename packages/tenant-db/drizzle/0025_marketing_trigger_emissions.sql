CREATE TABLE `marketing_trigger_emissions` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`trigger` text NOT NULL,
	`ref` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`claimed_at` integer NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL,
	`fired_at` integer,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_marketing_trigger_emissions` ON `marketing_trigger_emissions` (`customer_id`,`trigger`,`ref`);--> statement-breakpoint
CREATE INDEX `idx_customers_birth_month_day` ON `customers` (`birth_month_day`);