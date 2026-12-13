/**
 * useZwingdForm + FormBotCheck + FormAttributionCapture (Forms epic R7, #23),
 * rendered for real in happy-dom with a fake Forms API and a stub Turnstile:
 *   - the widget is drawn with the form's own site key and action, only when
 *     the read names one; no widget, no x-bot-token otherwise;
 *   - the token goes in x-bot-token, then the widget is reset (single-use);
 *   - BOT_CHECK_FAILED / BOT_CHECK_UNAVAILABLE say their sentences and reset;
 *   - every submit claims WEBSITE_PAGE in meta.channel (never the
 *     x-form-channel header: no new CORS header), sends the site key when set, and the
 *     tracking fields (page tags, click ids, the browser's time zone).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";

import { Window } from "happy-dom";

const window = new Window({ url: "https://www.example.org/pmp?utm_source=google&utm_medium=cpc&gclid=g-1&email=ada%40example.org" });
const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};
const GLOBALS = ["window", "document", "navigator", "location"] as const;

before(() => {
  for (const name of GLOBALS) {
    saved[name] = g[name];
    Object.defineProperty(globalThis, name, { value: (window as unknown as Record<string, unknown>)[name], configurable: true, writable: true });
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;
});

after(async () => {
  for (const [name, value] of Object.entries(saved)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  delete g.IS_REACT_ACT_ENVIRONMENT;
  await window.happyDOM.close();
});

const CMS = "https://cms.example.com";
const BOT_CHECK = { provider: "turnstile", siteKey: "0x4AAAAAAABkMYinukE8nzY", action: "formsubmit" };
const FORM = { id: "f1", slug: "enquiry", fields: [{ key: "email", label: "Email", type: "email" }], submitLabel: "Send", successMessage: "Thanks!" };
const OK = { status: 201, body: { id: "s1", successMessage: "Thanks!" } };
const refusal = (status: number, reason: string) => ({ status, body: { error: { code: "X", message: "m", details: { reason } } } });

type Reply = { status: number; body: unknown };

function fakeCms(read: Reply | Reply[], submits: (Reply | "network")[], submitDelayMs = 0) {
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> | null }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => (headers[key] = value));
    const url = String(input);
    sent.push({ url, headers, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    const reads = sent.filter((s) => !s.url.endsWith("/submit") && !s.url.endsWith("/events")).length;
    const readReply = Array.isArray(read) ? read[Math.min(reads, read.length) - 1]! : read;
    const reply = url.endsWith("/submit") ? submits[sent.filter((s) => s.url.endsWith("/submit")).length - 1]! : readReply;
    if (url.endsWith("/submit") && submitDelayMs) await new Promise((resolve) => setTimeout(resolve, submitDelayMs));
    if (reply === "network") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { sent, fetch: fetchImpl, submits: () => sent.filter((s) => s.url.endsWith("/submit")), reads: () => sent.filter((s) => !s.url.endsWith("/submit") && !s.url.endsWith("/events")) };
}

/** A stand-in for Cloudflare's `window.turnstile`, so no script is loaded. */
function stubTurnstile() {
  const rendered: Record<string, unknown>[] = [];
  const resets: string[] = [];
  const removed: string[] = [];
  const api = {
    render(_el: unknown, options: Record<string, unknown>) {
      rendered.push(options);
      return `w${rendered.length}`;
    },
    reset: (id: string) => void resets.push(id),
    remove: (id: string) => void removed.push(id),
  };
  (window as unknown as { turnstile?: unknown }).turnstile = api;
  const solve = (token: string) => (rendered[rendered.length - 1]!.callback as (t: string) => void)(token);
  const fire = (name: "expired-callback" | "error-callback") => (rendered[rendered.length - 1]![name] as () => unknown)();
  return { rendered, resets, removed, solve, fire };
}

async function mount(cms: ReturnType<typeof fakeCms>, extra: { siteKey?: string; withCapture?: boolean; rememberFirstVisit?: boolean; withConsents?: boolean } = {}) {
  const React = await import("react");
  const { act } = React;
  const REACT_DOM_CLIENT = "react-dom/client";
  const { createRoot } = (await import(REACT_DOM_CLIENT)) as { createRoot(el: unknown): { render(n: unknown): void; unmount(): void } };
  const { useZwingdForm, FormBotCheck, FormAttributionCapture, FormConsent } = await import("../src/zwingd-form.tsx");
  const handle: { current: ReturnType<typeof useZwingdForm> | null } = { current: null };
  function Probe() {
    const zf = useZwingdForm({ slug: "enquiry", apiUrl: CMS, realm: "acme", fetch: cms.fetch, ...(extra.siteKey ? { siteKey: extra.siteKey } : {}) });
    handle.current = zf;
    return React.createElement(
      "div",
      null,
      React.createElement(FormBotCheck, { form: zf, className: "bot" }),
      zf.error ? React.createElement("p", { role: "alert" }, zf.error) : null,
      extra.withCapture ? React.createElement(FormAttributionCapture, extra.rememberFirstVisit === undefined ? {} : { rememberFirstVisit: extra.rememberFirstVisit }) : null,
      ...(extra.withConsents ? zf.consents.map((block) => React.createElement(FormConsent, { key: block.fieldKey, form: zf, block })) : [])
    );
  }
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(Probe)));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const unmount = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { act, container, handle, unmount };
}

test("botCheck on the form: the widget renders with ITS site key and action; the token goes in x-bot-token; then the widget is reset", async () => {
  const ts = stubTurnstile();
  const cms = fakeCms({ status: 200, body: { ...FORM, botCheck: BOT_CHECK } }, [OK, OK]);
  const { act, container, handle, unmount } = await mount(cms, { siteKey: "scpmi-stage" });
  assert.equal(handle.current!.read, "ok");
  assert.ok(container.querySelector("div.bot"), "the widget's box is drawn");
  assert.equal(ts.rendered.length, 1);
  assert.equal(ts.rendered[0]!.sitekey, BOT_CHECK.siteKey);
  assert.equal(ts.rendered[0]!.action, "formsubmit");
  assert.equal(ts.rendered[0]!["response-field"], false, "no hidden input: it would be posted as an unknown answer");
  assert.equal(handle.current!.awaitingBotCheck, true);

  await act(async () => ts.solve("tok-1"));
  assert.equal(handle.current!.awaitingBotCheck, false);
  let result: unknown;
  await act(async () => {
    result = await handle.current!.submit({ email: "a@example.org" });
  });
  assert.deepEqual(result, { status: "ok", id: "s1", successMessage: "Thanks!" });
  const first = cms.submits()[0]!;
  assert.equal(first.headers["x-bot-token"], "tok-1");
  assert.equal(first.headers["x-form-channel"], undefined, "the claim is not a header");
  assert.equal((first.body!.meta as Record<string, string>).channel, "WEBSITE_PAGE");
  assert.equal(first.headers["x-form-site-key"], "scpmi-stage");
  assert.deepEqual(ts.resets, ["w1"], "reset after a submit that sent a token");
  assert.equal(handle.current!.awaitingBotCheck, true, "the spent token is gone");

  // The next submit before the widget solves again sends no token at all.
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  assert.equal(cms.submits()[1]!.headers["x-bot-token"], undefined);
  await unmount();
  assert.deepEqual(ts.removed, ["w1"], "the widget is removed with the form");
});

test("no botCheck on the form: no widget, no x-bot-token; WEBSITE_PAGE in meta.channel, exactly today's headers", async () => {
  const ts = stubTurnstile();
  const cms = fakeCms({ status: 200, body: FORM }, [OK]);
  const { act, container, handle, unmount } = await mount(cms);
  assert.equal(container.querySelector("div.bot"), null);
  assert.equal(ts.rendered.length, 0);
  assert.equal(handle.current!.awaitingBotCheck, false);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  const sent = cms.submits()[0]!;
  assert.equal(sent.headers["x-bot-token"], undefined);
  assert.equal(sent.headers["x-form-site-key"], undefined);
  assert.equal(sent.headers["x-form-channel"], undefined, "no new header: works before cms allows it in CORS");
  assert.equal((sent.body!.meta as Record<string, string>).channel, "WEBSITE_PAGE");
  assert.deepEqual(Object.keys(sent.headers).sort(), ["accept", "content-type", "realm"], "exactly today's headers");
  await unmount();
});

test("BOT_CHECK_FAILED: the bot sentence, and the widget is reset for another try", async () => {
  const ts = stubTurnstile();
  const cms = fakeCms({ status: 200, body: { ...FORM, botCheck: BOT_CHECK } }, [refusal(400, "BOT_CHECK_FAILED")]);
  const { act, container, handle, unmount } = await mount(cms);
  // Submitted before the widget solved: no token was sent, and the refusal still resets it.
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  assert.equal(cms.submits()[0]!.headers["x-bot-token"], undefined);
  assert.deepEqual(handle.current!.result, { status: "bot-check-failed" });
  assert.equal(container.querySelector('[role="alert"]')!.textContent, "We couldn't confirm you're human. Please try again.");
  assert.deepEqual(ts.resets, ["w1"]);
  await unmount();
});

test("BOT_CHECK_FAILED for a form read WITHOUT botCheck (enforce switched on later): the form is read again and its widget draws", async () => {
  const ts = stubTurnstile();
  const cms = fakeCms(
    [
      { status: 200, body: FORM },
      { status: 200, body: { ...FORM, botCheck: BOT_CHECK } },
    ],
    [refusal(400, "BOT_CHECK_FAILED")]
  );
  const { act, handle, unmount } = await mount(cms);
  assert.equal(handle.current!.botCheck, null);
  assert.equal(ts.rendered.length, 0);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  assert.equal(cms.reads().length, 2);
  assert.notEqual(handle.current!.botCheck, null);
  assert.equal(handle.current!.form?.id, "f1");
  assert.equal(ts.rendered.length, 1);
  assert.equal(ts.rendered[0]!.sitekey, BOT_CHECK.siteKey);
  await unmount();
});

test("BOT_CHECK_UNAVAILABLE: 'try again shortly'", async () => {
  const ts = stubTurnstile();
  const cms = fakeCms({ status: 200, body: { ...FORM, botCheck: BOT_CHECK } }, [refusal(503, "BOT_CHECK_UNAVAILABLE")]);
  const { act, container, handle, unmount } = await mount(cms);
  await act(async () => ts.solve("tok-9"));
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  assert.deepEqual(handle.current!.result, { status: "bot-check-unavailable" });
  assert.equal(container.querySelector('[role="alert"]')!.textContent, "Verification is temporarily unavailable. Please try again shortly.");
  assert.deepEqual(ts.resets, ["w1"], "the token was spent: reset");
  await unmount();
});

test("tracking fields: the page's tags and click ids, the page without its query, the browser's time zone; capture keeps the first visit", async () => {
  stubTurnstile();
  const cms = fakeCms({ status: 200, body: FORM }, [OK]);
  const { act, handle, unmount } = await mount(cms, { withCapture: true, rememberFirstVisit: true });
  assert.match(window.document.cookie, /zw_form_first=/, "FormAttributionCapture wrote the first visit (the site turned it on)");
  assert.match(window.document.cookie, /zw_form_visit=/);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  const meta = cms.submits()[0]!.body!.meta as Record<string, string>;
  assert.equal(meta.utm_source, "google");
  assert.equal(meta.utm_medium, "cpc");
  assert.equal(meta.gclid, "g-1");
  assert.equal(meta.first_utm_source, "google");
  assert.match(meta.first_seen_at!, /^\d{4}-\d\d-\d\dT/);
  assert.equal(meta.pageUrl, "https://www.example.org/pmp");
  assert.equal(meta.landingPageUrl, "https://www.example.org/pmp");
  assert.equal(meta.timezone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(meta.country, undefined, "never guessed");
  assert.equal(JSON.stringify(cms.submits()[0]!.body).includes("ada%40") || JSON.stringify(meta).includes("ada@"), false);
  await unmount();
});

test("FormAttributionCapture by default (rememberFirstVisit off, Helm 13 Dec): no first-visit cookie; the submit carries this visit only", async () => {
  window.document.cookie = "zw_form_first=; max-age=0; path=/";
  window.document.cookie = "zw_form_visit=; max-age=0; path=/";
  stubTurnstile();
  const cms = fakeCms({ status: 200, body: FORM }, [OK]);
  const { act, handle, unmount } = await mount(cms, { withCapture: true });
  assert.doesNotMatch(window.document.cookie, /zw_form_first=/);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  const meta = cms.submits()[0]!.body!.meta as Record<string, string>;
  assert.equal(meta.utm_source, "google");
  assert.deepEqual(Object.keys(meta).filter((k) => k.startsWith("first_")), []);
  await unmount();
});

test("FormBotCheck with only `check` (a form posted to a Server Action): Turnstile's own hidden input carries the token", async () => {
  const ts = stubTurnstile();
  const React = await import("react");
  const { act } = React;
  const REACT_DOM_CLIENT = "react-dom/client";
  const { createRoot } = (await import(REACT_DOM_CLIENT)) as { createRoot(el: unknown): { render(n: unknown): void; unmount(): void } };
  const { FormBotCheck } = await import("../src/zwingd-form.tsx");
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(React.createElement(FormBotCheck, { check: BOT_CHECK as never })));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  assert.equal(ts.rendered.length, 1);
  assert.equal(ts.rendered[0]!.sitekey, BOT_CHECK.siteKey);
  assert.equal(ts.rendered[0]!["response-field"], true);
  assert.equal(ts.rendered[0]!.callback, undefined);
  await act(async () => root.render(React.createElement(FormBotCheck, { check: null })));
  assert.equal(container.querySelector("div"), null, "no botCheck: nothing drawn");
  assert.deepEqual(ts.removed, ["w1"]);
  await act(async () => root.unmount());
  container.remove();
});

test("a second submit while one is in flight sends no second POST (answers are never stored twice)", async () => {
  stubTurnstile();
  const cms = fakeCms({ status: 200, body: FORM }, [OK, OK], 30);
  const { act, handle, unmount } = await mount(cms);
  let a: unknown;
  let b: unknown;
  await act(async () => {
    const first = handle.current!.submit({ email: "a@example.org" });
    const second = handle.current!.submit({ email: "a@example.org" });
    [a, b] = await Promise.all([first, second]);
  });
  assert.equal(cms.submits().length, 1);
  assert.deepEqual(a, b);
  await unmount();
});

test("an expired token is dropped (no stale x-bot-token); a widget error stops awaiting, so the form is never stuck", async () => {
  const ts = stubTurnstile();
  const cms = fakeCms({ status: 200, body: { ...FORM, botCheck: BOT_CHECK } }, [OK]);
  const { act, handle, unmount } = await mount(cms);
  await act(async () => ts.solve("tok-old"));
  await act(async () => void ts.fire("expired-callback"));
  assert.equal(handle.current!.awaitingBotCheck, true);
  await act(async () => void ts.fire("error-callback"));
  assert.equal(handle.current!.awaitingBotCheck, false, "the widget failed: the submit goes without a token and the workspace decides");
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  assert.equal(cms.submits()[0]!.headers["x-bot-token"], undefined);
  await unmount();
});

test("after a failed submit the form is not busy: submitting is false and the message is shown", async () => {
  stubTurnstile();
  const cms = fakeCms({ status: 200, body: FORM }, ["network"]);
  const { act, container, handle, unmount } = await mount(cms);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  assert.equal(handle.current!.submitting, false);
  assert.deepEqual(handle.current!.result, { status: "unavailable" });
  assert.equal(container.querySelector('[role="alert"]')!.textContent, "We couldn't send the form. Please try again.");
  await unmount();
});

// Forms B1 (cms-backend#337): Consent blocks.
const CONSENT_FORM = {
  ...FORM,
  fields: [
    { key: "email", label: "Email", type: "email" },
    {
      key: "newsBox",
      label: "Course news",
      type: "consent",
      consentKey: "news",
      consentVersion: 2,
      required: true,
      consent: { key: "news", version: 2, wording: "I agree to receive course news.", required: true, allowPreTicked: false },
    },
  ],
};

test("a Consent block: the hook lists it, takes the tick out of data and sends it in consents with the version drawn", async () => {
  const cms = fakeCms({ status: 200, body: CONSENT_FORM }, [OK, OK, OK]);
  const { act, handle, unmount } = await mount(cms);
  assert.deepEqual(handle.current!.consents, [{ fieldKey: "newsBox", consent: CONSENT_FORM.fields[1]!.consent }]);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org", newsBox: "on" }, { consentsDrawn: ["newsBox"] });
  });
  const body = cms.submits()[0]!.body!;
  assert.deepEqual(body.data, { email: "a@example.org" });
  assert.deepEqual(body.consents, [{ key: "news", accepted: true, presentedTicked: false, wordingVersion: 2 }]);
  assert.ok(!JSON.stringify(body).includes("course news"), "the wording is never sent");

  // A box the page drew ticked on an item that doesn't allow it: the kit says so as it was (the CMS then refuses it).
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org", newsBox: true }, { consentsShownTicked: ["newsBox"], consentsDrawn: ["newsBox"] });
  });
  assert.equal((cms.submits()[1]!.body!.consents as { presentedTicked: boolean }[])[0]!.presentedTicked, true);

  // A tick held under the item key works the same, and that key leaves data too.
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org", news: "yes" }, { consentsDrawn: ["newsBox"] });
  });
  assert.deepEqual(cms.submits()[2]!.body!.data, { email: "a@example.org" });
  assert.equal((cms.submits()[2]!.body!.consents as { accepted: boolean }[])[0]!.accepted, true);
  await unmount();
});

test("a Consent block the page did NOT draw is never answered: no consents sent, and its tick still leaves data (PRD 2 principle 7)", async () => {
  const cms = fakeCms({ status: 200, body: CONSENT_FORM }, [OK]);
  const { act, handle, unmount } = await mount(cms);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org", newsBox: "on" });
  });
  const body = cms.submits()[0]!.body!;
  assert.equal("consents" in body, false);
  assert.deepEqual(body.data, { email: "a@example.org" });
  await unmount();
});

test("<FormConsent> draws the wording exactly beside an unticked box and marks its block drawn, so its answer is sent", async () => {
  const cms = fakeCms({ status: 200, body: CONSENT_FORM }, [OK]);
  const { act, container, handle, unmount } = await mount(cms, { withConsents: true });
  const box = container.querySelector('input[type="checkbox"][name="newsBox"]') as unknown as { checked: boolean };
  assert.equal(box.checked, false);
  assert.equal(container.querySelector("[data-zwingd-consent=news]")!.textContent, "I agree to receive course news.");
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org", newsBox: "on" });
  });
  assert.deepEqual(cms.submits()[0]!.body!.consents, [{ key: "news", accepted: true, presentedTicked: false, wordingVersion: 2 }]);
  await unmount();
});

test("a form without a Consent block sends no consents key (today's body)", async () => {
  const cms = fakeCms({ status: 200, body: FORM }, [OK]);
  const { act, handle, unmount } = await mount(cms);
  assert.deepEqual(handle.current!.consents, []);
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org" });
  });
  assert.equal("consents" in cms.submits()[0]!.body!, false);
  await unmount();
});

test("a 409 (the consent wording changed) reads the form again, so the new wording is drawn and named on the next submit", async () => {
  const changed = { ...CONSENT_FORM, fields: [CONSENT_FORM.fields[0], { ...CONSENT_FORM.fields[1], consent: { ...CONSENT_FORM.fields[1]!.consent, version: 3, wording: "I agree to receive course news and offers." } }] };
  const cms = fakeCms([{ status: 200, body: CONSENT_FORM }, { status: 200, body: changed }], [{ status: 409, body: { error: { message: "changed" } } }, OK]);
  const { act, container, handle, unmount } = await mount(cms, { withConsents: true });
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org", newsBox: "on" });
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  assert.equal(cms.reads().length, 2);
  assert.equal(container.querySelector("[data-zwingd-consent=news]")!.textContent, "I agree to receive course news and offers.");
  await act(async () => {
    await handle.current!.submit({ email: "a@example.org", newsBox: "on" });
  });
  assert.equal((cms.submits()[1]!.body!.consents as { wordingVersion: number }[])[0]!.wordingVersion, 3);
  await unmount();
});

test("a 409 (the consent wording changed) says to reload", async () => {
  const cms = fakeCms({ status: 200, body: CONSENT_FORM }, [{ status: 409, body: { error: { message: "changed" } } }]);
  const { act, container, handle, unmount } = await mount(cms);
  let result: unknown;
  await act(async () => {
    result = await handle.current!.submit({ email: "a@example.org", newsBox: "on" }, { consentsDrawn: ["newsBox"] });
  });
  assert.deepEqual(result, { status: "consent-changed" });
  assert.equal(container.querySelector("[role=alert]")?.textContent, "This form was just updated. Please reload the page and try again.");
  await unmount();
});
