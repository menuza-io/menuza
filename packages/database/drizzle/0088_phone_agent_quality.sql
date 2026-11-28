CREATE TABLE `AssistantFeedback` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`userId` text,
	`conversationId` text NOT NULL,
	`messageId` text NOT NULL,
	`rating` text NOT NULL,
	`reasons` text DEFAULT '[]' NOT NULL,
	`note` text,
	`toolsUsed` text DEFAULT '[]' NOT NULL,
	`question` text DEFAULT '' NOT NULL,
	`answer` text DEFAULT '' NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `AssistantFeedback_userId_messageId_key` ON `AssistantFeedback` (`userId`,`messageId`);--> statement-breakpoint
CREATE INDEX `AssistantFeedback_createdAt_idx` ON `AssistantFeedback` (`createdAt`);--> statement-breakpoint
CREATE INDEX `AssistantFeedback_organizationId_createdAt_idx` ON `AssistantFeedback` (`organizationId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `AssistantFeedback_conversationId_idx` ON `AssistantFeedback` (`conversationId`);--> statement-breakpoint
CREATE TABLE `OrderAttentionCall` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`locationId` text NOT NULL,
	`orderId` text,
	`orderNumber` text,
	`attempt` integer DEFAULT 1 NOT NULL,
	`callRef` text NOT NULL,
	`status` text DEFAULT 'requested' NOT NULL,
	`test` integer DEFAULT false NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`endedAt` integer,
	`confirmedAt` integer,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `OrderAttentionCall_callRef_key` ON `OrderAttentionCall` (`callRef`);--> statement-breakpoint
CREATE INDEX `OrderAttentionCall_organizationId_createdAt_idx` ON `OrderAttentionCall` (`organizationId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `OrderAttentionCall_orderId_idx` ON `OrderAttentionCall` (`orderId`);--> statement-breakpoint
CREATE TABLE `PhoneAgentUsageDaily` (
	`organizationId` text NOT NULL,
	`locationKey` text DEFAULT '' NOT NULL,
	`day` text NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`seconds` integer DEFAULT 0 NOT NULL,
	`updatedAt` integer NOT NULL,
	PRIMARY KEY(`organizationId`, `locationKey`, `day`),
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `PhoneAgentUsageSettings` (
	`organizationId` text PRIMARY KEY NOT NULL,
	`alertPercent` integer,
	`capEnabled` integer DEFAULT false NOT NULL,
	`capMinutes` integer,
	`alertedPeriod` text,
	`capNotifiedPeriod` text,
	`syncedAt` integer,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `OrganizationLocation` ADD `unstartedOrderCall` text;--> statement-breakpoint
-- Flags (default off: only a literal `true` turns them on) and the Admin
-- permission to read assistant feedback (#321, #200, #258). Hand-written:
-- drizzle-kit does not generate data rows.
INSERT INTO "ConfigFlag" ("id", "key", "value", "level", "organizationId", "userId", "createdAt", "updatedAt")
SELECT lower(hex(randomblob(12))), 'phone_agent.learning', 'false', 'system', NULL, NULL, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM "ConfigFlag" WHERE "key" = 'phone_agent.learning' AND "level" = 'system');--> statement-breakpoint
INSERT INTO "ConfigFlag" ("id", "key", "value", "level", "organizationId", "userId", "createdAt", "updatedAt")
SELECT lower(hex(randomblob(12))), 'orders.unstarted_call', 'false', 'system', NULL, NULL, CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM "ConfigFlag" WHERE "key" = 'orders.unstarted_call' AND "level" = 'system');--> statement-breakpoint
INSERT OR IGNORE INTO "Permission" ("id", "action", "entity", "access", "context", "description", "createdAt", "updatedAt") VALUES
	('sys_perm_read_assistant_feedback_any', 'read', 'assistant_feedback', 'any', 'system', 'Read AI assistant feedback and the rated conversations (organization content, guest details masked)', CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000);--> statement-breakpoint
INSERT OR IGNORE INTO "_PermissionToRole" ("A", "B")
SELECT 'sys_perm_read_assistant_feedback_any', "Role"."id" FROM "Role" WHERE "Role"."name" = 'admin';
