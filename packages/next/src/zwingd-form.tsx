"use client";
/**
 * Forms API on a page of the workspace's website (Forms epic R7,
 * zwingd-website-kit#23). The kit decides; the site draws:
 *
 *   const zf = useZwingdForm({ slug, apiUrl, realm, siteKey, form });
 *   <form onSubmit={(e) => { e.preventDefault(); void zf.submit(answersOf(e.currentTarget)); }}>
 *     ...your fields, from zf.form.fields...
 *     <FormBotCheck form={zf} />                       // the Turnstile widget, only when the form asks for it
 *     {zf.error && <p role="alert">{zf.error}</p>}
 *     <button disabled={zf.submitting}>{zf.form?.submitLabel ?? "Send"}</button>
 *   </form>
 *   <FormAttributionCapture />                         // once per page (root layout), after consent if your site needs it
 *
 * Every submit claims the channel in `meta.channel: "WEBSITE_PAGE"` (not the
 * `x-form-channel` header, so a browser submit needs no new CORS header and
 * works whatever order cms is deployed in), sends `x-form-site-key` when
 * `siteKey` is set, `x-bot-token` only when the widget gave a token (a token
 * exists only once cms answers `botCheck`, so its CORS already allows it), and
 * the tracking fields (`formAttributionMeta`). Tokens are single-use: the widget is
 * reset after every submit that sent one, and after a bot-check refusal.
 * Without `botCheck` on the form, no widget is drawn and no header is sent,
 * which is exactly today's request.
 *
 * Consent blocks (Forms epic B1, cms-backend#337): `zf.consents` lists the
 * form's Consent blocks. Draw each `consent.wording` exactly (plain text, line
 * breaks kept) beside a tick box named by its `fieldKey`, unticked unless
 * `consent.allowPreTicked` and you choose to tick it. On submit the hook takes
 * each block's tick out of `data` (true, "on", "yes"...) and sends it in
 * `consents` with the wording version drawn, for the blocks the page DREW only:
 * `<FormConsent form={zf} block={b} />` marks its block drawn, and hand-written
 * markup passes `extras.consentsDrawn` (field keys). A block not drawn is never
 * answered (a record must never say a person saw words they were not shown).
 * Pass `extras.consentsShownTicked` (field keys) for the boxes you drew already
 * ticked. A form without Consent blocks sends exactly today's body.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";

import {
  captureFormAttribution,
  consentBlocksOf,
  formSubmissionOf,
  type FormConsentBlock,
  createFormsClient,
  formAttributionCookies,
  formAttributionMeta,
  formSubmitMessage,
  type FormCopy,
  type FormPlace,
  type FormSubmitResult,
  type PublicForm,
  type PublicFormBotCheck,
} from "@zwingd-ce/website-kit";

/** The channel a kit-rendered page form claims, sent as `meta.channel`. */
const WEBSITE_PAGE_CLAIM = "WEBSITE_PAGE";

/** Cloudflare's script, in explicit-render mode (the page renders the widget itself). */
export const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The part of Turnstile's browser API the kit uses. */
interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string | null | undefined;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

/** What `FormBotCheck` hands the hook: a way to reset the widget. */
export interface FormBotCheckWidget {
  reset(): void;
}

/** The hook's half of the widget: spread nowhere, pass `form={zf}` to `FormBotCheck`. */
export interface FormBotCheckBinding {
  check: PublicFormBotCheck;
  onToken(token: string | null): void;
  /** The widget cannot run (the script was blocked or failed, or the widget errored). */
  onFailed(): void;
  widget: MutableRefObject<FormBotCheckWidget | null>;
}

export interface UseZwingdFormOptions {
  slug: string;
  /** The Forms API (CMS) address. A public value. */
  apiUrl: string;
  /** The workspace's realm. A public value. */
  realm: string;
  /** Optional: the site key the workspace registered for this site. An identifier, not a secret. */
  siteKey?: string | null;
  /** The form, when the server already read it (no read in the browser then). */
  form?: PublicForm | null;
  /** The visitor's country / city from your own source. The time zone defaults to the browser's. Never guessed. */
  place?: FormPlace | null;
  /** Your own wording for the visitor's messages. */
  copy?: Partial<FormCopy>;
  /** For tests: the `fetch` to call. */
  fetch?: typeof fetch;
}

/** What a submit may add besides the answers. */
export interface FormSubmitExtras {
  website?: string;
  sessionId?: string;
  /** Forms B1: the Consent blocks (field keys) the page drew already ticked. Default none. */
  consentsShownTicked?: Iterable<string>;
  /**
   * Forms B1: the Consent blocks (field keys) your own markup drew. Blocks drawn
   * with `<FormConsent>` count by themselves. A block in neither is not answered.
   */
  consentsDrawn?: Iterable<string>;
}

export interface ZwingdForm {
  /** The form read: `loading` until the browser's read answers (or `ok` at once with `form`). */
  read: "loading" | "ok" | "not-found" | "unavailable";
  form: PublicForm | null;
  submitting: boolean;
  /** The last submit's result, or null before the first. */
  result: FormSubmitResult | null;
  /** The visitor's sentence for the last submit when it failed, else null. */
  error: string | null;
  /**
   * True while the form asks for the widget, the widget is working and has given
   * no token yet. False once the widget has failed (blocked script, widget
   * error): the submit then goes without a token and the workspace decides.
   */
  awaitingBotCheck: boolean;
  /** Forms B1: the form's Consent blocks, in form order ([] when it has none). */
  consents: FormConsentBlock[];
  /** Forms B1: `<FormConsent>` marks its block drawn (true) while it is on screen, and not drawn (false) when it leaves. */
  markConsentDrawn(fieldKey: string, drawn: boolean): void;
  /** Submit the answers. One at a time; never retried. */
  submit(data: Record<string, unknown>, extras?: FormSubmitExtras): Promise<FormSubmitResult>;
  /** The widget's binding for `<FormBotCheck form={zf} />`; null when the form asks for none. */
  botCheck: FormBotCheckBinding | null;
}

function browserTimezone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone !== "" ? zone : null;
  } catch {
    return null;
  }
}

/** The page's cookies; none where they cannot be read (a sandboxed frame throws). */
function pageCookies(): string {
  try {
    return typeof document === "undefined" ? "" : document.cookie;
  } catch {
    return "";
  }
}

export function useZwingdForm(options: UseZwingdFormOptions): ZwingdForm {
  const { slug, apiUrl, realm, siteKey = null, fetch: fetchImpl } = options;
  // No `channel` option: the claim travels in `meta` (see submit), never as a header.
  const client = useMemo(
    () => createFormsClient({ apiUrl, realm, siteKey, ...(fetchImpl ? { fetch: fetchImpl } : {}) }),
    [apiUrl, realm, siteKey, fetchImpl]
  );

  const [form, setForm] = useState<PublicForm | null>(options.form ?? null);
  const [read, setRead] = useState<ZwingdForm["read"]>(options.form ? "ok" : "loading");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<FormSubmitResult | null>(null);
  const [hasToken, setHasToken] = useState(false);
  const [botFailed, setBotFailed] = useState(false);
  const token = useRef<string | null>(null);
  const widget = useRef<FormBotCheckWidget | null>(null);
  const inFlight = useRef<Promise<FormSubmitResult> | null>(null);
  // Forms B1: the Consent blocks (field keys) `<FormConsent>` has on screen.
  const drawnConsents = useRef<Set<string>>(new Set());
  const latest = useRef(options);
  latest.current = options;

  // Keyed on the given form's id, not its object: a caller passing a new object
  // each render must not loop.
  const givenId = options.form?.id ?? null;
  // A bot-check refusal for a form read WITHOUT `botCheck` (enforce switched on
  // after the page loaded, or a cached form passed in) reads the form again from
  // cms, so its widget draws; otherwise every retry would be refused the same way.
  const [reread, setReread] = useState(0);
  const formRef = useRef<PublicForm | null>(null);
  formRef.current = form;
  useEffect(() => {
    const given = latest.current.form;
    if (given && reread === 0) {
      setForm(given);
      setRead("ok");
      return;
    }
    let live = true;
    // A re-read keeps the form on screen while it is asked again.
    if (reread === 0) setRead("loading");
    void client.getForm(slug).then((answer) => {
      if (!live) return;
      if (reread > 0 && answer.status !== "ok") return;
      setForm(answer.status === "ok" ? answer.form : null);
      setRead(answer.status);
    });
    return () => {
      live = false;
    };
  }, [client, slug, givenId, reread]);

  const onToken = useCallback((value: string | null) => {
    token.current = value;
    setHasToken(value !== null);
    if (value !== null) setBotFailed(false);
  }, []);

  const onFailed = useCallback(() => {
    token.current = null;
    setHasToken(false);
    setBotFailed(true);
  }, []);

  const submit = useCallback(
    (data: Record<string, unknown>, extras: FormSubmitExtras = {}): Promise<FormSubmitResult> => {
      if (inFlight.current) return inFlight.current;
      const run = (async (): Promise<FormSubmitResult> => {
        setSubmitting(true);
        const sent = token.current;
        let answer: FormSubmitResult = { status: "unavailable" };
        try {
          const place = latest.current.place ?? {};
          const meta = formAttributionMeta({
            cookies: formAttributionCookies(pageCookies()),
            pageUrl: typeof location === "undefined" ? null : location.href,
            place: { ...place, timezone: place.timezone ?? browserTimezone() },
          });
          // A kit-rendered form is on one of the workspace's own pages: it claims
          // WEBSITE_PAGE. cms reads `meta.channel` as it reads the header, and
          // keeps it as a known key (never counted as dropped).
          // Forms B1: each Consent block's tick leaves `data` (the CMS refuses it there) and goes in `consents`.
          const { consentsShownTicked, consentsDrawn, ...rest } = extras;
          // Only the blocks the page drew are answered; every block's tick leaves `data` (formSubmissionOf).
          const drawn = new Set([...drawnConsents.current, ...(consentsDrawn ?? [])]);
          const { data: answers, consents } = formSubmissionOf(formRef.current, data, { drawn, shownTicked: consentsShownTicked ?? [] });
          answer = await client.submit(slug, {
            data: answers,
            meta: { ...meta, channel: WEBSITE_PAGE_CLAIM },
            botToken: sent,
            ...rest,
            ...(consents.length ? { consents } : {}),
          });
        } catch {
          // The client answers every failure as a result; this is a last guard so
          // the button never stays busy.
          answer = { status: "unavailable" };
        } finally {
          // A token is single-use: after any submit that sent one, and after a
          // bot-check refusal, the widget solves again before the next submit.
          if (sent || answer.status === "bot-check-failed") {
            token.current = null;
            setHasToken(false);
            widget.current?.reset();
          }
          if (answer.status === "bot-check-failed" && !formRef.current?.botCheck) setReread((n) => n + 1);
          // A consent's wording changed after the page read the form (409): read it again, so the new words are drawn
          // and the next submit names their version (a cached `form` passed in is replaced too).
          if (answer.status === "consent-changed") setReread((n) => n + 1);
          setResult(answer);
          setSubmitting(false);
          inFlight.current = null;
        }
        return answer;
      })();
      inFlight.current = run;
      return run;
    },
    [client, slug]
  );

  // `formRef` (above) also gives the submit the form's Consent blocks.
  const consents = useMemo(() => consentBlocksOf(form), [form]);
  const check = form?.botCheck ?? null;
  const botCheck = useMemo<FormBotCheckBinding | null>(() => (check ? { check, onToken, onFailed, widget } : null), [check, onToken, onFailed]);
  const error = result ? formSubmitMessage(result, options.copy) : null;

  const markConsentDrawn = useCallback((fieldKey: string, drawn: boolean) => {
    if (drawn) drawnConsents.current.add(fieldKey);
    else drawnConsents.current.delete(fieldKey);
  }, []);

  return { read, form, submitting, result, error, awaitingBotCheck: check !== null && !hasToken && !botFailed, submit, botCheck, consents, markConsentDrawn };
}

export interface FormConsentProps {
  /** The hook's answer (`useZwingdForm`): the box marks its block drawn there. */
  form: Pick<ZwingdForm, "markConsentDrawn">;
  /** One of `zf.consents`. */
  block: FormConsentBlock;
  className?: string;
}

/**
 * Forms B1: draws one Consent block as the CMS asks: an unticked box named by the
 * block's field key, and the library wording exactly (plain text, line breaks
 * kept). While it is on screen the block counts as drawn, so its answer is sent.
 */
export function FormConsent({ form, block, className }: FormConsentProps) {
  const { markConsentDrawn } = form;
  useEffect(() => {
    markConsentDrawn(block.fieldKey, true);
    return () => markConsentDrawn(block.fieldKey, false);
  }, [markConsentDrawn, block.fieldKey]);
  return (
    <label className={className} data-zwingd-consent={block.consent.key}>
      <input type="checkbox" name={block.fieldKey} value="on" required={block.consent.required} />
      <span style={{ whiteSpace: "pre-line" }}>{block.consent.wording}</span>
    </label>
  );
}

let turnstileLoading: Promise<TurnstileApi | null> | null = null;

/** Load Cloudflare's script once per page; null when it cannot load (blocked, offline). */
function loadTurnstile(src: string): Promise<TurnstileApi | null> {
  const w = window as unknown as { turnstile?: TurnstileApi };
  if (w.turnstile) return Promise.resolve(w.turnstile);
  if (!turnstileLoading) {
    turnstileLoading = new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => resolve(w.turnstile ?? null);
      script.onerror = () => {
        turnstileLoading = null;
        resolve(null);
      };
      document.head.appendChild(script);
    });
  }
  return turnstileLoading;
}

export interface FormBotCheckProps {
  /** The hook's answer (`useZwingdForm`). Nothing is drawn when its form asks for no widget. */
  form?: Pick<ZwingdForm, "botCheck">;
  /**
   * Instead of `form`, for a form posted to a Server Action: the read's
   * `botCheck`. The widget then puts its token in the form as
   * `cf-turnstile-response`, for the action to pass as `botToken`. Tokens are
   * single-use: draw it again (a new React `key`) after each submit.
   */
  check?: PublicFormBotCheck | null;
  className?: string;
  /** The widget's theme. Default `auto`. */
  theme?: "auto" | "light" | "dark";
  /** Cloudflare's script address. Default `TURNSTILE_SCRIPT_SRC`. */
  scriptSrc?: string;
}

/**
 * The Turnstile widget the form's `botCheck` names (its site key and action),
 * or nothing. If the script cannot load, the submit goes without a token and
 * the workspace's setting decides (observe stores it; enforce refuses it).
 * Your Content-Security-Policy must allow `https://challenges.cloudflare.com`
 * in `script-src` and `frame-src`.
 */
export function FormBotCheck({ form, check, className, theme = "auto", scriptSrc = TURNSTILE_SCRIPT_SRC }: FormBotCheckProps) {
  const binding = form?.botCheck ?? null;
  const container = useRef<HTMLDivElement | null>(null);
  const shown = binding?.check ?? check ?? null;
  const siteKey = shown?.siteKey;
  const action = shown?.action;
  const onToken = binding?.onToken;
  const onFailed = binding?.onFailed;
  const widget = binding?.widget;

  useEffect(() => {
    if (!siteKey || !action) return;
    let live = true;
    let api: TurnstileApi | null = null;
    let id: string | null = null;
    void loadTurnstile(scriptSrc).then((loaded) => {
      if (!live) return;
      if (!loaded) {
        onFailed?.();
        return;
      }
      if (!container.current) return;
      api = loaded;
      // With the hook, the token reaches it through the callback and no hidden
      // input is added (it would be posted as an unknown answer). Without it,
      // Turnstile's own `cf-turnstile-response` input carries the token.
      const hooked = onToken
        ? {
            "response-field": false,
            callback: (value: unknown) => onToken(typeof value === "string" && value !== "" ? value : null),
            "expired-callback": () => onToken(null),
            "error-callback": () => {
              onFailed?.();
              // Turnstile retries on its own; handled here so it does not throw.
              return true;
            },
          }
        : { "response-field": true };
      id = loaded.render(container.current, { sitekey: siteKey, action, theme, ...hooked }) ?? null;
      if (widget) {
        widget.current = {
          reset: () => {
            onToken?.(null);
            if (id !== null) api?.reset(id);
          },
        };
      }
    });
    return () => {
      live = false;
      if (widget) widget.current = null;
      onToken?.(null);
      if (api && id !== null) api.remove(id);
    };
  }, [siteKey, action, onToken, onFailed, widget, theme, scriptSrc]);

  if (!shown) return null;
  return <div ref={container} className={className} />;
}

export interface FormAttributionCaptureProps {
  /** False keeps nothing (e.g. until the visitor consents). Default true. */
  enabled?: boolean;
  /**
   * Also keep the FIRST visit for 90 days (campaign tags and time only). Off by
   * default: it is your site's cookie, under your visitors' consent; turn it on
   * only when your site may keep it.
   */
  rememberFirstVisit?: boolean;
}

/**
 * Keeps this page load's campaign tags and click ids in the kit's first-party
 * cookies (`captureFormAttribution`): the first visit's tags once, never
 * overwritten, and this visit's. Mount it once per page, in the root layout.
 * Draws nothing.
 */
export function FormAttributionCapture({ enabled = true, rememberFirstVisit = false }: FormAttributionCaptureProps) {
  useEffect(() => {
    if (enabled) captureFormAttribution({ rememberFirstVisit });
  }, [enabled, rememberFirstVisit]);
  return null;
}
