// Voice allowlist (voices.js) and the concierge shortlists built on it.
// The fixture has the shape of GET /v2/text-to-speech/voices; ids are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isAllowedVoice, voiceLanguage, normalizeVoices, sttLanguage, assistantVoicePatch, languageVoices, detectsLanguage, updateAssistantVoice, VOICE_RULE,
} from "../voices.js";
import { initConcierge, saveConcierge, getConcierge, publicConcierge } from "../concierge.js";

const RAW = [
  { id: "Telnyx.Ultra.0000-en-us", name: "Rowan - Friendly Host", label: "Warm host", language: "en-US", gender: "Female", provider: "telnyx", model_id: "Ultra", hosted: true },
  { id: "Telnyx.Ultra.0000-en-in", name: "Mira - Support Agent", label: "Calm agent", language: "en-IN", accent: "Indian", gender: "Female", provider: "telnyx", model_id: "Ultra", hosted: true },
  { id: "Telnyx.Ultra.0000-fr-fr", name: "Lucie", label: "Douce", language: "fr-FR", gender: "Female", provider: "telnyx", model_id: "Ultra", hosted: true },
  // Self-hosted by Telnyx, English (India): by language, and by accent under en-US.
  { id: "Selfhost.Pro.Tara_en-IN", name: "Tara_en-IN", label: "Pleasant", language: "en-IN", gender: "Female", provider: "selfhost", model_id: "Pro", hosted: true },
  { id: "Selfhost.Turbo.Dev_en-US", name: "Dev_en-US", label: "Modulated", language: "en-US", accent: "Indian", gender: "Male", provider: "selfhost", model_id: "Turbo", hosted: true },
  // Self-hosted, but not English (India): rejected.
  { id: "Selfhost.Pro.Ann_en-US", name: "Ann_en-US", language: "en-US", accent: "American", gender: "Female", provider: "selfhost", model_id: "Pro", hosted: true },
  { id: "Telnyx.KokoroTTS.af_test", name: "af_test", language: "en-US", gender: "Female", provider: "telnyx", model_id: "KokoroTTS", hosted: true },
  { id: "Selfhost.Pro.Hari_hi", name: "Hari_hi", language: "hi", accent: "Indian", gender: "Male", provider: "selfhost", model_id: "Pro", hosted: true },
  { id: "Telnyx.Sukhan.reader", name: "Reader", language: "ur-PK", provider: "telnyx", model_id: "Sukhan", hosted: true },
  // Not self-hosted, even in en-IN: rejected.
  { id: "azure.en-IN-TestNeural", name: "en-IN-TestNeural", language: "en-IN", gender: "Female", provider: "azure", hosted: false },
  { id: "Vendor.Max.Kabir", name: "Kabir", language: "en-IN", accent: "Indian", gender: "Male", provider: "vendor", model_id: "Max", hosted: false },
  // An Ultra-looking id without a language, and junk.
  { id: "Telnyx.Ultra.0000-nolang", name: "No language", provider: "telnyx", hosted: true },
  null,
  { name: "no id", language: "en-IN", hosted: true },
];

test("Ultra voices are allowed in any language", () => {
  assert.equal(voiceLanguage(RAW[0]), "en-us");
  assert.equal(voiceLanguage(RAW[1]), "en-in");
  assert.equal(voiceLanguage(RAW[2]), "fr-fr");
});

test("self-hosted English (India) voices are allowed, by language or by accent", () => {
  assert.equal(voiceLanguage(RAW[3]), "en-in");
  assert.equal(voiceLanguage(RAW[4]), "en-in");
});

test("every other voice is rejected", () => {
  for (const v of RAW.slice(5)) assert.equal(isAllowedVoice(v), false, JSON.stringify(v));
  assert.equal(isAllowedVoice({ id: "Telnyx.Ultra.x", language: "en-US", hosted: false }), true, "Ultra does not depend on the hosted flag");
  assert.equal(isAllowedVoice({ id: "Selfhost.Pro.x", language: "en-IN", hosted: "true" }), false, "hosted must be true, not truthy");
  assert.match(VOICE_RULE, /Ultra/);
  assert.match(VOICE_RULE, /English \(India\)/);
});

test("normalizeVoices keeps the allowed voices in the server's shape", () => {
  const list = normalizeVoices(RAW);
  assert.deepEqual(list.map((v) => v.id).sort(), [
    "Selfhost.Pro.Tara_en-IN", "Selfhost.Turbo.Dev_en-US",
    "Telnyx.Ultra.0000-en-in", "Telnyx.Ultra.0000-en-us", "Telnyx.Ultra.0000-fr-fr",
  ]);
  const tara = list.find((v) => v.id === "Selfhost.Pro.Tara_en-IN");
  assert.deepEqual(tara, {
    id: "Selfhost.Pro.Tara_en-IN", name: "Tara", label: "Pleasant", gender: "female",
    language: "en-in", lang: "en", accent: "Indian", provider: "self-hosted", model: "pro", expressive: false,
  });
  const dev = list.find((v) => v.id === "Selfhost.Turbo.Dev_en-US");
  assert.equal(dev.name, "Dev");
  assert.equal(dev.language, "en-in");
  const ultra = list.find((v) => v.id === "Telnyx.Ultra.0000-en-us");
  assert.equal(ultra.provider, "ultra");
  assert.equal(ultra.model, "ultra");
  assert.equal(ultra.expressive, true);
  assert.equal(ultra.accent, "American");
  assert.deepEqual(normalizeVoices(undefined), []);
  // Sorted by language, then name.
  assert.deepEqual(list.map((v) => v.language), [...list.map((v) => v.language)].sort());
});

test("sttLanguage follows the voice's language for the transcription model", () => {
  assert.equal(sttLanguage("en-in", "deepgram/flux"), "en");
  assert.equal(sttLanguage("fr-fr", "deepgram/flux"), "fr");
  assert.equal(sttLanguage("nl-be", "deepgram/flux"), "nl");
  assert.equal(sttLanguage("ur-pk", "deepgram/flux"), null, "Flux has no Urdu hint: keep the current one");
  assert.equal(sttLanguage("en-gb", "speechmatics/linden-1"), "en-GB");
  assert.equal(sttLanguage("en-in", "speechmatics/linden-1"), "en");
  assert.equal(sttLanguage("de-de", "soniox/stt-rt-v6"), "de");
  assert.equal(sttLanguage("it-it", "reson8/turns"), "it");
  assert.equal(sttLanguage("en-in", "some/unknown-model"), null);
  assert.equal(sttLanguage("", "deepgram/flux"), null);
  assert.equal(sttLanguage(undefined, "deepgram/flux"), null);
});

const LIVE = {
  voice_settings: { voice: "Telnyx.Ultra.0000-en-us", voice_speed: 1 },
  transcription: { model: "deepgram/flux", language: "auto", settings: { eot_threshold: 0.7, eot_timeout_ms: 2500, keyterm: "TelnyxHotel", numerals: null } },
};

test("assistantVoicePatch sets the voice and the matching speech-to-text language", () => {
  const voices = normalizeVoices(RAW);
  const tara = voices.find((v) => v.id === "Selfhost.Pro.Tara_en-IN");
  assert.deepEqual(assistantVoicePatch(LIVE, tara), {
    voice_settings: { voice: tara.id },
    transcription: { model: "deepgram/flux", language: "en", settings: { eot_threshold: 0.7, eot_timeout_ms: 2500, keyterm: "TelnyxHotel" } },
  });
  const lucie = voices.find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  assert.equal(assistantVoicePatch(LIVE, lucie).transcription.language, "fr");
});

test("assistantVoicePatch sends only what changed, or nothing", () => {
  const voices = normalizeVoices(RAW);
  const rowan = voices.find((v) => v.id === "Telnyx.Ultra.0000-en-us");
  // Same voice, transcription still on auto: only the language changes.
  assert.deepEqual(Object.keys(assistantVoicePatch(LIVE, rowan)), ["transcription"]);
  const set = { ...LIVE, transcription: { ...LIVE.transcription, language: "en" } };
  assert.equal(assistantVoicePatch(set, rowan), null);
  // A model without a matching language: the voice only.
  const other = { ...LIVE, transcription: { model: "some/unknown-model", language: "auto" } };
  const lucie = voices.find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  assert.deepEqual(assistantVoicePatch(other, lucie), { voice_settings: { voice: lucie.id } });
  // The live assistant could not be read: set the voice anyway.
  assert.deepEqual(assistantVoicePatch(null, lucie), { voice_settings: { voice: lucie.id } });
});

// Mid-call language switching: per-language voices + transcription "auto".
const OFFERED = [
  { code: "en", defaultVoice: "en-f", voices: [{ id: "en-f", gender: "female" }, { id: "en-m", gender: "male" }] },
  { code: "fr", defaultVoice: "fr-f", voices: [{ id: "fr-f", gender: "female" }, { id: "fr-m", gender: "male" }] },
  { code: "de", defaultVoice: "de-f", voices: [{ id: "de-f", gender: "female" }] },
  { code: "it", defaultVoice: null, voices: [] },
];

test("languageVoices gives one voice per offered language, same gender first", () => {
  const dev = { id: "Selfhost.Turbo.Dev_en-US", gender: "male", language: "en-in" };
  assert.deepEqual(languageVoices(OFFERED, "en", dev), [
    { language: "en", voice: "Selfhost.Turbo.Dev_en-US" },
    { language: "fr", voice: "fr-m" },
    { language: "de", voice: "de-f" }, // no male German voice: the default
  ]);
  assert.deepEqual(languageVoices(OFFERED, "fr", { id: "fr-f", gender: "female" }).map((e) => e.voice), ["en-f", "fr-f", "de-f"]);
  // One language (guests: English only), or nothing offered: no switching.
  assert.deepEqual(languageVoices(OFFERED.slice(0, 1), "en", dev), []);
  assert.deepEqual(languageVoices(undefined, "en", dev), []);
});

test("several languages: transcription auto and language_voices, so both follow the guest mid-call", () => {
  const voice = normalizeVoices(RAW).find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  const per = languageVoices(OFFERED, "fr", voice);
  // The assistant was left pinned to English by a guest call.
  const pinned = { ...LIVE, transcription: { ...LIVE.transcription, language: "en" } };
  const patch = assistantVoicePatch(pinned, voice, per);
  assert.deepEqual(patch.voice_settings, { voice: voice.id, language_voices: per });
  assert.equal(patch.transcription.language, "auto");
  assert.equal(patch.transcription.model, "deepgram/flux");
  // Already set (entries in another order, extra fields from Telnyx): nothing to send.
  const live = {
    voice_settings: { voice: voice.id, language_voices: [...per].reverse().map((e) => ({ ...e, language_boost: null })) },
    transcription: { ...LIVE.transcription, language: "auto" },
  };
  assert.equal(assistantVoicePatch(live, voice, per), null);
  // A different set of voices: only voice_settings changes.
  const other = languageVoices(OFFERED.slice(0, 2), "fr", voice);
  assert.deepEqual(assistantVoicePatch(live, voice, other), { voice_settings: { voice: voice.id, language_voices: other } });
});

test("one language or a model without detection: the voice's language, per-language voices cleared", () => {
  const voice = normalizeVoices(RAW).find((v) => v.id === "Selfhost.Pro.Tara_en-IN");
  const live = {
    voice_settings: { voice: voice.id, language_voices: [{ language: "fr", voice: "fr-f" }] },
    transcription: { ...LIVE.transcription, language: "auto" },
  };
  assert.deepEqual(assistantVoicePatch(live, voice, []), {
    voice_settings: { voice: voice.id, language_voices: [] },
    transcription: { model: "deepgram/flux", language: "en", settings: { eot_threshold: 0.7, eot_timeout_ms: 2500, keyterm: "TelnyxHotel" } },
  });
  assert.equal(detectsLanguage("speechmatics/linden-1"), false);
  const linden = { voice_settings: { voice: voice.id }, transcription: { model: "speechmatics/linden-1", language: "en" } };
  const per = languageVoices(OFFERED, "en", voice);
  assert.equal(assistantVoicePatch(linden, voice, per), null, "no auto on linden-1: keep the pinned language, no per-language voices");
  assert.equal(detectsLanguage("deepgram/flux"), true);
});

test("auto is only set on models whose language can be pinned again", () => {
  // nova-3 and parakeet-v3 detect languages, but no fixed language is documented
  // for them: setting auto would stick for later single-language and guest calls.
  for (const model of ["deepgram/nova-3", "nvidia/parakeet-v3"]) {
    assert.equal(detectsLanguage(model), false, model);
    assert.equal(sttLanguage("fr-fr", model), null, model);
  }
  const voice = normalizeVoices(RAW).find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  const nova = { voice_settings: { voice: voice.id }, transcription: { model: "deepgram/nova-3", language: "en" } };
  assert.equal(assistantVoicePatch(nova, voice, languageVoices(OFFERED, "fr", voice)), null, "no auto, no per-language voices");
  for (const model of ["deepgram/flux", "soniox/stt-rt-v5", "reson8/turns"]) {
    assert.ok(detectsLanguage(model) && sttLanguage("fr-fr", model), `${model}: auto and a fixed language`);
  }
});

test("updateAssistantVoice refuses to update blind when the live assistant is unknown", async () => {
  const voice = normalizeVoices(RAW).find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  const t = fakeTelnyx();
  await assert.rejects(updateAssistantVoice(null, voice, [], t.send), /could not be read/);
  assert.equal(t.sent.length, 0, "nothing sent: the previous call's language and per-language voices would stay live");
});

// The update itself, with a fake Telnyx: language_voices refused → one retry without it.
function fakeTelnyx(...answers) {
  const sent = [];
  return { sent, send: async (patch) => { sent.push(patch); return answers.shift() ?? { ok: true, status: 200 }; } };
}
const PINNED_EN = { ...LIVE, transcription: { ...LIVE.transcription, language: "en" } };

test("updateAssistantVoice sends one update when Telnyx accepts it", async () => {
  const voice = normalizeVoices(RAW).find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  const per = languageVoices(OFFERED, "fr", voice);
  const t = fakeTelnyx({ ok: true, status: 200 });
  const result = await updateAssistantVoice(PINNED_EN, voice, per, t.send);
  assert.equal(t.sent.length, 1);
  assert.deepEqual(t.sent[0].voice_settings.language_voices, per);
  assert.equal(result.fallback, undefined);
  assert.equal(result.patch, t.sent[0]);
  // Nothing to change: no request at all.
  const done = { voice_settings: { voice: voice.id, language_voices: per }, transcription: { ...LIVE.transcription, language: "auto" } };
  const t2 = fakeTelnyx();
  assert.deepEqual(await updateAssistantVoice(done, voice, per, t2.send), { skipped: true });
  assert.equal(t2.sent.length, 0);
});

test("language_voices refused (4xx): retry once with the voice and its language, report the fallback", async () => {
  const voice = normalizeVoices(RAW).find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  const per = languageVoices(OFFERED, "fr", voice);
  const t = fakeTelnyx({ ok: false, status: 422, text: "unknown field language_voices" }, { ok: true, status: 200 });
  const result = await updateAssistantVoice(PINNED_EN, voice, per, t.send);
  assert.equal(t.sent.length, 2);
  assert.ok(t.sent[0].voice_settings.language_voices.length > 1);
  assert.deepEqual(t.sent[1], {
    voice_settings: { voice: voice.id },
    transcription: { model: "deepgram/flux", language: "fr", settings: { eot_threshold: 0.7, eot_timeout_ms: 2500, keyterm: "TelnyxHotel" } },
  });
  assert.equal(result.patch, t.sent[1]);
  assert.equal(result.fallback.status, 422);
  assert.match(result.fallback.error, /language_voices/);
  assert.equal(result.fallback.refused, t.sent[0]);
});

test("no retry for other failures, and a failed retry throws", async () => {
  const voice = normalizeVoices(RAW).find((v) => v.id === "Telnyx.Ultra.0000-fr-fr");
  const per = languageVoices(OFFERED, "fr", voice);
  // 5xx: not a refusal of the field.
  let t = fakeTelnyx({ ok: false, status: 503, text: "busy" });
  await assert.rejects(updateAssistantVoice(PINNED_EN, voice, per, t.send), (err) => err.httpStatus === 503);
  assert.equal(t.sent.length, 1);
  // 4xx without language_voices in the update: nothing to drop.
  t = fakeTelnyx({ ok: false, status: 400, text: "bad voice" });
  await assert.rejects(updateAssistantVoice(PINNED_EN, voice, [], t.send), (err) => err.httpStatus === 400);
  assert.equal(t.sent.length, 1);
  // The retry fails too.
  t = fakeTelnyx({ ok: false, status: 422, text: "x" }, { ok: false, status: 400, text: "still bad" });
  await assert.rejects(updateAssistantVoice(PINNED_EN, voice, per, t.send), (err) => err.httpStatus === 400 && /still bad/.test(err.message));
  assert.equal(t.sent.length, 2);
});

// concierge.js on an in-memory settings table.
function fakeDb() {
  const rows = new Map();
  return {
    prepare: (sql) => ({
      bind: (...args) => ({
        all: async () => ({ results: rows.has(args[0]) ? [{ value: rows.get(args[0]) }] : [] }),
        run: async () => { if (/INSERT/i.test(sql)) rows.set(args[0], args[1]); return {}; },
      }),
    }),
  };
}

test("the admin can shortlist self-hosted English (India) voices for English", async () => {
  initConcierge(fakeDb());
  const catalog = normalizeVoices(RAW);
  const body = {
    languages: ["en", "fr"], defaultLanguage: "en",
    voices: { en: ["Telnyx.Ultra.0000-en-us", "Selfhost.Pro.Tara_en-IN", "Selfhost.Turbo.Dev_en-US"], fr: ["Telnyx.Ultra.0000-fr-fr"] },
    defaultVoice: { en: "Selfhost.Pro.Tara_en-IN" },
  };
  const saved = await saveConcierge(body, catalog);
  assert.deepEqual(saved.voices.en, body.voices.en);
  assert.equal(saved.defaultVoice.en, "Selfhost.Pro.Tara_en-IN");
  const pub = await publicConcierge(catalog);
  const en = pub.languages.find((l) => l.code === "en");
  assert.deepEqual(en.voices.map((v) => v.id), body.voices.en);
  assert.equal(en.defaultVoice, "Selfhost.Pro.Tara_en-IN");
});

test("saveConcierge still rejects every other voice", async () => {
  initConcierge(fakeDb());
  const catalog = normalizeVoices(RAW);
  const save = (voices) => saveConcierge({ languages: ["en", "fr"], defaultLanguage: "en", voices }, catalog);
  for (const id of ["Selfhost.Pro.Ann_en-US", "Telnyx.KokoroTTS.af_test", "azure.en-IN-TestNeural", "Vendor.Max.Kabir", "Selfhost.Pro.Hari_hi"]) {
    await assert.rejects(save({ en: [id], fr: ["Telnyx.Ultra.0000-fr-fr"] }), (err) => err.status === 400 && err.message.includes(id), id);
  }
  // An English (India) voice is not a French voice.
  await assert.rejects(save({ en: ["Telnyx.Ultra.0000-en-us"], fr: ["Selfhost.Pro.Tara_en-IN"] }), /Not a French voice/);
});

test("getConcierge drops stored voices that are no longer allowed", async () => {
  const db = fakeDb();
  await db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)")
    .bind("concierge", JSON.stringify({ languages: ["en"], voices: { en: ["Selfhost.Pro.Ann_en-US", "Selfhost.Pro.Tara_en-IN"] } })).run();
  initConcierge(db);
  const config = await getConcierge(normalizeVoices(RAW));
  assert.deepEqual(config.voices.en, ["Selfhost.Pro.Tara_en-IN"]);
  // Defaults (nothing stored for French) are Ultra first.
  assert.deepEqual(config.voices.fr, ["Telnyx.Ultra.0000-fr-fr"]);
});
