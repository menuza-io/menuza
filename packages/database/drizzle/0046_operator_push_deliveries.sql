CREATE TABLE `OperatorPushDelivery` (
	`id` text PRIMARY KEY NOT NULL,
	`deviceId` text NOT NULL,
	`ticketId` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`deviceId`) REFERENCES `OperatorPushDevice`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `OperatorPushDelivery_ticketId_key` ON `OperatorPushDelivery` (`ticketId`);--> statement-breakpoint
CREATE INDEX `OperatorPushDelivery_createdAt_idx` ON `OperatorPushDelivery` (`createdAt`);--> statement-breakpoint
ALTER TABLE `NotificationPreference` ADD `push` integer DEFAULT true NOT NULL;