# AI assistant: answer feedback and voice input (#321, #320)

Both extend the one assistant chat (`packages/ai` `AIChat`, mounted by App's
`global-ai-panel.tsx`). Nothing here adds a second chat, store or speech path.

## Answer feedback (#321)

- Each finished answer has thumbs up and down. A thumbs down asks for reasons
  (wrong information, did not do what I asked, too slow, confusing, other) and
  an optional note; a rating can be changed later.
- `PUT /resources/assistant-feedback` (login, rate limited) stores one row per
  member and message in `AssistantFeedback` (control plane, migration `0088`):
  rating, reasons, note, the tools that ran and a **masked excerpt** of the
  rated exchange. Conversations are not stored on the server, so the excerpt is
  all Admin can read. Guest names, numbers, emails and addresses that a tool
  returned are masked before the excerpt is saved (`maskGuestDetails` in
  `@repo/common/assistant-feedback`).
- Admin, Assistant feedback (`read:assistant_feedback:any`, granted to the
  `admin` role by the migration): ratings, a helpful rate by tool, and a detail
  page that shows the masked excerpts of the same conversation.

## Voice input (#320)

- A microphone button in the chat box. It uses the browser's own speech
  recognition when it has one (the audio goes to the browser vendor, as for any
  site) and otherwise the App's speech route. Speaking fills the box with text
  for review; nothing is sent until the member sends it. English and Arabic have
  a switch next to the mic. Stop keeps what was heard.
- A browser with neither shows a clear message instead of a dead button.
- `POST /resources/assistant-speech` (login, rate limited, short clips) reads an
  audio clip with the speech model configured by `ASSISTANT_SPEECH_BASE_URL`,
  `_API_KEY`, `_MODEL` and `_DATA_REGION`. It runs only for organizations in
  that region (the cloud route is US only; a KSA organization gets the browser
  path or the message). **Audio is never stored**: the clip is read from the
  request, sent to the model and dropped; only the text comes back.
  `ASSISTANT_SPEECH_MOCK` is a local emulator, ignored unless `BASE_URL` is
  local.
- The operator phone app has no assistant, so there is no voice input there.
