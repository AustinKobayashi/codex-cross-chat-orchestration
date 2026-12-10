import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/store.mjs'

function setup(t, path = ':memory:') {
  const store = new Store(path)
  t.after(() => store.close())
  const run = (name, args = {}) => store.execute(name, { project_id: 'test', ...args })
  run('project_create', { name: 'Test project', instructions: 'Test only' })
  for (const [id, kind] of [['lead', 'orchestrator'], ['maker', 'specialist']]) run('role_register', { role_id: id, name: id, kind, instructions: 'Test role', chat_id: id })
  const task = run('task_create', { request_key: 'first', title: 'First task', owner_role: 'maker', chat_id: 'lead' })
  const ask = (request_key = 'choice') => run('request_create', { task_id: task.id, chat_id: 'maker', request_key, kind: 'decision', question: 'Which option?', context: 'Needed for the next step', choices: ['One', 'Two'] })
  return { store, run, task, ask }
}

test('an answered request remains separate from task completion and owner acknowledgement', t => {
  const { run, task, ask } = setup(t)
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, status: 'working' })
  const question = ask()
  run('request_answer', { request_id: question.id, answer: 'Two' })
  let board = run('team_read')
  assert.equal(board.tasks[0].status, 'working')
  assert.equal(board.tasks[0].requests[0].status, 'answered')
  assert.throws(() => run('task_update', { task_id: task.id, chat_id: 'maker', revision: 1, status: 'completed' }), /outstanding/)
  assert.throws(() => run('request_acknowledge', { request_id: question.id, chat_id: 'lead' }), /not the current/)
  run('request_acknowledge', { request_id: question.id, chat_id: 'maker' })
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 1, status: 'completed' })
  board = run('team_read')
  assert.equal(board.tasks[0].status, 'completed')
  assert.equal(board.tasks[0].requests[0].answer, 'Two')
})

test('stable creation keys avoid duplicate tasks and questions on retry', t => {
  const { run, task, ask } = setup(t)
  const again = run('task_create', { request_key: 'first', title: 'First task', owner_role: 'maker', chat_id: 'lead' })
  assert.equal(again.id, task.id)
  assert.equal(ask().id, ask().id)
  assert.throws(() => run('task_create', { request_key: 'first', title: 'Different task', owner_role: 'maker', chat_id: 'lead' }), /different assignment/)
  assert.equal(run('team_read').tasks.length, 1)
})

test('replacement preserves tasks, answers and child checkpoints and rejects the retired chat', t => {
  const { run, task, ask } = setup(t)
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, checkpoint: 'Inspect the existing patch before continuing.', children: [{ id: 'child-one', assignment: 'Review the patch', status: 'Awaiting reconciliation' }] })
  const question = ask()
  run('request_answer', { request_id: question.id, answer: 'One' })
  run('role_replace', { role_id: 'maker', previous_chat_id: 'maker', chat_id: 'replacement', handoff: 'Old worker has stopped. Check the child result.' })
  const handoff = run('role_handoff', { role_id: 'maker' })
  assert.equal(handoff.role.chat_id, 'replacement')
  assert.equal(handoff.tasks[0].requests[0].answer, 'One')
  assert.equal(handoff.tasks[0].children[0].id, 'child-one')
  assert.throws(() => run('task_update', { task_id: task.id, chat_id: 'maker', revision: 1, summary: 'Late report' }), /not the current/)
  assert.throws(() => run('request_acknowledge', { request_id: question.id, chat_id: 'maker' }), /not the current/)
  run('request_acknowledge', { request_id: question.id, chat_id: 'replacement' })
  run('role_replace', { role_id: 'lead', previous_chat_id: 'lead', chat_id: 'new-lead', handoff: 'Reconcile active tasks before dispatching.' })
  assert.equal(run('role_handoff', { role_id: 'lead' }).tasks[0].id, task.id)
  assert.throws(() => run('task_update', { task_id: task.id, chat_id: 'lead', revision: 1, summary: 'Old orchestrator' }), /not the current/)
})

test('updates from another connection cannot overwrite a newer checkpoint', t => {
  const folder = mkdtempSync(join(tmpdir(), 'team-test-'))
  const path = join(folder, 'team.sqlite')
  const { run, task, store } = setup(t, path)
  const other = new Store(path)
  t.after(() => { other.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const snapshot = other.execute('team_read', { project_id: 'test' })
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, summary: 'New checkpoint' })
  assert.throws(() => other.execute('task_update', { project_id: 'test', task_id: task.id, chat_id: 'lead', revision: snapshot.tasks[0].revision, summary: 'Stale checkpoint' }), /Task changed/)
  assert.equal(store.execute('team_read', { project_id: 'test' }).tasks[0].summary, 'New checkpoint')
})

test('a direct specialist assignment is visible to the orchestrator without changing other work', t => {
  const { run, task } = setup(t)
  const direct = run('task_create', { request_key: 'direct', title: 'Direct assignment', owner_role: 'maker', chat_id: 'maker' })
  run('task_update', { task_id: direct.id, chat_id: 'maker', revision: 0, status: 'accepted' })
  const handoff = run('role_handoff', { role_id: 'lead' })
  assert.equal(handoff.tasks.length, 2)
  assert.equal(handoff.tasks.find(t => t.id === task.id).status, 'submitted')
  assert.equal(handoff.tasks.find(t => t.id === direct.id).status, 'accepted')
})

test('project boundaries, validation, and immutable answers prevent accidental cross-task changes', t => {
  const { run, store, task, ask } = setup(t)
  const question = ask()
  store.execute('project_create', { project_id: 'other', name: 'Other', instructions: 'Other project' })
  assert.throws(() => store.execute('request_answer', { project_id: 'other', request_id: question.id, answer: 'Wrong project' }), /not found/)
  assert.throws(() => run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, status: 'invented' }))
  assert.throws(() => run('request_answer', { request_id: question.id, answer: '   ' }))
  run('request_answer', { request_id: question.id, answer: 'One' })
  assert.equal(run('request_answer', { request_id: question.id, answer: 'One' }).status, 'answered')
  assert.throws(() => run('request_answer', { request_id: question.id, answer: 'Two' }), /already answered/)
})

test('withdrawn requests preserve their reason without blocking completion', t => {
  const { run, task, ask } = setup(t)
  const question = ask()
  run('request_withdraw', { request_id: question.id, chat_id: 'maker', reason: 'The user cancelled this part of the task.' })
  assert.throws(() => run('request_answer', { request_id: question.id, answer: 'Too late' }), /withdrawn/)
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, status: 'completed' })
  assert.equal(run('team_read').tasks[0].requests[0].withdrawal_reason, 'The user cancelled this part of the task.')
})

test('a review handoff preserves task identity and transfers responsibility for pending answers', t => {
  const { run, task, ask } = setup(t)
  run('role_register', { role_id: 'review', name: 'Reviewer', kind: 'specialist', instructions: 'Review only', chat_id: 'review-chat' })
  const question = ask()
  run('request_answer', { request_id: question.id, answer: 'One' })
  run('task_update', { task_id: task.id, chat_id: 'lead', revision: 0, owner_role: 'review', status: 'review', checkpoint: 'Implementation stopped. Review the existing patch and decision.' })
  assert.equal(run('role_handoff', { role_id: 'review' }).tasks[0].id, task.id)
  assert.throws(() => run('request_acknowledge', { request_id: question.id, chat_id: 'maker' }), /not the current/)
  run('request_acknowledge', { request_id: question.id, chat_id: 'review-chat' })
})

test('context updates preserve routing and task history and appear together in reads and handoffs', t => {
  const { run, ask } = setup(t)
  const question = ask()
  run('request_answer', { request_id: question.id, answer: 'One' })
  run('request_acknowledge', { request_id: question.id, chat_id: 'maker' })
  run('role_replace', { role_id: 'maker', previous_chat_id: 'maker', chat_id: 'replacement', host_id: 'local', handoff: 'Keep the existing task and answer.' })
  const before = run('team_read')
  const maker = before.roles.find(r => r.id === 'maker')
  const project = run('project_update', { chat_id: 'lead', revision: before.project.revision, instructions: 'Shared goals, source path and approved team rules.' })
  const role = run('role_update', { role_id: 'maker', chat_id: 'replacement', revision: maker.revision, instructions: 'Implement assigned changes. Do not perform independent review.' })
  assert.deepEqual({ ...project }, { ...before.project, instructions: 'Shared goals, source path and approved team rules.', revision: 1 })
  assert.deepEqual({ ...role }, { ...maker, instructions: 'Implement assigned changes. Do not perform independent review.', revision: maker.revision + 1 })
  const after = run('team_read')
  assert.deepEqual(after.tasks, before.tasks)
  assert.deepEqual(after.project, project)
  assert.deepEqual(after.projects.find(p => p.id === 'test'), project)
  assert.deepEqual(after.roles.find(r => r.id === 'lead'), before.roles.find(r => r.id === 'lead'))
  const handoff = run('role_handoff', { role_id: 'maker' })
  assert.deepEqual(handoff.project, project)
  assert.deepEqual(handoff.role, role)
  assert.deepEqual(handoff.tasks, before.tasks)
  assert.equal(run('role_update', { role_id: 'maker', chat_id: 'lead', revision: role.revision, instructions: 'Revised approved scope.' }).revision, role.revision + 1)
})

test('context updates reject invalid input, unrelated actors and retired chats without changing state', t => {
  const { run } = setup(t)
  run('project_create', { project_id: 'other', name: 'Other', instructions: 'Other team' })
  run('role_register', { project_id: 'other', role_id: 'lead', name: 'Other lead', kind: 'orchestrator', instructions: 'Coordinate', chat_id: 'other-lead' })
  const before = run('team_read')
  const projectUpdate = { chat_id: 'lead', revision: 0, instructions: 'New shared context' }
  const roleUpdate = { role_id: 'maker', chat_id: 'maker', revision: 0, instructions: 'New role context' }
  for (const chat_id of ['maker', 'unknown', 'other-lead']) {
    assert.throws(() => run('project_update', { ...projectUpdate, chat_id }), /current orchestrator/)
  }
  for (const chat_id of ['unknown', 'other-lead']) {
    assert.throws(() => run('role_update', { ...roleUpdate, chat_id }), /not the current/)
  }
  assert.throws(() => run('role_update', { ...roleUpdate, role_id: 'lead' }), /not the current/)
  assert.throws(() => run('project_update', { ...projectUpdate, project_id: 'missing' }), /Project not found/)
  assert.throws(() => run('role_update', { ...roleUpdate, role_id: 'missing' }), /Role not found/)
  for (const [operation, args] of [['project_update', projectUpdate], ['role_update', roleUpdate]]) {
    for (const change of [{ instructions: ' ' }, { instructions: 'x'.repeat(12001) }, { instructions: undefined }, { revision: -1 }, { revision: 0.5 }, { revision: undefined }, { name: 'Renamed' }, { host_id: 'other' }]) {
      assert.throws(() => run(operation, { ...args, ...change }))
    }
  }
  assert.deepEqual(run('team_read'), before)
  run('role_replace', { role_id: 'maker', previous_chat_id: 'maker', chat_id: 'new-maker', handoff: 'Continue the task.' })
  assert.throws(() => run('role_update', { ...roleUpdate, revision: 1 }), /not the current/)
  assert.throws(() => run('role_update', { ...roleUpdate, chat_id: 'lead' }), /Role changed/)
  run('role_replace', { role_id: 'lead', previous_chat_id: 'lead', chat_id: 'new-lead', handoff: 'Coordinate the team.' })
  assert.throws(() => run('project_update', projectUpdate), /current orchestrator/)
  assert.throws(() => run('role_update', { ...roleUpdate, chat_id: 'lead', revision: 1 }), /not the current/)
  assert.equal(run('project_update', { ...projectUpdate, chat_id: 'new-lead' }).revision, 1)
  assert.equal(run('role_update', { ...roleUpdate, chat_id: 'new-maker', revision: 1 }).revision, 2)
})

test('context revisions reject stale updates from another connection', t => {
  const folder = mkdtempSync(join(tmpdir(), 'team-context-'))
  const path = join(folder, 'team.sqlite')
  const { run } = setup(t, path)
  const other = new Store(path)
  t.after(() => { other.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const snapshot = other.execute('team_read', { project_id: 'test' })
  run('project_update', { chat_id: 'lead', revision: snapshot.project.revision, instructions: 'Current shared context' })
  run('role_update', { role_id: 'maker', chat_id: 'maker', revision: snapshot.roles.find(r => r.id === 'maker').revision, instructions: 'Current role context' })
  assert.throws(() => other.execute('project_update', { project_id: 'test', chat_id: 'lead', revision: 0, instructions: 'Stale shared context' }), /Project changed/)
  assert.throws(() => other.execute('role_update', { project_id: 'test', role_id: 'maker', chat_id: 'lead', revision: 0, instructions: 'Stale role context' }), /Role changed/)
  const current = other.execute('role_handoff', { project_id: 'test', role_id: 'maker' })
  assert.equal(current.project.instructions, 'Current shared context')
  assert.equal(current.role.instructions, 'Current role context')
})

test('upgrading a version 0.1.1 database preserves every record and reopening preserves context revisions', t => {
  const folder = mkdtempSync(join(tmpdir(), 'team-upgrade-'))
  const path = join(folder, 'team.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec(readFileSync(new URL('fixtures/v0.1.1.sql', import.meta.url), 'utf8'))
  const tables = ['projects', 'roles', 'tasks', 'requests']
  const before = Object.fromEntries(tables.map(table => [table, legacy.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row }))]))
  legacy.close()
  const store = new Store(path)
  t.after(() => { store.close()
    rmSync(folder, { recursive: true, force: true })
  })
  for (const table of tables) {
    const expected = before[table].map(row => ['projects', 'roles'].includes(table) ? { ...row, revision: 0 } : row)
    assert.deepEqual(store.all(`SELECT * FROM ${table}`).map(row => ({ ...row })), expected)
  }
  const project = store.execute('project_update', { project_id: 'legacy', chat_id: 'lead-chat', revision: 0, instructions: 'Updated shared context' })
  const role = store.execute('role_update', { project_id: 'legacy', role_id: 'maker', chat_id: 'maker-chat', revision: 0, instructions: 'Updated role context' })
  const reopened = new Store(path)
  try {
    const handoff = reopened.execute('role_handoff', { project_id: 'legacy', role_id: 'maker' })
    assert.deepEqual(handoff.project, project)
    assert.deepEqual(handoff.role, role)
    assert.equal(handoff.tasks[0].requests[0].answer, 'Approved')
    assert.equal(handoff.tasks[0].requests[0].acknowledged_by, 'maker-chat')
    assert.equal(handoff.tasks[0].children[0].id, 'child-one')
    assert.equal(reopened.execute('project_create', { project_id: 'new-project', name: 'New project', instructions: 'New context' }).revision, 0)
  } finally { reopened.close() }
})
