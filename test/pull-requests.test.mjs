import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Store, operations } from '../src/store.mjs'

const firstHead = 'a'.repeat(40)
const secondHead = 'b'.repeat(40)
const url = 'https://github.com/example/project/pull/12'
const observed = { url, head_sha: firstHead, base_sha: 'c'.repeat(40), base_branch: 'main', state: 'open', draft: false, observed_at: '2026-12-11T10:00:00Z', source: 'GitHub connector' }

function setup(t, path = ':memory:') {
  const store = new Store(path)
  if (t) t.after(() => store.close())
  const run = (name, args = {}) => store.execute(name, { project_id: 'test', ...args })
  run('project_create', { name: 'Test', instructions: 'Shared rules' })
  for (const [role_id, kind] of [['lead', 'orchestrator'], ['maker', 'specialist'], ['review', 'specialist']]) {
    run('role_register', { role_id, kind, name: role_id, instructions: 'Role rules', chat_id: role_id })
  }
  const work = run('work_request_create', { chat_id: 'lead', request_key: 'outcome', title: 'Deliver this result' })
  const task = run('task_create', { chat_id: 'lead', request_key: 'contribution', title: 'Prepare changes', owner_role: 'maker', work_request_id: work.id })
  const createArgs = { chat_id: 'lead', request_key: 'focused-pr', title: 'Focused change', scope: 'Implement the agreed change', repository: 'example/project', base_branch: 'main', task_ids: [task.id], work_request_ids: [work.id], publisher_role: 'maker' }
  const create = (args = {}) => run('pull_request_create', { ...createArgs, ...args })
  const update = (pr, changes, chat_id = 'lead') => run('pull_request_update', { pull_request_id: pr.id, revision: store.pullRequest('test', pr.id).revision, chat_id, ...changes })
  return { store, run, work, task, createArgs, create, update }
}

test('planned PRs link existing topics and tasks without creating delivery states', t => {
  const { run, task, work, create, update } = setup(t)
  const before = run('team_read')
  const pr = create()
  assert.deepEqual(create(), pr)
  assert.throws(() => create({ scope: 'Different change' }), /different planned PR/)
  const second = create({ request_key: 'second-pr', title: 'Another focused change' })
  assert.deepEqual(second.task_ids, pr.task_ids)
  const emptyTopic = run('work_request_create', { chat_id: 'lead', request_key: 'discussion', title: 'Discussion without a task' })
  const third = create({ request_key: 'topic-pr', task_ids: [], work_request_ids: [emptyTopic.id] })
  assert.deepEqual(third.task_ids, [])
  assert.equal(run('team_read').tasks.length, before.tasks.length)
  assert.deepEqual(run('team_read').tasks[0], before.tasks[0])
  assert.equal(run('team_read').pull_requests.length, 3)
  assert.equal(run('role_handoff', { role_id: 'maker' }).pull_requests.length, 3)
  assert.equal(pr.ready_head, null)
  assert.equal(pr.reported_url, null)
  assert.equal(pr.observation, null)
  const note = update(pr, { scope: 'Refined agreed scope' })
  assert.equal(note.revision, pr.revision + 1)
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: task.revision, status: 'completed' })
  assert.equal(run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: work.revision, status: 'completed' }).status, 'completed')
  assert.equal(run('team_read').pull_requests.find(row => row.id === pr.id).reported_url, null)
})

test('topic PR decisions stay explicit, nullable and orchestrator-owned without a closure gate', t => {
  const { run, work, task, create } = setup(t)
  const change = value => run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: run('team_read').work_requests[0].revision, pr_required: value })
  assert.equal(work.pr_required, null)
  assert.throws(() => run('work_request_update', { work_request_id: work.id, chat_id: 'maker', revision: 0, pr_required: false }), /current orchestrator/)
  assert.equal(change(false).pr_required, false)
  const pr = create()
  assert.equal(run('team_read').work_requests[0].pr_required, false)
  assert.deepEqual(pr.work_request_ids, [work.id])
  assert.equal(change(true).pr_required, true)
  assert.equal(change(null).pr_required, null)
  assert.equal(run('team_read').tasks[0].pr_required, undefined)
  assert.throws(() => change('false'))
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, status: 'completed' })
  assert.equal(run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: 3, status: 'completed' }).status, 'completed')
})

test('scope and exact prepared-head changes invalidate readiness, but reports never grant it', t => {
  const { create, update } = setup(t)
  const pr = create()
  assert.throws(() => update(pr, { ready_head: firstHead }), /exact prepared head/)
  assert.equal(update(pr, { prepared_head: firstHead }, 'maker').ready_head, null)
  assert.throws(() => update(pr, { ready_head: firstHead }, 'maker'), /current orchestrator/)
  assert.equal(update(pr, { ready_head: firstHead }).ready_head, firstHead)
  assert.equal(update(pr, { prepared_head: firstHead }, 'maker').ready_head, firstHead)
  assert.equal(update(pr, { prepared_head: secondHead }, 'maker').ready_head, null)
  assert.equal(update(pr, { ready_head: secondHead }).ready_head, secondHead)
  for (const change of [{ scope: 'New scope' }, { title: 'New title' }, { base_branch: 'release' }, { repository: 'example/other' }, { task_ids: [] }, { work_request_ids: [] }]) {
    assert.equal(update(pr, change).ready_head, null)
    update(pr, { ready_head: secondHead })
  }
  assert.equal(update(pr, { scope: 'Approved replacement scope', prepared_head: firstHead, ready_head: firstHead }).ready_head, firstHead)
  assert.throws(() => update(pr, { prepared_head: secondHead, ready_head: firstHead }), /exact prepared head/)
  const reported = update(pr, { ready_head: null, reported_url: 'https://github.com/example/other/pull/3' })
  assert.equal(reported.ready_head, null)
  assert.equal(reported.reported_authorized, false)
})

test('URL reports retain authorization at first report and observations remain dated separate facts', t => {
  const { create, update, run } = setup(t)
  const pr = create()
  const report = update(pr, { reported_url: url }, 'review')
  assert.equal(report.reported_by, 'review')
  assert.equal(report.reported_authorized, false)
  assert.equal(report.reported_head, null)
  update(pr, { prepared_head: firstHead, ready_head: firstHead })
  const repeated = update(pr, { reported_url: url }, 'maker')
  assert.equal(repeated.reported_authorized, false)
  assert.equal(repeated.reported_at, report.reported_at)
  assert.equal(repeated.reported_by, 'review')
  const snapshot = update(pr, { observation: observed }, 'review')
  assert.deepEqual(snapshot.observation, observed)
  assert.equal(snapshot.observed_by, 'review')
  assert.equal(snapshot.reported_authorized, false)
  assert.equal(snapshot.ready_head, firstHead)
  const before = run('team_read')
  assert.throws(() => update(pr, { observation: { ...observed, state: 'unknown' } }, 'review'))
  assert.deepEqual(run('team_read'), before)
  assert.throws(() => update(pr, { observation: { ...observed, url: url.replace('/12', '/13') } }, 'review'), /same PR|identity/)
  assert.throws(() => update(pr, { reported_url: url.replace('/12', '/13') }), /same PR|identity/)
  const delegated = create({ request_key: 'delegated' })
  update(delegated, { prepared_head: secondHead, ready_head: secondHead })
  const published = update(delegated, { reported_url: 'https://github.com/example/project/pull/14' }, 'maker')
  assert.equal(published.reported_authorized, true)
  assert.equal(published.reported_head, secondHead)
  assert.equal(published.observation, null)
  update(delegated, { scope: 'Later change' })
  assert.equal(run('team_read').pull_requests.find(row => row.id === delegated.id).reported_authorized, true)
})

test('plan writes validate current roles, project associations, URLs and stale revisions atomically', t => {
  const { run, store, create, update, work, task } = setup(t)
  run('project_create', { project_id: 'other', name: 'Other', instructions: 'Other project' })
  run('role_register', { project_id: 'other', role_id: 'lead', name: 'Other lead', kind: 'orchestrator', instructions: 'Other rules', chat_id: 'other-lead' })
  const foreignWork = run('work_request_create', { project_id: 'other', chat_id: 'other-lead', request_key: 'other', title: 'Other outcome' })
  const foreignTask = run('task_create', { project_id: 'other', chat_id: 'other-lead', request_key: 'other', title: 'Other task', owner_role: 'lead' })
  assert.throws(() => create({ chat_id: 'maker' }), /current orchestrator/)
  for (const change of [{ task_ids: [foreignTask.id] }, { work_request_ids: [foreignWork.id] }, { task_ids: [task.id, task.id] }, { work_request_ids: [work.id, work.id] }, { publisher_role: 'missing' }]) assert.throws(() => create(change))
  const pr = create()
  const before = run('team_read')
  for (const field of ['title', 'scope', 'repository', 'base_branch', 'publisher_role']) {
    assert.throws(() => update(pr, { [field]: 'no-access' }, 'review'))
  }
  assert.throws(() => update(pr, { prepared_head: firstHead }, 'review'), /designated publisher/)
  assert.throws(() => update(pr, { reported_url: url }, 'other-lead'), /not registered/)
  for (const bad of ['http://github.com/example/project/pull/12', 'https://evil.example/example/project/pull/12', 'https://user:password@github.com/example/project/pull/12', url + '?token=x', url + '#x', 'https://github.com/example/wrong/pull/12', 'https://github.com/example/project/issues/12', url + '/files', 'https://github.com:444/example/project/pull/12']) {
    assert.throws(() => update(pr, { reported_url: bad }, 'maker'), /PR URL/)
  }
  assert.throws(() => update(pr, { observation: { ...observed, observed_at: 'yesterday' } }, 'maker'))
  assert.throws(() => update(pr, {}), /at least one/)
  assert.deepEqual(run('team_read'), before)
  update(pr, { prepared_head: firstHead })
  assert.throws(() => run('pull_request_update', { pull_request_id: pr.id, chat_id: 'lead', revision: 0, scope: 'Stale' }), /Read it again/)
  assert.equal(store.pullRequest('test', pr.id).revision, 1)
  run('role_replace', { role_id: 'maker', previous_chat_id: 'maker', chat_id: 'new-maker', handoff: 'Continue the publication' })
  assert.throws(() => update(pr, { prepared_head: secondHead }, 'maker'), /not registered/)
  assert.equal(update(pr, { prepared_head: secondHead }, 'new-maker').prepared_head, secondHead)
  run('role_replace', { role_id: 'lead', previous_chat_id: 'lead', chat_id: 'new-lead', handoff: 'Coordinate publication' })
  assert.throws(() => update(pr, { ready_head: secondHead }), /not registered/)
  assert.equal(update(pr, { ready_head: secondHead }, 'new-lead').ready_head, secondHead)
})

test('new tool schemas are strict and existing closure guards are unchanged', t => {
  const { run, createArgs, work, task } = setup(t)
  const args = { project_id: 'test', ...createArgs }
  assert.equal(operations.pull_request_create.schema.parse(args).title, createArgs.title)
  assert.throws(() => operations.pull_request_create.schema.parse({ ...args, status: 'published' }))
  const pr = run('pull_request_create', createArgs)
  const update = { project_id: 'test', chat_id: 'lead', pull_request_id: pr.id, revision: 0 }
  assert.throws(() => operations.pull_request_update.schema.parse({ ...update, prepared_head: 'short' }))
  assert.throws(() => operations.pull_request_update.schema.parse({ ...update, reported_authorized: true }))
  const question = run('request_create', { task_id: task.id, chat_id: 'maker', request_key: 'choice', kind: 'decision', question: 'Which option?', context: 'User input' })
  assert.throws(() => run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, status: 'completed' }), /outstanding/)
  assert.throws(() => run('work_request_update', { work_request_id: work.id, chat_id: 'lead', revision: 0, status: 'completed' }), /outstanding/)
  run('request_answer', { request_id: question.id, answer: 'First option' })
  assert.throws(() => run('request_acknowledge', { request_id: question.id, chat_id: 'lead' }), /not the current/)
})

test('additive PR migration preserves existing records and exact revisions across reopen', () => {
  const folder = mkdtempSync(join(tmpdir(), 'team-pr-upgrade-'))
  const path = join(folder, 'team.sqlite')
  const { store, run, task } = setup(null, path)
  const question = run('request_create', { task_id: task.id, chat_id: 'maker', request_key: 'saved', kind: 'decision', question: 'What next?', context: 'Preserve answer' })
  run('request_answer', { request_id: question.id, answer: 'Continue' })
  run('task_update', { task_id: task.id, chat_id: 'maker', revision: 0, next_actor: 'lead', next_action: 'Check the result', checkpoint: 'Evidence remains here' })
  store.close()
  const old = new DatabaseSync(path)
  old.exec('DROP TABLE pull_requests')
  old.exec('ALTER TABLE work_requests DROP COLUMN pr_required')
  const tables = ['projects', 'roles', 'tasks', 'work_requests', 'requests', 'sqlite_sequence']
  const before = Object.fromEntries(tables.map(table => [table, old.prepare(`SELECT * FROM ${table}`).all().map(row => ({ ...row }))]))
  old.close()
  const upgraded = new Store(path)
  try {
    for (const table of tables) assert.deepEqual(upgraded.all(`SELECT * FROM ${table}`).map(row => ({ ...row })), before[table].map(row => table === 'work_requests' ? { ...row, pr_required: null } : row))
    assert.deepEqual(upgraded.execute('team_read', { project_id: 'test' }).pull_requests, [])
    assert.deepEqual(upgraded.all('PRAGMA foreign_key_check'), [])
    const pr = upgraded.execute('pull_request_create', { project_id: 'test', chat_id: 'lead', request_key: 'new', title: 'New PR', scope: 'One topic', repository: 'example/project', base_branch: 'main' })
    const second = new Store(path)
    try {
      const fresh = second.execute('team_read', { project_id: 'test' })
      upgraded.execute('pull_request_update', { project_id: 'test', chat_id: 'lead', pull_request_id: pr.id, revision: pr.revision, scope: 'New current scope' })
      assert.throws(() => second.execute('pull_request_update', { project_id: 'test', chat_id: 'lead', pull_request_id: pr.id, revision: fresh.pull_requests[0].revision, scope: 'Stale scope' }), /Read it again/)
      assert.equal(second.execute('team_read', { project_id: 'test' }).tasks[0].requests[0].answer, 'Continue')
    } finally { second.close() }
  } finally {
    upgraded.close()
    rmSync(folder, { recursive: true, force: true })
  }
})
