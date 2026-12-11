// What a guest's browser may send on the realtime conversation socket: only the
// events the booking page itself sends, rebuilt field by field, so a guest
// can't override the assistant (instructions, tools, voice, response settings).
// Everything else is dropped (null).
const VARS = ["receptionist_name", "receptionist_gender", "today", "greeting"];
const AVATAR_EVENTS = new Set(["avatar.webrtc.offer", "avatar.ice_candidate", "avatar.media.ready"]);
const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);

export function guestFrame(data, isBinary) {
  if (isBinary) return null; // the page only sends JSON text
  let ev;
  try { ev = JSON.parse(data.toString()); } catch { return null; }
  switch (ev?.type) {
    case "input_audio_buffer.append": {
      const audio = str(ev.audio, 1 << 20);
      return audio === null ? null : JSON.stringify({ type: ev.type, audio });
    }
    case "session.update": {
      const given = ev.session?.assistant?.dynamic_variables ?? {};
      const dynamic_variables = { languages: "English", start_language: "English" };
      for (const k of VARS) if (typeof given[k] === "string") dynamic_variables[k] = given[k].slice(0, 500);
      return JSON.stringify({ type: ev.type, session: { assistant: { dynamic_variables } } });
    }
    case "conversation.item.create": {
      const item = ev.item ?? {};
      if (item.type === "function_call_output") {
        const callId = str(item.call_id, 200);
        const output = str(item.output, 8000);
        if (callId === null || output === null) return null;
        return JSON.stringify({ type: ev.type, item: { type: item.type, call_id: callId, output } });
      }
      if (item.type === "message" && item.role === "user") {
        const text = str(item.content?.[0]?.type === "input_text" ? item.content[0].text : null, 2000);
        if (!text) return null;
        return JSON.stringify({ type: ev.type, item: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
      }
      return null;
    }
    default:
      return AVATAR_EVENTS.has(ev?.type) ? data : null; // WebRTC signalling for the video avatar
  }
}
