CREATE TABLE `WebsiteScheduledPublish` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`pageId` text,
	`scopeKey` text NOT NULL,
	`kind` text NOT NULL,
	`snapshot` text NOT NULL,
	`runAt` integer NOT NULL,
	`status` text DEFAULT 'scheduled' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`lastError` text,
	`createdById` text,
	`claimedAt` integer,
	`completedAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`pageId`) REFERENCES `WebsitePage`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `WebsiteScheduledPublish_active_scope_key` ON `WebsiteScheduledPublish` (`organizationId`,`scopeKey`) WHERE "WebsiteScheduledPublish"."status" IN ('scheduled', 'running');--> statement-breakpoint
CREATE INDEX `WebsiteScheduledPublish_status_runAt_idx` ON `WebsiteScheduledPublish` (`status`,`runAt`);--> statement-breakpoint
CREATE INDEX `WebsiteScheduledPublish_organizationId_idx` ON `WebsiteScheduledPublish` (`organizationId`);