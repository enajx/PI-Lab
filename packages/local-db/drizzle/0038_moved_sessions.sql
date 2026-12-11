CREATE TABLE `moved_sessions` (
	`from_session_id` text PRIMARY KEY NOT NULL,
	`to_session_id` text NOT NULL,
	`outcome` text,
	`created_at` integer NOT NULL
);
