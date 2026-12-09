ALTER TABLE `agent_sessions` ADD `conversation_id` text;--> statement-breakpoint
ALTER TABLE `agent_sessions` ADD `end_reason` text;--> statement-breakpoint
CREATE INDEX `ix_agent_sessions_conversation` ON `agent_sessions` (`conversation_id`);