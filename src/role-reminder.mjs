import { DatabaseSync } from 'node:sqlite'
import { isAbsolute } from 'node:path'

export function roleReminder(databasePath, event) {
  if (typeof databasePath !== 'string' || !isAbsolute(databasePath)) return
  if (!event || event.hook_event_name !== 'UserPromptSubmit') return
  if (typeof event.session_id !== 'string' || !event.session_id || event.agent_id != null) return

  let db
  try {
    db = new DatabaseSync(databasePath, { readOnly: true })
    const roles = db.prepare('SELECT project_id, id, name, kind, instructions, revision FROM roles WHERE chat_id = ? LIMIT 2').all(event.session_id)
    if (roles.length !== 1) return
    const role = roles[0]
    if (role.kind !== 'orchestrator') return
    const label = role.name.length <= 100 ? `${role.name} (${role.id})` : role.id
    const handoff = `role_handoff ${JSON.stringify({ project_id: role.project_id, role_id: role.id })}`
    const scope = role.instructions.length <= 800
      ? `Current role instructions (revision ${role.revision})\n${role.instructions}`
      : `Read ${handoff} for your current responsibilities and exclusions before acting.`
    const workflow = 'Coordinate and delegate to fitting registered roles. Yield after dispatch and follow up in later coordination turns.'
    const additionalContext = `You are ${label} in project ${role.project_id}.\n${scope}\n${workflow}\nRead team_read for current shared rules, assignments and routing before resuming work. Direct user instructions take priority.`
    if (additionalContext.length > 1600) return
    return { hookSpecificOutput: {
      hookEventName: event.hook_event_name,
      additionalContext
    } }
  } catch {
    // A reminder must not block work when registration data is unavailable.
  } finally {
    db?.close()
  }
}

export async function runRoleHook(databasePath) {
  try {
    let input = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      input += chunk
      if (input.length > 1024 * 1024) return
    }
    const output = roleReminder(databasePath, JSON.parse(input))
    if (output) process.stdout.write(JSON.stringify(output) + '\n')
  } catch {
    // Malformed hook input produces no context or control decision.
  }
}
