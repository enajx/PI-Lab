CREATE TABLE `routine_jobs` (
	`project_id` text NOT NULL,
	`job_key` text NOT NULL,
	`data` text NOT NULL,
	`outcome` text,
	PRIMARY KEY(`project_id`, `job_key`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `routine_turns` (
	`session_id` text NOT NULL,
	`finished_at` integer NOT NULL,
	PRIMARY KEY(`session_id`, `finished_at`),
	FOREIGN KEY (`session_id`) REFERENCES `agent_sessions`(`session_id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE TRIGGER routine_turn_complete AFTER UPDATE OF waiting_reason, waiting_since ON agent_sessions
WHEN NEW.waiting_reason = 'turn-complete' AND NEW.waiting_since IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO routine_turns VALUES(NEW.session_id, NEW.waiting_since);
END;
