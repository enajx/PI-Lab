-- External content lets FTS read a snippet without keeping a second copy of the chat.
CREATE VIEW chat_search_content AS
  SELECT rowid AS search_id, chat_search_text(kind, text, tool_name, tool_input) AS body
  FROM chat_items WHERE kind IN ('user', 'assistant', 'tool-call');
--> statement-breakpoint
CREATE VIRTUAL TABLE chat_search USING fts5(
  body, content='chat_search_content', content_rowid='search_id', tokenize='unicode61'
);
--> statement-breakpoint
INSERT INTO chat_search(chat_search) VALUES('rebuild');
--> statement-breakpoint
CREATE TRIGGER chat_search_insert AFTER INSERT ON chat_items
WHEN new.kind IN ('user', 'assistant', 'tool-call')
BEGIN
  INSERT INTO chat_search(rowid, body)
  VALUES (new.rowid, chat_search_text(new.kind, new.text, new.tool_name, new.tool_input));
END;
--> statement-breakpoint
CREATE TRIGGER chat_search_delete AFTER DELETE ON chat_items
WHEN old.kind IN ('user', 'assistant', 'tool-call')
BEGIN
  INSERT INTO chat_search(chat_search, rowid, body)
  VALUES ('delete', old.rowid, chat_search_text(old.kind, old.text, old.tool_name, old.tool_input));
END;
--> statement-breakpoint
CREATE TRIGGER chat_search_update AFTER UPDATE ON chat_items
WHEN old.kind IS NOT new.kind OR old.text IS NOT new.text OR
     old.tool_name IS NOT new.tool_name OR old.tool_input IS NOT new.tool_input
BEGIN
  INSERT INTO chat_search(chat_search, rowid, body)
  SELECT 'delete', old.rowid, chat_search_text(old.kind, old.text, old.tool_name, old.tool_input)
  WHERE old.kind IN ('user', 'assistant', 'tool-call');
  INSERT INTO chat_search(rowid, body)
  SELECT new.rowid, chat_search_text(new.kind, new.text, new.tool_name, new.tool_input)
  WHERE new.kind IN ('user', 'assistant', 'tool-call');
END;
