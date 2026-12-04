CREATE TABLE `staff_announcement_reads` (
	`announcement_id` text NOT NULL,
	`staff_id` text NOT NULL,
	`source` text DEFAULT 'schedule' NOT NULL,
	`read_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	PRIMARY KEY(`announcement_id`, `staff_id`),
	FOREIGN KEY (`announcement_id`) REFERENCES `staff_announcements`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`staff_id`) REFERENCES `staff_members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_staff_announcement_reads_staff` ON `staff_announcement_reads` (`staff_id`);--> statement-breakpoint
CREATE TABLE `staff_announcements` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`audience` text DEFAULT 'everyone' NOT NULL,
	`audience_id` text,
	`starts_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer DEFAULT (cast(strftime('%s', 'now') as integer) * 1000) NOT NULL,
	`withdrawn_at` integer,
	`withdrawn_by` text
);
--> statement-breakpoint
CREATE INDEX `idx_staff_announcements_expires` ON `staff_announcements` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_staff_announcements_audience` ON `staff_announcements` (`audience`,`audience_id`);