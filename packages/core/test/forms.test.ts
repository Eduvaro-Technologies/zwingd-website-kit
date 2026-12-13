/**
 * The Forms API client (Forms epic R7, #23): an old configuration sends
 * exactly today's request; `x-bot-token` only with a token; the site key and
 * the channel only when configured; the bot-check refusals (cms-backend#336)
 * and every other answer map to a result; a submit is never retried.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  consentAnswersOf,
  consentBlocksOf,
  formSubmissionOf,
  createFormsClient,
  FORM_COPY,
  formSubmitMessage,
  WebsiteKitConfigError,
  type FormSubmitResult,
} from "../src/index.ts";

const CMS = "https://cms.example.com";
const REALM = "acme";
const FORM = {
  id: "f1",
  slug: "enquiry",
  fields: [{ key: "email", label: "Email", type: "email", required: true }],
  submitLabel: "Send",
  successMessage: "Thanks!",
};
const BOT_CHECK = { provider: "turnstile", siteKey: "0x4AAAAAAABkMYinukE8nzY", action: "formsubmit" };

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = { status: number; body?: unknown } | "network" | "timeout";

function fakeCms(replies: Reply[]) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
    sent.push({ url: String(input), method: init?.method ?? "GET", headers, body: init?.body ? JSON.parse(String(init.body)) : null });
    const reply = replies[sent.length - 1];
    if (!reply) throw new Error("no reply configured");
    if (reply === "network") throw new TypeError("fetch failed");
    if (reply === "timeout") {
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { sent, fetch: fetchImpl };
}

const OK = { status: 201, body: { id: "s1", successMessage: "Thanks!" } };
const refusal = (status: number, reason?: string, message = "nope") => ({
  status,
  body: { error: { code: status === 400 ? "BAD_REQUEST" : "SERVICE_UNAVAILABLE", message, ...(reason ? { details: { reason } } : {}) } },
});

test("an old configuration (apiUrl + realm only) still submits: exactly today's headers and body, no new header", async () => {
  const cms = fakeCms([OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
  const result = await forms.submit("enquiry", { data: { email: "a@example.org" } });
  assert.deepEqual(result, { status: "ok", id: "s1", successMessage: "Thanks!" });
  assert.equal(cms.sent.length, 1);
  assert.equal(cms.sent[0]!.url, `${CMS}/api/v1/forms/enquiry/submit`);
  assert.equal(cms.sent[0]!.method, "POST");
  assert.deepEqual(cms.sent[0]!.headers, { "content-type": "application/json", accept: "application/json", realm: REALM });
  assert.deepEqual(cms.sent[0]!.body, { data: { email: "a@example.org" } });
});

test("no x-bot-token without a token: absent, null, empty, blank or not a string", async () => {
  for (const botToken of [undefined, null, "", "   ", 42 as unknown as string]) {
    const cms = fakeCms([OK]);
    const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
    await forms.submit("enquiry", { data: {}, ...(botToken === undefined ? {} : { botToken }) });
    assert.equal(cms.sent[0]!.headers["x-bot-token"], undefined, `no header for ${JSON.stringify(botToken)}`);
  }
});

test("with a token: x-bot-token carries it (trimmed); the body is unchanged", async () => {
  const cms = fakeCms([OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
  await forms.submit("enquiry", { data: { a: "1" }, botToken: " tok-123 " });
  assert.equal(cms.sent[0]!.headers["x-bot-token"], "tok-123");
  assert.deepEqual(cms.sent[0]!.body, { data: { a: "1" } });
});

test("a token over Turnstile's 2,048 characters is not sent (the server decides)", async () => {
  const cms = fakeCms([OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
  await forms.submit("enquiry", { data: {}, botToken: "t".repeat(2049) });
  assert.equal(cms.sent[0]!.headers["x-bot-token"], undefined);
});

test("the site key is sent as x-form-site-key when the site configures one (a server action has no Origin)", async () => {
  const cms = fakeCms([OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, siteKey: "scpmi-stage", fetch: cms.fetch });
  await forms.submit("enquiry", { data: {}, userAgent: "Mozilla/5.0 visitor", forwardedFor: "203.0.113.9" });
  assert.equal(cms.sent[0]!.headers["x-form-site-key"], "scpmi-stage");
  assert.equal(cms.sent[0]!.headers["user-agent"], "Mozilla/5.0 visitor");
  assert.equal(cms.sent[0]!.headers["x-forwarded-for"], "203.0.113.9");
  assert.equal(cms.sent[0]!.headers["x-form-channel"], undefined, "no channel unless configured");
});

test("the channel is sent as x-form-channel when configured", async () => {
  const cms = fakeCms([OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, channel: "WEBSITE_PAGE", fetch: cms.fetch });
  await forms.submit("enquiry", { data: {} });
  assert.equal(cms.sent[0]!.headers["x-form-channel"], "WEBSITE_PAGE");
});

test("an empty site key counts as none; a malformed one, channel, address or realm is refused at start-up, naming the setting", () => {
  const cms = fakeCms([]);
  assert.doesNotThrow(() => createFormsClient({ apiUrl: CMS, realm: REALM, siteKey: "", fetch: cms.fetch }));
  const bad: [Record<string, unknown>, string][] = [
    [{ siteKey: "Not A Key" }, "formSiteKey"],
    [{ siteKey: "ab" }, "formSiteKey"],
    [{ channel: "API" }, "formChannel"],
    [{ apiUrl: "http://cms.example.com" }, "formsApiUrl"],
    [{ apiUrl: "https://cms.example.com/?x=1" }, "formsApiUrl"],
    [{ realm: "bad realm" }, "realm"],
  ];
  for (const [extra, setting] of bad) {
    assert.throws(
      () => createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch, ...extra } as never),
      (e: unknown) => e instanceof WebsiteKitConfigError && e.setting === setting,
      setting
    );
  }
  assert.doesNotThrow(() => createFormsClient({ apiUrl: "http://localhost:3002/", realm: REALM, fetch: cms.fetch }));
});

test("meta: string values only, empties left out; no meta key at all when nothing is left", async () => {
  const cms = fakeCms([OK, OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
  await forms.submit("enquiry", { data: {}, meta: { utm_source: "google", utm_medium: "", gclid: 5 as unknown as string } });
  assert.deepEqual(cms.sent[0]!.body, { data: {}, meta: { utm_source: "google" } });
  await forms.submit("enquiry", { data: {}, meta: { utm_medium: "" } });
  assert.deepEqual(cms.sent[1]!.body, { data: {} });
});

test("read: the form, with botCheck when the workspace's protection is on; only the realm header", async () => {
  const cms = fakeCms([{ status: 200, body: { ...FORM, botCheck: BOT_CHECK } }]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, siteKey: "scpmi-stage", channel: "WEBSITE_PAGE", fetch: cms.fetch });
  const read = await forms.getForm("enquiry");
  assert.equal(read.status, "ok");
  assert.deepEqual(read.status === "ok" && read.form.botCheck, BOT_CHECK);
  assert.equal(cms.sent[0]!.url, `${CMS}/api/v1/forms/enquiry`);
  assert.deepEqual(cms.sent[0]!.headers, { accept: "application/json", realm: REALM });
});

test("read: no botCheck, or one the kit cannot render, is null (no widget, no token)", async () => {
  for (const botCheck of [undefined, null, { ...BOT_CHECK, provider: "hcaptcha" }, { ...BOT_CHECK, siteKey: "" }, { ...BOT_CHECK, action: "bad action" }]) {
    const cms = fakeCms([{ status: 200, body: { ...FORM, ...(botCheck === undefined ? {} : { botCheck }) } }]);
    const read = await createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch }).getForm("enquiry");
    assert.equal(read.status === "ok" && read.form.botCheck, null, JSON.stringify(botCheck));
  }
});

test("read: 404 is not-found; 500, a network fault, a timeout and a malformed body are unavailable; a bad slug asks nothing", async () => {
  const cases: [Reply, string][] = [
    [{ status: 404, body: {} }, "not-found"],
    [{ status: 500, body: {} }, "unavailable"],
    ["network", "unavailable"],
    ["timeout", "unavailable"],
    [{ status: 200, body: { id: "f1" } }, "unavailable"],
    [{ status: 200, body: { ...FORM, fields: [{ key: "x" }] } }, "unavailable"],
  ];
  for (const [reply, status] of cases) {
    const cms = fakeCms([reply]);
    const read = await createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch, readTimeoutMs: 20 }).getForm("enquiry");
    assert.equal(read.status, status, JSON.stringify(reply));
  }
  const cms = fakeCms([]);
  assert.equal((await createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch }).getForm("../admin")).status, "not-found");
  assert.equal(cms.sent.length, 0);
});

test("submit: BOT_CHECK_FAILED and BOT_CHECK_UNAVAILABLE are their own results; every other answer maps; never retried", async () => {
  const cases: [Reply, FormSubmitResult][] = [
    [refusal(400, "BOT_CHECK_FAILED"), { status: "bot-check-failed" }],
    [refusal(503, "BOT_CHECK_UNAVAILABLE"), { status: "bot-check-unavailable" }],
    [refusal(400, undefined, "Field 'email' is required"), { status: "refused", message: "Field 'email' is required" }],
    [{ status: 404, body: {} }, { status: "not-found" }],
    [{ status: 429, body: {} }, { status: "rate-limited" }],
    [refusal(503), { status: "unavailable" }],
    [{ status: 500, body: {} }, { status: "unavailable" }],
    [{ status: 201, body: {} }, { status: "unavailable" }],
    ["network", { status: "unavailable" }],
    ["timeout", { status: "unavailable" }],
  ];
  for (const [reply, expected] of cases) {
    const cms = fakeCms([reply, OK]);
    const result = await createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch, submitTimeoutMs: 20 }).submit("enquiry", { data: {}, botToken: "tok" });
    assert.deepEqual(result, expected, JSON.stringify(reply));
    assert.equal(cms.sent.length, 1, "never retried");
  }
});

test("the visitor's message: the bot-check refusals say cms-backend#336's sentences; a site may use its own wording", () => {
  assert.equal(formSubmitMessage({ status: "bot-check-failed" }), "We couldn't confirm you're human. Please try again.");
  assert.equal(formSubmitMessage({ status: "bot-check-unavailable" }), "Verification is temporarily unavailable. Please try again shortly.");
  assert.equal(formSubmitMessage({ status: "ok", id: "s", successMessage: null }), null);
  assert.equal(formSubmitMessage({ status: "refused", message: "Field 'email' is required" }), FORM_COPY.refused, "never the API's developer sentence");
  assert.equal(formSubmitMessage({ status: "bot-check-failed" }, { botCheckFailed: "Bitte erneut versuchen." }), "Bitte erneut versuchen.");
});

test("answers that cannot be sent (a BigInt, a cycle) are unavailable, never a throw; nothing is sent", async () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  for (const data of [{ n: 1n }, cyclic]) {
    const cms = fakeCms([OK]);
    const result = await createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch }).submit("enquiry", { data });
    assert.deepEqual(result, { status: "unavailable" });
    assert.equal(cms.sent.length, 0);
  }
});

// Forms B1 (cms-backend#337): Consent blocks.
const consentField = (consent: Record<string, unknown>) => ({ key: "newsBox", label: "Course news", type: "consent", consentKey: "news", consent });
const NEWS = { key: "news", version: 3, wording: "I agree to receive course news.", required: false, allowPreTicked: true };

test("consentBlocksOf reads the form's Consent blocks; one without a readable item is left out", () => {
  assert.deepEqual(consentBlocksOf({ fields: [...FORM.fields, consentField(NEWS)] as never }), [{ fieldKey: "newsBox", consent: NEWS }]);
  assert.deepEqual(consentBlocksOf({ fields: [consentField({ key: "news" })] as never }), []);
  assert.deepEqual(consentBlocksOf({ fields: FORM.fields as never }), []);
});

test("consentAnswersOf: ticked by field key or item key; presentedTicked is the drawn state as it was", () => {
  const allowed = { fields: [consentField(NEWS)] as never };
  assert.deepEqual(consentAnswersOf(allowed, { newsBox: "on" }, ["newsBox"]), [{ key: "news", accepted: true, presentedTicked: false, wordingVersion: 3 }]);
  assert.equal(consentAnswersOf(allowed, { news: true }, ["newsBox"], ["newsBox"])[0]!.presentedTicked, true);
  const strict = { fields: [consentField({ ...NEWS, allowPreTicked: false })] as never };
  // Drawn ticked on an item that doesn't allow it: said as it was, so the CMS refuses it (never recorded as unticked).
  assert.equal(consentAnswersOf(strict, { newsBox: true }, ["newsBox"], ["newsBox"])[0]!.presentedTicked, true);
  assert.equal(consentAnswersOf(strict, { newsBox: true }, ["newsBox"])[0]!.presentedTicked, false);
  assert.equal(consentAnswersOf(strict, {}, ["newsBox"])[0]!.accepted, false);
});

test("consentAnswersOf answers ONLY the blocks the page drew: an undrawn block is never recorded as seen (PRD 2 principle 7)", () => {
  const two = { fields: [consentField(NEWS), { ...consentField({ ...NEWS, key: "terms", version: 1 }), key: "termsBox" }] as never };
  assert.deepEqual(consentAnswersOf(two, { newsBox: "on" }, []), []);
  assert.deepEqual(consentAnswersOf(two, { newsBox: "on" }, ["newsBox"]).map((a) => a.key), ["news"]);
});

test("formSubmissionOf takes every consent tick out of data and answers only the drawn blocks", () => {
  const form = { fields: [...FORM.fields, consentField(NEWS)] as never };
  const { data, consents } = formSubmissionOf(form, { email: "a@example.org", newsBox: "on" }, { drawn: ["newsBox"] });
  assert.deepEqual(data, { email: "a@example.org" });
  assert.deepEqual(consents, [{ key: "news", accepted: true, presentedTicked: false, wordingVersion: 3 }]);
  const undrawn = formSubmissionOf(form, { email: "a@example.org", newsBox: "on" });
  assert.deepEqual(undrawn.data, { email: "a@example.org" });
  assert.deepEqual(undrawn.consents, []);
});

test("submit: a data key named by an answer in consents is taken out of data (the CMS refuses a consent there)", async () => {
  const cms = fakeCms([OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
  await forms.submit("enquiry", { data: { email: "a@example.org", news: "on" }, consents: [{ key: "news", accepted: true }] });
  const body = cms.sent[0]!.body as Record<string, unknown>;
  assert.deepEqual(body.data, { email: "a@example.org" });
  assert.deepEqual(body.consents, [{ key: "news", accepted: true }]);
});

test("submit: consents are sent only when given, well-formed entries only, never a wording", async () => {
  const cms = fakeCms([OK, OK]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
  await forms.submit("enquiry", {
    data: { email: "a@example.org" },
    consents: [{ key: "news", accepted: true, presentedTicked: false, wordingVersion: 3, wording: "smuggled" } as never, { key: "1bad", accepted: true }],
  });
  assert.deepEqual((cms.sent[0]!.body as Record<string, unknown>).consents, [{ key: "news", accepted: true, presentedTicked: false, wordingVersion: 3 }]);
  await forms.submit("enquiry", { data: { email: "a@example.org" }, consents: [] });
  assert.deepEqual(cms.sent[1]!.body, { data: { email: "a@example.org" } });
});

test("a 409 is consent-changed, with its own sentence", async () => {
  const cms = fakeCms([{ status: 409, body: { error: { message: "changed" } } }]);
  const forms = createFormsClient({ apiUrl: CMS, realm: REALM, fetch: cms.fetch });
  const result = await forms.submit("enquiry", { data: {}, consents: [{ key: "news", accepted: true }] });
  assert.deepEqual(result, { status: "consent-changed" });
  assert.equal(formSubmitMessage(result), FORM_COPY.consentChanged);
});
