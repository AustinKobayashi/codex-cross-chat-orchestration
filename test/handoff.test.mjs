import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Store, operations } from '../src/store.mjs'

function setup(t, path = ':memory:') {
  const store = new Store(path)
  if (t) t.after(() => store.close())
  const run = (name, args = {}) => store.execute(name, { project_id: 'test', ...args })
  run('project_create', { name: 'Test', instructions: 'Shared instructions' })
  for (const [role_id, kind] of [['lead', 'orchestrator'], ['maker', 'specialist'], ['review', 'specialist']]) {
    run('role_register', { role_id, kind, name: role_id, instructions: 'Role instructions', chat_id: role_id, host_id: 'local' })
  }
  const work = run('work_request_create', { chat_id: 'lead', request_key: 'outcome', title: 'Deliver the outcome' })
  const task = run('task_create', { chat_id: 'lead', request_key: 'contribution', title: 'Prepare the result', owner_role: 'maker', work_request_id: work.id })
  const taskUpdate = changes => run('task_update', { task_id: task.id, chat_id: 'maker', revision: store.task('test', task.id).revision, ...changes })
  const workUpdate = changes => run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: store.workRequest('test', work.id).revision, ...changes })
  return { store, run, task, work, taskUpdate, workUpdate }
}

test('handoff notes survive reads, answer acknowledgement and completion without changing ownership', t => {
  const { run, task, work, taskUpdate, workUpdate } = setup(t)
  const question = run('request_create', { task_id: task.id, chat_id: 'maker', request_key: 'decision', kind: 'decision', question: 'Which option?', context: 'A user decision' })
  const note = taskUpdate({ next_actor: 'lead', next_action: '  Verify the result and arrange the next step.  ' })
  workUpdate({ next_actor: 'lead', next_action: 'Confirm the outcome after verification.' })
  assert.equal(note.next_action, 'Verify the result and arrange the next step.')
  assert.equal(note.owner_role, 'maker')
  assert.equal(note.status, 'submitted')
  assert.throws(() => taskUpdate({ status: 'completed' }), /outstanding requests/)
  assert.throws(() => workUpdate({ status: 'completed' }), /outstanding tasks/)
  run('request_answer', { request_id: question.id, answer: 'Use the first option.' })
  assert.throws(() => run('request_acknowledge', { request_id: question.id, chat_id: 'lead' }), /not the current/)
  run('request_acknowledge', { request_id: question.id, chat_id: 'maker' })
  let board = run('team_read')
  assert.deepEqual(board.tasks[0].next_action, note.next_action)
  assert.equal(board.tasks[0].revision, note.revision)
  assert.equal(board.tasks[0].updated_at, note.updated_at)
  const done = taskUpdate({ status: 'completed', checkpoint: 'Contribution complete, outcome verification remains.' })
  assert.equal(done.next_actor, 'lead')
  assert.equal(done.next_action, note.next_action)
  assert.equal(run('role_handoff', { role_id: 'lead' }).tasks[0].next_action, note.next_action)
  assert.equal(run('team_read').work_requests[0].status, 'submitted')
  taskUpdate({ next_actor: 'review', next_action: 'Check the completed contribution.' })
  workUpdate({ status: 'completed' })
  board = run('team_read')
  assert.equal(board.work_requests[0].id, work.id)
  assert.equal(board.work_requests[0].next_action, 'Confirm the outcome after verification.')
  assert.throws(() => taskUpdate({ status: 'working' }), /Reopen the finished/)
  workUpdate({ next_actor: null, next_action: null })
  assert.equal(run('team_read').work_requests[0].next_action, null)
})

test('handoff validation rejects half-pairs, invalid text, foreign roles and unauthorized actors atomically', t => {
  const { run, task, work, taskUpdate, workUpdate } = setup(t)
  run('project_create', { project_id: 'other', name: 'Other', instructions: 'Other project' })
  run('role_register', { project_id: 'other', role_id: 'foreign', kind: 'orchestrator', name: 'Foreign', instructions: 'Other role', chat_id: 'foreign-chat' })
  const before = run('team_read')
  for (const update of [taskUpdate, workUpdate]) {
    for (const change of [
      { next_actor: 'lead' }, { next_action: 'Check it' }, { next_actor: null },
      { next_actor: 'lead', next_action: null }, { next_actor: null, next_action: 'Check it' },
      { next_actor: 'lead', next_action: ' ' }, { next_actor: 'lead', next_action: 'x'.repeat(301) },
      { next_actor: 'foreign', next_action: 'Check it' }, { next_actor: 'missing', next_action: 'Check it' },
      { next_actor: 'Not a role', next_action: 'Check it' }, { next_actor: 'lead', next_action: undefined }
    ]) assert.throws(() => update(change))
  }
  for (const chat_id of ['review', 'foreign-chat', 'unknown']) {
    assert.throws(() => taskUpdate({ chat_id, next_actor: 'lead', next_action: 'Check it' }), /not the current/)
  }
  for (const chat_id of ['maker', 'review', 'foreign-chat', 'unknown']) {
    assert.throws(() => workUpdate({ chat_id, next_actor: 'lead', next_action: 'Check it' }), /current orchestrator/)
  }
  for (const [name, ids] of [['task_update', { task_id: task.id }], ['work_request_update', { work_request_id: work.id }]]) {
    const args = { project_id: 'test', chat_id: 'lead', revision: 0, ...ids, next_actor: 'lead', next_action: ' x ' }
    assert.equal(operations[name].schema.parse(args).next_action, 'x')
    assert.throws(() => operations[name].schema.parse({ ...args, next_action: 1 }))
    assert.throws(() => operations[name].schema.parse({ ...args, next_action: 'x'.repeat(301) }))
  }
  assert.deepEqual(run('team_read'), before)
})

test('role replacement preserves handoff role identity and current-owner write checks', t => {
  const { run, taskUpdate, workUpdate } = setup(t)
  taskUpdate({ next_actor: 'review', next_action: 'Inspect the result.' })
  workUpdate({ next_actor: 'review', next_action: 'Confirm the checks.' })
  run('role_replace', { role_id: 'review', previous_chat_id: 'review', chat_id: 'new-review', host_id: 'new-host', handoff: 'Continue the existing review.' })
  const board = run('team_read')
  assert.equal(board.tasks[0].next_actor, 'review')
  assert.equal(board.work_requests[0].next_actor, 'review')
  assert.equal(board.roles.find(role => role.id === board.tasks[0].next_actor).chat_id, 'new-review')
  run('role_replace', { role_id: 'maker', previous_chat_id: 'maker', chat_id: 'new-maker', handoff: 'Continue the assigned task.' })
  assert.throws(() => taskUpdate({ next_actor: null, next_action: null }), /not the current/)
  const cleared = taskUpdate({ chat_id: 'new-maker', next_actor: null, next_action: null })
  assert.equal(cleared.next_actor, null)
  assert.equal(cleared.next_action, null)
  run('role_replace', { role_id: 'lead', previous_chat_id: 'lead', chat_id: 'new-lead', handoff: 'Coordinate the same outcome.' })
  assert.throws(() => workUpdate({ next_actor: null, next_action: null }), /current orchestrator/)
  assert.equal(workUpdate({ chat_id: 'new-lead', next_actor: null, next_action: null }).next_action, null)
})

test('a next actor sees the task on resume without receiving owner permissions', t => {
  const { run, task, taskUpdate } = setup(t)
  const question = run('request_create', { task_id: task.id, chat_id: 'maker', request_key: 'decision', kind: 'decision', question: 'Which option?', context: 'Owner acknowledgement stays separate.' })
  run('request_answer', { request_id: question.id, answer: 'First option' })
  assert.equal(run('role_handoff', { role_id: 'review' }).tasks.length, 0)
  const next = taskUpdate({ next_actor: 'review', next_action: 'Inspect the result after owner acknowledgement.' })
  const handoff = run('role_handoff', { role_id: 'review' })
  assert.equal(handoff.tasks.length, 1)
  assert.equal(handoff.tasks[0].id, task.id)
  assert.equal(handoff.tasks[0].owner_role, 'maker')
  assert.equal(handoff.tasks[0].next_action, next.next_action)
  assert.throws(() => taskUpdate({ chat_id: 'review', summary: 'Not mine to update.' }), /not the current/)
  assert.throws(() => run('request_acknowledge', { request_id: question.id, chat_id: 'review' }), /not the current/)
  run('request_acknowledge', { request_id: question.id, chat_id: 'maker' })
  assert.equal(run('role_handoff', { role_id: 'review' }).tasks[0].next_action, next.next_action)
})

test('fresh revisions protect task and topic handoffs across connections', () => {
  const folder = mkdtempSync(join(tmpdir(), 'team-handoff-revisions-'))
  const { store, task, work, taskUpdate, workUpdate } = setup(null, join(folder, 'team.sqlite'))
  const other = new Store(join(folder, 'team.sqlite'))
  try {
    const before = other.execute('team_read', { project_id: 'test' })
    taskUpdate({ next_actor: 'lead', next_action: 'Arrange verification.' })
    workUpdate({ next_actor: 'lead', next_action: 'Check the outcome.' })
    assert.throws(() => other.execute('task_update', { project_id: 'test', task_id: task.id, chat_id: 'lead', revision: before.tasks[0].revision, next_actor: null, next_action: null }), /Task changed/)
    assert.throws(() => other.execute('work_request_update', { project_id: 'test', work_request_id: work.id, chat_id: 'lead', revision: before.work_requests[0].revision, next_actor: null, next_action: null }), /Work request changed/)
    const fresh = other.execute('team_read', { project_id: 'test' })
    const updated = other.execute('task_update', { project_id: 'test', task_id: task.id, chat_id: 'lead', revision: fresh.tasks[0].revision, next_actor: 'review', next_action: 'Run the agreed checks.' })
    assert.equal(updated.revision, fresh.tasks[0].revision + 1)
    const updatedWork = other.execute('work_request_update', { project_id: 'test', work_request_id: work.id, chat_id: 'lead', revision: fresh.work_requests[0].revision, summary: 'The next step is recorded.' })
    assert.equal(updatedWork.next_action, 'Check the outcome.')
  } finally {
    other.close()
    store.close()
    rmSync(folder, { recursive: true })
  }
})

test('migration adds empty handoff fields to populated 0.1.4 tables without rewriting records', () => {
  const folder = mkdtempSync(join(tmpdir(), 'team-handoff-upgrade-'))
  const path = join(folder, 'team.sqlite')
  const { store, run, task, taskUpdate, workUpdate } = setup(null, path)
  const ask = request_key => run('request_create', { task_id: task.id, chat_id: 'maker', request_key, kind: 'decision', question: 'Which option?', context: 'Keep this history', artifacts: [{ label: 'Question evidence', location: '/sample/question' }] })
  const acknowledged = ask('accepted')
  run('request_answer', { request_id: acknowledged.id, answer: 'First option' })
  run('request_acknowledge', { request_id: acknowledged.id, chat_id: 'maker' })
  const withdrawn = ask('withdrawn')
  run('request_withdraw', { request_id: withdrawn.id, chat_id: 'lead', reason: 'No longer needed' })
  const answered = ask('saved')
  run('request_answer', { request_id: answered.id, answer: 'Second option' })
  ask('open')
  taskUpdate({ status: 'working', checkpoint: 'Existing checkpoint', artifacts: [{ label: 'Result', location: '/sample/result' }], children: [{ id: 'worker', assignment: 'Bounded work', status: 'done' }] })
  workUpdate({ status: 'working', summary: 'Existing outcome' })
  run('task_create', { chat_id: 'maker', request_key: 'ungrouped', title: 'Earlier task', owner_role: 'maker' })
  run('role_replace', { role_id: 'maker', previous_chat_id: 'maker', chat_id: 'replacement', host_id: 'remote-host', handoff: 'Preserve all history.' })
  store.close()
  const legacy = new DatabaseSync(path)
  for (const table of ['tasks', 'work_requests']) {
    legacy.exec(`ALTER TABLE ${table} DROP COLUMN next_actor`)
    legacy.exec(`ALTER TABLE ${table} DROP COLUMN next_action`)
    assert.equal(legacy.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name.startsWith('next_')), false)
  }
  const tables = ['projects', 'roles', 'tasks', 'work_requests', 'requests', 'sqlite_sequence']
  const before = Object.fromEntries(tables.map(table => [table, legacy.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row }))]))
  legacy.close()
  const upgraded = new Store(path)
  try {
    for (const table of tables) {
      const expected = before[table].map(row => ['tasks', 'work_requests'].includes(table) ? { ...row, next_actor: null, next_action: null } : row)
      assert.deepEqual(upgraded.all(`SELECT * FROM ${table}`).map(row => ({ ...row })), expected)
    }
    assert.deepEqual(upgraded.all('PRAGMA foreign_key_check'), [])
    const board = upgraded.execute('team_read', { project_id: 'test' })
    assert.equal(board.tasks.find(row => row.id !== task.id).work_request_id, null)
    assert.equal(board.roles.find(row => row.id === 'maker').chat_id, 'replacement')
    const current = board.tasks.find(row => row.id === task.id)
    const changed = upgraded.execute('task_update', { project_id: 'test', task_id: task.id, chat_id: 'replacement', revision: current.revision, next_actor: 'lead', next_action: 'Review the saved results.' })
    const reopened = new Store(path)
    try {
      assert.equal(reopened.task('test', task.id).next_action, changed.next_action)
      assert.equal(reopened.task('test', task.id).revision, changed.revision)
      assert.deepEqual(reopened.execute('team_read', { project_id: 'test' }).tasks.find(row => row.id === task.id).requests, current.requests)
    } finally { reopened.close() }
  } finally {
    upgraded.close()
    rmSync(folder, { recursive: true })
  }
})
