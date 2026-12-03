CREATE TABLE `IndexNowPing` (
	`organizationId` text NOT NULL,
	`url` text NOT NULL,
	`lastPingedAt` integer NOT NULL,
	PRIMARY KEY(`organizationId`, `url`),
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `SearchConsoleDaily` (
	`organizationId` text NOT NULL,
	`date` text NOT NULL,
	`clicks` integer DEFAULT 0 NOT NULL,
	`impressions` integer DEFAULT 0 NOT NULL,
	`position` real,
	PRIMARY KEY(`organizationId`, `date`),
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `SearchConsoleTop` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`clicks` integer DEFAULT 0 NOT NULL,
	`impressions` integer DEFAULT 0 NOT NULL,
	`position` real,
	`fetchedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `SearchConsoleTop_organizationId_kind_idx` ON `SearchConsoleTop` (`organizationId`,`kind`);--> statement-breakpoint
ALTER TABLE `Organization` ADD `googleSiteVerification` text;--> statement-breakpoint
ALTER TABLE `Organization` ADD `bingSiteVerification` text;--> statement-breakpoint
ALTER TABLE `Organization` ADD `indexNowKey` text;--> statement-breakpoint
ALTER TABLE `WebsiteRedirect` ADD `source` text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE `WebsiteRedirect` ADD `pageId` text REFERENCES WebsitePage(id) ON UPDATE cascade ON DELETE set null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `WebsiteRedirect_pageId_idx` ON `WebsiteRedirect` (`pageId`);--> statement-breakpoint
INSERT INTO "ConfigFlag" ("id", "key", "value", "level", "organizationId", "userId", "createdAt", "updatedAt")
SELECT lower(hex(randomblob(12))), 'seo.search_console', 'false', 'system', NULL, NULL, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM "ConfigFlag" WHERE "key" = 'seo.search_console' AND "level" = 'system');
