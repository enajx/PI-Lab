CREATE TABLE `custom_signals` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`command` text NOT NULL,
	`interval_minutes` integer NOT NULL,
	`project_ids` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `custom_signals_name_unique` ON `custom_signals` (`name`);--> statement-breakpoint
CREATE TABLE `signal_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`command_hash` text NOT NULL,
	`approved_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_signal_approvals_project_hash` ON `signal_approvals` (`project_id`,`command_hash`);--> statement-breakpoint
CREATE TABLE `signal_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`origin` text NOT NULL,
	`name` text NOT NULL,
	`command_hash` text NOT NULL,
	`ran_at` integer NOT NULL,
	`items` text NOT NULL,
	`error` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_signal_runs_signal` ON `signal_runs` (`project_id`,`origin`,`name`);