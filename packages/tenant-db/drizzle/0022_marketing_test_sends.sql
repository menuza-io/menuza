CREATE TABLE `marketing_test_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`operator_id` text NOT NULL,
	`channel` text NOT NULL,
	`sent_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `marketing_test_sends_operator_sent_idx` ON `marketing_test_sends` (`operator_id`,`sent_at`);--> statement-breakpoint
CREATE INDEX `marketing_test_sends_sent_idx` ON `marketing_test_sends` (`sent_at`);