CREATE TABLE `WebsiteVersion` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`pageId` text,
	`kind` text NOT NULL,
	`title` text,
	`slug` text,
	`snapshot` text NOT NULL,
	`contentHash` text NOT NULL,
	`summary` text,
	`publishedById` text,
	`publishedAt` integer NOT NULL,
	`restoredFromId` text,
	`deletedAt` integer,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`publishedById`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `WebsiteVersion_organizationId_pageId_publishedAt_idx` ON `WebsiteVersion` (`organizationId`,`pageId`,`publishedAt`);--> statement-breakpoint
CREATE INDEX `WebsiteVersion_organizationId_kind_publishedAt_idx` ON `WebsiteVersion` (`organizationId`,`kind`,`publishedAt`);--> statement-breakpoint
CREATE INDEX `WebsiteVersion_deletedAt_idx` ON `WebsiteVersion` (`deletedAt`);--> statement-breakpoint
ALTER TABLE `Organization` ADD `draftHeaderConfig` text;--> statement-breakpoint
ALTER TABLE `Organization` ADD `draftFooterConfig` text;--> statement-breakpoint
ALTER TABLE `Organization` ADD `draftSiteTheme` text;