import { join } from 'node:path'
import { homedir } from 'node:os'
import { runRoleHook } from './role-reminder.mjs'

await runRoleHook(process.env.TEAM_INBOX_DB || join(homedir(), '.codex', 'team-inbox', 'team.sqlite'))
