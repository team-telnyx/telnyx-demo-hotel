// Regression tests for correctness fixes: pure functions and modules on a
// throwaway local database, with fetch stubbed so nothing reaches Telnyx. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mod = (file) => import(pathToFileURL(path.join(ROOT, file)).href);

// Always the local SQLite engine, in a temp dir.
for (const k of ["SQLDB_ID", "TELNYXHOTEL_SQLDB_ID", "K_SERVICE", "TELNYX_RUNTIME_BINDINGS"]) delete process.env[k];
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "telnyxhotel-correctness-"));
const { openDb } = await mod("db.js");
const { db } = await openDb(process.env.DATA_DIR);
const email = await mod("email.js");
const sms = await mod("sms.js");
const contacts = await mod("contacts.js");
const recap = await mod("recap.js");
email.initEmail(db, { apiKey: "KEY_TEST" });
sms.initSms(db, { apiKey: "KEY_TEST" });
contacts.initContacts(db);
await mod("public/lang.js");
await mod("public/i18n.js");
const { Booking, LangDetect, I18N } = globalThis;

// A bookable stay a few weeks ahead, with an available room.
function futureBooking(extra = {}) {
  const d = new Date(); d.setDate(d.getDate() + 40);
  const e = new Date(d); e.setDate(e.getDate() + 2);
  const stay = { hotel: Object.keys(Booking.HOTELS)[0], check_in: Booking.toISO(d), check_out: Booking.toISO(e), adults: 2, children: 0 };
  const room = Booking.checkAvailability(stay).rooms.find((r) => r.available);
  return { ...stay, room_type: room.room_type, guest_name: "Alex Example", email: "alex@example.com", ...extra };
}

// Stubs fetch for the length of fn; returns the requests made.
async function withFetch(handler, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const body = handler(String(url), init);
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try { await fn(calls); } finally { globalThis.fetch = real; }
  return calls;
}

// ---------------------------------------------------------------------------
// recap.js, sms.js, contacts.js
// ---------------------------------------------------------------------------
test("recap and SMS fall back to English for a language key that is an Object.prototype name", () => {
  const booking = futureBooking();
  for (const lang of ["toString", "constructor", "__proto__", "hasOwnProperty"]) {
    const text = recap.buildSms({ booking, code: "THABCDEF", lang });
    assert.match(text, /^TelnyxHotel: booking THABCDEF confirmed\./, lang);
  }
});

test("recap e-mail with a prototype-name language renders in English (not a 502)", async () => {
  await email.saveEmailSettings({ enabled: false });
  const r = await recap.sendRecap({ booking: futureBooking(), code: "THABCDEF", lang: "constructor" });
  assert.equal(r.sent, false);
  assert.match(r.subject, /^Booking confirmation THABCDEF/);
});

test("an evening same-day booking west of UTC is not refused as 'in the past'", () => {
  const RealDate = Date;
  const prevTz = process.env.TZ;
  process.env.TZ = "UTC";
  // 03:00 UTC on 10 March 2027: still the evening of the 9th in Chicago.
  const NOW = RealDate.parse("2027-03-10T03:00:00Z");
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(NOW); }
    static now() { return NOW; }
  };
  try {
    const stay = { hotel: Object.keys(Booking.HOTELS)[0], check_in: "2027-03-09", check_out: "2027-03-11", adults: 1, children: 0 };
    const room = Booking.checkAvailability(stay, new RealDate(2027, 2, 9)).rooms.find((r) => r.available);
    const booking = { ...stay, room_type: room.room_type, guest_name: "Alex Example" };
    assert.match(recap.buildSms({ booking, code: "THABCDEF", lang: "en" }), /confirmed/);
    // Two days back is still in the past everywhere.
    const old = { ...booking, check_in: "2027-03-08" };
    assert.throws(() => recap.buildSms({ booking: old, code: "THABCDEF", lang: "en" }), /in the past/);
  } finally {
    globalThis.Date = RealDate;
    if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
  }
});

test("recap idempotency key: same recap twice shares a key, a corrected recap gets a new one", async () => {
  await email.saveEmailSettings({ enabled: true, from: "frontdesk@example.com" });
  const calls = await withFetch(() => ({ data: { id: "em_1", status: "queued" } }), async () => {
    const booking = futureBooking();
    await recap.sendRecap({ booking, code: "THABCDEF", lang: "en" });
    await recap.sendRecap({ booking, code: "THABCDEF", lang: "en" });
    await recap.sendRecap({ booking: { ...booking, guest_name: "Alexandra Example" }, code: "THABCDEF", lang: "en" });
  });
  await email.saveEmailSettings({ enabled: false });
  const keys = calls.filter((c) => c.url.endsWith("/email_messages")).map((c) => c.init.headers["Idempotency-Key"]);
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1], "an identical re-confirmation must not mail twice");
  assert.notEqual(keys[2], keys[0], "a corrected recap must be sent");
});

test("a sent message whose Telnyx answer carries no status is logged as queued, not not_sent", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); // the status follow-ups never reach Telnyx
  await sms.saveSmsSettings({ enabled: true, channel: "whatsapp", waFrom: "+447700900001", waTemplate: "booking_confirmation", waLanguage: "en_US", waParams: 0 });
  let r;
  await withFetch((url) => (url.includes("/number_lookup/")
    ? { data: { valid_number: true, carrier: { type: "mobile", name: "Example Mobile" } } }
    : { data: { id: "msg_1" } }), async () => {
    r = await sms.sendSms({ to: "+447700900123", text: "x", kind: "test", user: "admin@example.com" });
  });
  assert.equal(r.sent, true);
  assert.equal(r.telnyxId, "msg_1");
  assert.equal(r.status, "queued");
  const [logged] = await sms.recentSms({ limit: 1 });
  assert.equal(logged.status, "queued");
  await sms.saveSmsSettings({ enabled: false });
});

test("leaving contact details again keeps the follow-up e-mail history", async () => {
  const { id } = await contacts.saveContact({ guestId: "g_test1", email: "guest@example.com", consent: true, lang: "en" });
  const first = await contacts.getContact(id);
  await contacts.markEmailed(id, { at: new Date().toISOString(), by: "admin@example.com", to: "guest@example.com" });
  await contacts.saveContact({ guestId: "g_test1", email: "guest@example.com", phone: "+31 20 000 0000", consent: true, lang: "nl" });
  const c = await contacts.getContact(id);
  assert.equal(c.phone, "+31200000000");
  assert.equal(c.lang, "nl");
  assert.equal(c.createdAt, first.createdAt);
  assert.equal(c.emailCount, 1);
  assert.equal(c.emailed?.by, "admin@example.com");
});

// ---------------------------------------------------------------------------
// geo.js, calls.js, db.js, assistant-admin.js
// ---------------------------------------------------------------------------

// geo.js reads geo/ip-country.bin.gz next to itself: run a copy against a tiny table.
async function geoWithTable({ countries, v4, v6 }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telnyxhotel-geo-"));
  fs.copyFileSync(path.join(ROOT, "geo.js"), path.join(dir, "geo.js"));
  fs.mkdirSync(path.join(dir, "geo"));
  const buf = Buffer.alloc(4 + 4 + countries.length * 2 + 4 + v4.length * 5 + 4 + v6.length * 9);
  let o = buf.write("IPC1", 0);
  o = buf.writeUInt32LE(countries.length, o);
  for (const cc of countries) o += buf.write(cc, o, "latin1");
  o = buf.writeUInt32LE(v4.length, o);
  for (const [start] of v4) o = buf.writeUInt32LE(start, o);
  for (const [, cc] of v4) buf[o++] = countries.indexOf(cc);
  o = buf.writeUInt32LE(v6.length, o);
  for (const [hi] of v6) o = buf.writeUInt32LE(hi, o);
  for (const [, lo] of v6) o = buf.writeUInt32LE(lo, o);
  for (const [, , cc] of v6) buf[o++] = countries.indexOf(cc);
  fs.writeFileSync(path.join(dir, "geo", "ip-country.bin.gz"), zlib.gzipSync(buf));
  return import(pathToFileURL(path.join(dir, "geo.js")).href);
}

test("geo: malformed IPv4 and IPv6 addresses answer null, never throw", async () => {
  const { countryOf, geoReady } = await geoWithTable({
    countries: ["ZZ", "US", "GB", "DE"],
    v4: [[0, "ZZ"], [0x08000000, "US"], [0x09000000, "ZZ"], [0xffffff00, "GB"]],
    v6: [[0, 0, "ZZ"], [0x2a000000, 0, "DE"]],
  });
  assert.equal(geoReady(), true);
  assert.equal(countryOf("8.8.8.8"), "US");
  assert.equal(countryOf("2a00:1450::200e"), "DE");
  assert.equal(countryOf("8.8.8.300"), null, "octet over 255");
  assert.equal(countryOf("300.1.1.1"), null, "octet over 255");
  assert.equal(countryOf("2a00::1::2"), null, "two '::'");
  assert.equal(countryOf("2a00:1:2:3:4:5:6:7::8"), null, "nine groups with '::'");
  assert.equal(countryOf("2a00:1:2:3:4:5:6:7::"), null, "eight groups and '::'");
  assert.equal(countryOf("2a00:1:2:3:4:5:6::"), "DE", "'::' standing for one group");
});

test("calls: latency percentiles use the nearest rank", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_000_000 });
  const { createCallRecorder } = await mod("calls.js");
  const rec = createCallRecorder({ user: { id: "u1", name: "U", email: "u@example.com" }, voice: "v", inputRate: 16000 });
  const frame = (ev) => rec.upstreamFrame(Buffer.from(JSON.stringify(ev)), false);
  for (let i = 1; i <= 10; i++) {
    frame({ type: "input_audio_buffer.speech_stopped" });
    t.mock.timers.tick(i * 100);
    frame({ type: "response.created", response: { id: `r${i}` } });
    frame({ type: "response.output_audio.delta", response_id: `r${i}`, delta: "AAAA" });
    frame({ type: "response.done", response: { id: `r${i}`, status: "completed" } });
  }
  const { latency } = rec.snapshot().stats;
  assert.equal(latency.minMs, 100);
  assert.equal(latency.maxMs, 1000);
  assert.equal(latency.p50Ms, 500);
  assert.equal(latency.p90Ms, 900);
});

test("db: concurrent local batches each commit, a failed one rolls back alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "telnyxhotel-db-"));
  const { db: local, engine } = await openDb(dir);
  assert.equal(engine, "sqlite");
  const ins = (k) => local.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").bind(k, "v");
  const [a, b, c] = await Promise.allSettled([
    local.batch([ins("a1"), ins("a2")]),
    local.batch([ins("b1"), ins("b2")]),
    local.batch([ins("c1"), ins("a1")]), // duplicate key: the whole batch is undone
  ]);
  assert.equal(a.status, "fulfilled", a.reason?.message);
  assert.equal(b.status, "fulfilled", b.reason?.message);
  assert.equal(c.status, "rejected");
  const keys = (await local.prepare("SELECT key FROM settings ORDER BY key").all()).results.map((r) => r.key);
  assert.deepEqual(keys, ["a1", "a2", "b1", "b2"]);
});

test("assistant admin: Telnyx requests are bounded and a network failure is a 502", async () => {
  const admin = await mod("assistant-admin.js");
  admin.initAssistantAdmin({ apiKey: "KEY_TEST", id: "assistant-test" });
  const real = globalThis.fetch;
  let signal;
  globalThis.fetch = async (_url, init = {}) => { signal = init.signal; throw new TypeError("fetch failed"); };
  try {
    await assert.rejects(admin.readAssistant(), (err) => err.status === 502 && /unreachable/.test(err.message));
    assert.ok(signal instanceof AbortSignal, "every request carries a timeout signal");
  } finally { globalThis.fetch = real; }
});

test("assistant admin: an unreadable or empty assistant is a 502, never an empty patch", async () => {
  const admin = await mod("assistant-admin.js");
  admin.initAssistantAdmin({ apiKey: "KEY_TEST", id: "assistant-test" });
  const real = globalThis.fetch;
  const sent = [];
  const answer = (body) => async (_url, init = {}) => {
    sent.push(init.method);
    return { ok: true, status: 200, statusText: "OK", json: async () => { if (body instanceof Error) throw body; return body; } };
  };
  try {
    // The body read times out after a 200: the edit must not build on {}.
    globalThis.fetch = answer(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    await assert.rejects(admin.readAssistant(), (err) => err.status === 502 && /unreadable/.test(err.message));
    await assert.rejects(admin.updateAssistant("knowledge", { enabled: false }), (err) => err.status === 502);
    // A 200 without the assistant.
    globalThis.fetch = answer({});
    await assert.rejects(admin.readAssistant(), (err) => err.status === 502);
    assert.ok(!sent.includes("POST") && !sent.includes("PATCH"), "no update sent");
  } finally { globalThis.fetch = real; }
});

// ---------------------------------------------------------------------------
// Browser modules that also load in Node: public/booking.js, lang.js, i18n.js
// ---------------------------------------------------------------------------
test("availability ignores whitespace around the dates (same sold-out rooms, normalised echo)", () => {
  const today = new Date(2027, 0, 1);
  for (let d = 1; d <= 20; d++) {
    const ci = `2027-03-${String(d).padStart(2, "0")}`, co = `2027-03-${String(d + 2).padStart(2, "0")}`;
    const base = { hotel: Object.keys(Booking.HOTELS)[0], adults: 2, children: 0 };
    const clean = Booking.checkAvailability({ ...base, check_in: ci, check_out: co }, today);
    const padded = Booking.checkAvailability({ ...base, check_in: ` ${ci}`, check_out: `${co} ` }, today);
    assert.equal(padded.ok, true);
    assert.deepEqual(padded.rooms, clean.rooms);
    assert.equal(padded.check_in, ci);
    assert.equal(padded.check_out, co);
  }
});

test("language detector: the preposition 'a' doesn't mark Italian or Spanish as English", () => {
  assert.notEqual(LangDetect.detect("A Roma"), "en");
  assert.equal(LangDetect.detect("Sì, a Roma"), "it");
  assert.equal(LangDetect.detect("Vorrei andare a Roma"), "it");
  assert.equal(LangDetect.detect("Quiero ir a Madrid"), "es");
  assert.equal(LangDetect.detect("I would like a room for two nights"), "en");
  assert.equal(LangDetect.detect("Il a une chambre"), "fr");
});

test("i18n: a key missing in the current language falls back to the English singular", () => {
  I18N.extend({ en: { "zz.nights": "{n} nights", "zz.nights_one": "{n} night" }, fr: { "zz.other": "autre" } });
  I18N.set("fr");
  try {
    assert.equal(I18N.t("zz.nights", { n: 1 }), "1 night");
    assert.equal(I18N.t("zz.nights", { n: 3 }), "3 nights");
  } finally { I18N.set("en"); }
});

test("i18n: a language with only the plural form keeps it for n = 1", () => {
  I18N.extend({ en: { "zz.guests": "{n} guests", "zz.guests_one": "{n} guest" }, fr: { "zz.guests": "{n} pers." } });
  I18N.set("fr");
  try { assert.equal(I18N.t("zz.guests", { n: 1 }), "1 pers."); } finally { I18N.set("en"); }
});

test("i18n: $ patterns in a value are inserted literally", () => {
  I18N.extend({ en: { "zz.said": "Guest said {text}." } });
  assert.equal(I18N.t("zz.said", { text: "$& $' $$" }), "Guest said $& $' $$.");
});

test("rate limit: one sliding-window limiter for logins, guests, recaps, SMS and previews", async () => {
  const { rateLimit } = await mod("auth.js");
  const limit = rateLimit(2, 60_000);
  assert.equal(limit("a"), true);
  assert.equal(limit("a"), true);
  assert.equal(limit("a"), false, "third hit in the window");
  assert.equal(limit("b"), true, "keys are separate");
  // Check-only and count-only, as failed logins use it.
  const logins = rateLimit(2, 60_000);
  assert.equal(logins.blocked("ip"), false);
  logins.hit("ip"); logins.hit("ip");
  assert.equal(logins.blocked("ip"), true);
  assert.equal(logins.blocked("other"), false);
});
