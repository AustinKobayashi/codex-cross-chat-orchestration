import test from 'node:test'
import assert from 'node:assert/strict'
import { sendToChat } from '../src/messages.mjs'

test('chat submission preserves user content and makes one bridge request', async () => {
  const received = []
  await sendToChat({ sendMessage: async message => { received.push(message)
    return {}
  } }, 'Set up a team for this project')
  assert.deepEqual(received, [{ role: 'user', content: [{ type: 'text', text: 'Set up a team for this project' }] }])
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
