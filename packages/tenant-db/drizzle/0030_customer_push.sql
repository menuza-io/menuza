CREATE TABLE `customer_push_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`customer_id` text NOT NULL,
	`push_token` text NOT NULL,
	`platform` text NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_customer_push_devices_token` ON `customer_push_devices` (`push_token`);--> statement-breakpoint
CREATE INDEX `idx_customer_push_devices_customer` ON `customer_push_devices` (`customer_id`);--> statement-breakpoint
CREATE TABLE `customer_push_preferences` (
	`customer_id` text PRIMARY KEY NOT NULL,
	`marketing` integer DEFAULT false NOT NULL,
	`marketing_changed_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON UPDATE no action ON DELETE cascade
);
