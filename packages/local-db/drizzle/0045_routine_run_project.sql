ALTER TABLE automation_runs ADD COLUMN project_id text REFERENCES projects(id) ON DELETE SET NULL;
--> statement-breakpoint
-- Older agent runs can still identify their original project after a move.
-- For other old runs, the routine's current project is the only record.
UPDATE automation_runs SET project_id = coalesce(
  (SELECT project_id FROM workspaces WHERE id = automation_runs.workspace_id),
  (SELECT project_id FROM agent_sessions WHERE workflow_run_id = automation_runs.id LIMIT 1),
  (SELECT project_id FROM automations WHERE id = automation_runs.automation_id)
);
--> statement-breakpoint
CREATE INDEX ix_automation_runs_project ON automation_runs(project_id, automation_id);
--> statement-breakpoint
-- Writers that omit the project should still capture it at insertion time.
CREATE TRIGGER automation_run_project AFTER INSERT ON automation_runs WHEN NEW.project_id IS NULL
BEGIN
  UPDATE automation_runs SET project_id = (SELECT project_id FROM automations WHERE id = NEW.automation_id)
  WHERE id = NEW.id;
END;
