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

for (const version of ['0.1.1', '0.1.2']) test(`upgrading a version ${version} database preserves every record and leaves existing tasks ungrouped`, t => {
  const folder = mkdtempSync(join(tmpdir(), 'team-upgrade-'))
  const path = join(folder, 'team.sqlite')
  const legacy = new DatabaseSync(path)
  legacy.exec(readFileSync(new URL('fixtures/v0.1.1.sql', import.meta.url), 'utf8'))
  if (version === '0.1.2') legacy.exec('ALTER TABLE projects ADD COLUMN revision INTEGER NOT NULL DEFAULT 0; ALTER TABLE roles ADD COLUMN revision INTEGER NOT NULL DEFAULT 0; UPDATE projects SET revision = 3; UPDATE roles SET revision = 2;')
  const tables = ['projects', 'roles', 'tasks', 'requests']
  const before = Object.fromEntries(tables.map(table => [table, legacy.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row }))]))
  legacy.close()
  const store = new Store(path)
  t.after(() => { store.close()
    rmSync(folder, { recursive: true, force: true })
  })
  for (const table of tables) {
    const expected = before[table].map(row => ['projects', 'roles'].includes(table) ? { revision: 0, ...row } : table === 'tasks' ? { ...row, work_request_number: null, next_actor: null, next_action: null } : table === 'requests' ? { ...row, work_request_number: null } : row)
    assert.deepEqual(store.all(`SELECT * FROM ${table}`).map(row => ({ ...row })), expected)
  }
  assert.deepEqual(store.execute('team_read', { project_id: 'legacy' }).work_requests, [])
  const project = store.execute('project_update', { project_id: 'legacy', chat_id: 'lead-chat', revision: version === '0.1.1' ? 0 : 3, instructions: 'Updated shared context' })
  const role = store.execute('role_update', { project_id: 'legacy', role_id: 'maker', chat_id: 'maker-chat', revision: version === '0.1.1' ? 0 : 2, instructions: 'Updated role context' })
  const reopened = new Store(path)
  try {
    const handoff = reopened.execute('role_handoff', { project_id: 'legacy', role_id: 'maker' })
    assert.deepEqual(handoff.project, project)
    assert.deepEqual(handoff.role, role)
    assert.equal(handoff.tasks[0].requests[0].answer, 'Approved')
    assert.equal(handoff.tasks[0].requests[0].acknowledged_by, 'maker-chat')
    assert.equal(handoff.tasks[0].children[0].id, 'child-one')
    assert.equal(handoff.tasks[0].work_request_id, null)
    assert.equal(reopened.execute('project_create', { project_id: 'new-project', name: 'New project', instructions: 'New context' }).revision, 0)
  } finally { reopened.close() }
})

test('work requests are explicit, idempotent outcomes with current-orchestrator ownership', t => {
  const { run, task, ask } = setup(t)
  const question = ask()
  const create = { chat_id: 'lead', request_key: 'outcome', title: 'Deliver an outcome' }
  for (const chat_id of ['maker', 'unknown']) assert.throws(() => run('work_request_create', { ...create, chat_id }), /current orchestrator/)
  const work = run('work_request_create', create)
  assert.equal(work.id, 'WORK-0001')
  assert.deepEqual(run('work_request_create', create), work)
  assert.throws(() => run('work_request_create', { ...create, title: 'Different outcome' }), /different work request/)
  assert.equal(run('team_read').tasks[0].work_request_id, null)
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, work_request_id: work.id })
  const taskArgs = { chat_id: 'lead', request_key: 'first', title: 'First task', owner_role: 'maker' }
  assert.equal(run('task_create', taskArgs).work_request_id, work.id)
  assert.equal(run('task_create', { ...taskArgs, work_request_id: work.id }).id, task.id)
  const ungrouped = run('task_create', { ...taskArgs, request_key: 'ungrouped' })
  assert.throws(() => run('task_create', { ...taskArgs, request_key: 'ungrouped', work_request_id: work.id }), /different assignment/)
  assert.equal(run('team_read').tasks.find(t => t.id === ungrouped.id).work_request_id, null)
  const handoff = run('role_handoff', { role_id: 'maker' })
  assert.deepEqual(handoff.work_requests, [work])
  assert.equal(handoff.tasks.find(t => t.id === task.id).requests[0].id, question.id)
  run('role_replace', { role_id: 'lead', previous_chat_id: 'lead', chat_id: 'new-lead', handoff: 'Continue delivery.' })
  assert.throws(() => run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: 0, status: 'working' }), /current orchestrator/)
  assert.throws(() => run('work_request_create', { ...create, request_key: 'new-outcome' }), /current orchestrator/)
  assert.equal(run('work_request_update', { work_request_id: work.id, chat_id: 'new-lead', revision: 0, status: 'working' }).status, 'working')
})

test('association, reassociation and detachment preserve task data and enforce project, actor and revision bounds', t => {
  const { run, task, ask } = setup(t)
  const question = ask()
  run('request_answer', { request_id: question.id, answer: 'One' })
  const create = request_key => run('work_request_create', { chat_id: 'lead', request_key, title: request_key })
  const first = create('first-outcome')
  const second = create('second-outcome')
  const before = run('team_read').tasks[0]
  run('project_create', { project_id: 'other', name: 'Other', instructions: 'Other project' })
  run('role_register', { project_id: 'other', role_id: 'lead', kind: 'orchestrator', name: 'Lead', instructions: 'Coordinate', chat_id: 'other-lead' })
  const foreign = run('work_request_create', { project_id: 'other', chat_id: 'other-lead', request_key: 'foreign', title: 'Other outcome' })
  const update = { task_id: task.id, chat_id: 'maker', revision: 0, work_request_id: first.id }
  assert.throws(() => run('task_update', { ...update, chat_id: 'unknown' }), /not the current/)
  assert.throws(() => run('task_update', { ...update, work_request_id: foreign.id }), /not found in this project/)
  assert.throws(() => run('task_create', { request_key: 'bad', title: 'Wrong project', owner_role: 'maker', chat_id: 'lead', work_request_id: foreign.id }), /not found in this project/)
  assert.throws(() => run('work_request_update', { work_request_id: foreign.id, chat_id: 'lead', revision: 0, summary: 'Wrong project' }), /not found in this project/)
  run('task_update', update)
  assert.throws(() => run('task_update', { ...update, work_request_id: second.id }), /Task changed/)
  run('task_update', { ...update, revision: 1, work_request_id: second.id })
  run('task_update', { ...update, revision: 2, work_request_id: null })
  const after = run('team_read').tasks[0]
  assert.deepEqual({ ...after, revision: before.revision, updated_at: before.updated_at }, before)
  assert.equal(run('team_read').tasks.length, 1)
})

for (const finalStatus of ['completed', 'cancelled']) test(`${finalStatus} requires settled child tasks and questions, and reopening is explicit`, t => {
  const { run, task, ask } = setup(t)
  const work = run('work_request_create', { chat_id: 'lead', request_key: 'outcome', title: 'Outcome' })
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, work_request_id: work.id })
  const finish = { work_request_id: work.id, chat_id: 'lead', revision: 0, status: finalStatus }
  assert.throws(() => run('work_request_update', finish), /outstanding tasks/)
  const question = ask()
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 1, status: 'cancelled' })
  assert.throws(() => run('work_request_update', finish), /outstanding requests/)
  run('request_answer', { request_id: question.id, answer: 'One' })
  assert.throws(() => run('work_request_update', finish), /outstanding requests/)
  assert.throws(() => run('request_acknowledge', { request_id: question.id, chat_id: 'lead' }), /not the current/)
  run('request_acknowledge', { request_id: question.id, chat_id: 'maker' })
  assert.equal(run('team_read').work_requests[0].status, 'submitted')
  run('work_request_update', { ...finish, status: 'review' })
  assert.equal(run('team_read').work_requests[0].status, 'review')
  assert.throws(() => run('work_request_update', { ...finish, revision: 1, chat_id: 'maker' }), /current orchestrator/)
  run('work_request_update', { ...finish, revision: 1 })
  const update = { task_id: task.id, chat_id: 'maker', revision: 2 }
  assert.throws(() => run('task_update', { ...update, status: 'working' }), /Reopen the finished work request/)
  assert.throws(() => run('task_update', { ...update, work_request_id: null }), /Reopen the finished work request/)
  assert.throws(() => run('task_create', { request_key: 'late-task', title: 'Late scope', owner_role: 'maker', chat_id: 'maker', work_request_id: work.id }), /Reopen the finished work request/)
  const loose = run('task_create', { request_key: 'loose', title: 'Loose task', owner_role: 'maker', chat_id: 'maker' })
  run('task_update', { task_id: loose.id, chat_id: 'maker', revision: 0, status: 'completed' })
  assert.throws(() => run('task_update', { task_id: loose.id, chat_id: 'maker', revision: 1, work_request_id: work.id }), /Reopen the finished work request/)
  run('task_update', { ...update, checkpoint: 'Preserved delivery evidence', artifacts: [{ label: 'Result', location: 'https://example.com/result' }] })
  run('work_request_update', { ...finish, revision: 2, status: 'working' })
  run('task_update', { ...update, revision: 3, status: 'working' })
  assert.equal(run('team_read').tasks.find(t => t.id === task.id).status, 'working')
})

test('work request revisions and completion inspect current children across connections', t => {
  const folder = mkdtempSync(join(tmpdir(), 'team-work-'))
  const path = join(folder, 'team.sqlite')
  const { run, task } = setup(t, path)
  const other = new Store(path)
  t.after(() => { other.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const work = run('work_request_create', { chat_id: 'lead', request_key: 'outcome', title: 'Outcome' })
  run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: 0, summary: 'Fresh outcome', artifacts: [{ label: 'Review', location: '/review.txt' }] })
  const finish = { project_id: 'test', work_request_id: work.id, chat_id: 'lead', revision: 0, status: 'completed' }
  assert.throws(() => other.execute('work_request_update', finish), /Work request changed/)
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, work_request_id: work.id })
  assert.throws(() => other.execute('work_request_update', { ...finish, revision: 1 }), /outstanding tasks/)
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 1, status: 'completed' })
  assert.equal(other.execute('work_request_update', { ...finish, revision: 1 }).status, 'completed')
  assert.deepEqual(other.execute('team_read', { project_id: 'test' }), run('team_read'))
})

test('work request validation rejects extra hierarchy, invalid status, blank updates and unsafe values', t => {
  const { run } = setup(t)
  const create = { chat_id: 'lead', request_key: 'outcome', title: 'Outcome' }
  const work = run('work_request_create', create)
  const update = { chat_id: 'lead', work_request_id: work.id, revision: 0 }
  for (const change of [{ parent_id: work.id }, { owner_role: 'maker' }, { revision: -1 }, { revision: 0.5 }, { revision: undefined }, { status: 'accepted' }, { title: ' ' }, { title: 'x'.repeat(12001) }, {}]) {
    assert.throws(() => run('work_request_update', { ...update, ...change }))
  }
  assert.throws(() => run('work_request_create', { ...create, work_request_id: work.id }))
  assert.throws(() => run('work_request_update', { ...update, work_request_id: 'TASK-0001', status: 'working' }))
  assert.deepEqual(run('team_read').work_requests, [work])
})
