CREATE TABLE `chat_experiments` (
	`chat_id` text NOT NULL,
	`experiment_id` text NOT NULL,
	`source` text NOT NULL,
	`removed` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`chat_id`, `experiment_id`),
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chat_experiment` ON `chat_experiments` (`experiment_id`);--> statement-breakpoint
CREATE TABLE `chat_handoffs` (
	`session_id` text PRIMARY KEY NOT NULL,
	`source_chat_id` text,
	`context_path` text NOT NULL,
	FOREIGN KEY (`source_chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `chat_tasks` (
	`chat_id` text NOT NULL,
	`task_rel_path` text NOT NULL,
	`task_id` text NOT NULL,
	PRIMARY KEY(`chat_id`, `task_rel_path`, `task_id`),
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chat_task` ON `chat_tasks` (`task_rel_path`,`task_id`);--> statement-breakpoint
ALTER TABLE `chats` ADD `working_dir` text;--> statement-breakpoint
ALTER TABLE `chats` ADD `tool_limit_bytes` integer;--> statement-breakpoint
ALTER TABLE `chats` ADD `continued_from` text REFERENCES chats(id) ON DELETE SET NULL;