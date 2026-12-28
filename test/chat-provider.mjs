// Loopback-only OpenAI-compatible responses for the OpenCode integration fixtures.
export function respond(res, model, stream, call, content) {
  const fields = { id: "chatcmpl-test", created: Math.floor(Date.now() / 1000), model }
  const usage = { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 }
  const message = call ? { role: "assistant", tool_calls: [call] } : { role: "assistant", content }
  const finish = call ? "tool_calls" : "stop"
  if (!stream) {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ...fields, object: "chat.completion", choices: [{ index: 0, message, finish_reason: finish }], usage }))
    return
  }
  res.writeHead(200, { "content-type": "text/event-stream" })
  for (const [delta, finish_reason] of [[message, null], [{}, finish]]) {
    const chunk = { ...fields, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] }
    res.write("data: " + JSON.stringify(finish_reason ? { ...chunk, usage } : chunk) + "\n\n")
  }
  res.end("data: [DONE]\n\n")
}
