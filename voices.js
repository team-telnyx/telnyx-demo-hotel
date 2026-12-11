// Which Telnyx voices the concierge may use, read from the Telnyx voices list
// (GET /v2/text-to-speech/voices). No network of its own: the one function
// that updates the assistant (updateAssistantVoice) is handed the request.
//
// Allowed:
// - Telnyx Ultra voices (id "Telnyx.Ultra.…"), any language, expressive mode;
// - voices self-hosted by Telnyx (`hosted: true` in the list) that speak
//   English (India): language "en-IN", or an English voice whose `accent` is
//   Indian (the list files some of them under "en-US").
// Every other voice is rejected.

export const VOICE_RULE = "voice must be a Telnyx Ultra voice or a self-hosted English (India) voice";

// Shown next to a voice's language in the admin and the call log.
export const ACCENTS = {
  "en-us": "American", "en-gb": "British", "en-au": "Australian", "en-ie": "Irish",
  "en-in": "Indian", "en-za": "South African", "en-ca": "Canadian",
  "fr-fr": "France", "fr-ca": "Canada", "es-es": "España", "es-mx": "México", "es-co": "Colombia",
  "de-de": "Deutschland", "de-at": "Österreich", "de-ch": "Schweiz", "nl-nl": "Nederland", "nl-be": "België",
};

const ULTRA = "Telnyx.Ultra.";
const SELF_HOSTED_LANGUAGES = ["en-in"];

export const isUltra = (v) => typeof v?.id === "string" && v.id.startsWith(ULTRA);
export const isSelfHosted = (v) => v?.hosted === true;

// The language a voice is offered in, or null when the concierge may not use it.
export function voiceLanguage(v) {
  if (typeof v?.id !== "string" || typeof v.language !== "string" || !v.language) return null;
  const language = v.language.toLowerCase();
  if (isUltra(v)) return language;
  if (!isSelfHosted(v)) return null;
  const regional = /^en(-|$)/.test(language) && /india/i.test(String(v.accent || "")) ? "en-in" : language;
  return SELF_HOSTED_LANGUAGES.includes(regional) ? regional : null;
}

export const isAllowedVoice = (v) => voiceLanguage(v) !== null;

// The raw list → the voices the concierge may use, in the shape the server,
// the admin page and the call log use.
export function normalizeVoices(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((v) => {
      const language = voiceLanguage(v);
      if (!language) return null;
      const ultra = isUltra(v);
      return {
        id: v.id,
        // Some self-hosted names carry their locale ("Anaya_en-US"): not for guests.
        name: String(v.name || v.id).replace(/_[a-z]{2}(-[A-Za-z]{2})?$/, ""),
        label: v.label || "",
        gender: String(v.gender || "").toLowerCase(),
        language,
        lang: language.slice(0, 2),
        accent: ACCENTS[language] || v.accent || "",
        provider: ultra ? "ultra" : "self-hosted",
        model: ultra ? "ultra" : String(v.model_id || "").toLowerCase(),
        // Expressive mode (emotion tags) works with Telnyx Ultra voices only.
        expressive: ultra,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.language.localeCompare(b.language) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

// Speech-to-text language hint per transcription model, as the Telnyx
// assistant API documents it (transcription.language). A model missing here
// keeps whatever language it has.
const STT_LANGUAGES = {
  "deepgram/flux": ["en", "es", "fr", "de", "hi", "ru", "pt", "ja", "it", "nl"],
  "reson8/turns": ["nl", "en", "fr", "fy", "de", "it", "pl", "pt", "es", "sv"],
  "speechmatics/linden-1": { regional: ["en-us", "en-gb", "en-au"] },
  "humain/realtime": ["ar", "en"],
  "cohere/ar-stt": ["ar", "en"],
  "soniox/stt-rt-v4": "iso",
  "soniox/stt-rt-v5": "iso",
  "soniox/stt-rt-v6": "iso",
};
const REGION_CASE = (tag) => tag.replace(/-([a-z]{2})$/, (_, r) => `-${r.toUpperCase()}`);

// The transcription language that matches a voice's language ("en-in", "fr"…)
// for a model, or null when the model has no matching value (keep the current one).
export function sttLanguage(language, model) {
  const tag = String(language || "").toLowerCase();
  const base = tag.slice(0, 2);
  if (!/^[a-z]{2}$/.test(base)) return null;
  const supported = STT_LANGUAGES[model];
  if (!supported) return null;
  if (supported === "iso") return base;
  if (supported.regional) return supported.regional.includes(tag) ? REGION_CASE(tag) : base;
  return supported.includes(base) ? base : null;
}

// Models whose transcription.language takes "auto": the language is detected
// during the call (for deepgram/flux, Telnyx language detection moves the
// language hint), which per-language voice switching needs. Only models that
// also have documented fixed languages (STT_LANGUAGES), so a later
// single-language or guest call can pin the language again.
const AUTO_MODELS = new Set(["deepgram/flux", "soniox/stt-rt-v4", "soniox/stt-rt-v5", "soniox/stt-rt-v6", "reson8/turns"]);
export const detectsLanguage = (model) => AUTO_MODELS.has(model);

// voice_settings.language_voices for a call: one voice per offered language
// ([{ language: "fr", voice: "<id>" }], two-letter codes), so when Telnyx
// detects that the guest switched language mid-call, the assistant answers in
// a voice of that language. The guest's own voice for the language they picked;
// for the others, a shortlisted voice of the same gender, or that language's
// default. Empty with a single language: there is nothing to switch to.
// `languages` is publicConcierge().languages ({ code, defaultVoice, voices }).
export function languageVoices(languages, startLang, voice) {
  if (!Array.isArray(languages) || languages.length < 2) return [];
  return languages.map((l) => {
    if (l.code === startLang) return { language: l.code, voice: voice.id };
    const list = l.voices || [];
    const same = voice.gender && list.find((v) => v.gender === voice.gender);
    const id = same?.id || (list.some((v) => v.id === l.defaultVoice) ? l.defaultVoice : list[0]?.id);
    return id ? { language: l.code, voice: id } : null;
  }).filter(Boolean);
}

const voicesKey = (list) => (Array.isArray(list) ? list : [])
  .map((e) => `${e?.language}=${e?.voice}`).sort().join(",");

// What to send to the assistant (POST /v2/ai/assistants/{id}) before a call,
// or null when it already matches. `current` is the live assistant
// ({ voice_settings, transcription }); `perLanguage` comes from languageVoices().
// - voice: the guest's voice;
// - several languages and a detecting model: transcription language "auto" and
//   voice_settings.language_voices, so speech-to-text and voice follow the
//   guest when they change language mid-call (a call can't be reconfigured
//   from outside once it started);
// - otherwise: the transcription language that matches the voice (sttLanguage)
//   and no per-language voices.
// The transcription is re-sent whole so no setting is lost.
export function assistantVoicePatch(current, voice, perLanguage = []) {
  const patch = {};
  const transcription = current?.transcription;
  const switching = perLanguage.length > 1 && detectsLanguage(transcription?.model);
  const wantVoices = switching ? perLanguage : [];
  const liveVoices = current?.voice_settings?.language_voices;
  const voicesChanged = voicesKey(wantVoices) !== voicesKey(liveVoices);
  if (current?.voice_settings?.voice !== voice.id || voicesChanged) {
    patch.voice_settings = { voice: voice.id };
    if (voicesChanged) patch.voice_settings.language_voices = wantVoices;
  }
  const language = transcription && (switching ? "auto" : sttLanguage(voice.language, transcription.model));
  if (language && language !== transcription.language) {
    const settings = Object.fromEntries(Object.entries(transcription.settings || {}).filter(([, v]) => v != null));
    patch.transcription = { model: transcription.model, language, settings };
  }
  return Object.keys(patch).length ? patch : null;
}

// Applies assistantVoicePatch() with `send(patch)` → { ok, status, text }.
// voice_settings.language_voices is documented but not in every API schema:
// if Telnyx refuses an update that carries it (4xx), retry once with the voice
// and the language matching it (no per-language voices), and report it as
// `fallback` so the call log shows it. Any other failure throws (httpStatus).
export async function updateAssistantVoice(current, voice, perLanguage, send) {
  // Without the live settings the patch can't reset the previous call's
  // speech-to-text language and per-language voices: refuse rather than guess.
  if (!current) throw Object.assign(new Error("the live assistant could not be read, so its speech-to-text settings are unknown"), { httpStatus: null });
  const patch = assistantVoicePatch(current, voice, perLanguage);
  if (!patch) return { skipped: true };
  const fail = (r) => Object.assign(new Error(`assistant update ${r.status}: ${r.text || ""}`.trim()), { httpStatus: r.status });
  const first = await send(patch);
  if (first.ok) return { status: first.status, patch };
  if (!(first.status >= 400 && first.status < 500 && patch.voice_settings?.language_voices?.length)) throw fail(first);
  const fallback = { status: first.status, error: String(first.text || "").slice(0, 500), refused: patch };
  const pinned = assistantVoicePatch(current, voice, []);
  if (!pinned) return { skipped: true, fallback };
  const second = await send(pinned);
  if (!second.ok) throw fail(second);
  return { status: second.status, patch: pinned, fallback };
}
