ALTER TABLE `agent_sessions` ADD `conversation_id` text;--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `end_reason` text;--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `boot_id` text;--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `daemon_instance` text;--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `restore_outcome` text;--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `restored_session_id` text;--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `restore_output` text;--> statement-breakpoint
CREATE INDEX `ix_agent_sessions_conversation` ON `agent_sessions` (`conversation_id`);