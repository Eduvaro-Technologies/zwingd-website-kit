/**
 * The Forms API client (cms-backend's public Forms API, `docs/forms-api.md`,
 * attribution contract v1; Forms epic R7, zwingd-website-kit#23).
 *
 *   GET  {apiUrl}/api/v1/forms/:slug          the published form (+ optional `botCheck`)
 *   POST {apiUrl}/api/v1/forms/:slug/submit   the answers, with `meta` (form-attribution.ts)
 *
 * Both with the workspace in the `realm` header, as every client site sends
 * today. Every addition is OPTIONAL and sent only when there is a value:
 *   - `x-bot-token`: the Turnstile widget's token, when the page has one. The
 *     form read names the widget in `botCheck` (cms-backend#336) only while the
 *     workspace's bot protection is on; a site whose workspace is on observe
 *     keeps working without one.
 *   - `x-form-site-key`: the site key the workspace registered for this site,
 *     when the site configures one. A server action has no browser Origin, so
 *     without it the submission's origin site is "Not recorded".
 *   - `x-form-channel`: the channel the site claims, e.g. `WEBSITE_PAGE` for a
 *     form drawn on one of the workspace's own pages. The server records it
 *     only when it can confirm it; it never refuses a submission over it.
 * A client configured with only `apiUrl` and `realm` sends exactly today's request.
 *
 * ⛔ A submit is never retried (it would store the answers twice).
 * ⛔ Nothing here logs, and no token or answer is put in an error.
 * Never throws after start-up: every failure is a result.
 */
import { WebsiteKitConfigError } from "./config.ts";
import type { FormAttributionMeta } from "./form-attribution.ts";

export const FORMS_PATH = "/api/v1/forms";
export const FORM_BOT_TOKEN_HEADER = "x-bot-token";
export const FORM_SITE_KEY_HEADER = "x-form-site-key";
export const FORM_CHANNEL_HEADER = "x-form-channel";
/** The channels a request may claim (`API` is the server's answer when nothing is claimed or proven). */
export const FORM_CHANNELS = ["HOSTED_PAGE", "EMBED", "WEBSITE_PAGE"] as const;
export type FormChannelClaim = (typeof FORM_CHANNELS)[number];
/** The two bot-check refusals (cms-backend#336), in `error.details.reason`. */
export const BOT_CHECK_FAILED = "BOT_CHECK_FAILED";
export const BOT_CHECK_UNAVAILABLE = "BOT_CHECK_UNAVAILABLE";

export const FORM_READ_TIMEOUT_MS = 10_000;
export const FORM_SUBMIT_TIMEOUT_MS = 15_000;

/** The site key's shape the workspace can register (`docs/forms-api.md` §3.4). */
const SITE_KEY = /^[a-z0-9-]{3,64}$/;
const REALM = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** A Turnstile site key and action as the widget takes them. */
const TURNSTILE_SITE_KEY = /^[A-Za-z0-9_-]{1,200}$/;
const TURNSTILE_ACTION = /^[A-Za-z0-9_-]{1,32}$/;
/** Turnstile answers at most 2,048 characters. */
const BOT_TOKEN_MAX = 2048;

export interface FormsClientOptions {
  /** The Forms API (CMS) address, e.g. `https://cms.example.com`. https, or http on localhost. */
  apiUrl: string;
  /** The workspace's realm. */
  realm: string;
  /**
   * Optional: the site key the workspace registered for this site (Forms ›
   * sites, `PUT /api/admin/form-sites`). Sent as `x-form-site-key`. An
   * identifier, not a secret. Needed for an origin site on server-side submits.
   */
  siteKey?: string | null;
  /** Optional: the channel this client's submissions claim. Sent as `x-form-channel`. */
  channel?: FormChannelClaim | null;
  /** For tests and other runtimes: the `fetch` to call. Default: the global `fetch`. */
  fetch?: typeof fetch;
  /** For tests: the timeouts. Defaults 10 s for a read, 15 s for a submit. */
  readTimeoutMs?: number;
  submitTimeoutMs?: number;
}

/** The widget the workspace's bot protection asks for (absent while it is off). */
export interface PublicFormBotCheck {
  provider: "turnstile";
  siteKey: string;
  action: string;
}

/** A field of the published form, as the API answers it (the kit passes it through). */
export interface PublicFormField {
  key: string;
  label: string;
  type: string;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  help?: string;
  half?: boolean;
  withCode?: boolean;
  [extra: string]: unknown;
}

export interface PublicForm {
  id: string;
  slug: string;
  fields: PublicFormField[];
  submitLabel: string | null;
  successMessage: string | null;
  /** The form's presentation settings, when it has any. */
  settings?: Record<string, unknown>;
  /** The widget to render, or null: no widget, and no token is sent. */
  botCheck: PublicFormBotCheck | null;
}

export type FormRead = { status: "ok"; form: PublicForm } | { status: "not-found" } | { status: "unavailable" };

export interface FormSubmission {
  /** One answer per field key. */
  data: Record<string, unknown>;
  /** Tracking fields (`formAttributionMeta`). Optional. */
  meta?: FormAttributionMeta | Record<string, string> | null;
  /** The bait field: render it hidden and pass what it holds (normally ""). */
  website?: string;
  /** Only when the page also sends the insights beacon. */
  sessionId?: string;
  /** The Turnstile token. Sent as `x-bot-token` only when it is a non-empty string. */
  botToken?: string | null;
  /** Server-side submits: the VISITOR's user agent and forwarded-for, so the device is theirs. */
  userAgent?: string | null;
  forwardedFor?: string | null;
}

/**
 *   - `ok`: stored. `successMessage` is the form's own, or null.
 *   - `bot-check-failed`: 400 `BOT_CHECK_FAILED` (enforce, no or a bad token). Reset the widget; the person tries again.
 *   - `bot-check-unavailable`: 503 `BOT_CHECK_UNAVAILABLE`. Try again shortly.
 *   - `refused`: another 400 (an answer refused). `message` is the API's sentence, for the developer, not the visitor.
 *   - `not-found`: the form is unknown, a draft, paused or removed.
 *   - `rate-limited`: 429, the form's daily limit.
 *   - `unavailable`: down, busy, a timeout or an answer the kit cannot read.
 */
export type FormSubmitResult =
  | { status: "ok"; id: string; successMessage: string | null }
  | { status: "bot-check-failed" }
  | { status: "bot-check-unavailable" }
  | { status: "refused"; message: string | null }
  | { status: "not-found" }
  | { status: "rate-limited" }
  | { status: "unavailable" };

export interface FormsClient {
  getForm(slug: string): Promise<FormRead>;
  submit(slug: string, submission: FormSubmission): Promise<FormSubmitResult>;
}

/** What a visitor is told for each result that is not `ok` (Helm signs the wording). */
export const FORM_COPY = {
  /** cms-backend#336's own sentence for `BOT_CHECK_FAILED`. */
  botCheckFailed: "We couldn't confirm you're human. Please try again.",
  /** cms-backend#336's own sentence for `BOT_CHECK_UNAVAILABLE`. */
  botCheckUnavailable: "Verification is temporarily unavailable. Please try again shortly.",
  refused: "Some answers weren't accepted. Please check them and try again.",
  notFound: "This form is no longer available.",
  rateLimited: "This form can't take more answers today. Please try again tomorrow.",
  unavailable: "We couldn't send the form. Please try again.",
} as const;

export type FormCopy = { [K in keyof typeof FORM_COPY]: string };

/** The visitor's sentence for a result; null for `ok`. */
export function formSubmitMessage(result: FormSubmitResult, copy: Partial<FormCopy> = {}): string | null {
  const c = { ...FORM_COPY, ...copy };
  switch (result.status) {
    case "ok":
      return null;
    case "bot-check-failed":
      return c.botCheckFailed;
    case "bot-check-unavailable":
      return c.botCheckUnavailable;
    case "refused":
      return c.refused;
    case "not-found":
      return c.notFound;
    case "rate-limited":
      return c.rateLimited;
    default:
      return c.unavailable;
  }
}

function apiUrlOf(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new WebsiteKitConfigError("formsApiUrl");
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new WebsiteKitConfigError("formsApiUrl");
  }
  const local = url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname);
  if ((url.protocol !== "https:" && !local) || url.username || url.password || url.search || url.hash) {
    throw new WebsiteKitConfigError("formsApiUrl");
  }
  return url.href.replace(/\/+$/, "");
}

function optionalSiteKey(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !SITE_KEY.test(value)) throw new WebsiteKitConfigError("formSiteKey");
  return value;
}

function optionalChannel(value: unknown): FormChannelClaim | null {
  if (value === undefined || value === null) return null;
  if (!(FORM_CHANNELS as readonly unknown[]).includes(value)) throw new WebsiteKitConfigError("formChannel");
  return value as FormChannelClaim;
}

/** `botCheck` from the read, when it is one the kit can render; otherwise null (no widget, no token). */
function botCheckOf(value: unknown): PublicFormBotCheck | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (v.provider !== "turnstile") return null;
  if (typeof v.siteKey !== "string" || !TURNSTILE_SITE_KEY.test(v.siteKey)) return null;
  if (typeof v.action !== "string" || !TURNSTILE_ACTION.test(v.action)) return null;
  return { provider: "turnstile", siteKey: v.siteKey, action: v.action };
}

function fieldsOf(value: unknown): PublicFormField[] | null {
  if (!Array.isArray(value)) return null;
  const fields: PublicFormField[] = [];
  for (const field of value) {
    const f = field as Record<string, unknown> | null;
    if (!f || typeof f !== "object" || typeof f.key !== "string" || typeof f.label !== "string" || typeof f.type !== "string") return null;
    fields.push(f as PublicFormField);
  }
  return fields;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function formOf(body: unknown): PublicForm | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const fields = fieldsOf(b.fields);
  if (typeof b.id !== "string" || typeof b.slug !== "string" || !fields) return null;
  const form: PublicForm = {
    id: b.id,
    slug: b.slug,
    fields,
    submitLabel: text(b.submitLabel),
    successMessage: text(b.successMessage),
    botCheck: botCheckOf(b.botCheck),
  };
  if (b.settings && typeof b.settings === "object" && !Array.isArray(b.settings)) form.settings = b.settings as Record<string, unknown>;
  return form;
}

/** `error.details.reason` of the API's refusal envelope, if any. */
function reasonOf(body: unknown): string | null {
  const reason = (body as { error?: { details?: { reason?: unknown } } } | null)?.error?.details?.reason;
  return typeof reason === "string" ? reason : null;
}

function messageOf(body: unknown): string | null {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" ? message : null;
}

/** The token to send, or null for none: a non-empty string up to Turnstile's length. */
export function botTokenOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  return token !== "" && token.length <= BOT_TOKEN_MAX ? token : null;
}

/** The meta to send: string values only, empties left out; undefined when nothing is left. */
function metaOf(meta: FormSubmission["meta"]): Record<string, string> | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(meta)) if (typeof value === "string" && value !== "") out[key] = value;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function createFormsClient(options: FormsClientOptions): FormsClient {
  const apiUrl = apiUrlOf(options.apiUrl);
  if (typeof options.realm !== "string" || !REALM.test(options.realm)) throw new WebsiteKitConfigError("realm");
  const realm = options.realm;
  const siteKey = optionalSiteKey(options.siteKey);
  const channel = optionalChannel(options.channel);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new WebsiteKitConfigError("fetch");
  const readMs = options.readTimeoutMs ?? FORM_READ_TIMEOUT_MS;
  const submitMs = options.submitTimeoutMs ?? FORM_SUBMIT_TIMEOUT_MS;

  async function call(path: string, init: RequestInit & { json?: unknown }, timeoutMs: number): Promise<{ status: number; body: unknown } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // Inside the try: answers that cannot be sent (a BigInt, a cycle) are `unavailable`, never a throw.
      const { json, ...rest } = init;
      const request: RequestInit = json === undefined ? rest : { ...rest, body: JSON.stringify(json) };
      // `path` is a checked slug (SLUG: no `/`, `?`, `#` or `%`), plus `/submit`.
      const res = await fetchImpl(`${apiUrl}${FORMS_PATH}/${path}`, {
        ...request,
        cache: "no-store",
        signal: controller.signal,
      });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      return { status: res.status, body };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async getForm(slug) {
      if (typeof slug !== "string" || !SLUG.test(slug)) return { status: "not-found" };
      const res = await call(slug, { method: "GET", headers: { Accept: "application/json", realm } }, readMs);
      if (!res) return { status: "unavailable" };
      if (res.status === 404) return { status: "not-found" };
      if (res.status !== 200) return { status: "unavailable" };
      const form = formOf(res.body);
      return form ? { status: "ok", form } : { status: "unavailable" };
    },

    async submit(slug, submission) {
      if (typeof slug !== "string" || !SLUG.test(slug)) return { status: "not-found" };
      const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json", realm };
      const token = botTokenOf(submission.botToken);
      if (token) headers[FORM_BOT_TOKEN_HEADER] = token;
      if (siteKey) headers[FORM_SITE_KEY_HEADER] = siteKey;
      if (channel) headers[FORM_CHANNEL_HEADER] = channel;
      if (typeof submission.userAgent === "string" && submission.userAgent !== "") headers["user-agent"] = submission.userAgent;
      if (typeof submission.forwardedFor === "string" && submission.forwardedFor !== "") headers["x-forwarded-for"] = submission.forwardedFor;

      const body: Record<string, unknown> = { data: submission.data ?? {} };
      const meta = metaOf(submission.meta);
      if (meta) body.meta = meta;
      if (typeof submission.website === "string") body.website = submission.website;
      if (typeof submission.sessionId === "string" && submission.sessionId !== "") body.sessionId = submission.sessionId;

      const res = await call(`${slug}/submit`, { method: "POST", headers, json: body }, submitMs);
      if (!res) return { status: "unavailable" };
      const reason = reasonOf(res.body);
      if (res.status === 200 || res.status === 201) {
        const b = res.body as { id?: unknown; successMessage?: unknown } | null;
        return typeof b?.id === "string" ? { status: "ok", id: b.id, successMessage: text(b.successMessage) } : { status: "unavailable" };
      }
      if (res.status === 400 && reason === BOT_CHECK_FAILED) return { status: "bot-check-failed" };
      if (res.status === 503 && reason === BOT_CHECK_UNAVAILABLE) return { status: "bot-check-unavailable" };
      if (res.status === 400) return { status: "refused", message: messageOf(res.body) };
      if (res.status === 404) return { status: "not-found" };
      if (res.status === 429) return { status: "rate-limited" };
      return { status: "unavailable" };
    },
  };
}
