/**
 * The tables of the bots. Each payload is a whole record of `src/shared/bot.ts`, and the columns hold what the
 * database itself has to know of it: whose it is, its state, and the few rules that no code may get around. One
 * main bot, one lead for each task, one given permission for each bot and none without an end.
 */
export const BOT_TABLES_SQL = String.raw`
CREATE TABLE bots (
  id TEXT PRIMARY KEY,
  is_main INTEGER NOT NULL CHECK (is_main IN (0, 1)),
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE RESTRICT,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  record_revision INTEGER NOT NULL DEFAULT 0 CHECK (record_revision >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX bots_main_idx ON bots(is_main) WHERE is_main = 1;

CREATE TABLE bot_notes (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('PERSON', 'PROJECT')),
  repository_id TEXT REFERENCES repositories(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'FORGOTTEN', 'REPLACED')),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((scope = 'PERSON') = (repository_id IS NULL))
) STRICT;
CREATE INDEX bot_notes_scope_idx ON bot_notes(state, scope, repository_id, created_at, id);

CREATE TABLE bot_rules (
  id TEXT PRIMARY KEY,
  bot_id TEXT REFERENCES bots(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'REMOVED', 'REPLACED')),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX bot_rules_state_idx ON bot_rules(state, bot_id, created_at, id);

CREATE TABLE bot_goals (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('PROPOSED', 'ACTIVE', 'PAUSED', 'REACHED', 'ENDED')),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX bot_goals_bot_idx ON bot_goals(bot_id, state, created_at, id);

CREATE TABLE bot_leads (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  goal_id TEXT REFERENCES bot_goals(id) ON DELETE SET NULL,
  after_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK (state IN ('LEADS', 'HANDED_BACK', 'ENDED')),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX bot_leads_bot_idx ON bot_leads(bot_id, state, created_at, task_id);

CREATE TABLE bot_permissions (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('ASKED', 'GIVEN', 'REFUSED', 'ENDED', 'TAKEN_BACK')),
  ends_at TEXT,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (state <> 'GIVEN' OR ends_at IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX bot_permissions_given_idx ON bot_permissions(bot_id) WHERE state = 'GIVEN';

CREATE TABLE bot_questions (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('OPEN', 'ANSWERED', 'WITHDRAWN')),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX bot_questions_open_idx ON bot_questions(bot_id, state, created_at, id);

CREATE TABLE bot_promises (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('OPEN', 'KEPT', 'DROPPED')),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX bot_promises_due_idx ON bot_promises(state, due_at, id);

CREATE TABLE bot_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  task_id TEXT,
  repository_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  at TEXT NOT NULL
) STRICT;
CREATE INDEX bot_log_bot_idx ON bot_log(bot_id, seq DESC);

CREATE TABLE bot_refs (
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('t', 'p', 'n', 'q', 'r', 'g', 'f')),
  number INTEGER NOT NULL CHECK (number > 0),
  target_id TEXT NOT NULL,
  given_at TEXT NOT NULL,
  PRIMARY KEY (bot_id, kind, number)
) STRICT, WITHOUT ROWID;
CREATE UNIQUE INDEX bot_refs_target_idx ON bot_refs(bot_id, kind, target_id);

CREATE TABLE bot_said (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  after_order INTEGER NOT NULL CHECK (after_order >= 0),
  at TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json))
) STRICT;
CREATE INDEX bot_said_place_idx ON bot_said(bot_id, at DESC, id);
`;
