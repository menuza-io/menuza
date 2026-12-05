CREATE TABLE `sms_inbound_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`provider_message_id` text NOT NULL,
	`phone_hash` text NOT NULL,
	`keyword` text NOT NULL,
	`applied` integer DEFAULT true NOT NULL,
	`received_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_sms_inbound_events_message` ON `sms_inbound_events` (`provider_message_id`);--> statement-breakpoint
CREATE INDEX `idx_sms_inbound_events_phone` ON `sms_inbound_events` (`phone_hash`);--> statement-breakpoint
CREATE INDEX `idx_sms_inbound_events_received` ON `sms_inbound_events` (`received_at`);