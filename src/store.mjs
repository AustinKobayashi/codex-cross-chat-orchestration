import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const text = z.string().trim().min(1).max(12000)
const key = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/)
const project = { project_id: key }
const actor = { chat_id: text }
const task = { ...project, task_id: z.string().regex(/^TASK-\d+$/) }
const workRequestId = z.string().regex(/^WORK-\d+$/)
const terminal = status => ['completed', 'cancelled'].includes(status)
const request = { ...project, request_id: z.uuid() }
const artifacts = z.array(z.object({ label: text, location: text }).strict()).max(30)
const children = z.array(z.object({ id: text, assignment: text, status: text }).strict()).max(30)
const nextAction = { next_actor: key.nullable().optional(), next_action: z.string().trim().min(1).max(300).nullable().optional() }
const repository = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]+$/).max(200)
const sha = z.string().regex(/^[a-f0-9]{40}$/)
const branch = z.string().trim().min(1).max(250)
const prUrl = z.string().url().max(400)
const prPlan = {
  title: z.string().trim().min(1).max(200), scope: z.string().trim().min(1).max(2000), repository, base_branch: branch
}
const prLinks = {
  task_ids: z.array(task.task_id).max(100), work_request_ids: z.array(workRequestId).max(100)
}
const observation = z.object({
  url: prUrl, head_sha: sha, base_sha: sha, base_branch: branch,
  state: z.enum(['open', 'closed', 'merged']), draft: z.boolean(), observed_at: z.iso.datetime({ offset: true }),
  source: z.string().trim().min(1).max(300)
}).strict()
const define = (description, shape, readOnly = false) => ({ description, schema: z.object(shape).strict(), readOnly })

export const operations = {
  team_read: define('Read current shared project and role instructions with revisions, roster, work requests, tasks, questions and chat routing. Omit project_id to list projects.', { project_id: key.optional() }, true),
  project_create: define('Register a project. This does not create chats or authorize messaging.', { ...project, name: text, instructions: text }),
  project_update: define('The current orchestrator replaces shared project instructions. Read first and supply the project revision. Does not notify chats.', {
    ...project, ...actor, revision: z.int().nonnegative(), instructions: text
  }),
  role_register: define('Register an approved role and its existing chat. Does not create or message chats.', {
    ...project, role_id: key, name: text, kind: z.enum(['orchestrator', 'specialist']), instructions: text,
    ...actor, host_id: text.optional()
  }),
  role_update: define('The current role chat or orchestrator replaces role responsibilities and exclusions. Read first and supply the role revision. Does not change routing or notify chats.', {
    ...project, role_id: key, ...actor, revision: z.int().nonnegative(), instructions: text
  }),
  role_replace: define('Switch a role to a prepared replacement chat after old work has stopped or been reconciled. Does not stop old workers.', {
    ...project, role_id: key, previous_chat_id: text, ...actor, host_id: text.optional(), handoff: text
  }),
  work_request_create: define('The current orchestrator registers a user outcome. Reuse request_key on uncertain retries. Does not dispatch tasks.', {
    ...project, ...actor, request_key: key, title: text
  }),
  work_request_update: define('The current orchestrator updates a user outcome using its current revision. Set next_actor and next_action together, or both null to clear the note. This does not send a message. Complete only after verifying delivery. Completion and cancellation require settled tasks and questions. Neither happens automatically.', {
    ...project, ...actor, work_request_id: workRequestId, revision: z.int().nonnegative(),
    title: text.optional(), status: z.enum(['submitted', 'working', 'review', 'completed', 'cancelled']).optional(),
    summary: text.optional(), artifacts: artifacts.optional(), pr_required: z.boolean().nullable().optional(), ...nextAction
  }),
  pull_request_create: define('The current orchestrator records a planned PR. Reuse request_key on uncertain retries. This does not publish or authorize external GitHub actions.', {
    ...project, ...actor, request_key: key, ...prPlan,
    task_ids: prLinks.task_ids.default([]), work_request_ids: prLinks.work_request_ids.default([]), publisher_role: key.nullable().default(null)
  }),
  pull_request_update: define('Update a planned PR using its current revision. The orchestrator owns scope, readiness and delegation. Scope or prepared-head changes invalidate readiness. URL reports and observations are declared facts, not authenticated GitHub proof or permission to publish.', {
    ...project, ...actor, pull_request_id: z.string().regex(/^PR-\d+$/), revision: z.int().nonnegative(),
    title: prPlan.title.optional(), scope: prPlan.scope.optional(), repository: repository.optional(), base_branch: branch.optional(),
    task_ids: prLinks.task_ids.optional(), work_request_ids: prLinks.work_request_ids.optional(), publisher_role: key.nullable().optional(),
    prepared_head: sha.nullable().optional(), ready_head: sha.nullable().optional(), reported_url: prUrl.optional(), observation: observation.optional()
  }),
  task_create: define('Register an assignment, optionally beneath a same-project work request, and allocate its stable task ID before dispatch. Reuse request_key on uncertain retries. Retrying never moves an existing task.', {
    ...project, request_key: key, title: text, owner_role: key, ...actor, work_request_id: workRequestId.optional()
  }),
  task_update: define('Record a task checkpoint using its current revision. Set next_actor and next_action together, or both null to clear the note. This does not send a message or change ownership. Set work_request_id to associate or move it, or null to leave it ungrouped. Reopen a finished parent before changing membership or reopening work. Acceptance does not imply starting work.', {
    ...task, ...actor, revision: z.int().nonnegative(),
    status: z.enum(['submitted', 'accepted', 'working', 'blocked', 'review', 'completed', 'cancelled']).optional(),
    owner_role: key.optional(), summary: text.optional(), checkpoint: text.optional(), workspace: text.optional(), branch: text.optional(),
    artifacts: artifacts.optional(), children: children.optional(), work_request_id: workRequestId.nullable().optional(), ...nextAction
  }),
  request_create: define('Add a user decision, clarification, approval or manual action beneath its task. Keep internal questions out of the inbox.', {
    ...task, ...actor, request_key: key, kind: z.enum(['decision', 'clarification', 'approval', 'action']),
    question: text, context: text, choices: z.array(text).max(8).default([]),
    blocking: z.boolean().default(false), artifacts: artifacts.default([])
  }),
  request_answer: define('Record the user\'s actual answer. Never infer consent. This does not send a message or complete the task.', { ...request, answer: text }),
  request_acknowledge: define('The currently assigned specialist acknowledges that it has received the saved answer. This does not complete the task.', { ...request, ...actor }),
  request_withdraw: define('Withdraw a request that is no longer needed, with an explanation.', { ...request, ...actor, reason: text }),
  role_handoff: define('Read current project and role instructions with revisions, roster, work requests, role assignments and outstanding questions needed to resume a role. No chats are changed.', { ...project, role_id: key }, true)
}

export function defaultDatabase() {
  return process.env.TEAM_INBOX_DB || join(homedir(), '.codex', 'team-inbox', 'team.sqlite')
}

export class Store {
  constructor(path = defaultDatabase()) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, instructions TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS roles (
        project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, name TEXT NOT NULL,
        kind TEXT NOT NULL, instructions TEXT NOT NULL, chat_id TEXT NOT NULL, host_id TEXT,
        handoff TEXT NOT NULL DEFAULT '', revision INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(project_id, id), UNIQUE(project_id, chat_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_orchestrator ON roles(project_id) WHERE kind = 'orchestrator';
      CREATE TABLE IF NOT EXISTS tasks (
        number INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, request_key TEXT NOT NULL,
        title TEXT NOT NULL, owner_role TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'submitted',
        summary TEXT NOT NULL DEFAULT '', checkpoint TEXT NOT NULL DEFAULT '', workspace TEXT NOT NULL DEFAULT '',
        branch TEXT NOT NULL DEFAULT '', artifacts TEXT NOT NULL DEFAULT '[]', children TEXT NOT NULL DEFAULT '[]',
        revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
        UNIQUE(project_id, request_key), FOREIGN KEY(project_id, owner_role) REFERENCES roles(project_id, id)
      );
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, task_number INTEGER NOT NULL REFERENCES tasks(number), request_key TEXT NOT NULL,
        kind TEXT NOT NULL, question TEXT NOT NULL, context TEXT NOT NULL, choices TEXT NOT NULL,
        blocking INTEGER NOT NULL, artifacts TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
        answer TEXT, acknowledged_by TEXT, withdrawal_reason TEXT, created_at TEXT NOT NULL,
        UNIQUE(task_number, request_key)
      );
    `)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const table of ['projects', 'roles']) {
        if (!this.all(`PRAGMA table_info(${table})`).some(column => column.name === 'revision')) {
          this.db.exec(`ALTER TABLE ${table} ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`)
        }
      }
      this.db.exec(`CREATE TABLE IF NOT EXISTS work_requests (
        number INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id),
        request_key TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'submitted',
        summary TEXT NOT NULL DEFAULT '', artifacts TEXT NOT NULL DEFAULT '[]',
        revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, UNIQUE(project_id, request_key)
      )`)
      if (!this.all('PRAGMA table_info(tasks)').some(column => column.name === 'work_request_number')) {
        this.db.exec('ALTER TABLE tasks ADD COLUMN work_request_number INTEGER REFERENCES work_requests(number)')
      }
      for (const table of ['tasks', 'work_requests']) {
        const columns = this.all(`PRAGMA table_info(${table})`)
        for (const name of ['next_actor', 'next_action']) {
          if (!columns.some(column => column.name === name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT`)
        }
      }
      if (!this.all('PRAGMA table_info(work_requests)').some(column => column.name === 'pr_required')) {
        this.db.exec('ALTER TABLE work_requests ADD COLUMN pr_required INTEGER CHECK(pr_required IN (0, 1) OR pr_required IS NULL)')
      }
      this.db.exec(`CREATE TABLE IF NOT EXISTS pull_requests (
        number INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), request_key TEXT NOT NULL,
        title TEXT NOT NULL, scope TEXT NOT NULL, repository TEXT NOT NULL, base_branch TEXT NOT NULL,
        task_ids TEXT NOT NULL DEFAULT '[]', work_request_ids TEXT NOT NULL DEFAULT '[]', publisher_role TEXT,
        prepared_head TEXT, ready_head TEXT, reported_url TEXT, reported_by TEXT, reported_at TEXT, reported_head TEXT,
        reported_authorized INTEGER NOT NULL DEFAULT 0, observation TEXT, observed_by TEXT,
        revision INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL, UNIQUE(project_id, request_key),
        FOREIGN KEY(project_id, publisher_role) REFERENCES roles(project_id, id)
      )`)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.db.close()
      throw error
    }
  }

  close() { this.db.close() }
  get(sql, ...args) { return this.db.prepare(sql).get(...args) }
  all(sql, ...args) { return this.db.prepare(sql).all(...args) }
  run(sql, ...args) { return this.db.prepare(sql).run(...args) }

  project(id) {
    const row = this.get('SELECT * FROM projects WHERE id = ?', id)
    if (!row) throw new Error('Project not found')
    return row
  }

  role(projectId, id) {
    const row = this.get('SELECT * FROM roles WHERE project_id = ? AND id = ?', projectId, id)
    if (!row) throw new Error('Role not found')
    return row
  }

  task(projectId, id) {
    const row = this.get('SELECT * FROM tasks WHERE project_id = ? AND number = ?', projectId, Number(id.slice(5)))
    if (!row) throw new Error('Task not found in this project')
    return this.decodeTask(row)
  }

  decodeTask(row) {
    return { ...row, id: `TASK-${String(row.number).padStart(4, '0')}`, work_request_id: row.work_request_number == null ? null : `WORK-${String(row.work_request_number).padStart(4, '0')}`, artifacts: JSON.parse(row.artifacts), children: JSON.parse(row.children) }
  }

  decodeWorkRequest(row) {
    return { ...row, id: `WORK-${String(row.number).padStart(4, '0')}`, artifacts: JSON.parse(row.artifacts), pr_required: row.pr_required == null ? null : Boolean(row.pr_required) }
  }

  decodePullRequest(row) {
    return { ...row, id: `PR-${String(row.number).padStart(4, '0')}`, task_ids: JSON.parse(row.task_ids), work_request_ids: JSON.parse(row.work_request_ids), observation: row.observation == null ? null : JSON.parse(row.observation), reported_authorized: Boolean(row.reported_authorized) }
  }

  pullRequest(projectId, id) {
    const row = this.get('SELECT * FROM pull_requests WHERE project_id = ? AND number = ?', projectId, Number(id.slice(3)))
    if (!row) throw new Error('Planned PR not found in this project')
    return this.decodePullRequest(row)
  }

  checkPullRequestLinks(args) {
    for (const [field, read] of [['task_ids', id => this.task(args.project_id, id)], ['work_request_ids', id => this.workRequest(args.project_id, id)]]) {
      if (args[field] === undefined) continue
      if (new Set(args[field]).size !== args[field].length) throw new Error('PR associations must not contain duplicate IDs')
      for (const id of args[field]) read(id)
    }
    if (args.publisher_role != null) this.role(args.project_id, args.publisher_role)
  }

  checkPullRequestUrl(value, repo) {
    const url = new URL(value)
    const match = url.pathname.match(/^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9]\d*)$/)
    if (url.protocol !== 'https:' || url.host !== 'github.com' || url.username || url.password || url.search || url.hash || !match || match[1].toLowerCase() !== repo.toLowerCase()) {
      throw new Error('PR URL must identify a GitHub pull request in the planned repository')
    }
    return `https://github.com/${match[1].toLowerCase()}/pull/${match[2]}`
  }

  workRequest(projectId, id) {
    const row = this.get('SELECT * FROM work_requests WHERE project_id = ? AND number = ?', projectId, Number(id.slice(5)))
    if (!row) throw new Error('Work request not found in this project')
    return this.decodeWorkRequest(row)
  }

  checkOrchestrator(projectId, chatId) {
    const role = this.get("SELECT * FROM roles WHERE project_id = ? AND kind = 'orchestrator'", projectId)
    if (chatId !== role?.chat_id) throw new Error('Chat is not the current orchestrator')
  }

  checkDeliveryScope(parent) {
    if (parent && terminal(parent.status)) throw new Error('Reopen the finished work request before changing its task scope or reopening work')
  }

  checkNextAction(args) {
    if (!Object.hasOwn(args, 'next_actor') && !Object.hasOwn(args, 'next_action')) return
    if (args.next_actor === undefined || args.next_action === undefined || (args.next_actor === null) !== (args.next_action === null)) {
      throw new Error('Supply next_actor and next_action together, or set both to null to clear them')
    }
    if (args.next_actor !== null) this.role(args.project_id, args.next_actor)
  }

  decodeRequest(row) {
    return { ...row, choices: JSON.parse(row.choices), artifacts: JSON.parse(row.artifacts), blocking: Boolean(row.blocking) }
  }

  request(projectId, id) {
    const row = this.get('SELECT r.* FROM requests r JOIN tasks t ON t.number = r.task_number WHERE r.id = ? AND t.project_id = ?', id, projectId)
    if (!row) throw new Error('Request not found in this project')
    return this.decodeRequest(row)
  }

  checkActor(taskRow, chatId, ownerOnly = false) {
    // shortcut: chat IDs are declared by trusted local agents, add authenticated identities before multi-user use.
    const owner = this.role(taskRow.project_id, taskRow.owner_role)
    const orchestrator = this.get("SELECT * FROM roles WHERE project_id = ? AND kind = 'orchestrator'", taskRow.project_id)
    if (chatId !== owner.chat_id && (ownerOnly || chatId !== orchestrator?.chat_id)) {
      throw new Error('Chat is not the current task owner or permitted orchestrator')
    }
  }

  board(projectId) {
    const projects = this.all('SELECT * FROM projects ORDER BY name')
    if (!projectId) return { projects }
    const selected = this.project(projectId)
    return {
      projects, project: selected,
      roles: this.all('SELECT * FROM roles WHERE project_id = ? ORDER BY kind, name', projectId),
      pull_requests: this.all('SELECT * FROM pull_requests WHERE project_id = ? ORDER BY number DESC', projectId).map(row => this.decodePullRequest(row)),
      work_requests: this.all('SELECT * FROM work_requests WHERE project_id = ? ORDER BY number DESC', projectId).map(row => this.decodeWorkRequest(row)),
      tasks: this.all('SELECT * FROM tasks WHERE project_id = ? ORDER BY number DESC', projectId).map(row => ({
        ...this.decodeTask(row),
        requests: this.all('SELECT * FROM requests WHERE task_number = ? ORDER BY created_at', row.number).map(item => this.decodeRequest(item))
      }))
    }
  }

  execute(name, input) {
    const operation = operations[name]
    if (!operation) throw new Error('Unknown operation')
    const args = operation.schema.parse(input)
    this.db.exec(operation.readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE')
    try {
      const result = this.apply(name, args)
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  apply(name, a) {
    if (name === 'team_read') return this.board(a.project_id)
    if (name === 'project_create') {
      const existing = this.get('SELECT * FROM projects WHERE id = ?', a.project_id)
      if (existing && (existing.name !== a.name || existing.instructions !== a.instructions)) throw new Error('Project already exists with different settings. Use project_update to change instructions.')
      this.run('INSERT OR IGNORE INTO projects (id, name, instructions) VALUES (?, ?, ?)', a.project_id, a.name, a.instructions)
      return this.project(a.project_id)
    }
    this.project(a.project_id)
    if (name === 'project_update') {
      const row = this.project(a.project_id)
      this.checkOrchestrator(a.project_id, a.chat_id)
      if (row.revision !== a.revision) throw new Error('Project changed. Read it again before updating.')
      this.run('UPDATE projects SET instructions = ?, revision = revision + 1 WHERE id = ?', a.instructions, a.project_id)
      return this.project(a.project_id)
    }
    if (name === 'role_update') {
      const role = this.role(a.project_id, a.role_id)
      this.checkActor({ project_id: a.project_id, owner_role: a.role_id }, a.chat_id)
      if (role.revision !== a.revision) throw new Error('Role changed. Read it again before updating.')
      this.run('UPDATE roles SET instructions = ?, revision = revision + 1 WHERE project_id = ? AND id = ?', a.instructions, a.project_id, a.role_id)
      return this.role(a.project_id, a.role_id)
    }
    if (name === 'role_register') {
      const existing = this.get('SELECT * FROM roles WHERE project_id = ? AND id = ?', a.project_id, a.role_id)
      if (existing) {
        if (existing.chat_id !== a.chat_id || existing.instructions !== a.instructions || existing.kind !== a.kind || existing.name !== a.name || existing.host_id !== (a.host_id ?? null)) {
          throw new Error('Role already exists with different settings. Use role_update for instructions or role_replace for a chat handoff.')
        }
        return existing
      }
      this.run('INSERT INTO roles (project_id, id, name, kind, instructions, chat_id, host_id) VALUES (?, ?, ?, ?, ?, ?, ?)', a.project_id, a.role_id, a.name, a.kind, a.instructions, a.chat_id, a.host_id ?? null)
      return this.role(a.project_id, a.role_id)
    }
    if (name === 'role_replace') {
      const role = this.role(a.project_id, a.role_id)
      if (role.chat_id !== a.previous_chat_id) throw new Error('Role chat changed. Read the current roster before replacing it.')
      if (a.chat_id === a.previous_chat_id) throw new Error('Replacement must be a different chat')
      this.run('UPDATE roles SET chat_id = ?, host_id = ?, handoff = ?, revision = revision + 1 WHERE project_id = ? AND id = ?', a.chat_id, a.host_id ?? null, a.handoff, a.project_id, a.role_id)
      return this.role(a.project_id, a.role_id)
    }
    if (name === 'role_handoff') {
      const board = this.board(a.project_id)
      const role = this.role(a.project_id, a.role_id)
      return { ...board, role, tasks: board.tasks.filter(t => role.kind === 'orchestrator' || t.owner_role === role.id || t.next_actor === role.id) }
    }
    if (name === 'pull_request_create') {
      this.checkOrchestrator(a.project_id, a.chat_id)
      this.checkPullRequestLinks(a)
      const existing = this.get('SELECT * FROM pull_requests WHERE project_id = ? AND request_key = ?', a.project_id, a.request_key)
      if (existing) {
        const row = this.decodePullRequest(existing)
        for (const field of ['title', 'scope', 'repository', 'base_branch', 'task_ids', 'work_request_ids', 'publisher_role']) {
          if (JSON.stringify(row[field]) !== JSON.stringify(a[field])) throw new Error('request_key belongs to a different planned PR')
        }
        return row
      }
      const inserted = this.run('INSERT INTO pull_requests (project_id, request_key, title, scope, repository, base_branch, task_ids, work_request_ids, publisher_role, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', a.project_id, a.request_key, a.title, a.scope, a.repository, a.base_branch, JSON.stringify(a.task_ids), JSON.stringify(a.work_request_ids), a.publisher_role, new Date().toISOString())
      return this.pullRequest(a.project_id, `PR-${inserted.lastInsertRowid}`)
    }
    if (name === 'pull_request_update') {
      const role = this.get('SELECT * FROM roles WHERE project_id = ? AND chat_id = ?', a.project_id, a.chat_id)
      if (!role) throw new Error('Chat is not registered in this project')
      const row = this.pullRequest(a.project_id, a.pull_request_id)
      if (row.revision !== a.revision) throw new Error('Planned PR changed. Read it again before updating.')
      const changes = Object.fromEntries(Object.entries(a).filter(([field]) => !['project_id', 'pull_request_id', 'chat_id', 'revision'].includes(field)))
      if (!Object.keys(changes).length) throw new Error('Supply at least one planned PR update')
      const planning = ['title', 'scope', 'repository', 'base_branch', 'task_ids', 'work_request_ids', 'publisher_role', 'ready_head']
      if (planning.some(field => Object.hasOwn(changes, field))) this.checkOrchestrator(a.project_id, a.chat_id)
      if (Object.hasOwn(changes, 'prepared_head') && role.kind !== 'orchestrator' && role.id !== row.publisher_role) {
        throw new Error('Only the current orchestrator or designated publisher can report the prepared head')
      }
      this.checkPullRequestLinks(a)
      const next = { ...row, ...changes }
      const invalidates = ['title', 'scope', 'repository', 'base_branch', 'task_ids', 'work_request_ids', 'prepared_head'].some(field => Object.hasOwn(changes, field) && JSON.stringify(row[field]) !== JSON.stringify(next[field]))
      if (invalidates && !Object.hasOwn(changes, 'ready_head')) changes.ready_head = null
      if (changes.ready_head != null && changes.ready_head !== next.prepared_head) throw new Error('Readiness must name the exact prepared head')
      next.ready_head = changes.ready_head === undefined ? row.ready_head : changes.ready_head
      const urls = [next.reported_url, next.observation?.url].filter(Boolean).map(url => this.checkPullRequestUrl(url, next.repository))
      if (new Set(urls).size > 1) throw new Error('Reported URL and observation must identify the same PR')
      const previousUrl = row.reported_url ?? row.observation?.url
      if (previousUrl && urls.some(url => url !== this.checkPullRequestUrl(previousUrl, next.repository))) throw new Error('A planned PR keeps its reported GitHub identity')
      if (Object.hasOwn(changes, 'reported_url')) {
        changes.reported_url = this.checkPullRequestUrl(changes.reported_url, next.repository)
        if (row.reported_url === null) {
          changes.reported_by = role.id
          changes.reported_at = new Date().toISOString()
          changes.reported_head = next.prepared_head
          changes.reported_authorized = Number(role.id === next.publisher_role && next.prepared_head != null && next.ready_head === next.prepared_head)
        }
      }
      if (changes.observation) {
        changes.observation = { ...changes.observation, url: this.checkPullRequestUrl(changes.observation.url, next.repository) }
        changes.observed_by = role.id
      }
      const entries = Object.entries(changes)
      this.run(`UPDATE pull_requests SET ${entries.map(([field]) => `${field} = ?`).join(', ')}, revision = revision + 1, updated_at = ? WHERE number = ?`, ...entries.map(([field, value]) => ['task_ids', 'work_request_ids', 'observation'].includes(field) ? JSON.stringify(value) : value), new Date().toISOString(), row.number)
      return this.pullRequest(a.project_id, a.pull_request_id)
    }
    if (name === 'work_request_create') {
      this.checkOrchestrator(a.project_id, a.chat_id)
      const existing = this.get('SELECT * FROM work_requests WHERE project_id = ? AND request_key = ?', a.project_id, a.request_key)
      if (existing) {
        if (existing.title !== a.title) throw new Error('request_key belongs to a different work request')
        return this.decodeWorkRequest(existing)
      }
      const inserted = this.run('INSERT INTO work_requests (project_id, request_key, title, updated_at) VALUES (?, ?, ?, ?)', a.project_id, a.request_key, a.title, new Date().toISOString())
      return this.workRequest(a.project_id, `WORK-${inserted.lastInsertRowid}`)
    }
    if (name === 'work_request_update') {
      this.checkOrchestrator(a.project_id, a.chat_id)
      const row = this.workRequest(a.project_id, a.work_request_id)
      if (row.revision !== a.revision) throw new Error('Work request changed. Read it again before updating.')
      this.checkNextAction(a)
      if (terminal(a.status)) {
        if (this.get("SELECT number FROM tasks WHERE work_request_number = ? AND status NOT IN ('completed', 'cancelled')", row.number)) {
          throw new Error('Finish or cancel outstanding tasks before finishing this work request')
        }
        if (this.get("SELECT r.id FROM requests r JOIN tasks t ON t.number = r.task_number WHERE t.work_request_number = ? AND r.status IN ('open', 'answered')", row.number)) {
          throw new Error('Resolve or explicitly withdraw outstanding requests before finishing this work request')
        }
      }
      const changes = Object.entries(a).filter(([key]) => !['project_id', 'work_request_id', 'chat_id', 'revision'].includes(key))
      if (!changes.length) throw new Error('Supply at least one work request update')
      this.run(`UPDATE work_requests SET ${changes.map(([key]) => `${key} = ?`).join(', ')}, revision = revision + 1, updated_at = ? WHERE number = ?`, ...changes.map(([key, value]) => key === 'artifacts' ? JSON.stringify(value) : key === 'pr_required' && value !== null ? Number(value) : value), new Date().toISOString(), row.number)
      return this.workRequest(a.project_id, a.work_request_id)
    }
    if (name === 'task_create') {
      this.role(a.project_id, a.owner_role)
      this.checkActor(a, a.chat_id)
      const existing = this.get('SELECT * FROM tasks WHERE project_id = ? AND request_key = ?', a.project_id, a.request_key)
      const parent = a.work_request_id ? this.workRequest(a.project_id, a.work_request_id) : null
      if (existing) {
        if (existing.title !== a.title || existing.owner_role !== a.owner_role || (a.work_request_id !== undefined && existing.work_request_number !== parent.number)) throw new Error('request_key belongs to a different assignment')
        return this.decodeTask(existing)
      }
      this.checkDeliveryScope(parent)
      const inserted = this.run('INSERT INTO tasks (project_id, request_key, title, owner_role, updated_at, work_request_number) VALUES (?, ?, ?, ?, ?, ?)', a.project_id, a.request_key, a.title, a.owner_role, new Date().toISOString(), parent?.number ?? null)
      return this.task(a.project_id, `TASK-${inserted.lastInsertRowid}`)
    }
    if (name === 'task_update' || name === 'request_create') {
      const row = this.task(a.project_id, a.task_id)
      this.checkActor(row, a.chat_id)
      if (name === 'task_update') {
        if (row.revision !== a.revision) throw new Error('Task changed. Read it again before updating.')
        this.checkNextAction(a)
        if (a.owner_role) this.role(a.project_id, a.owner_role)
        const parent = row.work_request_id ? this.workRequest(a.project_id, row.work_request_id) : null
        const destination = a.work_request_id ? this.workRequest(a.project_id, a.work_request_id) : null
        if (a.work_request_id !== undefined && (destination?.number ?? null) !== row.work_request_number) {
          this.checkDeliveryScope(parent)
          this.checkDeliveryScope(destination)
        }
        if (a.status && !terminal(a.status)) this.checkDeliveryScope(parent)
        if (a.status === 'completed' && this.get("SELECT id FROM requests WHERE task_number = ? AND status IN ('open', 'answered')", row.number)) {
          throw new Error('Resolve or explicitly withdraw outstanding requests before completing this task')
        }
        const changes = Object.entries(a).filter(([key]) => !['project_id', 'task_id', 'chat_id', 'revision'].includes(key)).map(([key, value]) => key === 'work_request_id' ? ['work_request_number', destination?.number ?? null] : [key, value])
        if (!changes.length) throw new Error('Supply at least one task update')
        const values = changes.map(([key, value]) => ['artifacts', 'children'].includes(key) ? JSON.stringify(value) : value)
        this.run(`UPDATE tasks SET ${changes.map(([key]) => `${key} = ?`).join(', ')}, revision = revision + 1, updated_at = ? WHERE number = ?`, ...values, new Date().toISOString(), row.number)
        return this.task(a.project_id, a.task_id)
      }
      if (['completed', 'cancelled'].includes(row.status)) throw new Error('Reopen the task before requesting more input')
      if (row.work_request_id) this.checkDeliveryScope(this.workRequest(a.project_id, row.work_request_id))
      const existing = this.get('SELECT * FROM requests WHERE task_number = ? AND request_key = ?', row.number, a.request_key)
      if (existing) {
        const decoded = this.decodeRequest(existing)
        for (const key of ['kind', 'question', 'context', 'choices', 'blocking', 'artifacts']) {
          if (JSON.stringify(decoded[key]) !== JSON.stringify(a[key])) throw new Error('request_key belongs to a different question')
        }
        return decoded
      }
      const id = randomUUID()
      this.run('INSERT INTO requests (id, task_number, request_key, kind, question, context, choices, blocking, artifacts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, row.number, a.request_key, a.kind, a.question, a.context, JSON.stringify(a.choices), Number(a.blocking), JSON.stringify(a.artifacts), new Date().toISOString())
      return this.request(a.project_id, id)
    }
    const row = this.request(a.project_id, a.request_id)
    const taskRow = this.decodeTask(this.get('SELECT * FROM tasks WHERE number = ?', row.task_number))
    if (name === 'request_answer') {
      if (row.status !== 'open') {
        if (['answered', 'acknowledged'].includes(row.status) && row.answer === a.answer) return row
        throw new Error('Request is already answered or withdrawn. Create a follow-up request for a changed decision.')
      }
      this.run("UPDATE requests SET status = 'answered', answer = ? WHERE id = ?", a.answer, row.id)
    } else if (name === 'request_acknowledge') {
      this.checkActor(taskRow, a.chat_id, true)
      if (!['answered', 'acknowledged'].includes(row.status)) throw new Error('Request has no answer to acknowledge')
      this.run("UPDATE requests SET status = 'acknowledged', acknowledged_by = ? WHERE id = ?", a.chat_id, row.id)
    } else if (name === 'request_withdraw') {
      this.checkActor(taskRow, a.chat_id)
      if (row.status === 'acknowledged') throw new Error('An acknowledged decision remains in history')
      this.run("UPDATE requests SET status = 'withdrawn', withdrawal_reason = ? WHERE id = ?", a.reason, row.id)
    }
    return this.request(a.project_id, row.id)
  }
}
