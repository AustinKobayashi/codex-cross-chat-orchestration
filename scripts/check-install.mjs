import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const running = process.argv.includes('--running-host')
const child = spawn('codex', ['app-server', ...(running ? ['proxy'] : ['--stdio'])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
const pending = new Map()
let next = 0
let diagnostics = ''
const lines = createInterface({ input: child.stdout })
lines.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  const waiter = pending.get(message.id)
  if (!waiter) return
  pending.delete(message.id)
  if (message.error) waiter.reject(new Error(message.error.message))
  else waiter.resolve(message.result)
})
child.stderr.on('data', data => { diagnostics = (diagnostics + data).slice(-4000) })
child.on('error', error => { for (const waiter of pending.values()) waiter.reject(error) })
child.on('exit', code => {
  for (const waiter of pending.values()) waiter.reject(new Error(`Host probe exited (${code}). ${running ? diagnostics : ''}`))
})
const call = (method, params) => new Promise((resolve, reject) => {
  const id = ++next
  pending.set(id, { resolve, reject })
  child.stdin.write(JSON.stringify({ id, method, params }) + '\n')
})
const timer = setTimeout(() => {
  for (const waiter of pending.values()) waiter.reject(new Error('Host probe timed out'))
  child.kill()
}, 25000)

try {
  await call('initialize', { clientInfo: { name: 'cross-chat-install-check', version: '0.1.4' }, capabilities: { experimentalApi: true } })
  child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n')
  const installed = await call('plugin/installed', { cwds: [process.cwd()] })
  const entry = installed.marketplaces.flatMap(m => m.plugins).find(p => p.id === 'team-inbox@persistent-team-local')
  assert.ok(entry?.installed && entry.enabled, 'Plugin missing or disabled in the installed-plugin discovery API')
  assert.equal(entry.interface?.displayName, 'Cross-chat Orchestration')
  assert.ok(entry.interface.composerIcon, 'Composer icon not resolved')
  console.log(JSON.stringify({ host: running ? 'running daemon' : 'fresh app-server', installed: entry.installed, enabled: entry.enabled, name: entry.interface.displayName, description: entry.interface.shortDescription, icon: entry.interface.composerIcon, defaultPrompt: entry.interface.defaultPrompt }, null, 2))
  const { plugin } = await call('plugin/read', { marketplacePath: join(root, '.agents/plugins/marketplace.json'), pluginName: 'team-inbox' })
  assert.ok(plugin.skills.some(s => s.name === 'team-inbox:persistent-team'), 'Setup skill missing')
  assert.ok(plugin.mcpServers.includes('team_inbox'), 'MCP server missing')
  let cursor
  let server
  do {
    const page = await call('mcpServerStatus/list', { limit: 100, detail: 'full', ...(cursor ? { cursor } : {}) })
    server = page.data.find(item => item.name === 'team_inbox') || server
    cursor = page.nextCursor
  } while (cursor && !server)
  assert.equal(server?.serverInfo?.version, '0.1.4', 'Installed server did not start at the expected version')
  assert.equal(Object.keys(server.tools).length, 18)
  assert.ok(server.tools.pull_request_create)
  assert.ok(server.tools.pull_request_update.inputSchema.properties.ready_head)
  assert.ok(server.tools.work_request_update.inputSchema.properties.pr_required)
  assert.deepEqual(server.tools.project_update.inputSchema.required, ['project_id', 'chat_id', 'revision', 'instructions'])
  assert.deepEqual(server.tools.role_update.inputSchema.required, ['project_id', 'role_id', 'chat_id', 'revision', 'instructions'])
  assert.deepEqual(server.tools.work_request_create.inputSchema.required, ['project_id', 'chat_id', 'request_key', 'title'])
  assert.deepEqual(server.tools.work_request_update.inputSchema.required, ['project_id', 'chat_id', 'work_request_id', 'revision'])
  assert.ok(server.tools.task_create.inputSchema.properties.work_request_id)
  assert.ok(server.tools.task_update.inputSchema.properties.work_request_id)
  for (const name of ['task_update', 'work_request_update']) {
    assert.ok(server.tools[name].inputSchema.properties.next_actor, 'Refresh the server for next-actor updates')
    assert.ok(server.tools[name].inputSchema.properties.next_action, 'Refresh the server for next-action updates')
  }
  assert.deepEqual(server.tools.team_open._meta['openai/ui'].entrypoints, [{ type: 'thread' }])
  assert.ok(server.resources.some(r => r.uri === 'ui://team-inbox/panel.html'))
  console.log('Verified setup skill, 18 live tools, PR and context update schemas, conversation entrypoint and panel resource')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  pending.clear()
  child.stdin.end()
  child.kill()
  lines.close()
}
