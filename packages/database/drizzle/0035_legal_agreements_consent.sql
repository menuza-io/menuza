CREATE TABLE `LegalAcceptance` (
	`id` text PRIMARY KEY NOT NULL,
	`agreementKey` text NOT NULL,
	`version` integer NOT NULL,
	`organizationId` text,
	`userId` text,
	`acceptedAt` integer NOT NULL,
	`ipHash` text,
	`source` text DEFAULT 'dialog' NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`agreementKey`,`version`) REFERENCES `LegalAgreement`(`key`,`version`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `LegalAcceptance_org_agreement_key` ON `LegalAcceptance` (`organizationId`,`agreementKey`,`version`) WHERE "LegalAcceptance"."organizationId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `LegalAcceptance_user_signup_key` ON `LegalAcceptance` (`userId`,`agreementKey`,`version`) WHERE "LegalAcceptance"."organizationId" IS NULL;--> statement-breakpoint
CREATE INDEX `LegalAcceptance_organizationId_idx` ON `LegalAcceptance` (`organizationId`);--> statement-breakpoint
CREATE INDEX `LegalAcceptance_agreementKey_version_idx` ON `LegalAcceptance` (`agreementKey`,`version`);--> statement-breakpoint
CREATE TABLE `LegalAgreement` (
	`key` text NOT NULL,
	`version` integer NOT NULL,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`summary` text,
	`scope` text DEFAULT 'always' NOT NULL,
	`publishedAt` integer NOT NULL,
	`requiredBy` integer,
	PRIMARY KEY(`key`, `version`)
);
--> statement-breakpoint
ALTER TABLE `Organization` ADD `consentMode` text;--> statement-breakpoint
ALTER TABLE `Organization` ADD `legalContact` text;--> statement-breakpoint
ALTER TABLE `WebsitePage` ADD `legalKind` text;--> statement-breakpoint
ALTER TABLE `WebsitePage` ADD `legalTemplateVersion` integer;--> statement-breakpoint
ALTER TABLE `WebsitePage` ADD `legalGeneratedHash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `WebsitePage_organizationId_legalKind_key` ON `WebsitePage` (`organizationId`,`legalKind`) WHERE "WebsitePage"."legalKind" IS NOT NULL;

--> statement-breakpoint
-- Hand-written (drizzle-kit does not model triggers or data): append this
-- content again after any `drizzle-kit generate` of this migration.

-- LegalAcceptance is append-only. The delete trigger lets the cascade of
-- a deleted organization through: the parent row is already gone when the
-- cascade runs, and no row of an existing organization can be removed.
CREATE TRIGGER `LegalAcceptance_no_update`
BEFORE UPDATE ON `LegalAcceptance`
BEGIN
	SELECT RAISE(ABORT, 'LegalAcceptance is append-only');
END;
--> statement-breakpoint
CREATE TRIGGER `LegalAcceptance_no_delete`
BEFORE DELETE ON `LegalAcceptance`
WHEN OLD.`organizationId` IS NULL OR EXISTS (SELECT 1 FROM `Organization` WHERE `id` = OLD.`organizationId`)
BEGIN
	SELECT RAISE(ABORT, 'LegalAcceptance is append-only');
END;
--> statement-breakpoint
-- The first version of each platform agreement. The URLs point at the marketing
-- site; a new version published in Admin can change them.
INSERT INTO `LegalAgreement` (`key`, `version`, `title`, `url`, `summary`, `scope`, `publishedAt`, `requiredBy`) VALUES
	('terms', 1, '{"en":"Terms of Service","ar":"شروط الخدمة"}', '/tos', '{"en":"The terms that govern your use of the platform.","ar":"الشروط التي تحكم استخدامك للمنصة."}', 'always', CAST(strftime('%s', 'now') AS integer) * 1000, NULL),
	('privacy', 1, '{"en":"Privacy Policy","ar":"سياسة الخصوصية"}', '/privacy', '{"en":"How we collect and use your information.","ar":"كيف نجمع معلوماتك ونستخدمها."}', 'always', CAST(strftime('%s', 'now') AS integer) * 1000, NULL),
	('dpa', 1, '{"en":"Data Processing Agreement","ar":"اتفاقية معالجة البيانات"}', '/privacy#data-processing', '{"en":"How we process your customers'' data on your behalf.","ar":"كيف نعالج بيانات عملائك نيابة عنك."}', 'always', CAST(strftime('%s', 'now') AS integer) * 1000, NULL),
	('payments', 1, '{"en":"Payment Terms","ar":"شروط الدفع"}', '/tos#payments', '{"en":"The terms for taking online payments through the platform.","ar":"شروط قبول المدفوعات عبر الإنترنت من خلال المنصة."}', 'module', CAST(strftime('%s', 'now') AS integer) * 1000, NULL),
	('text_marketing', 1, '{"en":"Text Marketing Terms","ar":"شروط التسويق عبر الرسائل النصية"}', '/tos#text-marketing', '{"en":"The rules for sending marketing text messages to your customers.","ar":"قواعد إرسال الرسائل التسويقية النصية إلى عملائك."}', 'module', CAST(strftime('%s', 'now') AS integer) * 1000, NULL);
--> statement-breakpoint
-- Existing organizations accepted the Terms and Privacy Policy at sign-up
-- (version 1), with the organization's creation date. Acceptor: its oldest admin.
INSERT INTO `LegalAcceptance` (`id`, `agreementKey`, `version`, `organizationId`, `userId`, `acceptedAt`, `ipHash`, `source`)
SELECT lower(hex(randomblob(12))), `a`.`key`, 1, `o`.`id`,
	(SELECT `uo`.`userId` FROM `UserOrganization` `uo` JOIN `OrganizationRole` `r` ON `r`.`id` = `uo`.`organizationRoleId` WHERE `uo`.`organizationId` = `o`.`id` AND `r`.`name` = 'admin' ORDER BY `uo`.`createdAt` ASC LIMIT 1),
	`o`.`createdAt`, NULL, 'backfill'
FROM `Organization` `o`
CROSS JOIN (SELECT 'terms' AS `key` UNION ALL SELECT 'privacy') `a`;
