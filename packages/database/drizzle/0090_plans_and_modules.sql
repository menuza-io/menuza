CREATE TABLE `FeatureDefinition` (
	`key` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`unfinished` text DEFAULT '' NOT NULL,
	`labs` integer DEFAULT false NOT NULL,
	`labsScope` text DEFAULT 'organization' NOT NULL,
	`labsPlans` text,
	`labsRegions` text,
	`feedbackUrl` text,
	`labsPath` text,
	`labsWithdrawnAt` integer,
	`labsWithdrawnNotice` text,
	`announced` integer DEFAULT false NOT NULL,
	`announcedReason` text DEFAULT 'rollout' NOT NULL,
	`announcedRegions` text,
	`moduleKey` text,
	`previewKind` text,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `FeatureRequest` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`featureKey` text NOT NULL,
	`userId` text,
	`notifiedAt` integer,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `FeatureRequest_organizationId_featureKey_key` ON `FeatureRequest` (`organizationId`,`featureKey`);--> statement-breakpoint
CREATE INDEX `FeatureRequest_featureKey_idx` ON `FeatureRequest` (`featureKey`);--> statement-breakpoint
CREATE TABLE `LabsOptIn` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`userId` text,
	`flagKey` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `LabsOptIn_scope_key` ON `LabsOptIn` (`organizationId`,`flagKey`,coalesce(`userId`, ''));--> statement-breakpoint
CREATE INDEX `LabsOptIn_flagKey_idx` ON `LabsOptIn` (`flagKey`);--> statement-breakpoint
CREATE TABLE `OrganizationModule` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`module` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`enabledBy` text,
	`enabledAt` integer,
	`readOnlyUntil` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`enabledBy`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `OrganizationModule_organizationId_module_key` ON `OrganizationModule` (`organizationId`,`module`);--> statement-breakpoint
CREATE INDEX `OrganizationModule_readOnlyUntil_idx` ON `OrganizationModule` (`readOnlyUntil`);--> statement-breakpoint
ALTER TABLE `Organization` ADD `planModules` text;--> statement-breakpoint
ALTER TABLE `Organization` ADD `planModulesSyncedAt` integer;--> statement-breakpoint
ALTER TABLE `Organization` ADD `billingModel` text DEFAULT 'seat' NOT NULL;--> statement-breakpoint
ALTER TABLE `OrganizationLocation` ADD `seasonPausedAt` integer;--> statement-breakpoint
ALTER TABLE `OrganizationLocation` ADD `seasonResumesAt` integer;
--> statement-breakpoint
-- Every organization keeps exactly the modules it has today (#127): where a
-- module flag is on now (an organization row, or the system row without an
-- organization row that says otherwise), the organization's own switch starts
-- on. The Admin flag row itself is not touched, so nothing changes for anyone.
INSERT INTO `OrganizationModule` (`id`, `organizationId`, `module`, `enabled`, `enabledAt`, `createdAt`, `updatedAt`)
SELECT lower(hex(randomblob(16))), `o`.`id`, `f`.`key`, 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM `Organization` AS `o`
INNER JOIN `ConfigFlag` AS `f`
	ON `f`.`key` IN ('reservations.enabled', 'reservations.online', 'reservations.waitlist', 'reservations.payments', 'reservations.experiences', 'reservations.voice', 'staffing.enabled', 'staffing.timeclock', 'staffing.scheduling', 'staffing.labor', 'staffing.hiring', 'inventory.enabled', 'inventory.purchasing', 'inventory.recipes', 'inventory.prep', 'inventory.transfers', 'inventory.use_by', 'inventory.voice_counts', 'inventory.invoice_inbox', 'inventory.routines', 'loyalty.enabled', 'loyalty.redemption', 'loyalty.referrals', 'discounts.enabled', 'discounts.automatic', 'discounts.coupons', 'qr_ordering.enabled', 'qr_ordering.dine_in', 'qr_ordering.online', 'print_shop.enabled', 'print_shop.shipping', 'print_shop.canva')
	AND `f`.`value` = 'true'
	AND (
		(`f`.`level` = 'organization' AND `f`.`organizationId` = `o`.`id`)
		OR (
			`f`.`level` = 'system'
			AND NOT EXISTS (
				SELECT 1 FROM `ConfigFlag` AS `x`
				WHERE `x`.`key` = `f`.`key`
					AND `x`.`level` = 'organization'
					AND `x`.`organizationId` = `o`.`id`
			)
		)
	)
WHERE 1
GROUP BY `o`.`id`, `f`.`key`
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The system flag for per-location billing (#128), off until Admin turns it on.
INSERT INTO `ConfigFlag` (`id`, `key`, `value`, `level`, `createdAt`, `updatedAt`)
SELECT lower(hex(randomblob(16))), 'billing.per_location', 'false', 'system', CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (
	SELECT 1 FROM `ConfigFlag` WHERE `key` = 'billing.per_location' AND `level` = 'system'
);
