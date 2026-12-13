/**
 * formSubmitContext (Forms epic R7): a Server Action's submit context from the
 * incoming request - the page from `referer`, the attribution cookies, the
 * visitor's user agent and forwarded-for, and only the place the site gives.
 */
import { mock, test } from "node:test";
import assert from "node:assert/strict";

const FIRST = encodeURIComponent(JSON.stringify({ first_seen_at: "2026-11-01T08:00:00.000Z", utm_source: "linkedin" }));
const VISIT = JSON.stringify({ utm_source: "google", ttclid: "t-1", landingPageUrl: "https://www.example.org/pmp" });
const HEADERS: Record<string, string> = {
  referer: "https://www.example.org/contact?utm_campaign=dec&email=ada%40example.org",
  "user-agent": "Mozilla/5.0 visitor",
  "x-forwarded-for": "203.0.113.9",
};

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ getAll: () => [{ name: "zw_form_first", value: decodeURIComponent(FIRST) }, { name: "zw_form_visit", value: VISIT }] }),
    headers: async () => ({ get: (name: string) => HEADERS[name] ?? null }),
  },
});

const { formSubmitContext } = await import("../src/server.ts");

test("the page from referer (tags read, query dropped), the cookies' first and this visit, the visitor's UA and IP", async () => {
  const ctx = await formSubmitContext({ place: { country: "GB" } });
  assert.deepEqual(ctx, {
    meta: {
      utm_campaign: "dec",
      first_utm_source: "linkedin",
      first_seen_at: "2026-11-01T08:00:00.000Z",
      pageUrl: "https://www.example.org/contact",
      landingPageUrl: "https://www.example.org/pmp",
      country: "GB",
    },
    userAgent: "Mozilla/5.0 visitor",
    forwardedFor: "203.0.113.9",
  });
});

test("without a page address of its own, this visit comes from the cookie; no place unless given", async () => {
  const ctx = await formSubmitContext({ pageUrl: "https://www.example.org/contact" });
  assert.equal(ctx.meta.utm_source, "google");
  assert.equal(ctx.meta.ttclid, "t-1");
  assert.equal(ctx.meta.country, undefined);
  assert.equal(ctx.meta.timezone, undefined);
});
