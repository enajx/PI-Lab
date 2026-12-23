CREATE TABLE chat_changes (
 cursor INTEGER PRIMARY KEY AUTOINCREMENT,
 chat_id TEXT NOT NULL,
 item_id TEXT NOT NULL,
 changed_at INTEGER NOT NULL DEFAULT (unixepoch()),
 FOREIGN KEY(chat_id,item_id) REFERENCES chat_items(chat_id,id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX chat_changes_cursor ON chat_changes(chat_id,cursor);
--> statement-breakpoint
CREATE INDEX chat_changes_item ON chat_changes(chat_id,item_id);
--> statement-breakpoint
CREATE INDEX chat_changes_expiry ON chat_changes(changed_at);
--> statement-breakpoint
CREATE TRIGGER chat_item_created AFTER INSERT ON chat_items BEGIN
 INSERT INTO chat_changes(chat_id,item_id) VALUES(NEW.chat_id,NEW.id);
END;
--> statement-breakpoint
CREATE TRIGGER chat_item_changed AFTER UPDATE ON chat_items
WHEN OLD.text IS NOT NEW.text OR OLD.tool_name IS NOT NEW.tool_name
 OR OLD.tool_input IS NOT NEW.tool_input OR OLD.tool_result IS NOT NEW.tool_result
 OR OLD.failed != NEW.failed OR OLD.details IS NOT NEW.details OR OLD.kind != NEW.kind
BEGIN
 INSERT INTO chat_changes(chat_id,item_id) VALUES(NEW.chat_id,NEW.id);
END;
--> statement-breakpoint
CREATE TRIGGER chat_changes_expire AFTER INSERT ON chat_changes BEGIN
 DELETE FROM chat_changes WHERE changed_at < unixepoch()-86400
 AND cursor < (SELECT max(c.cursor) FROM chat_changes c WHERE c.chat_id=chat_changes.chat_id);
END;
--> statement-breakpoint
CREATE TABLE structured_sessions (
 session_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
 auth TEXT NOT NULL, state TEXT NOT NULL, UNIQUE(agent_id,conversation_id)
);
--> statement-breakpoint
CREATE TABLE structured_receipts (
 session_id TEXT NOT NULL REFERENCES structured_sessions(session_id) ON DELETE CASCADE,
 message_id TEXT NOT NULL, PRIMARY KEY(session_id,message_id)
);
--> statement-breakpoint
CREATE TABLE structured_boundaries (
 chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
 bytes INTEGER,
 ended_at INTEGER NOT NULL
);
