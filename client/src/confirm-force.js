// Requests the server holds back until the person confirms (over budget, duplicate days).
// Sends once; if the server asks for confirmation, shows its message and sends again with
// force. Returns null when the person says no.
export async function sendWithConfirm(send, question, confirm = window.confirm) {
  try {
    return await send(false);
  } catch (error) {
    if (!error.requiresForce) throw error;
    if (!confirm(`WARNING: ${error.message}\n\n${question}`)) return null;
    return send(true);
  }
}
