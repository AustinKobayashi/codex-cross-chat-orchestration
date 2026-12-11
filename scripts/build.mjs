import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const directory = new URL('../plugins/team-inbox/dist/', import.meta.url)
await mkdir(directory, { recursive: true })
const ui = await build({ entryPoints: ['src/panel.mjs'], bundle: true, format: 'esm', platform: 'browser', write: false, minify: true })
const css = await readFile('src/panel.css', 'utf8')
const script = ui.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
await writeFile(new URL('panel.html', directory), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cross-chat Orchestration</title><style>${css}</style></head>
<body><main id="app"><p class="empty">Connecting to your team...</p></main><script type="module">${script}</script></body></html>`)
await build({ entryPoints: ['src/server.mjs'], outfile: 'plugins/team-inbox/dist/server.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node24', banner: { js: "import { createRequire } from 'node:module'\nconst require = createRequire(import.meta.url)" } })
await build({ entryPoints: ['src/codex-role-hook.mjs'], outfile: 'plugins/team-inbox/dist/role-hook.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node24' })
console.log('Built the bundled server, panel and role hook')
