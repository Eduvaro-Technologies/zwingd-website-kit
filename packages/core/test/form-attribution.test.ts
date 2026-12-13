/**
 * Form attribution (attribution contract v1, cms-backend#339; Forms epic R7):
 * the first visit is written once and never overwritten; this visit follows
 * the latest campaign; every tag and all seven click ids reach `meta`; page
 * addresses lose their query; the place is never guessed; the visitor-held
 * cookies are checked on every read.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  captureFormAttribution,
  FORM_CLICK_IDS,
  FORM_COOKIE_VALUE_MAX,
  FORM_FIRST_TOUCH_COOKIE,
  FORM_VISIT_COOKIE,
  formAttributionCookies,
  formAttributionMeta,
} from "../src/index.ts";

/** The rules of the first visit are those of a site that turned it on (Helm, 13 Dec: off by default). */
const captureOn = (options: Parameters<typeof captureFormAttribution>[0] = {}) => captureFormAttribution({ rememberFirstVisit: true, ...options });

const NOW = Date.parse("2026-12-13T10:00:00.000Z");
const SITE = "https://www.example.org";

/** A `document.cookie` stand-in: reads join the jar, each write sets one cookie (attributes recorded). */
function jar() {
  const values = new Map<string, string>();
  const writes: string[] = [];
  return {
    writes,
    values,
    get cookie() {
      return [...values].map(([k, v]) => `${k}=${v}`).join("; ");
    },
    set cookie(line: string) {
      writes.push(line);
      const [pair] = line.split(";");
      const eq = pair!.indexOf("=");
      values.set(pair!.slice(0, eq), pair!.slice(eq + 1));
    },
  };
}

const read = (j: ReturnType<typeof jar>) => formAttributionCookies(j.cookie);
const firstOf = (j: ReturnType<typeof jar>) => JSON.parse(read(j)[FORM_FIRST_TOUCH_COOKIE]!) as Record<string, string>;
const visitOf = (j: ReturnType<typeof jar>) => JSON.parse(read(j)[FORM_VISIT_COOKIE]!) as Record<string, string>;

test("first visit: the first-visit cookie keeps the tags and the time (90 days); the visit cookie the tags, click ids, landing and referrer", () => {
  const j = jar();
  captureOn({
    document: j,
    href: `${SITE}/pmp?utm_source=linkedin&utm_medium=social&utm_campaign=brand&utm_id=CL-AB12&gclid=g1&email=ada%40example.org#top`,
    referrer: "https://www.linkedin.com/feed/?trk=x",
    now: NOW,
  });
  assert.deepEqual(firstOf(j), { first_seen_at: "2026-12-13T10:00:00.000Z", utm_source: "linkedin", utm_medium: "social", utm_campaign: "brand", utm_id: "CL-AB12" });
  assert.deepEqual(visitOf(j), {
    utm_source: "linkedin",
    utm_medium: "social",
    utm_campaign: "brand",
    utm_id: "CL-AB12",
    gclid: "g1",
    landingPageUrl: `${SITE}/pmp`,
    initialReferrer: "https://www.linkedin.com/feed/",
    lastReferrer: "https://www.linkedin.com/feed/",
  });
  const firstWrite = j.writes.find((w) => w.startsWith(`${FORM_FIRST_TOUCH_COOKIE}=`))!;
  assert.match(firstWrite, /; Path=\/; SameSite=Lax; Max-Age=7776000; Secure$/);
  const visitWrite = j.writes.find((w) => w.startsWith(`${FORM_VISIT_COOKIE}=`))!;
  assert.doesNotMatch(visitWrite, /Max-Age/, "the visit cookie is a session cookie");
});

test("first touch is never overwritten: a later campaign changes this visit only", () => {
  const j = jar();
  captureOn({ document: j, href: `${SITE}/?utm_source=linkedin&utm_campaign=brand`, now: NOW });
  const first = read(j)[FORM_FIRST_TOUCH_COOKIE];
  captureOn({ document: j, href: `${SITE}/pmp?utm_source=google&utm_medium=cpc&utm_campaign=pmp-dec&msclkid=m9`, referrer: "https://www.google.com/", now: NOW + 86_400_000 });
  assert.equal(read(j)[FORM_FIRST_TOUCH_COOKIE], first, "the first-visit cookie is the same");
  assert.equal(j.writes.filter((w) => w.startsWith(`${FORM_FIRST_TOUCH_COOKIE}=`)).length, 1, "written once");
  assert.deepEqual(visitOf(j), {
    utm_source: "google",
    utm_medium: "cpc",
    utm_campaign: "pmp-dec",
    msclkid: "m9",
    landingPageUrl: `${SITE}/pmp`,
    lastReferrer: "https://www.google.com/",
  });
  const meta = formAttributionMeta({ cookies: read(j), pageUrl: `${SITE}/contact`, now: NOW + 86_400_000 });
  assert.equal(meta.first_utm_source, "linkedin");
  assert.equal(meta.first_utm_campaign, "brand");
  assert.equal(meta.first_seen_at, "2026-12-13T10:00:00.000Z");
  assert.equal(meta.utm_source, "google");
});

test("a direct first visit is still the first visit: a later campaign does not become first", () => {
  const j = jar();
  captureOn({ document: j, href: `${SITE}/`, now: NOW });
  assert.deepEqual(firstOf(j), { first_seen_at: "2026-12-13T10:00:00.000Z" });
  captureOn({ document: j, href: `${SITE}/?utm_source=google`, now: NOW + 1000 });
  assert.deepEqual(firstOf(j), { first_seen_at: "2026-12-13T10:00:00.000Z" });
  const meta = formAttributionMeta({ cookies: read(j), now: NOW + 1000 });
  assert.equal(meta.first_utm_source, undefined);
  assert.equal(meta.utm_source, "google");
});

test("a malformed or edited first-visit cookie (no valid time) is not the kit's: a new one is written", () => {
  for (const bad of ["not json", JSON.stringify({ utm_source: "x" }), JSON.stringify({ first_seen_at: "2099-01-01T00:00:00Z" }), JSON.stringify(["x"])]) {
    const j = jar();
    j.values.set(FORM_FIRST_TOUCH_COOKIE, encodeURIComponent(bad));
    captureOn({ document: j, href: `${SITE}/?utm_source=google`, now: NOW });
    assert.deepEqual(firstOf(j), { first_seen_at: "2026-12-13T10:00:00.000Z", utm_source: "google" }, bad);
  }
});

test("a later page of the visit without tags keeps this visit; a new external referrer becomes lastReferrer", () => {
  const j = jar();
  captureOn({ document: j, href: `${SITE}/?utm_source=google&fbclid=f1`, referrer: "https://www.google.com/", now: NOW });
  const writes = j.writes.length;
  captureOn({ document: j, href: `${SITE}/about`, referrer: `${SITE}/`, now: NOW + 1 });
  assert.equal(j.writes.length, writes, "an in-site page load writes nothing");
  captureOn({ document: j, href: `${SITE}/about`, referrer: "https://news.example.net/story", now: NOW + 2 });
  assert.deepEqual(visitOf(j), {
    utm_source: "google",
    fbclid: "f1",
    landingPageUrl: `${SITE}/`,
    initialReferrer: "https://www.google.com/",
    lastReferrer: "https://news.example.net/story",
  });
});

test("meta: every campaign tag and all seven click ids; the page without its query; nothing guessed", () => {
  const clicks = Object.fromEntries(FORM_CLICK_IDS.map((k, i) => [k, `c${i}`]));
  const query = new URLSearchParams({
    utm_source: "s", utm_medium: "m", utm_campaign: "c", utm_term: "t", utm_content: "x", utm_id: "cl-1", utm_keyword: "k", ...clicks, email: "ada@example.org",
  });
  const meta = formAttributionMeta({ pageUrl: `${SITE}/pmp?${query}`, now: NOW });
  assert.deepEqual(meta, {
    utm_source: "s", utm_medium: "m", utm_campaign: "c", utm_term: "t", utm_content: "x", utm_id: "cl-1", utm_keyword: "k",
    gclid: "c0", gbraid: "c1", wbraid: "c2", fbclid: "c3", msclkid: "c4", li_fat_id: "c5", ttclid: "c6",
    pageUrl: `${SITE}/pmp`,
  });
  assert.equal(JSON.stringify(meta).includes("ada"), false, "no query value that is not a tag");
  for (const key of ["country", "city", "timezone", "first_seen_at", "landingPageUrl"]) assert.equal(key in meta, false, `${key} is not guessed`);
});

test("meta: the place only as the site gives it", () => {
  const meta = formAttributionMeta({ place: { country: " GB ", city: "", timezone: "Europe/London" } });
  assert.deepEqual(meta, { country: "GB", timezone: "Europe/London" });
});

test("meta: the page's own tags win over the visit cookie's (the person just arrived on a campaign link)", () => {
  const j = jar();
  captureOn({ document: j, href: `${SITE}/?utm_source=old&gclid=g-old`, now: NOW });
  const meta = formAttributionMeta({ cookies: read(j), pageUrl: `${SITE}/x?utm_source=new`, now: NOW });
  assert.equal(meta.utm_source, "new");
  assert.equal(meta.gclid, undefined, "the old visit's click id is not mixed into the new campaign");
});

test("the cookies are the visitor's: unknown keys, non-strings and unsafe addresses are dropped; values are capped", () => {
  const visit = { utm_source: "x".repeat(600), utm_medium: 5, email: "ada@example.org", landingPageUrl: "javascript:alert(1)", lastReferrer: "https://r.example.net/p?q=1" };
  const first = { first_seen_at: "2026-11-01T08:00:00Z", utm_campaign: "brand", phone: "+44 7700 900000" };
  const meta = formAttributionMeta({
    cookies: { [FORM_VISIT_COOKIE]: JSON.stringify(visit), [FORM_FIRST_TOUCH_COOKIE]: JSON.stringify(first) },
    now: NOW,
  });
  assert.deepEqual(meta, {
    utm_source: "x".repeat(500),
    first_utm_campaign: "brand",
    first_seen_at: "2026-11-01T08:00:00.000Z",
    lastReferrer: "https://r.example.net/p",
  });
});

test("a raw (still encoded) cookie map is read too; a value with % survives the decoded map", () => {
  const value = encodeURIComponent(JSON.stringify({ utm_campaign: "50%off" }));
  assert.equal(formAttributionMeta({ cookies: { [FORM_VISIT_COOKIE]: value } }).utm_campaign, "50%off");
  assert.equal(formAttributionMeta({ cookies: formAttributionCookies(`${FORM_VISIT_COOKIE}=${value}`) }).utm_campaign, "50%off");
});

test("no document, or cookies that throw: the capture writes nothing and never throws", () => {
  assert.doesNotThrow(() => captureOn({ document: null, href: `${SITE}/` }));
  const throwing = {
    get cookie(): string {
      throw new Error("SecurityError");
    },
    set cookie(_v: string) {
      throw new Error("SecurityError");
    },
  };
  assert.doesNotThrow(() => captureOn({ document: throwing, href: `${SITE}/` }));
});

test("a crafted link never plants a cookie the browser would drop: each value is cut, addresses go first, the first visit stays readable", () => {
  const huge = '"'.repeat(500); // 500 characters that each encode to 3 bytes, twice over
  const query = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_keyword", ...FORM_CLICK_IDS]
    .map((k) => `${k}=${encodeURIComponent(huge)}`)
    .join("&");
  const j = jar();
  captureOn({ document: j, href: `${SITE}/${"p".repeat(1500)}?${query}`, referrer: `https://r.example.net/${"q".repeat(1500)}`, now: NOW });
  for (const name of [FORM_FIRST_TOUCH_COOKIE, FORM_VISIT_COOKIE]) {
    const raw = j.values.get(name)!;
    assert.ok(raw.length <= FORM_COOKIE_VALUE_MAX, `${name} is ${raw.length} bytes`);
  }
  const first = firstOf(j);
  assert.equal(first.first_seen_at, "2026-12-13T10:00:00.000Z", "the first visit's time is always kept");
  // Readable, so a later page load does not write a new first visit.
  const writes = j.writes.length;
  captureOn({ document: j, href: `${SITE}/?utm_source=later`, now: NOW + 1000 });
  assert.equal(j.writes.filter((w) => w.startsWith(`${FORM_FIRST_TOUCH_COOKIE}=`)).length, 1, "still written once");
  assert.ok(j.writes.length > writes, "the visit moved on");
  // Ordinary values are kept whole.
  const k = jar();
  captureOn({ document: k, href: `${SITE}/pmp?utm_source=google&utm_campaign=50%25off&gclid=${"g".repeat(100)}`, now: NOW });
  assert.equal(visitOf(k).utm_campaign, "50%off");
  assert.equal(visitOf(k).gclid, "g".repeat(100));
  assert.equal(visitOf(k).landingPageUrl, `${SITE}/pmp`);
});

test("by default (rememberFirstVisit off, Helm 13 Dec): no first-visit cookie is written, and a submission carries this visit only", () => {
  const j = jar();
  captureFormAttribution({ document: j, href: `${SITE}/?utm_source=google&utm_campaign=pmp&gclid=g1`, now: NOW });
  const cookies = read(j);
  assert.equal(cookies[FORM_FIRST_TOUCH_COOKIE], undefined);
  const meta = formAttributionMeta({ cookies, now: NOW });
  assert.equal(meta.utm_source, "google");
  assert.equal(meta.gclid, "g1");
  assert.deepEqual(Object.keys(meta).filter((k) => k.startsWith("first_")), []);
});

