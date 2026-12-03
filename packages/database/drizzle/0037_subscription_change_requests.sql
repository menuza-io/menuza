CREATE TABLE `SubscriptionChangeRequest` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`requestedById` text,
	`kind` text NOT NULL,
	`locationIds` text,
	`targetPlan` text,
	`reason` text NOT NULL,
	`subReason` text,
	`note` text,
	`effectiveAt` integer,
	`retentionOffer` text,
	`status` text DEFAULT 'requested' NOT NULL,
	`handledById` text,
	`handledAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`requestedById`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null,
	FOREIGN KEY (`handledById`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `SubscriptionChangeRequest_organizationId_createdAt_idx` ON `SubscriptionChangeRequest` (`organizationId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `SubscriptionChangeRequest_status_createdAt_idx` ON `SubscriptionChangeRequest` (`status`,`createdAt`);--> statement-breakpoint
CREATE UNIQUE INDEX `SubscriptionChangeRequest_open_organizationId_key` ON `SubscriptionChangeRequest` (`organizationId`) WHERE "SubscriptionChangeRequest"."status" = 'requested';