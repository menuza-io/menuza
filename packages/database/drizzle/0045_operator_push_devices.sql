CREATE TABLE `OperatorPushDevice` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`deviceName` text,
	`appVersion` text,
	`createdAt` integer NOT NULL,
	`lastSeenAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `OperatorPushDevice_token_key` ON `OperatorPushDevice` (`token`);--> statement-breakpoint
CREATE INDEX `OperatorPushDevice_userId_lastSeenAt_idx` ON `OperatorPushDevice` (`userId`,`lastSeenAt`);