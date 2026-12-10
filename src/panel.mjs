import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'
import { sendToChat } from './messages.mjs'

const root = document.querySelector('#app')
const preview = window.top === window.self
let app, board = { projects: [] }, selected, filter = 'active', fingerprint, busy = false
const expanded = new Set()
const drafts = new Map()
const sent = new Set()
const finished = task => ['completed', 'cancelled'].includes(task.status)
const pending = task => task.requests.filter(r => ['open', 'answered'].includes(r.status))
const labels = { submitted: 'Submitted', accepted: 'Accepted', working: 'In progress', blocked: 'Blocked', review: 'In review', completed: 'Completed', cancelled: 'Cancelled' }

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}

function button(text, action, className) {
  const node = el('button', className, text)
  node.type = 'button'
  node.addEventListener('click', async () => {
    node.disabled = true
    try { await action() } catch (error) { notice(error.message) }
    finally { node.disabled = false }
  })
  return node
}

function notice(message) {
  const target = document.querySelector('#notice')
  if (target) target.textContent = message
}

async function call(name, args) {
  if (preview) {
    const response = await fetch('/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, args }) })
    const value = await response.json()
    if (!response.ok) throw new Error(value.error)
    return value
  }
  const result = await app.callServerTool({ name, arguments: args })
  if (result.isError) throw new Error(result.content?.find(c => c.type === 'text')?.text || 'Operation failed')
  return result.structuredContent
}

function artifactList(items) {
  const list = el('div', 'artifacts')
  for (const item of items) {
    let url
    try { url = new URL(item.location) } catch {}
    if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
      const link = el('a', '', item.label)
      link.href = url.href
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      list.append(link)
    } else {
      list.append(el('div', 'artifact-path', `${item.label} · ${item.location}`))
    }
  }
  return list
}

function renderRequest(request, task) {
  const section = el('section', 'request')
  const state = request.status === 'open' ? (request.blocking ? 'INPUT NEEDED · BLOCKS PART OF THIS TASK' : 'INPUT NEEDED')
    : request.status === 'answered' ? 'ANSWER SAVED · AWAITING ACKNOWLEDGEMENT'
      : request.status === 'withdrawn' ? 'WITHDRAWN' : 'ACKNOWLEDGED'
  section.append(el('div', 'eyebrow', state), el('h2', '', request.question), el('p', 'subtle', request.context), artifactList(request.artifacts))
  if (request.status === 'open') {
    const form = el('form')
    const label = el('label', '', 'Your response')
    const input = el('textarea')
    input.id = `answer-${request.id}`
    input.maxLength = 12000
    label.htmlFor = input.id
    input.required = true
    input.value = drafts.get(request.id) || ''
    input.addEventListener('input', () => drafts.set(request.id, input.value))
    if (request.choices.length) {
      const choices = el('div', 'choices')
      for (const choice of request.choices) choices.append(button(choice, () => { input.value = choice
        drafts.set(request.id, choice)
        input.focus()
      }))
      form.append(choices)
    }
    const submit = el('button', 'primary', 'Save answer')
    submit.type = 'submit'
    form.append(label, input, submit)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      submit.disabled = true
      busy = true
      try {
        await call('request_answer', { project_id: selected, request_id: request.id, answer: input.value })
        drafts.delete(request.id)
        await refresh(true)
      } catch (error) { notice(error.message) }
      finally { busy = false
        submit.disabled = false
      }
    })
    section.append(form)
  } else if (request.answer) {
    section.append(el('p', 'answer', request.answer))
    if (request.status === 'answered') {
      section.append(el('p', 'subtle', preview ? 'Saved in the preview. Chat delivery is available in the installed plugin.' : 'Send this saved answer to the current chat for routing. It may interrupt that chat\'s ongoing work.'))
      const send = button(sent.has(request.id) ? 'Sent to this chat' : 'Send to this chat', async () => {
        await sendToChat(app,
          `I answered a Cross-chat Orchestration request. Read project ${selected}, task ${task.id}, request ${request.id} using team_read. Use the saved answer. If you are the current owner, acknowledge receipt with request_acknowledge. Otherwise, route this answer to the currently registered owner using the authorized team communication workflow. Do not mark the task complete merely because I answered.`
        )
        sent.add(request.id)
        render()
        notice('Message submitted to this chat. Specialist acknowledgement is still pending.')
      })
      send.disabled = preview || sent.has(request.id)
      section.append(send)
    }
  }
  if (request.withdrawal_reason) section.append(el('p', 'subtle', request.withdrawal_reason))
  return section
}

function renderTask(task) {
  const details = el('details', 'task')
  details.open = expanded.has(task.id)
  details.addEventListener('toggle', () => { if (details.open) expanded.add(task.id)
    else expanded.delete(task.id)
  })
  const summary = el('summary')
  const top = el('div', 'topline')
  top.append(el('span', `dot ${task.status}`), el('span', '', task.id), el('span', 'status', labels[task.status]))
  const title = el('div', 'title')
  const arrow = el('span', 'chevron', '›')
  arrow.setAttribute('aria-hidden', 'true')
  title.append(el('span', '', task.title), arrow)
  const meta = el('div', 'meta')
  meta.append(el('span', '', board.roles.find(r => r.id === task.owner_role)?.name || task.owner_role))
  const open = task.requests.filter(r => r.status === 'open').length
  const answered = task.requests.filter(r => r.status === 'answered').length
  if (open) meta.append(el('span', 'badge', `${open} ${open === 1 ? 'request needs' : 'requests need'} you`))
  else if (answered) meta.append(el('span', '', 'Answer awaiting acknowledgement'))
  summary.append(top, title, meta)
  const content = el('div', 'detail')
  if (task.summary) content.append(el('p', 'progress', task.summary))
  content.append(artifactList(task.artifacts))
  for (const request of pending(task)) content.append(renderRequest(request, task))
  if (!pending(task).length) content.append(el('p', 'subtle', 'No input needed.'))
  const history = task.requests.filter(r => ['acknowledged', 'withdrawn'].includes(r.status))
  if (history.length) {
    const past = el('details', 'history')
    past.append(el('summary', '', `Earlier decisions (${history.length})`))
    for (const request of history) past.append(renderRequest(request, task))
    content.append(past)
  }
  details.append(summary, content)
  return details
}

function render() {
  root.replaceChildren()
  const header = el('header')
  const heading = el('div')
  heading.append(el('div', 'eyebrow', preview ? 'CROSS-CHAT ORCHESTRATION · PREVIEW' : 'CROSS-CHAT ORCHESTRATION'), el('h1', '', 'Task inbox'))
  header.append(heading)
  if (board.projects.length) {
    const select = el('select')
    select.setAttribute('aria-label', 'Project')
    for (const project of board.projects) {
      const option = el('option', '', project.name)
      option.value = project.id
      select.append(option)
    }
    select.value = selected || ''
    select.addEventListener('change', async () => {
      selected = select.value
      expanded.clear()
      try { await refresh(true) } catch (error) { notice(error.message) }
    })
    header.append(select)
  }
  root.append(header)
  const notification = el('div', 'notice')
  notification.id = 'notice'
  notification.setAttribute('role', 'status')
  root.append(notification)
  if (!board.project) {
    root.append(el('p', 'empty', 'Start a team for this project. This chat will help you choose specialist roles and become their orchestrator.'))
    const setup = button('Set up a team', async () => {
      await sendToChat(app,
        'Use the Cross-chat Orchestration persistent-team skill to set up a team for this project, with this chat as its orchestrator. Inspect the existing project context and team records, then propose the specialist roles and communication permissions before creating or messaging specialist chats. Supply their starting instructions yourself.'
      )
      notice('Setup requested in this chat. Review the proposed team here before any specialist chats are created.')
    }, 'primary')
    setup.disabled = preview
    root.append(setup)
    if (preview) root.append(el('p', 'subtle', 'Team setup is available in the installed plugin. This preview does not send chat messages.'))
    return
  }
  const active = board.tasks.filter(t => !finished(t))
  const attention = board.tasks.filter(t => t.requests.some(r => r.status === 'open'))
  const completed = board.tasks.filter(finished)
  const filters = el('nav', 'filters')
  filters.setAttribute('aria-label', 'Task filters')
  for (const [value, label, count] of [['active', 'Active', active.length], ['input', 'Needs you', attention.length], ['completed', 'Finished', completed.length]]) {
    const tab = button(`${label} ${count}`, () => { filter = value
      render()
    })
    tab.setAttribute('aria-pressed', String(filter === value))
    filters.append(tab)
  }
  root.append(filters)
  const list = el('div')
  list.id = 'tasks'
  const tasks = filter === 'active' ? active : filter === 'input' ? attention : completed
  for (const task of tasks) list.append(renderTask(task))
  if (!tasks.length) list.append(el('p', 'empty', filter === 'input' ? 'Nothing needs your input right now.' : filter === 'completed' ? 'Completed tasks will appear here.' : 'No active tasks yet.'))
  root.append(list)
  const footer = el('footer')
  footer.append(el('span', '', preview ? 'Sample project · Changes stay in this preview' : 'Updates automatically'), button('Refresh', () => refresh(true)))
  root.append(footer)
}

async function refresh(force = false) {
  const data = await call('team_read', selected ? { project_id: selected } : {})
  if (!selected && data.projects.length) {
    selected = data.projects[0].id
    return refresh(force)
  }
  const next = JSON.stringify(data)
  if (force || next !== fingerprint) {
    board = data
    fingerprint = next
    render()
  }
  notice('')
}

async function start() {
  render()
  if (!preview) {
    app = new App({ name: 'Cross-chat Orchestration', version: '0.1.2' }, {})
    const theme = context => {
      if (context?.theme) applyDocumentTheme(context.theme)
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables)
    }
    app.onhostcontextchanged = theme
    app.ontoolresult = result => {
      if (result.structuredContent?.project?.id) selected = result.structuredContent.project.id
    }
    await app.connect()
    theme(app.getHostContext())
  }
  await refresh(true)
  setInterval(async () => {
    if (busy || document.hidden || document.activeElement?.matches('textarea, select')) return
    busy = true
    try { await refresh() } catch { notice('Could not refresh. Your last loaded tasks are still shown.') }
    finally { busy = false }
  }, 4000)
}

start().catch(error => notice(`Could not connect. ${error.message}`))
