import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../src/store.mjs'
import { roleReminder } from '../src/role-reminder.mjs'

const event = { hook_event_name: 'UserPromptSubmit', session_id: 'lead-chat', prompt: 'PRIVATE PROMPT' }
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'role reminder-'))
  const path = join(folder, 'team.sqlite')
  const store = new Store(path)
  t.after(() => { store.close()
    rmSync(folder, { recursive: true, force: true })
  })
  const run = (operation, args = {}) => store.execute(operation, { project_id: 'museum', ...args })
  run('project_create', { name: 'Museum', instructions: 'PRIVATE PROJECT HISTORY' })
  run('role_register', { role_id: 'lead', name: 'Coordinator', kind: 'orchestrator', instructions: 'Coordinate the exhibition. Do not catalogue items.', chat_id: 'lead-chat' })
  run('role_register', { role_id: 'cataloguer', name: 'Cataloguer', kind: 'specialist', instructions: 'Catalogue objects. Do not approve acquisitions.', chat_id: 'catalog-chat' })
  run('task_create', { request_key: 'one', title: 'PRIVATE TASK HISTORY', owner_role: 'cataloguer', chat_id: 'catalog-chat' })
  return { folder, path, store, run }
}

test('orchestrator prompt reminder uses current registered duties without private history', t => {
  const { path } = fixture(t)
  const output = roleReminder(path, event)
  assert.equal(output.hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  const text = output.hookSpecificOutput.additionalContext
  assert.match(text, /Coordinator \(lead\).*museum/)
  assert.match(text, /Coordinate the exhibition\. Do not catalogue items\./)
  assert.match(text, /Coordinate and delegate to fitting registered roles/)
  assert.match(text, /Yield after dispatch/)
  assert.doesNotMatch(text, /PRIVATE|Implementation|Review|Documentation/)
  assert.ok(text.length < 1600)
  assert.deepEqual(Object.keys(output), ['hookSpecificOutput'])
})

test('specialists, unrelated events, unregistered, ambiguous and child identities produce no reminder', t => {
  const { path, run } = fixture(t)
  for (const input of [null, {}, { ...event, session_id: 'catalog-chat' }, { ...event, session_id: 'other' }, { ...event, session_id: "' OR 1=1 --" }, { ...event, agent_id: 'child' }, { ...event, hook_event_name: 'SubagentStart' }, { ...event, hook_event_name: 'PostCompact' }, { ...event, hook_event_name: 'SessionStart', source: 'compact' }]) {
    assert.equal(roleReminder(path, input), undefined)
  }
  run('project_create', { project_id: 'other', name: 'Other', instructions: 'Other context' })
  run('role_register', { project_id: 'other', role_id: 'other-role', name: 'Other role', kind: 'specialist', instructions: 'Other duties', chat_id: 'lead-chat' })
  assert.equal(roleReminder(path, event), undefined)
})

test('role updates and replacement take effect immediately and long scope uses a handoff pointer', t => {
  const { path, run } = fixture(t)
  run('role_update', { role_id: 'lead', chat_id: 'lead-chat', revision: 0, instructions: 'Coordinate provenance research. Do not purchase objects.' })
  let text = roleReminder(path, event).hookSpecificOutput.additionalContext
  assert.match(text, /revision 1/)
  assert.match(text, /Coordinate provenance research\. Do not purchase objects\./)
  assert.doesNotMatch(text, /Coordinate the exhibition/)
  run('role_replace', { role_id: 'lead', previous_chat_id: 'lead-chat', chat_id: 'replacement-chat', handoff: 'PRIVATE HANDOFF' })
  assert.equal(roleReminder(path, event), undefined)
  run('role_update', { role_id: 'lead', chat_id: 'replacement-chat', revision: 2, instructions: 'Long current duties. '.repeat(100) })
  text = roleReminder(path, { ...event, session_id: 'replacement-chat' }).hookSpecificOutput.additionalContext
  assert.match(text, /role_handoff \{"project_id":"museum","role_id":"lead"\}/)
  assert.doesNotMatch(text, /Long current duties|PRIVATE|Coordinate provenance/)
  assert.ok(text.length < 1600)
})

test('missing, relative, malformed and locked databases fail silently without creation or migration', t => {
  const { path, folder, store } = fixture(t)
  const missing = join(folder, 'missing', 'state.sqlite')
  const malformed = join(folder, 'invalid.sqlite')
  writeFileSync(malformed, 'not a database')
  for (const database of [undefined, '', 'relative.sqlite', missing, malformed, folder]) {
    assert.equal(roleReminder(database, event), undefined)
  }
  assert.equal(existsSync(join(folder, 'missing')), false)
  assert.equal(readFileSync(malformed, 'utf8'), 'not a database')
  const legacyPath = join(folder, 'legacy.sqlite')
  const legacy = new DatabaseSync(legacyPath)
  legacy.exec('CREATE TABLE roles (chat_id TEXT)')
  legacy.close()
  const legacyBefore = digest(legacyPath)
  assert.equal(roleReminder(legacyPath, event), undefined)
  assert.equal(digest(legacyPath), legacyBefore)
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const before = digest(path)
  roleReminder(path, event)
  assert.equal(digest(path), before)
  store.db.exec('PRAGMA journal_mode = DELETE')
  store.db.exec('BEGIN EXCLUSIVE')
  assert.equal(roleReminder(path, event), undefined)
  store.db.exec('ROLLBACK')
})

test('Codex copied package hooks handle stdin outside the repo', t => {
  const { folder, path } = fixture(t)
  const plugin = join(folder, 'copied plugin')
  cpSync('plugins/team-inbox', plugin, { recursive: true })
  const config = JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json'), 'utf8'))
  assert.deepEqual(Object.keys(config.hooks), ['UserPromptSubmit'])
  const prompt = config.hooks.UserPromptSubmit[0]
  assert.equal(prompt.matcher, undefined)
  for (const [name, groups] of Object.entries(config.hooks)) {
    const hook = groups[0].hooks[0]
    assert.equal(hook.type, 'command')
    assert.equal(hook.command, 'node "${PLUGIN_ROOT}/dist/role-hook.mjs"')
    assert.equal(hook.timeout, 3)
    const result = spawnSync(process.execPath, [join(plugin, 'dist/role-hook.mjs')], { cwd: folder, env: { ...process.env, TEAM_INBOX_DB: path }, input: JSON.stringify({ ...event, hook_event_name: name }), encoding: 'utf8', timeout: 5000 })
    assert.equal(result.status, 0, result.stderr)
    assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /Coordinator/)
    assert.equal(result.stderr, '')
  }
  for (const input of ['not json', '{}', JSON.stringify({ ...event, session_id: 'other' }), ' '.repeat(1024 * 1024 + 1)]) {
    const result = spawnSync(process.execPath, [join(plugin, 'dist/role-hook.mjs')], { cwd: folder, env: { ...process.env, TEAM_INBOX_DB: path }, input, encoding: 'utf8', timeout: 5000 })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, '')
  }
  if (process.platform === 'win32') {
    for (const [shell, args] of [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command']], ['cmd.exe', ['/d', '/s', '/c']]]) {
      const command = shell === 'cmd.exe' ? `"${prompt.hooks[0].commandWindows}"` : prompt.hooks[0].commandWindows
      const result = spawnSync(shell, [...args, command], { cwd: folder, env: { ...process.env, PLUGIN_ROOT: plugin, TEAM_INBOX_DB: path }, input: JSON.stringify(event), encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: shell === 'cmd.exe', timeout: 5000 })
      assert.equal(result.status, 0, result.stderr)
      assert.ok(result.stdout.trim(), `${shell} returned no context`)
      assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /Coordinator/)
      assert.equal(result.stderr, '')
    }
  }
})
