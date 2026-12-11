import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Store, operations } from '../src/store.mjs'

function setup(t, path = ':memory:') {
  const store = new Store(path)
  t.after(() => store.close())
  const run = (name, args = {}) => store.execute(name, { project_id: 'test', ...args })
  run('project_create', { name: 'Test team', instructions: 'Isolated test' })
  for (const [role_id, kind] of [['lead', 'orchestrator'], ['maker', 'specialist']]) {
    run('role_register', { role_id, kind, name: role_id, instructions: 'Test role', chat_id: role_id })
  }
  const work = run('work_request_create', { chat_id: 'lead', request_key: 'discussion', title: 'Discuss the next outcome' })
  const ask = (parent = { work_request_id: work.id }, extra = {}) => run('request_create', {
    ...parent, chat_id: 'lead', request_key: 'decision', kind: 'decision', question: 'Which option?', context: 'A test decision', choices: ['One', 'Two'], ...extra
  })
  const update = changes => run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: store.workRequest('test', work.id).revision, ...changes })
  return { store, run, work, ask, update }
}

test('zero-task discussions and deferred topics retain direct questions and explicit resolution', t => {
  const { run, work, ask, update } = setup(t)
  assert.deepEqual(work.requests, [])
  const question = ask()
  assert.equal(question.task_number, null)
  assert.equal(question.work_request_number, work.number)
  assert.deepEqual(ask(), question)
  const deferred = update({ status: 'deferred', summary: 'Discuss later, retain the open decision.', next_actor: 'lead', next_action: 'Resume this discussion.' })
  assert.deepEqual(deferred.requests, [question])
  assert.equal(run('team_read').tasks.length, 0)
  assert.deepEqual(run('role_handoff', { role_id: 'maker' }).work_requests, [deferred])
  assert.throws(() => update({ status: 'completed' }), /outstanding requests/)
  assert.throws(() => update({ status: 'cancelled' }), /outstanding requests/)
  const saved = run('request_answer', { request_id: question.id, answer: 'One' })
  assert.deepEqual(run('request_answer', { request_id: question.id, answer: 'One' }), saved)
  assert.throws(() => run('request_answer', { request_id: question.id, answer: 'Two' }), /already answered/)
  assert.throws(() => update({ status: 'completed' }), /outstanding requests/)
  run('request_acknowledge', { request_id: question.id, chat_id: 'lead' })
  assert.equal(run('team_read').work_requests[0].status, 'deferred')
  const closed = update({ status: 'completed', summary: 'Resolved by choosing One.' })
  assert.equal(closed.requests[0].status, 'acknowledged')
  assert.equal(closed.next_action, 'Resume this discussion.')
  assert.throws(() => ask(undefined, { request_key: 'another' }), /Reopen the work request/)
  update({ status: 'working' })
  assert.equal(ask(undefined, { request_key: 'another' }).status, 'open')
})

test('question creation validates exactly one same-project parent and preserves separate parent keys', t => {
  const { store, run, work, ask } = setup(t)
  const task = run('task_create', { chat_id: 'maker', owner_role: 'maker', request_key: 'task', title: 'A contribution', work_request_id: work.id })
  const direct = ask()
  const child = ask({ task_id: task.id }, { chat_id: 'maker' })
  assert.notEqual(direct.id, child.id)
  assert.equal(child.work_request_number, null)
  assert.deepEqual(ask({ task_id: task.id }, { chat_id: 'maker' }), child)
  run('project_create', { project_id: 'other', name: 'Other team', instructions: 'Other project' })
  run('role_register', { project_id: 'other', role_id: 'lead', kind: 'orchestrator', name: 'Other lead', instructions: 'Other role', chat_id: 'other-lead' })
  const foreign = run('work_request_create', { project_id: 'other', chat_id: 'other-lead', request_key: 'other', title: 'Other topic' })
  const before = run('team_read')
  assert.throws(() => ask({}), /exactly one/)
  assert.throws(() => ask({ task_id: task.id, work_request_id: work.id }), /exactly one/)
  assert.throws(() => ask({ work_request_id: foreign.id }), /not found in this project/)
  assert.throws(() => ask(undefined, { chat_id: 'maker' }), /current orchestrator/)
  assert.throws(() => ask(undefined, { chat_id: 'other-lead' }), /current orchestrator/)
  assert.throws(() => ask(undefined, { question: 'Different question' }), /different question/)
  assert.throws(() => run('request_answer', { project_id: 'other', request_id: direct.id, answer: 'One' }), /not found in this project/)
  assert.throws(() => operations.request_create.schema.parse({ project_id: 'test', work_request_id: 'TASK-1' }))
  assert.deepEqual(run('team_read'), before)
  assert.throws(() => store.run('UPDATE requests SET task_number = ?, work_request_number = ? WHERE id = ?', task.number, work.number, direct.id), /CHECK constraint/)
  assert.throws(() => store.run('UPDATE requests SET task_number = NULL, work_request_number = NULL WHERE id = ?', direct.id), /CHECK constraint/)
  assert.throws(() => store.run('UPDATE requests SET work_request_number = ? WHERE id = ?', 999999, direct.id), /FOREIGN KEY constraint/)
  const board = run('team_read')
  assert.deepEqual(board.work_requests[0].requests, [direct])
  assert.deepEqual(board.tasks[0].requests, [child])
})

test('topic acknowledgement and withdrawal follow the current orchestrator, task questions retain their owner', t => {
  const { run, work, ask } = setup(t)
  const task = run('task_create', { chat_id: 'maker', owner_role: 'maker', request_key: 'task', title: 'Contribution', work_request_id: work.id })
  const topicQuestion = ask()
  const taskQuestion = ask({ task_id: task.id })
  const withdrawn = ask(undefined, { request_key: 'withdrawn' })
  for (const item of [topicQuestion, taskQuestion]) run('request_answer', { request_id: item.id, answer: 'Two' })
  assert.throws(() => run('request_acknowledge', { request_id: topicQuestion.id, chat_id: 'maker' }), /current orchestrator/)
  assert.throws(() => run('request_acknowledge', { request_id: taskQuestion.id, chat_id: 'lead' }), /not the current/)
  run('role_replace', { role_id: 'lead', previous_chat_id: 'lead', chat_id: 'new-lead', handoff: 'Continue the topic.' })
  for (const name of ['request_acknowledge', 'request_withdraw']) {
    assert.throws(() => run(name, { request_id: topicQuestion.id, chat_id: 'lead', ...(name === 'request_withdraw' ? { reason: 'Old writer' } : {}) }), /current orchestrator/)
  }
  assert.throws(() => run('request_withdraw', { request_id: withdrawn.id, chat_id: 'maker', reason: 'Not owner' }), /current orchestrator/)
  const acknowledged = run('request_acknowledge', { request_id: topicQuestion.id, chat_id: 'new-lead' })
  assert.equal(acknowledged.acknowledged_by, 'new-lead')
  run('request_withdraw', { request_id: withdrawn.id, chat_id: 'new-lead', reason: 'The decision is no longer needed.' })
  assert.throws(() => run('request_withdraw', { request_id: topicQuestion.id, chat_id: 'new-lead', reason: 'Erase it' }), /remains in history/)
  run('role_replace', { role_id: 'maker', previous_chat_id: 'maker', chat_id: 'new-maker', handoff: 'Continue the task.' })
  assert.throws(() => run('request_acknowledge', { request_id: taskQuestion.id, chat_id: 'maker' }), /not the current/)
  assert.equal(run('request_acknowledge', { request_id: taskQuestion.id, chat_id: 'new-maker' }).acknowledged_by, 'new-maker')
  assert.deepEqual(run('team_read').work_requests[0].requests.map(item => item.status).sort(), ['acknowledged', 'withdrawn'])
})

test('current topic questions and child questions both guard closure across connections', t => {
  const folder = mkdtempSync(join(tmpdir(), 'threads-guard-'))
  const { store, run, work, ask, update } = setup(t, join(folder, 'team.sqlite'))
  const other = new Store(join(folder, 'team.sqlite'))
  t.after(() => { other.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const stale = other.workRequest('test', work.id)
  update({ status: 'deferred', summary: 'Deferred with a decision pending.' })
  assert.throws(() => other.execute('work_request_update', { project_id: 'test', chat_id: 'lead', work_request_id: work.id, revision: stale.revision, status: 'completed' }), /Work request changed/)
  const question = ask()
  const fresh = other.workRequest('test', work.id)
  assert.throws(() => other.execute('work_request_update', { project_id: 'test', chat_id: 'lead', work_request_id: work.id, revision: fresh.revision, status: 'completed' }), /outstanding requests/)
  run('request_withdraw', { request_id: question.id, chat_id: 'lead', reason: 'No longer needed' })
  const task = run('task_create', { chat_id: 'maker', owner_role: 'maker', request_key: 'task', title: 'Contribution', work_request_id: work.id })
  const child = ask({ task_id: task.id })
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: task.revision, status: 'cancelled' })
  assert.throws(() => update({ status: 'cancelled' }), /outstanding requests/)
  run('request_withdraw', { request_id: child.id, chat_id: 'maker', reason: 'Cancelled work' })
  assert.equal(update({ status: 'cancelled', summary: 'Resolved by cancellation.' }).status, 'cancelled')
  assert.deepEqual(other.board('test'), store.board('test'))
})

test('request migration preserves populated legacy records and every saved-answer state', () => {
  const folder = mkdtempSync(join(tmpdir(), 'threads-migration-'))
  const path = join(folder, 'team.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec(readFileSync(new URL('fixtures/v0.1.1.sql', import.meta.url), 'utf8'))
  legacy.exec(`ALTER TABLE projects ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE roles ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE work_requests (
      number INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id),
      request_key TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'submitted',
      summary TEXT NOT NULL DEFAULT '', artifacts TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL, UNIQUE(project_id, request_key)
    );
    ALTER TABLE tasks ADD COLUMN work_request_number INTEGER REFERENCES work_requests(number);
    INSERT INTO work_requests (number, project_id, request_key, title, summary, updated_at) VALUES (3, 'legacy', 'topic', 'Existing topic', 'Existing discussion', '2026-12-10T00:00:00.000Z');`)
  for (const status of ['open', 'answered', 'withdrawn']) {
    legacy.prepare(`INSERT INTO requests (id, task_number, request_key, kind, question, context, choices, blocking, artifacts, status, answer, withdrawal_reason, created_at)
      VALUES (?, 7, ?, 'decision', 'Keep this question?', 'Existing context', '[]', 0, '[]', ?, ?, ?, '2026-12-10T00:00:00.000Z')`).run(randomUUID(), status, status, status === 'answered' ? 'Keep it' : null, status === 'withdrawn' ? 'Already settled' : null)
  }
  const tables = ['projects', 'roles', 'tasks', 'work_requests', 'requests', 'sqlite_sequence']
  const before = Object.fromEntries(tables.map(table => [table, legacy.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row }))]))
  legacy.close()
  const migrated = new Store(path)
  try {
    for (const table of tables) {
      const expected = before[table].map(row => table === 'requests' ? { ...row, work_request_number: null } : ['tasks', 'work_requests'].includes(table) ? { ...row, next_actor: null, next_action: null } : row)
      assert.deepEqual(migrated.all(`SELECT * FROM ${table}`).map(row => ({ ...row })), expected)
    }
    assert.deepEqual(migrated.all('PRAGMA foreign_key_check'), [])
    assert.equal(migrated.board('legacy').tasks[0].work_request_id, null)
    const direct = migrated.execute('request_create', { project_id: 'legacy', work_request_id: 'WORK-0003', chat_id: 'lead-chat', request_key: 'direct', kind: 'decision', question: 'Continue?', context: 'New topic question' })
    const reopened = new Store(path)
    try {
      assert.deepEqual(reopened.request('legacy', direct.id), direct)
      assert.deepEqual(reopened.board('legacy').tasks[0].requests.map(row => row.id).sort(), before.requests.map(row => row.id).sort())
      assert.equal(reopened.board('legacy').roles.find(role => role.id === 'maker').chat_id, 'maker-chat')
      assert.deepEqual(reopened.board('legacy').work_requests[0].requests, [direct])
    } finally { reopened.close() }
  } finally {
    migrated.close()
    rmSync(folder, { recursive: true, force: true })
  }
})
