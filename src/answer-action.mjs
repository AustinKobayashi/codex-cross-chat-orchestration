import { answerMessage } from './messages.mjs'

export async function sendAnswer(call, submit, ids, answer) {
  let request, sending = false
  const read = async () => {
    if (Boolean(ids.taskId) === Boolean(ids.workRequestId)) throw new Error('Select exactly one question parent.')
    const board = await call('team_read', { project_id: ids.projectId })
    const parent = ids.workRequestId
      ? board.work_requests?.find(item => item.id === ids.workRequestId)
      : board.tasks.find(item => item.id === ids.taskId)
    const current = parent?.requests.find(item => item.id === ids.requestId)
    if (!current) throw new Error('The question is unavailable. Refresh the inbox.')
    return current
  }
  try {
    request = await read()
    if (['acknowledged', 'withdrawn'].includes(request.status)) return { request }
    if (answer !== undefined) {
      request = await call('request_answer', {
        project_id: ids.projectId, request_id: ids.requestId, answer
      })
    }
    request = await read()
    if (['acknowledged', 'withdrawn'].includes(request.status)) return { request }
    if (request.status !== 'answered') throw new Error('This question has no saved answer. Refresh the inbox.')
    sending = true
    await submit(answerMessage(ids))
    return { request, submitted: true }
  } catch (error) {
    return {
      request,
      error: sending
        ? 'Answer saved. Submission not confirmed. Check this chat before retrying.'
        : error.message
    }
  }
}
