import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { sendAnswer } from '../src/answer-action.mjs'
import { sendToChat } from '../src/messages.mjs'

test('topic answers survive uncertain submission and retry against the current orchestrator', async t => {
  const f = setup(t)
  const work = f.run('work_request_create', { chat_id: 'lead', request_key: 'topic', title: 'Discuss the next step' })
  const question = f.run('request_create', { chat_id: 'lead', work_request_id: work.id, request_key: 'choice', kind: 'decision', question: 'Which direction?', context: 'Topic question' })
  const ids = { projectId: 'test', workRequestId: work.id, requestId: question.id }
  const first = await sendAnswer(f.call, async () => { throw new Error('Unknown submission') }, ids, 'First direction, with a comment')
  assert.equal(first.request.status, 'answered')
  assert.match(first.error, /Submission not confirmed/)
  f.reopen()
  f.run('role_replace', { role_id: 'lead', previous_chat_id: 'lead', chat_id: 'replacement', handoff: 'Continue the topic' })
  let submissions = 0
  const retry = await sendAnswer(f.call, async message => {
    submissions++
    assert.match(message, new RegExp('topic ' + work.id))
    assert.match(message, /current orchestrator as this topic question's owner/)
    assert.match(message, /no self-message/)
  }, ids)
  assert.equal(retry.submitted, true)
  assert.equal(retry.request.answer, 'First direction, with a comment')
  assert.throws(() => f.run('request_acknowledge', { request_id: question.id, chat_id: 'lead' }))
  f.run('request_acknowledge', { request_id: question.id, chat_id: 'replacement' })
  const acknowledged = await sendAnswer(f.call, async () => { submissions++ }, ids)
  assert.equal(acknowledged.request.status, 'acknowledged')
  assert.equal(submissions, 1)
})

test('answer actions reject ambiguous or wrong topic parents before saving', async t => {
  const f = setup(t)
  let calls = 0
  for (const ids of [{ ...f.ids, workRequestId: 'WORK-0001' }, { projectId: 'test', workRequestId: 'WORK-0001', requestId: f.ids.requestId }]) {
    const result = await sendAnswer(f.call, async () => { calls++ }, ids, 'Do not save')
    assert.ok(result.error)
  }
  assert.equal(calls, 0)
  assert.equal(f.read().status, 'open')
})

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'team-answer-'))
  const path = join(directory, 'test.sqlite')
  let store = new Store(path)
  t.after(() => {
    store.close()
    assert.ok(directory.startsWith(join(tmpdir(), 'team-answer-')))
    rmSync(directory, { recursive: true, force: true })
  })
  const call = (name, args) => store.execute(name, args)
  const run = (name, args = {}) => call(name, { project_id: 'test', ...args })
  run('project_create', { name: 'Test', instructions: 'Fixture' })
  for (const [role_id, kind] of [['lead', 'orchestrator'], ['owner', 'specialist']]) {
    run('role_register', { role_id, kind, name: role_id, instructions: 'Fixture', chat_id: role_id })
  }
  const task = run('task_create', { request_key: 'task', title: 'Answer fixture', owner_role: 'owner', chat_id: 'lead' })
  const request = run('request_create', { request_key: 'question', task_id: task.id, kind: 'decision', question: 'Which?', context: 'Fixture', chat_id: 'owner' })
  const ids = { projectId: 'test', taskId: task.id, requestId: request.id }
  return {
    call, run, ids,
    read: () => run('team_read').tasks[0].requests[0],
    reopen: () => { store.close()
      store = new Store(path)
    }
  }
}

test('Send answer saves option plus comment before one chat submission', async t => {
  const f = setup(t), events = []
  const result = await sendAnswer((name, args) => {
    events.push(name)
    return f.call(name, args)
  }, async text => {
    events.push('submit')
    assert.equal(f.read().answer, 'One. Please check the result.')
    assert.ok(text.includes(f.ids.requestId))
  }, f.ids, 'One. Please check the result.')
  assert.deepEqual(events, ['team_read', 'request_answer', 'team_read', 'submit'])
  assert.equal(result.submitted, true)
  assert.equal(f.read().status, 'answered')
})

test('save rejection never submits or changes the recorded answer', async t => {
  const f = setup(t)
  const result = await sendAnswer((name, args) => {
    if (name === 'request_answer') throw new Error('Save unavailable')
    return f.call(name, args)
  }, () => assert.fail('must not submit'), f.ids, 'One')
  assert.match(result.error, /Save unavailable/)
  assert.equal(f.read().status, 'open')
  f.reopen()
  assert.equal(f.read().answer, null)
})

test('lost save response is recoverable without a view or another answer write', async t => {
  const f = setup(t)
  const result = await sendAnswer((name, args) => {
    const saved = f.call(name, args)
    if (name === 'request_answer') throw new Error('View disconnected after commit')
    return saved
  }, () => assert.fail('must not submit after lost save response'), f.ids, 'One')
  assert.match(result.error, /disconnected/)
  f.reopen()
  assert.equal(f.read().answer, 'One')
  const board = f.run('team_read')
  const owner = board.roles.find(role => role.id === board.tasks[0].owner_role)
  assert.equal(owner.chat_id, 'owner')
  assert.throws(() => f.run('request_acknowledge', { request_id: f.ids.requestId, chat_id: 'lead' }), /not the current/)
  f.run('request_acknowledge', { request_id: f.ids.requestId, chat_id: owner.chat_id })
  assert.equal(f.read().status, 'acknowledged')
})

for (const failure of ['refused', 'unknown']) {
  test(`${failure} submission preserves saved content across restart and retries only explicitly`, async t => {
    const f = setup(t)
    let submissions = 0
    const submit = text => sendToChat({ sendMessage: async () => {
      submissions++
      if (failure === 'refused') return { isError: true }
      throw new Error('Connection lost after host acceptance')
    } }, text)
    const result = await sendAnswer(f.call, submit, f.ids, 'One')
    assert.match(result.error, /Submission not confirmed/)
    assert.equal(submissions, 1)
    f.reopen()
    assert.equal(f.read().status, 'answered')
    assert.equal(submissions, 1)
    const retried = await sendAnswer((name, args) => {
      assert.notEqual(name, 'request_answer')
      return f.call(name, args)
    }, async () => { submissions++ }, f.ids)
    assert.equal(retried.submitted, true)
    assert.equal(submissions, 2)
    assert.equal(f.read().answer, 'One')
  })
}

test('acknowledgement or withdrawal between save and send suppresses submission', async t => {
  for (const terminal of ['request_acknowledge', 'request_withdraw']) {
    const f = setup(t)
    const result = await sendAnswer((name, args) => {
      const value = f.call(name, args)
      if (name === 'request_answer') f.run(terminal, {
        request_id: f.ids.requestId, chat_id: 'owner', ...(terminal === 'request_withdraw' ? { reason: 'No longer needed' } : {})
      })
      return value
    }, () => assert.fail('terminal request must not send'), f.ids, 'One')
    assert.ok(['acknowledged', 'withdrawn'].includes(result.request.status))
    f.reopen()
    await sendAnswer(f.call, () => assert.fail('terminal request must not retry after restart'), f.ids)
  }
})

test('a conflicting saved answer and a foreign task cannot be submitted', async t => {
  const f = setup(t)
  f.run('request_answer', { request_id: f.ids.requestId, answer: 'Original' })
  const conflict = await sendAnswer(f.call, () => assert.fail('must not send changed answer'), f.ids, 'Different')
  assert.match(conflict.error, /already answered/)
  const foreign = await sendAnswer(f.call, () => assert.fail('must not send foreign question'), { ...f.ids, taskId: 'TASK-9999' })
  assert.match(foreign.error, /unavailable/)
  assert.equal(f.read().answer, 'Original')
})

test('acknowledged work survives restart without replay and keeps its unfinished task', async t => {
  const f = setup(t)
  f.run('request_answer', { request_id: f.ids.requestId, answer: 'One' })
  f.run('task_update', { task_id: f.ids.taskId, revision: 0, chat_id: 'owner', status: 'working', checkpoint: 'Receipt recorded. Result report remains pending.' })
  f.run('request_acknowledge', { request_id: f.ids.requestId, chat_id: 'owner' })
  f.reopen()
  const result = await sendAnswer(f.call, () => assert.fail('must not replay acknowledged work'), f.ids)
  assert.equal(result.request.status, 'acknowledged')
  assert.equal(f.run('team_read').tasks[0].status, 'working')
  assert.match(f.run('team_read').tasks[0].checkpoint, /report remains pending/)
})

test('recovery resolves a replaced owner and submits only to the current adapter', async t => {
  const f = setup(t)
  f.run('request_answer', { request_id: f.ids.requestId, answer: 'One' })
  f.run('role_replace', { role_id: 'owner', previous_chat_id: 'owner', chat_id: 'new-owner', handoff: 'Continue saved work' })
  f.reopen()
  let currentChat = 0
  await sendAnswer(f.call, async text => {
    currentChat++
    assert.match(text, /current roster/)
    assert.ok(!text.includes('new-owner'))
  }, f.ids)
  assert.equal(currentChat, 1)
  assert.throws(() => f.run('request_acknowledge', { request_id: f.ids.requestId, chat_id: 'owner' }), /not the current/)
  f.run('request_acknowledge', { request_id: f.ids.requestId, chat_id: 'new-owner' })
})
