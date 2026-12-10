import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { readFileSync } from 'node:fs'
import { Store, operations } from './store.mjs'

const store = new Store()
const uri = 'ui://team-inbox/panel.html'
const html = readFileSync(new URL('./panel.html', import.meta.url), 'utf8')
const result = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data })

serveStdio(() => {
  const server = new McpServer({ name: 'team-inbox', title: 'Cross-chat Orchestration', version: '0.1.4' })
  for (const [name, operation] of Object.entries(operations)) {
    server.registerTool(name, {
      description: operation.description,
      inputSchema: operation.schema,
      annotations: { readOnlyHint: operation.readOnly, destructiveHint: false, openWorldHint: false }
    }, async args => {
      try { return result(store.execute(name, args)) }
      catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] } }
    })
  }
  server.registerTool('team_open', {
    title: 'Cross-chat Orchestration', description: 'Open the grouped work-request inbox and team setup beside this conversation.',
    inputSchema: operations.team_read.schema,
    annotations: { readOnlyHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: uri },
      'openai/ui': { entrypoints: [{ type: 'thread' }] }
    }
  }, async args => {
    try { return result(store.execute('team_read', args)) }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message }] } }
  })
  server.registerResource('team-panel', uri, {}, async () => ({ contents: [{
    uri, mimeType: 'text/html;profile=mcp-app', text: html,
    _meta: { ui: { prefersBorder: false }, 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' } }
  }] }))
  return server
})
process.on('exit', () => store.close())
