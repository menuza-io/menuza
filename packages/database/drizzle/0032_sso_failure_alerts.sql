CREATE TABLE `SsoFailureEvent` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`errorType` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `SsoFailureEvent_organizationId_createdAt_idx` ON `SsoFailureEvent` (`organizationId`,`createdAt`);--> statement-breakpoint
CREATE TABLE `SsoFailureNotice` (
	`organizationId` text PRIMARY KEY NOT NULL,
	`lastNotifiedAt` integer NOT NULL,
	`lastErrorType` text NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
