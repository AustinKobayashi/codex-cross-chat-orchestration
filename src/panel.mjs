import { App, applyDocumentTheme, applyHostStyleVariables, applyHostFonts } from '@modelcontextprotocol/ext-apps'
import { sendToChat } from './messages.mjs'
import { sendAnswer } from './answer-action.mjs'

const root = document.querySelector('#app')
const preview = window.top === window.self
let app, board = { projects: [] }, selected, filter = 'active', fingerprint, busy = false, message = ''
let view = 'work', prFilter = 'prep'
const expanded = new Map()
const drafts = new Map()
const sent = new Set()
const sending = new Set()
const sendErrors = new Map()
const finished = item => ['completed', 'cancelled'].includes(item.status)
const pending = task => task.requests.filter(r => ['open', 'answered'].includes(r.status)).sort((a, b) => Number(a.status === 'answered') - Number(b.status === 'answered'))
const inputPriority = task => task.requests.some(r => r.status === 'open') ? 0 : task.requests.some(r => r.status === 'answered') ? 1 : 2
const questionFirst = tasks => tasks.toSorted((a, b) => inputPriority(a) - inputPriority(b))
const labels = { submitted: 'Queued', accepted: 'Accepted', working: 'In progress', blocked: 'Blocked', review: 'In review', completed: 'Completed', cancelled: 'Cancelled' }
const owner = task => board.roles.find(r => r.id === task.owner_role)?.name || task.owner_role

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
    const restoreFocus = document.activeElement === node
    node.disabled = true
    try { await action() } catch (error) { notice(error.message) }
    finally { node.disabled = false
      if (restoreFocus && document.activeElement === document.body) document.getElementById(node.id)?.focus({ preventScroll: true })
    }
  })
  return node
}

function notice(text) {
  message = text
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

function status(text, tone = 'neutral') {
  const node = el('span', `status ${tone}`)
  const dot = el('span', 'dot')
  dot.setAttribute('aria-hidden', 'true')
  node.append(dot, el('span', '', text))
  return node
}

function disclosure(id, className, initiallyOpen = false) {
  const details = el('details', className)
  details.open = expanded.get(id) ?? initiallyOpen
  details.addEventListener('toggle', () => {
    if (details.isConnected) expanded.set(id, details.open)
  })
  const summary = el('summary')
  summary.id = `toggle-${id}`
  const arrow = el('span', 'chevron')
  arrow.setAttribute('aria-hidden', 'true')
  summary.append(arrow)
  details.append(summary)
  return { details, summary }
}

function attention(tasks, showOwners = true) {
  const node = el('div', 'attention')
  for (const [state, tone] of [['open', 'amber'], ['answered', 'blue']]) {
    const relevant = tasks.filter(t => t.requests.some(r => r.status === state))
    const count = relevant.reduce((sum, t) => sum + t.requests.filter(r => r.status === state).length, 0)
    if (!count) continue
    const label = state === 'open' ? `${count} ${count === 1 ? 'question needs' : 'questions need'} you` : `${count} ${count === 1 ? 'answer' : 'answers'} awaiting acknowledgement`
    node.append(status(showOwners ? `${label} · ${[...new Set(relevant.map(owner))].join(', ')}` : label, tone))
  }
  return node
}

async function submitAnswer(task, request, answer) {
  if (sending.size || sent.has(request.id)) return
  const projectId = selected
  sending.add(request.id)
  sendErrors.delete(request.id)
  notice('')
  busy = true
  render()
  try {
    const result = await sendAnswer(call, async text => {
      if (preview) throw new Error('Chat submission is unavailable in this preview.')
      await sendToChat(app, text)
    }, { projectId, taskId: task.id, requestId: request.id }, answer)
    if (result.request) {
      Object.assign(request, result.request)
      if (answer !== undefined && request.answer === answer) drafts.delete(request.id)
    }
    if (result.submitted) sent.add(request.id)
    if (result.error) sendErrors.set(request.id, result.error)
    if (projectId === selected) {
      notice(result.error || (result.submitted
        ? 'Submitted to this chat. Owner acknowledgement is still pending.'
        : 'The question changed. Its current state is shown below.'))
      try { await refresh(true) }
      catch { notice(`${message} Could not refresh. Use Refresh to check the saved state.`) }
    }
  } finally {
    sending.delete(request.id)
    busy = false
    render()
    if (projectId === selected && document.activeElement === document.body) {
      document.getElementById(drafts.has(request.id) ? `answer-${request.id}` : `request-${request.id}`)?.focus()
    }
  }
}

function renderRequest(request, task) {
  const section = el('section', 'question')
  section.id = `request-${request.id}`
  section.tabIndex = -1
  const title = el('h3', '', request.question)
  title.id = `question-${request.id}`
  section.setAttribute('aria-labelledby', title.id)
  section.append(title)
  if (request.context) section.append(el('p', 'subtle', request.context))
  if (request.blocking && request.status === 'open') section.append(status('Input needed for part of this task', 'amber'))
  section.append(artifactList(request.artifacts))
  if (sendErrors.has(request.id)) {
    const error = el('p', 'subtle', sendErrors.get(request.id))
    error.setAttribute('role', 'alert')
    section.append(error)
  }
  if (request.status === 'open') {
    const form = el('form')
    if (request.choices.length) {
      const choices = el('div', 'choices')
      for (const [index, choice] of request.choices.entries()) {
        const option = button(choice, () => {
          input.value = choice
          drafts.set(request.id, choice)
          input.focus()
        })
        option.id = `choice-${request.id}-${index}`
        option.disabled = sending.has(request.id)
        choices.append(option)
      }
      form.append(choices)
    }
    const composer = el('div', 'composer')
    const label = el('label', 'visually-hidden', `Reply to ${owner(task)}: ${request.question}`)
    const input = el('textarea')
    input.id = `answer-${request.id}`
    input.maxLength = 12000
    input.required = true
    input.disabled = sending.has(request.id)
    input.placeholder = `Reply to ${owner(task)}...`
    input.value = drafts.get(request.id) || ''
    label.htmlFor = input.id
    input.addEventListener('input', () => drafts.set(request.id, input.value))
    const submit = el('button', 'primary', sending.has(request.id) ? 'Sending...' : 'Send answer')
    submit.id = `save-${request.id}`
    submit.type = 'submit'
    submit.disabled = sending.size > 0
    const actions = el('div', 'composer-actions')
    actions.append(el('span', 'subtle', 'Saves your answer and submits to this chat'), submit)
    composer.append(label, input, actions)
    form.append(composer)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (!input.value.trim()) {
        notice('Enter an answer before sending.')
        input.focus()
        return
      }
      await submitAnswer(task, request, input.value)
    })
    section.append(form)
  } else {
    section.append(status(request.status === 'answered' ? `${sent.has(request.id) ? 'Submitted to this chat' : 'Saved'} · Awaiting acknowledgement from ${owner(task)}` : request.status === 'acknowledged' ? 'Acknowledged' : 'Withdrawn', request.status === 'answered' ? 'blue' : 'neutral'))
    if (request.answer) section.append(el('p', 'answer', request.answer))
    if (request.status === 'answered') {
      section.append(el('p', 'subtle', preview ? 'Saved in the preview. Chat delivery is available in the installed plugin.' : sent.has(request.id)
        ? 'This chat can handle or route the saved answer with the sidebar closed.'
        : 'Check this chat before retrying. A saved answer may already have been submitted.'))
      const send = button(sent.has(request.id) ? 'Submitted to this chat' : sending.has(request.id) ? 'Sending...' : 'Retry send', () => submitAnswer(task, request))
      send.id = `send-${request.id}`
      send.disabled = preview || sent.has(request.id) || sending.size > 0
      section.append(send)
    }
  }
  if (request.withdrawal_reason) section.append(el('p', 'subtle', request.withdrawal_reason))
  return section
}

function renderBackground(item, prefix = '') {
  if (!item.summary && !item.artifacts.length) return null
  const { details, summary } = disclosure(`${prefix}details-${item.id}`, 'history')
  summary.append(el('span', '', 'Details'))
  if (item.summary) details.append(el('p', 'progress', item.summary))
  details.append(artifactList(item.artifacts))
  return details
}

function nextAction(item) {
  if (!item.next_actor || !item.next_action) return null
  const actor = board.roles.find(role => role.id === item.next_actor)?.name || item.next_actor
  const line = el('div', 'next-action')
  line.append(el('p', '', `Next · ${actor} · ${item.next_action}`))
  const updated = new Date(item.updated_at)
  if (!Number.isNaN(updated.getTime())) {
    const time = el('time', 'subtle', `Updated ${updated.toLocaleString()}`)
    time.dateTime = item.updated_at
    line.append(time)
  }
  return line
}

function renderTask(task) {
  const { details, summary } = disclosure(task.id, 'task', pending(task).length > 0)
  const title = el('div', 'task-heading')
  title.append(el('span', 'task-title', task.title))
  const byline = el('div', 'byline')
  byline.append(el('span', 'owner', owner(task)), el('span', 'identifier', task.id))
  title.append(byline)
  const open = task.requests.some(r => r.status === 'open')
  const answered = task.requests.some(r => r.status === 'answered')
  const tone = open ? 'amber' : answered || ['working', 'review'].includes(task.status) ? 'blue' : task.status === 'completed' ? 'green' : 'neutral'
  summary.append(title, status(open ? 'Needs your input' : answered ? 'Awaiting acknowledgement' : labels[task.status], tone))
  const alerts = attention([task], false)
  if (alerts.childElementCount) title.append(alerts)
  const next = nextAction(task)
  if (next) summary.append(next)
  const content = el('div', 'task-detail')
  for (const request of pending(task)) content.append(renderRequest(request, task))
  const background = renderBackground(task)
  if (background) content.append(background)
  const history = task.requests.filter(r => ['acknowledged', 'withdrawn'].includes(r.status))
  if (history.length) {
    const past = disclosure(`history-${task.id}`, 'history')
    past.summary.append(el('span', '', `Earlier decisions (${history.length})`))
    for (const request of history) past.details.append(renderRequest(request, task))
    content.append(past.details)
  }
  details.append(content)
  return details
}

function renderWorkRequest(work, tasks) {
  const { details, summary } = disclosure(work.id, 'work-request', tasks.some(t => pending(t).length))
  const heading = el('div', 'work-heading')
  heading.append(el('span', 'work-title', work.title))
  const meta = el('div', 'work-meta')
  const label = work.status === 'review' ? 'Confirming outcome' : work.status === 'completed' ? 'Delivered' : labels[work.status]
  const tone = work.status === 'completed' ? 'green' : ['working', 'review'].includes(work.status) ? 'blue' : 'neutral'
  meta.append(status(label, tone), el('span', '', `${tasks.filter(t => t.status === 'completed').length} of ${tasks.length} tasks completed`))
  const cancelled = tasks.filter(t => t.status === 'cancelled').length
  if (cancelled) meta.append(el('span', '', `${cancelled} cancelled`))
  heading.append(meta)
  const alerts = attention(tasks)
  const orchestrator = board.roles.find(r => r.kind === 'orchestrator')?.name || 'Orchestrator'
  if (!alerts.childElementCount && !finished(work) && work.status !== 'review' && tasks.length && tasks.every(finished)) alerts.append(status('Outcome not yet confirmed', 'blue'))
  heading.append(alerts)
  const next = nextAction(work)
  if (next) heading.append(next)
  summary.append(heading)
  const children = el('div', 'tasks')
  for (const task of questionFirst(tasks)) children.append(renderTask(task))
  if (!tasks.length) children.append(el('p', 'subtle', 'No tasks assigned yet.'))
  const background = renderBackground(work)
  if (background) children.append(background)
  const footer = el('div', 'work-footer', `Coordinated by ${orchestrator}`)
  details.append(children, footer)
  return details
}

const prGroup = plan => !plan.observation ? 'prep' : plan.observation.state === 'open' ? 'open' : 'history'
const roleName = id => board.roles.find(role => role.id === id)?.name || id
const prDecision = work => work.pr_required === true ? 'PR expected' : work.pr_required === false ? 'No PR needed' : 'PR decision not made'

function planTopics(plan) {
  const taskTopics = board.tasks.filter(task => plan.task_ids.includes(task.id)).map(task => task.work_request_id)
  return (board.work_requests || []).filter(work => plan.work_request_ids.includes(work.id) || taskTopics.includes(work.id))
}

function renderPlan(plan) {
  const card = el('section', 'pr-card')
  card.id = `plan-${plan.id}`
  card.append(el('h2', '', plan.title), el('p', 'byline', `${plan.id} · ${plan.repository} → ${plan.base_branch}`))
  const ready = plan.prepared_head && plan.ready_head === plan.prepared_head
  card.append(status(ready ? 'Prepared head ready' : plan.prepared_head ? 'Prepared head not ready' : 'No prepared head', ready ? 'green' : 'neutral'))
  card.append(el('p', 'pr-scope', plan.scope.length > 160 ? `${plan.scope.slice(0, 157)}...` : plan.scope))
  card.append(el('p', 'byline', plan.publisher_role ? `Publisher · ${roleName(plan.publisher_role)}` : 'Publisher not assigned'))
  if (plan.reported_url) {
    const report = el('div', 'pr-report')
    report.append(artifactList([{ label: 'Reported PR URL', location: plan.reported_url }]))
    report.append(el('p', 'subtle', `Reported by ${roleName(plan.reported_by)} · ${plan.reported_at}`))
    report.append(el('p', 'subtle', plan.reported_authorized ? 'Stored delegate and head readiness matched at report time. This is not verified publication authority.' : 'Publication authorization unverified at report time.'))
    if (!plan.observation) report.append(status('GitHub state not observed', 'neutral'))
    card.append(report)
  }
  if (plan.observation) {
    const observed = plan.observation
    const facts = el('div', 'pr-observation')
    facts.append(status(`Observed ${observed.draft ? 'draft ' : ''}${observed.state}`, observed.state === 'merged' ? 'green' : observed.state === 'open' ? 'blue' : 'neutral'))
    facts.append(artifactList([{ label: 'Observed PR', location: observed.url }]))
    facts.append(el('p', 'subtle', `${observed.source} · ${observed.observed_at}`), el('p', 'subtle', `Recorded by ${roleName(plan.observed_by)}. Snapshot only.`))
    card.append(facts)
  }
  const topics = planTopics(plan)
  for (const work of topics) card.append(el('p', 'pr-topic subtle', `${work.id} · ${work.title} · ${prDecision(work)}`))
  const tasks = board.tasks.filter(task => plan.task_ids.includes(task.id))
  const contributors = el('div', 'pr-contributors')
  for (const task of tasks) {
    const row = el('div', 'pr-contribution')
    row.append(el('p', '', task.title), el('p', 'byline', `${task.id} · ${owner(task)} · ${labels[task.status]}`))
    contributors.append(row)
  }
  if (tasks.length) card.append(el('h3', 'pr-section-title', 'Contributing tasks'), contributors)
  const background = disclosure(`pr-details-${plan.id}`, 'history pr-details')
  background.summary.append(el('span', '', 'Details'))
  background.details.append(el('p', 'progress', plan.scope))
  background.details.append(el('p', 'subtle', `Prepared head · ${plan.prepared_head || 'Not set'}`), el('p', 'subtle', `Ready head · ${plan.ready_head || 'Not set'}`))
  if (plan.reported_url) background.details.append(el('p', 'subtle', `Head at first report · ${plan.reported_head || 'Not set'}`))
  if (plan.observation) {
    background.details.append(el('p', 'subtle', `Observed head · ${plan.observation.head_sha}`), el('p', 'subtle', `Observed base · ${plan.observation.base_branch} · ${plan.observation.base_sha}`))
  }
  for (const task of tasks) {
    const evidence = renderBackground(task, `${plan.id}-`)
    if (evidence) {
      const section = el('div', 'pr-task-evidence')
      section.append(el('p', 'byline', `${task.id} · ${task.title}`), evidence)
      background.details.append(section)
    }
  }
  card.append(background.details)
  return card
}

function renderPullRequests() {
  const plans = board.pull_requests || []
  const filters = el('nav', 'filters')
  filters.setAttribute('aria-label', 'Pull request filters')
  for (const [value, label] of [['prep', 'Prep'], ['open', 'Open'], ['history', 'History']]) {
    const tab = button(`${label} ${plans.filter(plan => prGroup(plan) === value).length}`, () => { prFilter = value
      render()
    })
    tab.id = `pr-filter-${value}`
    tab.setAttribute('aria-pressed', String(prFilter === value))
    filters.append(tab)
  }
  root.append(filters)
  const list = el('div')
  list.id = 'pull-requests'
  for (const plan of plans.filter(plan => prGroup(plan) === prFilter)) list.append(renderPlan(plan))
  if (prFilter === 'prep') {
    const decisions = (board.work_requests || []).filter(work => {
      const linked = plans.some(plan => planTopics(plan).some(topic => topic.id === work.id))
      return !linked || work.pr_required === false
    })
    if (decisions.length) {
      const section = el('section', 'pr-card')
      section.append(el('h2', '', 'Topic delivery decisions'))
      for (const work of decisions) {
        const linked = plans.filter(plan => planTopics(plan).some(topic => topic.id === work.id))
        const row = el('div', 'pr-decision')
        row.append(el('p', '', work.title), el('p', 'byline', `${work.id} · ${prDecision(work)}`), el('p', 'subtle', linked.length ? `Linked plans: ${linked.map(plan => plan.id).join(', ')}` : 'No linked PR plan'))
        section.append(row)
      }
      list.append(section)
    }
  }
  if (!list.childElementCount) list.append(el('p', 'empty', prFilter === 'prep' ? 'No PR preparation recorded.' : prFilter === 'open' ? 'No PRs observed open.' : 'No PRs observed closed or merged.'))
  root.append(list)
}

function render() {
  const focused = document.activeElement
  const focusId = focused?.id
  const selection = focused?.tagName === 'TEXTAREA' ? [focused.selectionStart, focused.selectionEnd] : null
  root.replaceChildren()
  const header = el('header')
  const heading = el('div')
  heading.append(el('h1', '', view === 'prs' ? 'Pull requests' : 'Work requests'), el('p', 'byline', preview ? 'Cross-chat Orchestration · Preview' : 'Cross-chat Orchestration'))
  header.append(heading)
  if (board.projects.length) {
    const select = el('select')
    select.id = 'project'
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
      notice('')
      try { await refresh(true) } catch (error) { notice(error.message) }
    })
    header.append(select)
  }
  root.append(header)
  const notification = el('div', 'notice', message)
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
  const navigation = el('nav', 'filters view-tabs')
  navigation.setAttribute('aria-label', 'Inbox views')
  for (const [value, label] of [['work', 'Work requests'], ['prs', 'PRs']]) {
    const tab = button(label, () => { view = value
      render()
    })
    tab.id = `view-${value}`
    tab.setAttribute('aria-pressed', String(view === value))
    navigation.append(tab)
  }
  root.append(navigation)
  if (view === 'prs') renderPullRequests()
  else {
  const groups = (board.work_requests || []).map(work => ({ work, tasks: board.tasks.filter(t => t.work_request_id === work.id) }))
  const ungrouped = board.tasks.filter(t => !t.work_request_id)
  const matches = (item, tasks, mode) => mode === 'input' ? tasks.some(t => t.requests.some(r => r.status === 'open')) : mode === 'completed' ? finished(item) : !finished(item)
  const filters = el('nav', 'filters')
  filters.setAttribute('aria-label', 'Work request filters')
  for (const [value, label] of [['active', 'Active'], ['input', 'Needs you'], ['completed', 'Finished']]) {
    const count = groups.filter(g => matches(g.work, g.tasks, value)).length + ungrouped.filter(t => matches(t, [t], value)).length
    const tab = button(`${label} ${count}`, () => { filter = value
      render()
    })
    tab.id = `filter-${value}`
    tab.setAttribute('aria-pressed', String(filter === value))
    filters.append(tab)
  }
  root.append(filters)
  const list = el('div')
  list.id = 'work-requests'
  for (const group of groups.filter(g => matches(g.work, g.tasks, filter))) list.append(renderWorkRequest(group.work, group.tasks))
  const loose = ungrouped.filter(t => matches(t, [t], filter))
  if (loose.length) {
    const section = el('section', 'ungrouped')
    section.append(el('h2', '', 'Ungrouped tasks'))
    for (const task of questionFirst(loose)) section.append(renderTask(task))
    list.append(section)
  }
  if (!list.childElementCount) list.append(el('p', 'empty', filter === 'input' ? 'Nothing needs your input right now.' : filter === 'completed' ? 'Finished work requests and tasks will appear here.' : 'No active work requests or tasks yet.'))
  root.append(list)
  }
  const footer = el('footer')
  const refreshButton = button('Refresh', () => refresh(true))
  refreshButton.id = 'refresh'
  footer.append(el('span', '', preview ? 'Sample project · Changes stay in this preview' : 'Updates automatically'), refreshButton)
  root.append(footer)
  if (focusId) {
    const replacement = document.getElementById(focusId)
    replacement?.focus({ preventScroll: true })
    if (replacement && selection) replacement.setSelectionRange(...selection)
  }
}

async function refresh(force = false) {
  const projectId = selected
  const data = await call('team_read', projectId ? { project_id: projectId } : {})
  if (projectId !== selected) return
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
}

async function start() {
  render()
  if (!preview) {
    app = new App({ name: 'Cross-chat Orchestration', version: '0.1.4' }, {})
    const theme = context => {
      if (context?.theme) applyDocumentTheme(context.theme)
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables)
      if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts)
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
    if (busy || sending.size || document.hidden || document.activeElement?.matches('textarea, select')) return
    busy = true
    try { await refresh() } catch { notice('Could not refresh. Your last loaded work is still shown.') }
    finally { busy = false }
  }, 4000)
}

start().catch(error => notice(`Could not connect. ${error.message}`))
