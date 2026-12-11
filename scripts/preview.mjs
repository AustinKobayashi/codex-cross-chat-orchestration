import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Store } from '../src/store.mjs'

export function seedDemo(store) {
  const project_id = 'demo-team'
  if (store.execute('team_read', {}).projects.some(p => p.id === project_id)) return
  const run = (name, args) => store.execute(name, { project_id, ...args })
  run('project_create', { name: 'Demo team', instructions: 'Isolated sample data for testing the panel. No real chats are connected.' })
  for (const [role_id, name, kind] of [['orchestrator', 'Orchestrator', 'orchestrator'], ['implementation', 'Implementation', 'specialist'], ['review', 'Review', 'specialist']]) {
    run('role_register', { role_id, name, kind, instructions: `Sample ${name.toLowerCase()} role.`, chat_id: `demo-${role_id}` })
  }
  const lead = 'demo-orchestrator'
  const makeWork = (request_key, title) => run('work_request_create', { request_key, title, chat_id: lead })
  const makeTask = (request_key, title, owner_role, work, status) => {
    const task = run('task_create', { request_key, title, owner_role, chat_id: lead, ...(work ? { work_request_id: work.id } : {}) })
    return run('task_update', { task_id: task.id, chat_id: lead, revision: 0, status, summary: 'The sample checks and implementation notes remain available in full here.\nThis background should not precede the question.', artifacts: [{ label: 'Sample evidence', location: `/sample/evidence/${request_key}/a-long-path-with-complete-check-results-and-supporting-notes.json` }] })
  }
  const delivered = makeWork('setup', 'Set up the specialist team')
  makeTask('setup-roles', 'Prepare specialist roles', 'implementation', delivered, 'completed')
  makeTask('setup-review', 'Check team routing', 'review', delivered, 'completed')
  const settled = run('request_create', { work_request_id: delivered.id, chat_id: lead, request_key: 'setup-decision', kind: 'decision', question: 'Which setup did we choose?', context: 'A settled topic decision stays available after closure.' })
  run('request_answer', { request_id: settled.id, answer: 'Use the small sample team.' })
  run('request_acknowledge', { request_id: settled.id, chat_id: lead })
  run('work_request_update', { work_request_id: delivered.id, chat_id: lead, revision: 0, status: 'completed', summary: 'The sample team setup has been checked.' })
  const confirming = makeWork('publish', 'Publish the plugin')
  makeTask('package', 'Build the package', 'implementation', confirming, 'completed')
  makeTask('package-review', 'Review the package', 'review', confirming, 'completed')
  run('work_request_update', { work_request_id: confirming.id, chat_id: lead, revision: 0, status: 'review', summary: 'All sample tasks have finished. The outcome still needs explicit confirmation.' })
  const active = makeWork('grouped-inbox', 'Group inbox work by request')
  const first = makeTask('inbox-layout', 'Refine the grouped inbox', 'implementation', active, 'working')
  const savedTask = makeTask('inbox-build', 'Build the agreed grouping', 'implementation', active, 'accepted')
  const reviewed = makeTask('inbox-review', 'Review grouping and answers', 'review', active, 'completed')
  run('task_update', { task_id: reviewed.id, chat_id: 'demo-review', revision: reviewed.revision, next_actor: 'orchestrator', next_action: 'Check the completed review and route the next assignment. The literal sample <review-ready> is a label, not markup.' })
  const savedOnly = run('request_create', { task_id: savedTask.id, chat_id: lead, request_key: 'saved-only', kind: 'decision', question: 'Which sample should be used?', context: 'This task has a saved answer awaiting its owner.' })
  run('request_answer', { request_id: savedOnly.id, answer: 'Use the compact sample.' })
  const saved = run('request_create', { task_id: first.id, chat_id: lead, request_key: 'ownership', kind: 'decision', question: 'Should the owning agent remain visible?', context: 'Agent names help you identify who is responsible.' })
  run('request_answer', { request_id: saved.id, answer: 'Keep the agent name visible.' })
  run('request_create', { task_id: first.id, chat_id: lead, request_key: 'confirmation-detail', kind: 'decision', question: 'How much detail should the summary show?', context: 'Choose the detail that helps you follow this work.', choices: ['Compact summary', 'Full breakdown'], artifacts: [{ label: 'Question reference', location: 'https://example.com/question-reference' }] })
  run('request_create', { task_id: first.id, chat_id: lead, request_key: 'check-first', kind: 'clarification', question: 'Which result should be checked first?', context: 'A second open question tests keeping other input visible after saving.' })
  run('request_create', { work_request_id: active.id, chat_id: lead, request_key: 'topic-scope', kind: 'decision', question: 'Which topic should this sample cover?', context: 'This question belongs to the thread and is handled by the current orchestrator.', choices: ['Questions first', 'Full activity history'] })
  run('work_request_update', { work_request_id: active.id, chat_id: lead, revision: 0, status: 'working', next_actor: 'orchestrator', next_action: 'Confirm the outcome after the remaining parallel work finishes.', summary: 'Sample background for the outcome. Full summaries and technical evidence belong after the questions.', artifacts: [{ label: 'Outcome evidence', location: '/sample/evidence/grouped-inbox/complete-outcome-checks-and-supporting-artifact-details.json' }] })
  const discussion = makeWork('future-topic', 'Discuss the next improvement')
  run('work_request_update', { work_request_id: discussion.id, chat_id: lead, revision: 0, summary: 'No implementation is assigned. We are deciding which problem to address next.', next_actor: 'orchestrator', next_action: 'Summarize the decision after the question is answered.' })
  run('request_create', { work_request_id: discussion.id, chat_id: lead, request_key: 'direction', kind: 'decision', question: 'What should we discuss next?', context: 'A topic can stay open without specialist tasks.', choices: ['Navigation', 'Search'] })
  const topicSaved = run('request_create', { work_request_id: discussion.id, chat_id: lead, request_key: 'saved-context', kind: 'clarification', question: 'What should this discussion preserve?', context: 'This saved answer awaits the current orchestrator.' })
  run('request_answer', { request_id: topicSaved.id, answer: 'Keep the existing workflow simple.' })
  const deferred = makeWork('deferred-topic', 'Revisit the export idea')
  run('work_request_update', { work_request_id: deferred.id, chat_id: lead, revision: 0, status: 'deferred', summary: 'Deferred until the current inbox work is settled. The scope question remains visible.' })
  run('request_create', { work_request_id: deferred.id, chat_id: lead, request_key: 'export-scope', kind: 'decision', question: 'Which export would be useful later?', context: 'Deferral does not close or hide a pending question.', choices: ['Text summary', 'Structured data'] })
  makeTask('legacy-task', 'Investigate an earlier report', 'review', null, 'working')
}

export function createPreviewServer(store, html) {
  const allowed = new Set(['team_read', 'request_answer'])
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    const origin = `http://127.0.0.1:${request.socket.localPort}`
    if (request.headers.host !== new URL(origin).host || (request.headers.origin && request.headers.origin !== origin)) {
      response.writeHead(403).end()
      return
    }
    if (request.method === 'GET' && request.url === '/') {
      response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html)
      return
    }
    if (request.method !== 'POST' || request.url !== '/api') {
      response.writeHead(404).end()
      return
    }
    response.setHeader('Content-Type', 'application/json')
    try {
      if (request.headers['content-type'] !== 'application/json') throw new Error('Expected application/json')
      let body = ''
      for await (const chunk of request) {
        body += chunk
        if (Buffer.byteLength(body) > 65536) throw new Error('Request too large')
      }
      const { name, args } = JSON.parse(body)
      if (!allowed.has(name)) throw new Error('This operation is not available in the preview')
      response.end(JSON.stringify(store.execute(name, args)))
    } catch (error) {
      response.writeHead(400).end(JSON.stringify({ error: error.message }))
    }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const store = new Store(fileURLToPath(new URL('../.local/grouped-preview.sqlite', import.meta.url)))
  seedDemo(store)
  const html = readFileSync(new URL('../plugins/team-inbox/dist/panel.html', import.meta.url), 'utf8')
  const server = createPreviewServer(store, html)
  server.listen(0, '127.0.0.1', () => console.log(`Cross-chat Orchestration preview: http://127.0.0.1:${server.address().port}`))
  process.on('SIGINT', () => server.close(() => { store.close()
    process.exit(0)
  }))
}
