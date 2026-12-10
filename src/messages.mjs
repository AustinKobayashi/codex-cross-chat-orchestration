export async function sendToChat(app, text) {
  const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] })
  if (result.isError) throw new Error('The host did not accept the message. Check this chat before retrying. Any saved answer remains recorded.')
}
