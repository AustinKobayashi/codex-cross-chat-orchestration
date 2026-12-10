CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, instructions TEXT NOT NULL);
CREATE TABLE roles (
  project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT NOT NULL, instructions TEXT NOT NULL, chat_id TEXT NOT NULL, host_id TEXT,
  handoff TEXT NOT NULL DEFAULT '', PRIMARY KEY(project_id, id), UNIQUE(project_id, chat_id)
);
CREATE UNIQUE INDEX one_orchestrator ON roles(project_id) WHERE kind = 'orchestrator';
CREATE TABLE tasks (
  number INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, request_key TEXT NOT NULL,
  title TEXT NOT NULL, owner_role TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'submitted',
  summary TEXT NOT NULL DEFAULT '', checkpoint TEXT NOT NULL DEFAULT '', workspace TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '', artifacts TEXT NOT NULL DEFAULT '[]', children TEXT NOT NULL DEFAULT '[]',
  revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
  UNIQUE(project_id, request_key), FOREIGN KEY(project_id, owner_role) REFERENCES roles(project_id, id)
);
CREATE TABLE requests (
  id TEXT PRIMARY KEY, task_number INTEGER NOT NULL REFERENCES tasks(number), request_key TEXT NOT NULL,
  kind TEXT NOT NULL, question TEXT NOT NULL, context TEXT NOT NULL, choices TEXT NOT NULL,
  blocking INTEGER NOT NULL, artifacts TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
  answer TEXT, acknowledged_by TEXT, withdrawal_reason TEXT, created_at TEXT NOT NULL,
  UNIQUE(task_number, request_key)
);
INSERT INTO projects VALUES ('legacy', 'Legacy team', 'Existing shared context');
INSERT INTO roles VALUES ('legacy', 'lead', 'Lead', 'orchestrator', 'Coordinate', 'lead-chat', 'local', 'Existing lead handoff');
INSERT INTO roles VALUES ('legacy', 'maker', 'Maker', 'specialist', 'Implement', 'maker-chat', 'local', 'Existing maker handoff');
INSERT INTO tasks VALUES (
  7, 'legacy', 'existing-task', 'Existing task', 'maker', 'working', 'Existing summary', 'Existing checkpoint',
  'C:/existing/source', 'master', '[{"label":"Patch","location":"C:/existing/patch"}]',
  '[{"id":"child-one","assignment":"Inspect patch","status":"stopped"}]', 4, '2026-12-09T00:00:00.000Z'
);
INSERT INTO requests VALUES (
  '67ca0bc6-2bf2-426e-bc7e-74eeb0ab5515', 7, 'existing-approval', 'approval', 'Proceed?', 'Existing context',
  '["Approved","Declined"]', 1, '[]', 'acknowledged', 'Approved', 'maker-chat', NULL, '2026-12-09T00:00:00.000Z'
);
