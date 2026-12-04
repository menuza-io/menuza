CREATE TABLE `AppVersionPolicy` (
	`id` text PRIMARY KEY NOT NULL,
	`app` text NOT NULL,
	`platform` text NOT NULL,
	`recommendedVersion` text,
	`minimumVersion` text,
	`message` text,
	`storeUrl` text,
	`updatedById` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`updatedById`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `AppVersionPolicy_app_platform_key` ON `AppVersionPolicy` (`app`,`platform`);