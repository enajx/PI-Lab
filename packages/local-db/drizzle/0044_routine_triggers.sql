CREATE TABLE `routine_collections` (
	`project_id` text PRIMARY KEY NOT NULL,
	`keys` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `routine_permissions` (
	`source` text PRIMARY KEY NOT NULL,
	`allowed` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `routine_triggers` (
	`id` text PRIMARY KEY NOT NULL,
	`config` text NOT NULL,
	`state` text NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `automations`(`id`) ON UPDATE no action ON DELETE cascade
);
