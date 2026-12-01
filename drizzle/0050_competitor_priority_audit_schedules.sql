CREATE TABLE `audit_schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`schedule_interval` text DEFAULT 'monthly' NOT NULL,
	`start_url` text NOT NULL,
	`max_pages` integer NOT NULL,
	`run_lighthouse` integer DEFAULT false NOT NULL,
	`next_run_at` text,
	`last_run_at` text,
	`last_audit_id` text,
	`last_error` text,
	`created_at` text DEFAULT (current_timestamp) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `audit_schedules_project_idx` ON `audit_schedules` (`project_id`);--> statement-breakpoint
CREATE INDEX `audit_schedules_due_idx` ON `audit_schedules` (`schedule_interval`,`next_run_at`);--> statement-breakpoint
ALTER TABLE `project_competitors` ADD `priority` integer;