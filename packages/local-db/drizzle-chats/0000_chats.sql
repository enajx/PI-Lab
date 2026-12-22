CREATE TABLE `chat_items` (
	`chat_id` text NOT NULL,
	`id` text NOT NULL,
	`position` integer NOT NULL,
	`kind` text NOT NULL,
	`at` integer NOT NULL,
	`text` text,
	`tool_name` text,
	`tool_input` blob,
	`tool_result` blob,
	`failed` integer DEFAULT false NOT NULL,
	`details` text,
	`size` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`chat_id`, `id`),
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_position` ON `chat_items` (`chat_id`,`position`);--> statement-breakpoint
CREATE TABLE `chat_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `chat_sessions` (
	`chat_id` text NOT NULL,
	`session_id` text NOT NULL,
	PRIMARY KEY(`chat_id`, `session_id`),
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chat_session` ON `chat_sessions` (`session_id`);--> statement-breakpoint
CREATE TABLE `chats` (
	`id` text PRIMARY KEY NOT NULL,
	`agent_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`project_id` text,
	`project_path` text NOT NULL,
	`source` text NOT NULL,
	`source_app` text,
	`title` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_activity` integer NOT NULL,
	`saved_size` integer DEFAULT 0 NOT NULL,
	`transcript_path` text,
	`task_id` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_conversation` ON `chats` (`agent_id`,`conversation_id`);--> statement-breakpoint
CREATE INDEX `chat_project_activity` ON `chats` (`project_path`,`last_activity`);--> statement-breakpoint
CREATE INDEX `chat_activity` ON `chats` (`last_activity`);--> statement-breakpoint
CREATE TABLE `deleted_chats` (
	`agent_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`deleted_at` integer NOT NULL,
	PRIMARY KEY(`agent_id`, `conversation_id`)
);
