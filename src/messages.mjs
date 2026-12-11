export async function sendToChat(app, text) {
  const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] })
  if (result.isError) throw new Error('The host did not accept the message. Check this chat before retrying. Any saved answer remains recorded.')
}

export function answerMessage({ projectId, taskId, workRequestId, requestId }) {
  const kind = workRequestId ? 'topic' : 'task'
  const owner = workRequestId ? 'current orchestrator as this topic question\'s owner' : 'current task owner'
  return `Handle the saved answer for request ${requestId} on ${kind} ${workRequestId || taskId} in project ${projectId}. Read team_read first and use the recorded answer. Resolve this chat's identity, the ${owner} and the orchestrator from the current roster.
If you are the owner, record receipt and the next action on the existing ${kind}, acknowledge with request_acknowledge, and report receipt to the orchestrator. Later report the actual result or blocker. If you are also the orchestrator, no self-message is needed.
If you are the orchestrator but not the owner, route these IDs to the current owner through authorized native messaging and yield. Do not acknowledge for the owner. Other specialists route through the orchestrator. Report unavailable routing or permission instead of inventing it.
This may be a retry. If already acknowledged, reconcile the existing ${kind} and any missing report without repeating the answer-triggered work. If prior dispatch is uncertain, check the ${kind} and at most one immediate native chat status/history snapshot before resending. Receipt and result reports are informational, not instructions to forward the answer again.
Submission is not owner acknowledgement or ${kind} completion. Normal coordination turns can recover saved answers through team_read with the sidebar closed. Do not wait for the panel to reopen or claim automatic idle wakeup.`
}
