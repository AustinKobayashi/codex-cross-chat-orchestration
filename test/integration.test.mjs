import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { createPreviewServer, seedDemo } from '../scripts/preview.mjs'
import { Store } from '../src/store.mjs'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { get } from 'node:http'
import { resolve } from 'node:path'

test('bundled MCP server advertises its panel and serves a real isolated task flow over stdio', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'team-mcp-'))
  const client = new Client({ name: 'integration-test', version: '1.0.0' })
  const pluginRoot = resolve('plugins/team-inbox')
  const manifest = JSON.parse(readFileSync(join(pluginRoot, '.mcp.json'), 'utf8')).mcpServers.team_inbox
  const transport = new StdioClientTransport({ command: process.execPath, args: manifest.args, cwd: resolve(pluginRoot, manifest.cwd), env: { ...process.env, TEAM_INBOX_DB: join(folder, 'state.sqlite') }, stderr: 'pipe' })
  t.after(async () => { await client.close()
    rmSync(folder, { recursive: true, force: true })
  })
  await client.connect(transport)
  const { tools } = await client.listTools()
  assert.equal(tools.length, 18)
  assert.ok(tools.find(t => t.name === 'pull_request_create'))
  assert.ok(tools.find(t => t.name === 'pull_request_update').inputSchema.properties.ready_head)
  assert.ok(tools.find(t => t.name === 'work_request_update').inputSchema.properties.pr_required)
  assert.deepEqual(tools.find(t => t.name === 'project_update').inputSchema.required, ['project_id', 'chat_id', 'revision', 'instructions'])
  assert.deepEqual(tools.find(t => t.name === 'role_update').inputSchema.required, ['project_id', 'role_id', 'chat_id', 'revision', 'instructions'])
  assert.deepEqual(tools.find(t => t.name === 'work_request_create').inputSchema.required, ['project_id', 'chat_id', 'request_key', 'title'])
  assert.deepEqual(tools.find(t => t.name === 'work_request_update').inputSchema.required, ['project_id', 'chat_id', 'work_request_id', 'revision'])
  assert.ok(tools.find(t => t.name === 'task_update').inputSchema.properties.work_request_id.anyOf.some(s => s.type === 'null'))
  for (const name of ['task_update', 'work_request_update']) {
    const properties = tools.find(tool => tool.name === name).inputSchema.properties
    assert.ok(properties.next_actor.anyOf.some(schema => schema.type === 'null'))
    assert.ok(properties.next_action.anyOf.some(schema => schema.type === 'string' && schema.maxLength === 300))
  }
  assert.equal(client.getServerVersion().version, '0.1.4')
  assert.deepEqual(tools.find(t => t.name === 'team_open')._meta['openai/ui'].entrypoints, [{ type: 'thread' }])
  const resource = await client.readResource({ uri: 'ui://team-inbox/panel.html' })
  assert.match(resource.contents[0].text, /Cross-chat Orchestration/)
  assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app')
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result))
    return result.structuredContent
  }
  await call('project_create', { project_id: 'wire-test', name: 'Wire test', instructions: 'Test only' })
  await call('role_register', { project_id: 'wire-test', role_id: 'lead', kind: 'orchestrator', name: 'Lead', instructions: 'Coordinate tests', chat_id: 'lead-chat' })
  await call('role_register', { project_id: 'wire-test', role_id: 'specialist', kind: 'specialist', name: 'Specialist', instructions: 'Test only', chat_id: 'test-chat' })
  const work = await call('work_request_create', { project_id: 'wire-test', request_key: 'outcome', title: 'Test outcome', chat_id: 'lead-chat' })
  const task = await call('task_create', { project_id: 'wire-test', request_key: 'one', title: 'Test task', owner_role: 'specialist', chat_id: 'test-chat', work_request_id: work.id })
  const plan = await call('pull_request_create', { project_id: 'wire-test', chat_id: 'lead-chat', request_key: 'pr', title: 'Publish tested change', scope: 'This isolated task', repository: 'example/project', base_branch: 'main', task_ids: [task.id], work_request_ids: [work.id], publisher_role: 'specialist' })
  const prepared = await call('pull_request_update', { project_id: 'wire-test', chat_id: 'test-chat', pull_request_id: plan.id, revision: plan.revision, prepared_head: 'a'.repeat(40) })
  const ready = await call('pull_request_update', { project_id: 'wire-test', chat_id: 'lead-chat', pull_request_id: plan.id, revision: prepared.revision, ready_head: prepared.prepared_head })
  const reported = await call('pull_request_update', { project_id: 'wire-test', chat_id: 'test-chat', pull_request_id: plan.id, revision: ready.revision, reported_url: 'https://github.com/example/project/pull/1' })
  assert.equal(reported.reported_authorized, true)
  assert.equal(reported.observation, null)
  const request = await call('request_create', { project_id: 'wire-test', task_id: task.id, chat_id: 'test-chat', request_key: 'input', kind: 'decision', question: 'Proceed?', context: 'A test question' })
  await call('request_answer', { project_id: 'wire-test', request_id: request.id, answer: 'Yes' })
  await call('project_update', { project_id: 'wire-test', chat_id: 'lead-chat', revision: 0, instructions: 'Current shared context' })
  await call('role_update', { project_id: 'wire-test', role_id: 'specialist', chat_id: 'test-chat', revision: 0, instructions: 'Current role scope' })
  const handoff = await call('role_handoff', { project_id: 'wire-test', role_id: 'specialist' })
  assert.equal(handoff.project.instructions, 'Current shared context')
  assert.equal(handoff.role.instructions, 'Current role scope')
  assert.equal(handoff.role.chat_id, 'test-chat')
  assert.equal(handoff.tasks[0].work_request_id, work.id)
  assert.equal(handoff.work_requests[0].id, work.id)
  const premature = await client.callTool({ name: 'work_request_update', arguments: { project_id: 'wire-test', work_request_id: work.id, chat_id: 'lead-chat', revision: 0, status: 'completed' } })
  assert.equal(premature.isError, true)
  const stale = await client.callTool({ name: 'project_update', arguments: { project_id: 'wire-test', chat_id: 'lead-chat', revision: 0, instructions: 'Stale context' } })
  assert.equal(stale.isError, true)
  assert.match(stale.content[0].text, /Project changed/)
  const panel = await call('team_open', { project_id: 'wire-test' })
  assert.deepEqual(panel.pull_requests, [reported])
  assert.equal(panel.tasks[0].requests[0].status, 'answered')
  await call('request_acknowledge', { project_id: 'wire-test', request_id: request.id, chat_id: 'test-chat' })
  await call('task_update', { project_id: 'wire-test', task_id: task.id, chat_id: 'test-chat', revision: 0, status: 'completed', next_actor: 'lead', next_action: 'Verify the result' })
  const completed = await call('work_request_update', { project_id: 'wire-test', work_request_id: work.id, chat_id: 'lead-chat', revision: 0, status: 'completed', next_actor: 'lead', next_action: 'Report the result' })
  assert.equal(completed.status, 'completed')
  const current = await call('team_read', { project_id: 'wire-test' })
  assert.equal(current.tasks[0].next_actor, 'lead')
  assert.equal(current.tasks[0].next_action, 'Verify the result')
  assert.equal(current.work_requests[0].next_action, 'Report the result')
  await call('work_request_update', { project_id: 'wire-test', work_request_id: work.id, chat_id: 'lead-chat', revision: current.work_requests[0].revision, next_actor: null, next_action: null })
  const bad = await client.callTool({ name: 'request_answer', arguments: { project_id: 'wire-test', request_id: request.id, answer: '' } })
  assert.equal(bad.isError, true)
})

test('preview shares real state, persists answers and rejects foreign origins and unsupported mutations', async t => {
  const store = new Store(':memory:')
  seedDemo(store)
  const server = createPreviewServer(store, readFileSync('plugins/team-inbox/dist/panel.html', 'utf8'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await new Promise(resolve => server.close(resolve))
    store.close()
  })
  const url = `http://127.0.0.1:${server.address().port}`
  const call = (body, origin = url) => fetch(`${url}/api`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) })
  const board = await (await call({ name: 'team_read', args: { project_id: 'demo-team' } })).json()
  assert.equal(board.tasks.length, 9)
  assert.equal(board.work_requests.length, 5)
  assert.equal(board.pull_requests.length, 5)
  assert.equal(board.tasks.filter(t => t.work_request_id === null).length, 1)
  const question = board.tasks.flatMap(t => t.requests).find(r => r.status === 'open')
  const saved = await call({ name: 'request_answer', args: { project_id: 'demo-team', request_id: question.id, answer: 'Compact summary' } })
  assert.equal((await saved.json()).status, 'answered')
  assert.equal((await call({ name: 'team_read', args: {} }, 'https://unrelated.example')).status, 403)
  assert.equal((await call({ name: 'role_replace', args: {} })).status, 400)
  assert.equal((await call({ name: 'project_update', args: {} })).status, 400)
  assert.equal((await call({ name: 'role_update', args: {} })).status, 400)
  assert.equal((await call({ name: 'work_request_create', args: {} })).status, 400)
  assert.equal((await call({ name: 'work_request_update', args: {} })).status, 400)
  assert.equal((await call({ name: 'task_update', args: {} })).status, 400)
  assert.equal((await call({ name: 'pull_request_create', args: {} })).status, 400)
  assert.equal((await call({ name: 'pull_request_update', args: {} })).status, 400)
  const foreignHostStatus = await new Promise((resolve, reject) => {
    get(url, { headers: { Host: 'unrelated.example' } }, response => { response.resume()
      resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(foreignHostStatus, 403)
})
