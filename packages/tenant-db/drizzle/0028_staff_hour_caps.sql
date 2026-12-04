CREATE TABLE `staff_hour_limits` (
	`staff_id` text PRIMARY KEY NOT NULL,
	`daily_cap_minutes` integer,
	`weekly_cap_minutes` integer,
	`updated_by` text,
	`updated_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	FOREIGN KEY (`staff_id`) REFERENCES `staff_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
ALTER TABLE `labor_policies` ADD `hour_cap_daily_minutes` integer;--> statement-breakpoint
ALTER TABLE `labor_policies` ADD `hour_cap_weekly_minutes` integer;