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
  const first = run('task_create', { request_key: 'purchase-confirmation', title: 'Refine purchase confirmation', owner_role: 'implementation', chat_id: 'demo-orchestrator' })
  run('task_update', { task_id: first.id, chat_id: 'demo-implementation', revision: 0, status: 'working', summary: 'The layout is ready. Other interface work can continue while you decide how much detail to show.' })
  run('request_create', { task_id: first.id, chat_id: 'demo-implementation', request_key: 'confirmation-detail', kind: 'decision', question: 'How much detail should the confirmation show?', context: 'A compact summary keeps the purchase flow short. A full breakdown makes the individual costs visible before you confirm.', choices: ['Compact summary', 'Full breakdown'], blocking: false })
  const second = run('task_create', { request_key: 'scan-results', title: 'Investigate missing scan results', owner_role: 'implementation', chat_id: 'demo-orchestrator' })
  run('task_update', { task_id: second.id, chat_id: 'demo-implementation', revision: 0, status: 'working', summary: 'Checking which scan events reproduce the missing results.' })
  const third = run('task_create', { request_key: 'map-review', title: 'Review fishing map navigation', owner_role: 'review', chat_id: 'demo-orchestrator' })
  run('task_update', { task_id: third.id, chat_id: 'demo-review', revision: 0, status: 'accepted', summary: 'The review is accepted and will start after the current check.' })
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
  const store = new Store(fileURLToPath(new URL('../.local/preview.sqlite', import.meta.url)))
  seedDemo(store)
  const html = readFileSync(new URL('../plugins/team-inbox/dist/panel.html', import.meta.url), 'utf8')
  const server = createPreviewServer(store, html)
  server.listen(0, '127.0.0.1', () => console.log(`Cross-chat Orchestration preview: http://127.0.0.1:${server.address().port}`))
  process.on('SIGINT', () => server.close(() => { store.close()
    process.exit(0)
  }))
}
