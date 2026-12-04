CREATE TABLE `ReportSchedule` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`savedReportId` text,
	`builtIn` text,
	`cadence` text NOT NULL,
	`weekday` integer,
	`hour` integer NOT NULL,
	`timeZone` text NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`createdById` text NOT NULL,
	`pausedAt` integer,
	`pausedReason` text,
	`lastRunKey` text,
	`lastSentAt` integer,
	`lastError` text,
	`failureDays` integer DEFAULT 0 NOT NULL,
	`retryCount` integer DEFAULT 0 NOT NULL,
	`nextAttemptAt` integer,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `Organization`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`savedReportId`) REFERENCES `SavedReport`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`createdById`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ReportSchedule_organizationId_idx` ON `ReportSchedule` (`organizationId`);--> statement-breakpoint
CREATE INDEX `ReportSchedule_savedReportId_idx` ON `ReportSchedule` (`savedReportId`);--> statement-breakpoint
CREATE INDEX `ReportSchedule_pausedAt_idx` ON `ReportSchedule` (`pausedAt`);--> statement-breakpoint
CREATE TABLE `ReportScheduleRecipient` (
	`scheduleId` text NOT NULL,
	`userId` text NOT NULL,
	`unsubscribedAt` integer,
	`lastStatus` text,
	`createdAt` integer NOT NULL,
	PRIMARY KEY(`scheduleId`, `userId`),
	FOREIGN KEY (`scheduleId`) REFERENCES `ReportSchedule`(`id`) ON UPDATE cascade ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON UPDATE cascade ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ReportScheduleRecipient_userId_idx` ON `ReportScheduleRecipient` (`userId`);