import test from 'node:test'
import assert from 'node:assert/strict'
import { sendToChat, answerMessage } from '../src/messages.mjs'

test('chat submission preserves user content and makes one bridge request', async () => {
  const received = []
  await sendToChat({ sendMessage: async message => { received.push(message)
    return {}
  } }, 'Set up a team for this project')
  assert.deepEqual(received, [{ role: 'user', content: [{ type: 'text', text: 'Set up a team for this project' }] }])
})

test('answer handoff includes stable IDs, owner reports and duplicate reconciliation', () => {
  const text = answerMessage({ projectId: 'project', taskId: 'TASK-0001', requestId: 'request-id' })
  for (const required of ['request-id', 'TASK-0001', 'project', 'team_read', 'current roster',
    'report receipt to the orchestrator', 'Later report the actual result or blocker',
    'Do not acknowledge for the owner', 'without repeating', 'reports are informational',
    'sidebar closed', 'Do not wait for the panel to reopen']) assert.ok(text.includes(required), required)
})

test('host refusal or transport uncertainty is surfaced without automatically retrying', async () => {
  let calls = 0
  await assert.rejects(sendToChat({ sendMessage: async () => { calls++
    return { isError: true }
  } }, 'Set up a team'), /did not accept/)
  assert.equal(calls, 1)
  await assert.rejects(sendToChat({ sendMessage: async () => { calls++
    throw new Error('Connection lost after sending')
  } }, 'Set up a team'), /Connection lost/)
  assert.equal(calls, 2)
})
