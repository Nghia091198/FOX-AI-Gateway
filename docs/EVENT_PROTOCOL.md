# Event protocol
Envelope {version:1, taskId, projectId, engine, sessionId:null|string, seq, timestamp, type, data}. Sequence allocated per task, persist before broadcast. SSE id = seq for task stream; replay after Last-Event-ID, then live tail without gaps; heartbeat and bounded subscriber queue. Final response stored once. Unknown vendor events recorded only if safe, no parser crash.
| Normalized | Kiro ACP | Codex JSONL |
|---|---|---|
| run.started | runStarted | turn.started |
| session.identified | metadata.sessionId | thread.started.thread_id |
| message.delta | sessionUpdate.update.agent_message_chunk.content.text | not observed |
| message.completed | runFinished.data.finalText | item.completed agent_message.text |
| tool.started | sessionUpdate.update.tool_call | item.started command_execution |
| tool.completed / failed | tool_call_update.status | item.completed status/exit_code |
| usage.updated | metadata.meteringUsage, turnDurationMs | turn.completed.usage |
| run.completed | runFinished status success | turn.completed |
| run.cancelled / timed_out / interrupted | supervisor, not assumed from CLI | supervisor |
Kiro tool correlation toolCallId; Codex item.id. Kiro metadata may repeat; usage last snapshot array sum once (observed 3 credit entries ~0.09939); verify semantics on additional fixtures. Codex input_tokens includes cached_input_tokens; preserve raw metrics, do not claim billed dollars. Error events and Kiro tool failure not observed; fixture test simulated, label accordingly. Raw events may include paths, prompts, tool outputs and secrets; redact and truncate, raw storage default off or restricted. Do not forward raw tool output automatically to Telegram.
