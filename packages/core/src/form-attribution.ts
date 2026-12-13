/**
 * Form attribution (Forms API attribution contract v1, cms-backend#339 /
 * `docs/forms-api.md` §3.1; Forms epic R7, zwingd-website-kit#23).
 *
 * Every submission can carry, in `meta`, where the person came from:
 *   - Page: `pageUrl`, `landingPageUrl`, `initialReferrer`, `lastReferrer`;
 *   - Campaign, this visit: `utm_source` … `utm_keyword`, `utm_id`;
 *   - Campaign, first visit: the same tags with `first_`, plus `first_seen_at`;
 *   - Ad clicks: `gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`, `li_fat_id`, `ttclid`;
 *   - Place: `country`, `city`, `timezone`, only as the site or the browser knows them.
 * The server sets everything else (channel, origin site, device, time). A value
 * the kit does not have is left out, never guessed: the server shows it as
 * "Not recorded".
 *
 * Two first-party cookies, written only by `captureFormAttribution` (which a
 * site runs on its pages, after consent where it needs one):
 *   - `zw_form_first`: the FIRST visit's campaign tags and `first_seen_at`.
 *     Written once, when there is none; never overwritten. 90 days. ONLY when
 *     the site turns it on (`rememberFirstVisit: true`; off by default, a new
 *     capability): it is the client site's cookie, under the client's own
 *     consent. Off, a submission carries this visit only.
 *   - `zw_form_visit`: this visit's campaign tags and click ids, and its landing
 *     page and external referrers. A session cookie (it ends with the browser).
 * Both are cookies, not local storage, so a server action reads them too.
 *
 * ⛔ No answers or contact details are stored or sent from here: only campaign
 * tags, click ids, the first-seen time and page addresses WITHOUT their query
 * or fragment (a query can hold an email or a token). The cookies are
 * visitor-controlled, so every read is checked against the known keys and
 * capped, and every write is kept small (`FORM_COOKIE_VALUE_MAX`).
 */
import { parseCookieHeader } from "./cookies.ts";

/** This visit's campaign tags, in the contract's canonical (snake_case) names. */
export const FORM_CAMPAIGN_TAGS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id", "utm_keyword"] as const;
/** All seven ad click ids of the contract. */
export const FORM_CLICK_IDS = ["gclid", "gbraid", "wbraid", "fbclid", "msclkid", "li_fat_id", "ttclid"] as const;
/** The first visit's tags: `first_` + each campaign tag. */
export const FORM_FIRST_TOUCH_TAGS = FORM_CAMPAIGN_TAGS.map((tag) => `first_${tag}` as const);

export type FormCampaignTag = (typeof FORM_CAMPAIGN_TAGS)[number];
export type FormClickId = (typeof FORM_CLICK_IDS)[number];
export type FormFirstTouchTag = `first_${FormCampaignTag}`;

/** First visit: campaign tags and when it was. Written once. */
export const FORM_FIRST_TOUCH_COOKIE = "zw_form_first";
/** This visit: campaign tags, click ids, landing page and external referrers. A session cookie. */
export const FORM_VISIT_COOKIE = "zw_form_visit";
/** How long the first visit is remembered. */
export const FORM_FIRST_TOUCH_MAX_AGE_S = 90 * 24 * 60 * 60;

/** The contract's limits (`docs/forms-api.md` §3.1): 500 for a tag, 2,000 for an address. */
const TAG_MAX = 500;
const URL_MAX = 2000;
const PLACE_MAX = 100;
/** `first_seen_at` the server accepts: not before 2000 (and not in the future). */
const FIRST_SEEN_MIN = Date.parse("2000-01-01T00:00:00.000Z");

/** The `meta` keys this module may send. Anything else is never sent. */
export type FormAttributionMeta = Partial<
  Record<
    | FormCampaignTag
    | FormClickId
    | FormFirstTouchTag
    | "first_seen_at"
    | "pageUrl"
    | "landingPageUrl"
    | "initialReferrer"
    | "lastReferrer"
    | "country"
    | "city"
    | "timezone",
    string
  >
>;

/** The visitor's place, from the site's own source (e.g. its edge's geo headers) or the browser. Never guessed. */
export interface FormPlace {
  /** An ISO country code or an English name, as the site knows it. */
  country?: string | null;
  city?: string | null;
  /** An IANA name, e.g. `Europe/London`. */
  timezone?: string | null;
}

interface FirstTouchRecord {
  tags: Partial<Record<FormCampaignTag, string>>;
  firstSeenAt: string;
}

interface VisitRecord {
  tags: Partial<Record<FormCampaignTag | FormClickId, string>>;
  landingPageUrl?: string;
  initialReferrer?: string;
  lastReferrer?: string;
}

const TAGGED_KEYS: readonly (FormCampaignTag | FormClickId)[] = [...FORM_CAMPAIGN_TAGS, ...FORM_CLICK_IDS];

function clean(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed.slice(0, max);
}

/**
 * An http(s) address without its query, fragment or credentials, or undefined.
 * Only the place is kept: a query can carry personal data.
 */
export function pageAddress(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  return `${url.origin}${url.pathname}`.slice(0, URL_MAX);
}

/** The campaign tags and click ids in an address's query (the canonical names only). */
function tagsOf(address: string | null | undefined): VisitRecord["tags"] {
  const out: VisitRecord["tags"] = {};
  if (!address) return out;
  let params: URLSearchParams;
  try {
    params = new URL(address).searchParams;
  } catch {
    return out;
  }
  for (const key of TAGGED_KEYS) {
    const value = clean(params.get(key), TAG_MAX);
    if (value) out[key] = value;
  }
  return out;
}

function parseObject(text: string): Record<string, unknown> | null {
  const value = JSON.parse(text) as unknown;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * A cookie value as the kit wrote it. Cookie maps usually hold it decoded
 * (`parseCookieHeader`, Next's `cookies()`); a raw map still holds it encoded.
 */
function readJson(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    return parseObject(raw);
  } catch {
    try {
      return parseObject(decodeURIComponent(raw));
    } catch {
      return null;
    }
  }
}

function validFirstSeen(value: unknown, now: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const at = Date.parse(value);
  // A minute of clock skew is allowed; the server refuses a future time itself.
  if (!Number.isFinite(at) || at < FIRST_SEEN_MIN || at > now + 60_000) return undefined;
  return new Date(at).toISOString();
}

/** The first-visit record in the cookie, checked; null when there is none or it is not the kit's. */
export function readFirstTouch(cookies: Record<string, string>, now: number = Date.now()): FirstTouchRecord | null {
  const raw = readJson(cookies[FORM_FIRST_TOUCH_COOKIE]);
  if (!raw) return null;
  const firstSeenAt = validFirstSeen(raw.first_seen_at, now);
  if (!firstSeenAt) return null;
  const tags: FirstTouchRecord["tags"] = {};
  for (const tag of FORM_CAMPAIGN_TAGS) {
    const value = clean(raw[tag], TAG_MAX);
    if (value) tags[tag] = value;
  }
  return { tags, firstSeenAt };
}

/** This visit's record in the cookie, checked; null when there is none or it is not the kit's. */
export function readVisit(cookies: Record<string, string>): VisitRecord | null {
  const raw = readJson(cookies[FORM_VISIT_COOKIE]);
  if (!raw) return null;
  const tags: VisitRecord["tags"] = {};
  for (const key of TAGGED_KEYS) {
    const value = clean(raw[key], TAG_MAX);
    if (value) tags[key] = value;
  }
  const record: VisitRecord = { tags };
  const landing = pageAddress(raw.landingPageUrl);
  const initial = pageAddress(raw.initialReferrer);
  const last = pageAddress(raw.lastReferrer);
  if (landing) record.landingPageUrl = landing;
  if (initial) record.initialReferrer = initial;
  if (last) record.lastReferrer = last;
  return record;
}

export interface FormAttributionInput {
  /** The request's (server) or the page's (browser) cookies, by name. */
  cookies?: Record<string, string> | null;
  /** The page the form is on, in full: its campaign tags are read, then only its place is sent. */
  pageUrl?: string | null;
  /** The visitor's place, from the site's own source. Never guessed. */
  place?: FormPlace | null;
  /** For tests: the clock. Default `Date.now()`. */
  now?: number;
}

/**
 * The submission's `meta` from what the kit knows: the page's own address,
 * the two cookies and the site's place. Keys without a value are left out.
 *
 * This visit's tags: the page address's own tags when it carries any (the
 * person arrived on a campaign link just now), else the visit cookie's.
 */
export function formAttributionMeta(input: FormAttributionInput = {}): FormAttributionMeta {
  const cookies = input.cookies ?? {};
  const now = input.now ?? Date.now();
  const meta: FormAttributionMeta = {};

  const pageTags = tagsOf(input.pageUrl);
  const visit = readVisit(cookies);
  const thisVisit = Object.keys(pageTags).length > 0 ? pageTags : (visit?.tags ?? {});
  for (const key of TAGGED_KEYS) {
    const value = thisVisit[key];
    if (value) meta[key] = value;
  }

  const first = readFirstTouch(cookies, now);
  if (first) {
    for (const tag of FORM_CAMPAIGN_TAGS) {
      const value = first.tags[tag];
      if (value) meta[`first_${tag}`] = value;
    }
    meta.first_seen_at = first.firstSeenAt;
  }

  const page = pageAddress(input.pageUrl);
  if (page) meta.pageUrl = page;
  if (visit?.landingPageUrl) meta.landingPageUrl = visit.landingPageUrl;
  if (visit?.initialReferrer) meta.initialReferrer = visit.initialReferrer;
  if (visit?.lastReferrer) meta.lastReferrer = visit.lastReferrer;

  const country = clean(input.place?.country, PLACE_MAX);
  const city = clean(input.place?.city, PLACE_MAX);
  const timezone = clean(input.place?.timezone, PLACE_MAX);
  if (country) meta.country = country;
  if (city) meta.city = city;
  if (timezone) meta.timezone = timezone;
  return meta;
}

/** The part of `document` the capture uses. */
export interface CookieJar {
  cookie: string;
}

export interface CaptureFormAttributionOptions {
  /** Defaults: the page's `document`, `location.href` and `document.referrer`. */
  document?: CookieJar | null;
  href?: string;
  referrer?: string;
  /** For tests: the clock. */
  now?: number;
  /**
   * Keep the FIRST visit (`zw_form_first`, 90 days, campaign tags and time
   * only). Off by default: turn it on only once your site may keep it (after
   * the visitor's consent where your site needs one). Off, nothing about the
   * first visit is kept, and a submission carries this visit only.
   */
  rememberFirstVisit?: boolean;
}

/** An external referrer (another site's page), as a place without a query; undefined for none or this site. */
function externalReferrer(referrer: string | undefined, href: string): string | undefined {
  const page = pageAddress(referrer);
  if (!page) return undefined;
  try {
    return new URL(page).origin === new URL(href).origin ? undefined : page;
  } catch {
    return undefined;
  }
}

/** Each value kept in a cookie (lower than `meta`'s limits: a cookie travels on every request). */
const COOKIE_TAG_MAX = 150;
const COOKIE_ADDRESS_MAX = 512;
/** The most one cookie's encoded value may take; a browser silently drops a cookie over ~4 KB. */
export const FORM_COOKIE_VALUE_MAX = 1500;
const ADDRESS_KEYS = new Set(["landingPageUrl", "initialReferrer", "lastReferrer"]);

/**
 * The cookie value for `record`, within FORM_COOKIE_VALUE_MAX encoded: each
 * value capped, then the addresses dropped, then the longest values, until it
 * fits. A crafted link can never plant a cookie the browser would drop (which
 * would let a later visit become "first") or one that bloats every request.
 */
function cookieValue(record: Record<string, string>): string {
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) kept[key] = value.slice(0, ADDRESS_KEYS.has(key) ? COOKIE_ADDRESS_MAX : COOKIE_TAG_MAX);
  const encode = () => encodeURIComponent(JSON.stringify(kept));
  let encoded = encode();
  for (const key of Object.keys(kept).filter((k) => ADDRESS_KEYS.has(k))) {
    if (encoded.length <= FORM_COOKIE_VALUE_MAX) break;
    delete kept[key];
    encoded = encode();
  }
  while (encoded.length > FORM_COOKIE_VALUE_MAX) {
    // `first_seen_at` is the record's point (and short): it is never the one dropped.
    const longest = Object.keys(kept)
      .filter((k) => k !== "first_seen_at")
      .sort((a, b) => encodeURIComponent(kept[b]!).length - encodeURIComponent(kept[a]!).length)[0];
    if (!longest) break;
    delete kept[longest];
    encoded = encode();
  }
  return encoded;
}

function writeCookie(jar: CookieJar, name: string, value: Record<string, string>, href: string, maxAgeS: number | null): void {
  const secure = href.startsWith("https:") ? "; Secure" : "";
  const maxAge = maxAgeS === null ? "" : `; Max-Age=${maxAgeS}`;
  jar.cookie = `${name}=${cookieValue(value)}; Path=/; SameSite=Lax${maxAge}${secure}`;
}

/**
 * Keep this page load's attribution in the two cookies. Run it once per page
 * load, in the browser (`<FormAttributionCapture />` in the Next adapter does).
 *
 *   - First visit: when there is no first-visit record, one is written with this
 *     address's campaign tags (none for a direct visit) and the time. An existing
 *     record is NEVER rewritten: a later campaign is a later touch, not the first.
 *   - This visit: started on the first page load of the visit (landing page,
 *     external referrer, tags and click ids). A later page load that carries
 *     campaign tags or click ids replaces them (and the landing page); a new
 *     external referrer becomes `lastReferrer`.
 *
 * Never throws: no document, blocked cookies or a malformed address write nothing.
 */
export function captureFormAttribution(options: CaptureFormAttributionOptions = {}): void {
  try {
    const g = globalThis as { document?: CookieJar & { referrer?: string }; location?: { href?: string } };
    const jar = options.document === undefined ? (g.document ?? null) : options.document;
    const href = options.href ?? g.location?.href;
    if (!jar || !href) return;
    const now = options.now ?? Date.now();
    const referrer = externalReferrer(options.referrer ?? g.document?.referrer, href);
    const cookies = parseCookieHeader(jar.cookie);
    const tags = tagsOf(href);
    const tagged = Object.keys(tags).length > 0;

    if (options.rememberFirstVisit === true && !readFirstTouch(cookies, now)) {
      const first: Record<string, string> = { first_seen_at: new Date(now).toISOString() };
      for (const tag of FORM_CAMPAIGN_TAGS) {
        const value = tags[tag];
        if (value) first[tag] = value;
      }
      writeCookie(jar, FORM_FIRST_TOUCH_COOKIE, first, href, FORM_FIRST_TOUCH_MAX_AGE_S);
    }

    const visit = readVisit(cookies);
    if (!visit || tagged || referrer) {
      const next: Record<string, string> = {};
      const landing = !visit || tagged ? pageAddress(href) : visit.landingPageUrl;
      for (const [key, value] of Object.entries(!visit || tagged ? tags : visit.tags)) next[key] = value;
      if (landing) next.landingPageUrl = landing;
      const initial = visit ? visit.initialReferrer : referrer;
      if (initial) next.initialReferrer = initial;
      const last = referrer ?? visit?.lastReferrer;
      if (last) next.lastReferrer = last;
      writeCookie(jar, FORM_VISIT_COOKIE, next, href, null);
    }
  } catch {
    // Cookies blocked or a sandboxed frame: attribution is optional.
  }
}

/** The cookies of a `Cookie` header, or of `document.cookie`, by name. */
export function formAttributionCookies(cookieHeader: string | null | undefined): Record<string, string> {
  return parseCookieHeader(cookieHeader);
}
