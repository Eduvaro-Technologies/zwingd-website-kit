# Zwingd website kit

The kit is for a workspace's own website. It recognises a member who is signed in to the workspace's Zwingd app and shows "My account" instead of "Log in". It also lets that member buy straight to payment: no checkout pop-up and no email to type. The website never shows a sign-in form of its own.

It implements [session hand-over v1 and v1.1](https://github.com/ZwingD/zwingd-backend/blob/develop/docs/storefront-api/session-handover-v1.md). That document is the contract, and the kit follows it rule for rule. The platform's own guide for website teams is [website-kit.md](https://github.com/ZwingD/zwingd-backend/blob/develop/docs/storefront-api/website-kit.md).

**New here?** Start with the [developer guide](docs/developer-guide.md): what to ask the workspace and the platform team for, member sign-in, the checkout pop-up and return page, member Buy Now, testing and troubleshooting. This README is the code reference.

| Package | For |
|---|---|
| `@zwingd-ce/website-kit` | The core. No framework and no runtime dependency (Web Crypto and `fetch` only). Runs on Node 18.17+ and edge runtimes |
| `@zwingd-ce/website-kit-node` | Express and plain Node `http` servers. Re-exports the core |
| `@zwingd-ce/website-kit-next` | Next.js App Router, Next 15 and 16. Re-exports the core |

## 1. Install

```sh
npm install @zwingd-ce/website-kit-next   # a Next.js site
npm install @zwingd-ce/website-kit-node   # an Express or Node http site
```

## 2. What the platform team sets for your workspace

Ask the Zwingd platform team for these before you start. Each one is a setting of your workspace, and nothing works until it is in place.

| Setting | What it does | Who sets it |
|---|---|---|
| Your website's origin in the **session hand-over list** (`sessionReturnOrigins`), with a **client secret** for it | Lets the app send signed-in members to your site. The secret is shown once; keep it in `ZWINGD_SESSION_CLIENT_SECRET` | The platform team |
| Your website's origin in **Allowed websites** (`websiteOrigins`) | Lets your site call the API from the browser and be the return address of a checkout | Your workspace admin (Settings > Checkout), or the platform team |
| **Website checkout** on (`commerce.websiteCheckout.enabled`) | Lets a checkout return to your website at all | Your workspace admin, or the platform team |
| Checkout mode **hosted** (`commerce.checkoutMode`) | Hosted checkout is the order path member checkout uses | The platform team |

An origin is written exactly as `https://<host>` or `https://<host>:<port>`: lower case, no path, no trailing slash. Sign-in needs the first row only. Member checkout needs all four.

## 3. Server settings

Your **server** environment holds these. None of them may reach the browser, so never prefix one with `NEXT_PUBLIC_`.

| Name | Value |
|---|---|
| `ZWINGD_API_URL` | The API address |
| `ZWINGD_APP_URL` | The workspace's app address, exactly as the platform team gave it |
| `ZWINGD_REALM` | The workspace's realm |
| `ZWINGD_SESSION_CLIENT_SECRET` | The client secret for this website's origin (`zsh_` and 64 hex characters) |
| `ZWINGD_SITE_ORIGIN` | This website's origin, exactly as listed, for example `https://www.example.org` |
| `ZWINGD_INSECURE_LOCAL_COOKIES` | `true` for local development on `http://localhost` only. The kit refuses it when `NODE_ENV=production` |

v0.2.0 also takes two settings in code (not environment names), both optional:

- `buyerIpFrom(headers)`: how your server finds the buyer's IP for the code step. The default reads `x-real-ip`, else the last `x-forwarded-for` hop (both written by your own proxy; the first hop is whatever the browser sent), which is right on Vercel or behind one load balancer. Behind anything else, pass your own.
- `visitorCountry(req)`: the visitor's country (a master-data country id) for the code step's quote, from your own source such as the host's geo header, never the request body. `createMemberCheckout` uses it too when you do not give it its own.

The example site also reads `ZWINGD_COUNTRY_IDS`. That variable is the example's own way to price by the visitor's country (section 7), not a kit setting.

## 4. The routes the kit serves

| Route | What it does |
|---|---|
| `GET /session/start?next=<path>` | "Log in". Sends the browser to the app's hand-over, always with `prompt=login`. The kit never runs a silent check, and a page view never starts one |
| `GET /session/callback` | The app sends the browser back here. The code is exchanged once, server to server, and the site's session cookie is set. It renders nothing |
| `POST /session/end` | "Sign out". A same-site form POST only; the website and the app both sign out. The form's `next` (the page it was on) brings the member back there afterwards: see "Back to the page after sign-out" |
| `GET /session/me` | Who is signed in, by name only, and where "Go to my account" opens, for pages that read the member in the browser (client mode) |
| `POST /session/checkout` | Member checkout: the member's "Buy now" (section 7). Served when you pass a checkout to the routes |
| `GET /session/code-step` | v0.2.0. The code step's form value (`formToken`, sent as `csrf`) and the open step a reload resumes (`pending`) |
| `POST /session/code-start` | v0.2.0. Sends the buyer a code (`email`, `offer?`, `botToken?`). Same-site POST with `csrf` |
| `POST /session/code-resend` | v0.2.0. A new code on the same ticket; once the ticket has expired, it starts again with the stored email (a new ticket). Same-site POST with `csrf` |
| `POST /session/code-verify` | v0.2.0. Checks the code (`code`, `firstName?`, `lastName?`, `acceptedDocuments?` as JSON, and the purchase: `offer`, `expectedTotalMinor`, `expectedCurrencyCode`, `country?`, `couponCode?`, `paymentGateway?`, attribution). Keeps the proof server-side, re-quotes with it, and starts payment or answers the new price. Creates no account and no session. Same-site POST with `csrf` |
| `POST /session/code-pay` | v0.2.0. "Pay {amount}" after the price changed: a start with the held proof at the shown total. Same-site POST with `csrf` |
| `POST /session/checkout-continue` | v0.2.0. The thank-you button ("Continue sign-up" / "Go to my course"). Fetched by `CheckoutContinueButton` at the press: mints the one-time continue nonce and answers `{ nonce, continueUrl }` (or `400 { signInUrl }`). Same-site POST with `csrf` |

## 5. Next.js (App Router)

`examples/next-site` is a working site. Copy these pieces into yours.

1. **`lib/zwingd.ts`** makes the kit from the server environment on first use, so `next build` never needs the secret. It also makes the member checkout.
2. **`app/session/[action]/route.ts`** serves every route above:
   ```ts
   import { createSessionRoutes } from "@zwingd-ce/website-kit-next";
   import { memberCheckout, zwingd } from "@/lib/zwingd";
   export const dynamic = "force-dynamic";
   export function GET(request: Request) { return createSessionRoutes(zwingd(), { checkout: memberCheckout() }).GET(request); }
   export function POST(request: Request) { return createSessionRoutes(zwingd(), { checkout: memberCheckout() }).POST(request); }
   ```
3. **The header** (`app/layout.tsx`): see "Server mode or client mode" below.
4. **`proxy.ts`** (Next 16; on Next 15 name it `middleware.ts` and export `middleware`) brings a member back to the page they signed out from:
   ```ts
   import { signOutReturn } from "@zwingd-ce/website-kit-next";
   import { zwingd } from "@/lib/zwingd";
   export function proxy(request: Request) { return signOutReturn(zwingd(), request); }
   export const config = { matcher: "/" };
   ```

### Back to the page after sign-out

The app's sign-out always returns the browser to your site's `/`. So `POST /session/end` keeps the page the form named as `next` (the saved-path rule, as for `/session/start`: anything unsafe is `/`) in a 10-minute cookie, and `signOutReturn` on `/` sends the member on to it, once. `AccountButton` sends the current page. A form of your own adds `<input type="hidden" name="next" value="/the/page">`. Without `next`, the member stays on `/` as before.

### Server mode or client mode

**Server mode** suits dynamic pages. The server reads the member, by name only, and hands it to the button:

```tsx
import { AccountButton, MemberProvider } from "@zwingd-ce/website-kit-next/client";
import { accountUrl, getMember, signOutToken } from "@zwingd-ce/website-kit-next/server";

const kit = zwingd();
const [member, csrf, account] = await Promise.all([getMember(kit), signOutToken(kit), accountUrl(kit)]);

<MemberProvider member={member} signOutToken={csrf} appUrl={kit.config.appUrl} accountUrl={account} coursePath={kit.config.coursePath}>
  <header>… <AccountButton className="…" /></header>
</MemberProvider>
```

**Client mode** suits cached or static pages. A page that is cached for everyone must not carry one member's name, so the browser reads `GET /session/me` once after the page loads instead:

```tsx
<MemberProvider mode="client" appUrl={process.env.ZWINGD_APP_URL!} coursePath="/communities/courses/:code">
  <header>… <AccountButton className="…" /></header>
</MemberProvider>
```

- Until the answer arrives, the button draws an empty placeholder, so "Log in" never flashes for a member.
- The read gives up after about 5 seconds and shows "Log in", so a slow API never leaves the header empty. It asks again only on the visitor's next focus or click on the button, never on a timer.
- When that retry turns a focused "Log in" into "My account", focus moves to "My account".
- `/session/me` answers `{ member: { firstName?, lastName? } | null, signOutToken, accountUrl }` with `Cache-Control: no-store`, to same-origin requests only. `accountUrl` is set while signed in.

### AccountButton

`AccountButton` is unstyled. Give it your labels (`labels={{ logIn: "Sign in" }}`) and a class on each part it draws:

| Prop | Part |
|---|---|
| `className` | The root of each state: the `<details>` when signed in. Also used by the Log in link and the placeholder when they have no class of their own |
| `loadingClassName` | The empty placeholder while client mode waits |
| `logInClassName` | The "Log in" link |
| `triggerClassName` | "My account" (the `<summary>`) |
| `menuClassName` | The menu that opens under it |
| `itemClassName` | Each menu item. Also used by the sign-out button when it has no class of its own |
| `signOutFormClassName` | The sign-out `<form>` |
| `signOutClassName` | The "Sign out" button |

Two more props: `next` (the page to come back to after logging in or signing out; default: this page) and `accountPath` (see below).

### Where "Go to my account" and course links open

"Go to my account" is a plain link into the app, `<ZWINGD_APP_URL><path>`. The member is signed in to the app already. The path is, in order:

1. the `accountPath` prop of `AccountButton`, or the kit setting `accountPath` (`configFromEnv(process.env, { accountPath: "/communities/learning" })`);
2. else the **workspace's own landing path**, the one its app opens after sign-in. The kit reads it on your server from the API's public sign-in options, about every 5 minutes;
3. else `/`, the app's home. This includes when the read fails.

A path that is not a same-origin path is refused: the setting at start-up, the prop by being ignored.

For "You already have this course", link to that course with `useCourseUrl()(code)` in a Client Component, or `kit.courseUrl(code)` on the server. `courseUrlFor(appUrl, code, coursePath)` works anywhere. Give the kit the app's page for one course as the setting `coursePath`, with `:code` in it (SCPMI's app: `/communities/courses/:code`), and pass it to `MemberProvider` as `coursePath`. Without it, or for a code that is not a course code, the link opens the member's learning page, `/communities/learning`.

## 6. Express and Node http

```ts
import express from "express";
import { configFromEnv, createMemberCheckout, createSessionHandler, createWebsiteKit, getMember, signOutFormToken } from "@zwingd-ce/website-kit-node";

const kit = createWebsiteKit(configFromEnv(process.env));
// countryIdFor is yours: your geo header mapped to a master-data country id, or null.
const checkout = createMemberCheckout(kit, { visitorCountry: (req) => countryIdFor(req.headers["x-country"]) });
const app = express();

// Serves the five routes in section 4. Without { checkout }, POST /session/checkout is left to your site.
// Mounted for every path, it also brings a member back from the app's sign-out (which lands on /).
app.use(createSessionHandler(kit, { checkout }));

app.get("/", async (req, res) => {
  const check = await getMember(kit, req, res); // clears the cookie when the session is over
  if (check.status === "signed-in") {
    const csrf = signOutFormToken(kit, req, res);
    // "My account" plus a sign-out form:
    // <form method="post" action="/session/end"><input type="hidden" name="csrf" value="${csrf}">
    //   <input type="hidden" name="next" value="${req.path}"><button>Sign out</button></form>
    // "Go to my account": <a href="${await kit.accountUrl()}">
  } else {
    // "Log in" links to /session/start?next=/
  }
});
```

## 7. Member checkout

A member signed in on your website buys with one click. A visitor who is not signed in keeps your own guest checkout (the website checkout pop-up). Your site picks between them by whether the visitor has a session.

1. **Make the checkout once on the server:** `createMemberCheckout(kit, { visitorCountry })`.
   - `visitorCountry(request)` returns the visitor's master-data country id from your host's geo header, or null. It prices only a member whose profile has no country.
   - The country never comes from the request body.
   - The example maps `x-vercel-ip-country` through `ZWINGD_COUNTRY_IDS`.
2. **Serve the route:** pass `{ checkout }` to `createSessionRoutes` (Next) or `createSessionHandler` (Node).
3. **Show the member's own price.** On the course page, on the server, call `getMemberQuote(checkout, offer, { visitorCountry })` (Next: from `@zwingd-ce/website-kit-next/server`), or `checkout.getMemberQuote(cookies, offer, { visitorCountry })`.
   - Show its `totalMinor`, scaled by `minorUnitExponent`. That is exactly what a start charges.
   - If `quote.alreadyEnrolled` is true, show "You already have this course" instead of a button.
4. **Buy now (in the browser):**
   ```ts
   import { startMemberCheckout } from "@zwingd-ce/website-kit-next/client";
   const result = await startMemberCheckout(offer, {
     csrf,                                     // see "The CSRF value"
     expectedTotalMinor: quote.totalMinor,     // the price the page SHOWED
     paymentGateway: quote.gateways[0]?.paymentGateway,
     storageKey: (orderId) => `mysite:checkout:order:${orderId}`, // what your return page reads
     coursePath: location.pathname,
   });
   ```

| `result` | What happened | What the page does |
|---|---|---|
| `redirect` | The order was made and the order token is stored. The browser is on its way to payment, or straight to your return page when nothing was owed (`result.settled`) | Nothing: the browser comes back to `<origin>/checkout/return/<orderId>` |
| `already-owned` | The member already has the course (`ALREADY_ENROLLED`), or the order settled at once but its token could not be kept | Show "You already have this course". Never offer guest checkout |
| `fallback`, `price-changed` | The price moved since the page was shown. The kit quoted again once and starts nothing at a price the page did not show. `result.quote` holds the new price when it could be read | Show the new price; the next click uses it |
| `fallback`, `checkout-disabled` | The workspace has website checkout off | Use your guest checkout's own fallback |
| `fallback`, `signed-out` | No session, or the API said it is over (the cookie is cleared) | Use your guest checkout |
| `fallback`, `not-available` | This API has no member checkout | Use your guest checkout |
| `fallback`, `refused` | Another refusal; `result.refusal` holds its code (for example `BUYER_NOT_ELIGIBLE`) | Say checkout isn't available for this course, or use your guest checkout |
| `fallback`, `unavailable` | The API could not answer (busy, down, a timeout). A start is never retried | Say checkout isn't available right now, or use your guest checkout |
| `fallback`, `storage-unavailable` | The browser could not keep the order token, so the return page could not read the order. The browser is not sent to payment | Use your guest checkout |

A settled order (nothing owed) always answers `already-owned`, never a `fallback`, even when its order token could not be kept. The API issues a token for every start; a missing one means a misconfigured API, which the API reports itself.

### The CSRF value

`/session/end` and `/session/checkout` take a same-site POST only, carrying the CSRF value in the form. Both use one rule. The CSRF cookie is `HttpOnly`, so the page gets the value from the server:

- **server mode:** `signOutToken(kit)` (Next) or `signOutFormToken(kit, req, res)` (Node), rendered into the page;
- **client mode:** `/session/me`'s `signOutToken`.

### What your return page reads

Before it navigates, `startMemberCheckout` stores one record in `sessionStorage` under `storageKey(orderId)`:

```json
{ "orderId": "<24 hex>", "token": "<order read token>", "email": "", "coursePath": "/courses/x", "expiresAt": "<ISO time>", "member": true }
```

- `email` is always `""`: the kit stores no contact detail with a member's order.
- `member: true` tells your return page this is a member's order, so it can skip the guest's "Log in with …" hint.
- The return page confirms the payment and reads the order with `token`, exactly as for a guest. The token is never put in an address.

## 7a. Verify the buyer's email before payment (v0.2.0)

When the workspace's `websiteCheckoutStatus.verifyEmail` is `"before-payment"`, a signed-out buyer proves their email by code before paying. The guest checkout start is refused for such a workspace. A buyer already signed in on your website skips the step and uses member checkout (section 7).

**The code step makes no account and no session.** A right code gives your server a short-lived verified-email proof, which the kit keeps in the HttpOnly `__Host-zw_proof` cookie. It never reaches page JavaScript or an address. Payment goes ahead against it. After payment the buyer continues into the app, which creates the account or signs the member in with the same proof, so nobody types a second code.

```tsx
"use client";
import { CODE_STEP_COPY, CodeStepLiveRegion, fillCopy, useCodeStep } from "@zwingd-ce/website-kit-next/client";

const step = useCodeStep({
  offer,
  expectedTotalMinor,                 // the guest total the page showed
  expectedCurrencyCode,               // its currency, e.g. "USD"
  country,                            // the master-data country id that total was priced in (optional)
  storageKey: (id) => `mysite:checkout:order:${id}`,
  terms,                              // [{ type, version }] when the workspace requires terms
});
<input {...step.emailInputProps} value={email} onChange={...} />
step.sendCode(email, { botToken });   // email → sending → code; focus moves to the code input
<input {...step.codeInputProps} />    // ONE input: "123 456" pastes as 123456; Tab leaves it
<input {...step.termsInputProps} />   // "I agree to the {terms links}." when state.termsRequired
step.verify();                        // → paying (straight to payment), or → confirm-price
step.priceLine; step.payLabel;        // "Your member price is $79.00." / "Pay $79.00"
step.pay();                           // the "Pay {amount}" press
step.resend(); step.changeEmail();
<CodeStepLiveRegion step={step} />    // the kit's polite live region; keep it mounted
```

- **Copy.** `CODE_STEP_COPY` is the signed copy (spec §8a), word for word. Restyle it; never reword it. `fillCopy(line, { email })` fills `{email}`, `{seconds}`, `{minutes}` and `{amount}`; draw your links to the legal documents where `{terms links}` is.
- **Country.** Pass `country`, the master-data country id (24 hex, the same `_id` your guest quote and start take as `country`) that `expectedTotalMinor` was priced in, for example the one the buyer picked in your pop-up. The re-quote uses it, so a buyer who is not a member sees the same total and goes straight to payment. Without it the kit's `visitorCountry` setting (the geo header) is used. One of the two is required: with neither, the API refuses the start of a buyer who is not an active member (`HOSTED_GUEST_INVALID`, field `visitorCountry`), after the code has been spent. For a member the API still prices by the member's own profile country first (A2), so a member may see a changed total.
- **After the code** the same request re-quotes with the proof. If the total is the one the page showed, the browser goes straight to payment ("Taking you to payment…"). If it changed (a member's price), the step shows "Your member price is {amount}." and a "Pay {amount}" button; nothing is charged until it is pressed. `already-owned` means the buyer has the course.
- **Errors** are keyed by `reason`, and `state.error.field` names the input they belong to (`email`, `code`, `terms`, `payment`). The input props carry `aria-invalid` and `aria-describedby` with `step.ids`: draw the message with the matching id. A wrong or expired code stays on the step and focus goes back to the input; locked or rate-limited shows the wait; the resend cap shows its own line with the wait; terms required shows the tick box, focuses it and stays recoverable; an invalid email reads "Enter a valid email address."; anything else is the generic line.
- **Expired code.** "Send a new code" on an expired ticket starts again with the email the step holds. No need to retype it.
- **Live region.** `<CodeStepLiveRegion>` says the countdown once when it starts and once when "Send a new code" is ready (never every second), and "Taking you to payment…". The visible resend label ticks on its own and is not a live region.
- **One verify per submit.** A send, resend, verify or pay in flight ignores another one, and `busy` is true while it runs.
- **The order record.** Before the browser leaves for payment, the kit keeps `{ orderId, token, email: "", member: false, coursePath, expiresAt }` in `sessionStorage` under your `storageKey`, as member checkout does.
- **Reload.** The open ticket lives in the HttpOnly `__Host-zw_ticket` cookie, so a reload after the mail app resumes the code step without a new code. The browser never sees the ticket.
- **Drop-off.** With `offer`, the kit reports `code_sent` after a start. The start waits for it for at most 2 s, because a promise left running is dropped on serverless hosts. A failed report never fails the start. Identity records "verified" itself (B5).

### The thank-you page

On the return page's **server**, `await getCheckoutContinue(kit, { orderId })` (`@zwingd-ce/website-kit-next/server`) reads the proof context and answers the button for that order: `{ orderId, label: "Continue sign-up" | "Go to my course", action, continueAs, signInUrl }`, or `null` when this browser holds no proof that is still good, the proof did not start this order in this browser, or the context read fails (an API fault). Draw it with `<CheckoutContinueButton next={next} storageKey={...} />` (client; drawn only when this tab holds the order's record), or show your usual course link when it is `null`. Keep `continueAs` out of browser storage, addresses and logs.

```tsx
// app/checkout/return/[orderId]/page.tsx (Server Component)
const next = await getCheckoutContinue(zwingd());
return next ? <CheckoutContinueButton next={next} /> : <a href={courseUrl}>Go to my course</a>;
```

One press on your website. The button POSTs (same-site, with `csrf`) to the kit's `/session/checkout-continue`, which mints the 60-second, single-use continue nonce at that moment, never on the page load, and answers `{ nonce, continueUrl }`. The button then submits a hidden form POST carrying the nonce to the app's `/session/checkout-continue`. The nonce stays in that press handler and the form's body (the default submit removes the form once sent; a custom `submit` should too): never in state, storage, an address or a log. The proof itself never leaves your server. The app then shows "Continue as {email}" and waits for its own press before signing in, which stops login CSRF. If the continue cannot be made (no proof, an expired one, any fault), the press opens the app's normal sign-in (`signInUrl`). The button needs JavaScript: it reads the form value in the browser, because the `SameSite=Strict` cookie is not sent on the return from the payment page.

- **A custom storefront** calls the same API routes from its own server: `POST /api/external/session-handover/code/start|resend|verify`, then `checkout/quote` and `checkout/start` with `checkoutProof` and `buyerIp` (never from a browser), and `checkout-proof/context` and `checkout-proof/continue` for the thank-you page, each with `realm`, `origin` and `Authorization: Bearer <secret>`.

## 8. Member events

A member signed in on your website registers for an event without typing a name, an email or anything their profile already answers, and sees that they are registered. A visitor who is not signed in keeps your guest registration form.

1. **Make it once on the server:** `const events = createMemberEvents(kit)`.
2. **Read the member's own seat and form** from a same-origin route of yours (never in a cached page), on the server: `getMemberEvent(events, slug)` (Next: from `@zwingd-ce/website-kit-next/server`), or `events.getMemberEvent(cookies, slug)`. Answer it with `Cache-Control: no-store` and `Vary: Cookie`.
   - `event.viewerStatus` is `REGISTERED`, `WAITLISTED` or null (no seat). `event.ended` is true once the event is over.
   - `event.form` is null when nothing is asked (one-click register) or the event takes no in-app registration now. Otherwise ask only the questions whose `viewerPrefill` is null, the consents (unticked), and the phone only when `form.phone` is `REQUIRED`.
3. **Register** from that route on a same-site POST: `registerMemberEvent(events, slug, { answers, consents, phone })`, sending only what the form asked. It is never retried.

| `status` | What happened | What the page does |
|---|---|---|
| `ok` | Read: the member's seat and form. Register: `seat` is `REGISTERED` or `WAITLISTED` | Show the form, or the registered / waitlisted panel |
| `signed-out` | No session cookie; the API was not asked | Show your guest form |
| `ended` | The API said the session is over | Clear the cookie (`kit.clearSessionCookie()`), then show your guest form |
| `refused` | `reason`: read `NOT_FOUND` or `NO_MEMBER_ROLE`; register `ALREADY_REGISTERED`, `ANSWER_INVALID` (with `fields`), `CONSENT_REQUIRED`, `FORM_CHANGED`, `CLOSED`, or another code | `NO_MEMBER_ROLE`: your guest form. `ALREADY_REGISTERED`: the registered panel. `FORM_CHANGED`: read again. Otherwise say why |
| `not-available` | This API has no member events (404) | Show your guest form |
| `unavailable` | Busy, down, rate limited, a timeout or a malformed answer | Say "Couldn't load your registration" with a Retry. Never fall back to the guest form for a signed-in member |
| `invalid-request` | A malformed slug or registration (a bug in the page); the API was not asked | Fix the page |

A consent's `labelHtml` is the workspace's own wording, sanitised by the platform; draw it as the guest form does.

## 8a. Forms (the Forms API)

Show a workspace's published form on your own pages, in your own design, and submit it with the bot check and the campaign data the workspace's reports need. It calls the public Forms API (`GET /api/v1/forms/:slug`, `POST /api/v1/forms/:slug/submit`, with the `realm` header), as documented in cms-backend's `docs/forms-api.md` (attribution contract v1).

**Everything here is optional.** A client made with only `apiUrl` and `realm` sends exactly the request client sites send today. Each extra header is sent only when there is a value, so upgrading the kit changes nothing until you use the options below.

| Option | What it sends | When |
|---|---|---|
| `apiUrl` | The Forms API (CMS) address, for example `https://cms.example.com`. https, or http on localhost | Always |
| `realm` | The `realm` header | Always |
| `siteKey` | `x-form-site-key: <key>`: the site key your workspace admin registered for this site (Forms › sites). An identifier, not a secret | Only when set. Needed on **server-side submits** (Server Actions, route handlers): they have no browser `Origin`, so without it the submission's origin site reads "Not recorded" |
| `channel` | `x-form-channel`: `WEBSITE_PAGE`, `EMBED` or `HOSTED_PAGE` | Only when set on `createFormsClient` (meant for server-side callers; from a browser the header needs cms-backend#340's CORS). `useZwingdForm` claims `WEBSITE_PAGE` in `meta.channel` instead, which cms reads the same way, so a browser submit needs no new header. The server records a claim only when it can confirm it, and never refuses a submission over it |
| the widget's token | `x-bot-token: <token>` | Only when the form read returned `botCheck` and the widget gave a token. Never an empty header |

Suggested environment names: `ZWINGD_FORMS_API_URL`, `ZWINGD_REALM` and `ZWINGD_FORM_SITE_KEY` on the server. All three are public values, so a browser form may read them as `NEXT_PUBLIC_*`.

### In the browser: `useZwingdForm` (Next)

```tsx
"use client";
import { FormBotCheck, useZwingdForm, type PublicForm } from "@zwingd-ce/website-kit-next/client";

export function Enquiry({ form, country }: { form: PublicForm | null; country: string | null }) {
  const zf = useZwingdForm({
    slug: "enquiry",
    apiUrl: process.env.NEXT_PUBLIC_ZWINGD_FORMS_API_URL!,
    realm: process.env.NEXT_PUBLIC_ZWINGD_REALM!,
    siteKey: process.env.NEXT_PUBLIC_ZWINGD_FORM_SITE_KEY, // optional
    form, // optional: read on the server with createFormsClient(...).getForm(slug); else the hook reads it
    place: { country },
  });
  if (zf.result?.status === "ok") return <p>{zf.result.successMessage ?? "Thank you."}</p>;
  const send = (el: HTMLFormElement) => {
    const { website, ...answers } = Object.fromEntries(new FormData(el)); // `website` is the hidden bait field
    void zf.submit(answers, { website: String(website ?? "") });
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); send(e.currentTarget); }}>
      {/* your fields, from zf.form?.fields, and the hidden bait field `website` */}
      <FormBotCheck form={zf} />
      {zf.error && <p role="alert">{zf.error}</p>}
      <button disabled={zf.submitting}>{zf.form?.submitLabel ?? "Send"}</button>
    </form>
  );
}
```

- **Bot check.** When your workspace's bot protection is on, the form read carries `botCheck: { provider: "turnstile", siteKey, action }`. `<FormBotCheck form={zf} />` then draws Cloudflare's Turnstile widget with that site key and action; otherwise it draws nothing. Your Content-Security-Policy must allow `https://challenges.cloudflare.com` in `script-src` and `frame-src`. If the script cannot load, the submit goes without a token and the workspace's setting decides: **observe** (the default) stores it, **enforce** refuses it.
- **Tokens are single-use.** The widget is reset after every submit that sent a token, and after a bot-check refusal. `zf.awaitingBotCheck` is true while the form asks for the widget and it has no token yet; you may disable the button on it. It turns false if the widget cannot run (a blocked script, a widget error), so the form is never stuck.
- **Deploy order.** Without `siteKey`, a browser submit sends no new header: the channel goes in `meta.channel`, and `x-bot-token` is sent only once cms answers `botCheck` (cms-backend#342, which also allows the header in CORS). So it works whatever order cms is deployed in. `siteKey` in the browser sends `x-form-site-key`, which needs cms-backend#340 deployed first (it allows the header in CORS); until then the browser's preflight stops the submit and the result is `unavailable`. Server-side submits have no preflight.
- **Your site's address must be allowed by the CMS (CORS) first.** A browser form posts from your site's own address to the CMS, which answers only addresses it already allows (its configured list and your workspace's own domains in identity). Registering a site under **Forms › Registered sites** names the site in your submissions; it does **not** allow its address. Ask the Zwingd team to add your site's address before you go live; until then every read and submit from the browser answers `unavailable`. Server-side submits (Server Actions, route handlers) are not affected.
- **A bot check switched on after the page loaded.** If the workspace turns bot protection to enforce while a form read without `botCheck` is on screen (or you passed a cached `form`), the first submit is refused `bot-check-failed`; the hook then reads the form again, so the widget draws and the next submit can pass.
- **Results** (`zf.result.status`) and the visitor's sentence (`zf.error`):

| `status` | What happened | `zf.error` (default; pass `copy` for your own) |
|---|---|---|
| `ok` | Stored. `successMessage` is the form's own | null |
| `bot-check-failed` | `400 BOT_CHECK_FAILED`: enforce, and no token or a bad one | "We couldn't confirm you're human. Please try again." |
| `bot-check-unavailable` | `503 BOT_CHECK_UNAVAILABLE`: the check could not run | "Verification is temporarily unavailable. Please try again shortly." |
| `refused` | Another 400: an answer was refused. `message` is the API's sentence for you, not the visitor | "Some answers weren't accepted. Please check them and try again." |
| `not-found` | The form is unknown, a draft, paused or removed | "This form is no longer available." |
| `rate-limited` | 429: the form's daily limit | "This form can't take more answers today. Please try again tomorrow." |
| `unavailable` | Down, busy, a timeout or an answer the kit cannot read | "We couldn't send the form. Please try again." |

A submit is never retried, and only one runs at a time.

### Consent blocks (Forms B1)

A form can ask for consents from the workspace's consent library (cms-backend#337, `docs/forms-api.md` §2.1). Each one arrives in `form.fields` as `type: "consent"` with `consent: { key, version, wording, required, allowPreTicked }`. `zf.consents` lists them (`consentBlocksOf(form)` on the server).

- **Draw** each block with `<FormConsent form={zf} block={b} />` (`zf.consents.map(...)`): an unticked box named by the block's `fieldKey` and `consent.wording` **exactly**, as plain text with its line breaks. If you draw it with your own markup instead, draw the same, and pass the field keys you drew in `consentsDrawn`. Tick it in advance only if `consent.allowPreTicked` is true, and then pass its field key in `consentsShownTicked`.
- **Only what you drew is recorded.** `zf.submit(answers)` answers a Consent block only when `<FormConsent>` drew it or its field key is in `consentsDrawn`. A block you did not draw is never sent: the CMS would otherwise record that the visitor saw words they were not shown. Each answer goes in the body's `consents` as `{ key, accepted, presentedTicked, wordingVersion }`, and every block's tick (`true`, `"on"`, `"yes"`, `"true"` or `"1"`) is taken out of `answers`. `presentedTicked` is exactly what you said you drew (`consentsShownTicked`); the CMS refuses a box shown ticked that the item does not allow, so never draw one ticked unless `consent.allowPreTicked` is true.
- **Refusals:** a required consent not ticked, or a box shown ticked that the item does not allow, is a 400 (`refused`). If the wording changed after the page read the form, the submit is refused 409 and the result is `consent-changed` ("This form was just updated. Please reload the page and try again."); read the form again.
- **Server-side submits:** `const { data, consents } = formSubmissionOf(form, Object.fromEntries(formData), { drawn: fieldKeysYouDrew })`, then `forms.submit(slug, { data, consents })`. `formSubmissionOf` takes the consent ticks out of `data` (the CMS refuses them there; `forms.submit` also drops a `data` key named by an answer in `consents`).
- **Older sites** that don't draw Consent blocks keep working on every form without one. A form whose Consent block is required can't be sent by a site that doesn't draw it: it never showed the wording.
- **Deploy order:** cms-backend#343 before a site sends `consents` (an older CMS refuses the unknown key).

| `status` | What happened | `zf.error` |
|---|---|---|
| `consent-changed` | 409: a consent's wording changed since the page loaded. `useZwingdForm` reads the form again, so the new wording is drawn | "This form was just updated. Please reload the page and try again." |

### Tracking fields

Every submit sends what the kit knows of the attribution contract in `meta`, and leaves out what it does not know (the server shows it as "Not recorded"; nothing is guessed):

- **Page:** `pageUrl` (the page the form is on), `landingPageUrl`, `initialReferrer`, `lastReferrer`. Addresses are sent **without their query or fragment**, which can hold personal data.
- **This visit:** `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `utm_id`, `utm_keyword`. The page's own tags when it has any, else the ones this visit arrived with.
- **First visit:** the same tags as `first_utm_*`, and `first_seen_at`.
- **Ad clicks:** `gclid`, `gbraid`, `wbraid`, `fbclid`, `msclkid`, `li_fat_id`, `ttclid`.
- **Place:** `timezone` from the visitor's browser; `country` and `city` only when you pass them in `place`, from your own source (for example your edge's geo headers).

Mount `<FormAttributionCapture />` once, in your root layout, to keep the visit between pages. The first visit is kept only when you turn it on: `<FormAttributionCapture rememberFirstVisit />` (off by default). These are **your site's cookies, under your visitors' consent**: turn `rememberFirstVisit` on only when your site may keep it, for example once the visitor accepts analytics cookies (pass `enabled={consented}` too if even this visit's cookie needs consent on your site). Off, a submission carries this visit only, and the first visit reads "Not recorded". It keeps up to two first-party cookies:

| Cookie | Holds | Lifetime |
|---|---|---|
| `zw_form_first` | Only with `rememberFirstVisit`. The first visit's campaign tags and `first_seen_at`. Written once, when there is none, and **never overwritten**: a later campaign is a later touch | 90 days |
| `zw_form_visit` | This visit's campaign tags and click ids, its landing page and its external referrers (no query) | The browser session |

They hold campaign tags, click ids, a time and page addresses (without their query) only, never answers or contact details, and each is kept under 1,500 bytes (values are shortened, and addresses dropped first, rather than risk a cookie the browser would refuse). If your page paths themselves carry personal data (for example `/unsubscribe/<email>`), don't mount the capture on those pages. If your site asks for consent before marketing cookies, render it only after consent (`<FormAttributionCapture enabled={consented} />`). Without it, a submit still sends the page's own tags, click ids, address and time zone.

### On the server: Server Actions and route handlers

```ts
"use server";
import { headers } from "next/headers";
import { createFormsClient } from "@zwingd-ce/website-kit";
import { formSubmitContext } from "@zwingd-ce/website-kit-next/server";

const forms = createFormsClient({ apiUrl: process.env.ZWINGD_FORMS_API_URL!, realm: process.env.ZWINGD_REALM!, siteKey: process.env.ZWINGD_FORM_SITE_KEY });

export async function submitEnquiry(formData: FormData) {
  const ctx = await formSubmitContext({ place: { country: (await headers()).get("x-vercel-ip-country") } });
  return forms.submit("enquiry", {
    data: { email: String(formData.get("email") ?? "") },
    website: String(formData.get("website") ?? ""),
    botToken: String(formData.get("cf-turnstile-response") ?? ""), // the widget's token, posted with the form
    ...ctx, // meta, and the visitor's user agent and forwarded-for
  });
}
```

`formSubmitContext()` reads the page from the request's `referer`, the two attribution cookies, and the visitor's `user-agent` and `x-forwarded-for`, so the submission's device is the visitor's, not your server's. In the page's form, draw the widget with `<FormBotCheck check={form.botCheck} key={attempt} />`: Turnstile then puts its token in the form as `cf-turnstile-response`, which the action forwards as `botToken`. Tokens are single-use, so change `key` after each submit to draw a fresh widget. The client sends `x-bot-token` only when it is not empty. Other servers use `createFormsClient` and `formAttributionMeta({ cookies, pageUrl, place })` from the core in the same way.

The consent block (cms-backend#337) is not in the kit yet; it comes with Phase 2.

## 9. What never to do

- Never prefix a `ZWINGD_*` setting with `NEXT_PUBLIC_`, or send the client secret, the session token or the order token anywhere but where the kit sends them.
- Never log a token, the client secret or the order token. The kit itself logs nothing.
- Never take a return address from the browser. The kit always returns to `<origin>/checkout/return/<orderId>`.
- Never send a price the page did not show. `expectedTotalMinor` is the member quote's `totalMinor`, unchanged.
- Never start a hand-over on a page view. Only a click on "Log in" starts one.
- Never show a sign-in form or collect a password on your website. The only code your website takes is the checkout code step (section 7a), through the kit's routes.
- Never send the checkout proof to page JavaScript, an address, storage, analytics or a log: the kit keeps it in an HttpOnly cookie. The continue nonce reaches only the thank-you button's press handler, which puts it in the body of a form POST. Never store it, log it or put it in an address.
- Never mint the continue nonce on a page load. Only the buyer's press on the thank-you button does.
- Never put a visitor's answers or contact details in `meta` or in the attribution cookies. They carry campaign data only.
- Never reuse a Turnstile token: the kit resets the widget after each submit that sent one.

## What the kit does for you

- **Callback:** the code is exchanged exactly once, and a failed exchange is never retried.
- **Saved path:** the `next` path is checked against the contract's saved-path rule and its fixtures. Anything that is not a same-origin path becomes `/`.
- **Cookies:** all three are `__Host-`, `HttpOnly` and `Secure`. Each removal also carries `Secure; Path=/`.
- **Sign-out:** the cookies are cleared whatever the API answers, and the member is sent on to the app's sign-out.
- **Session checks:**
  - a check is cached for 60 seconds;
  - the session is dropped only on `active: false`, never on a 429, a 503 or a timeout;
  - contact details are answered only from a check under 60 seconds old, so use `freshMember` / `getCheckoutMember` before a checkout prefill.
- **Member checkout:** the server calls the API with the client secret and the session cookie's token, waiting 10 s for a quote and 30 s for a start.
- **Member events:** the same, waiting 10 s for a read and 15 s for a registration. Only the contract's fields are sent and kept; a registration is never retried.

## Local development

1. Set `ZWINGD_INSECURE_LOCAL_COOKIES=true` and `ZWINGD_SITE_ORIGIN=http://localhost:3100`.
2. Have the platform team list that origin for the dev workspace.
3. Run `pnpm --filter next-site dev`.

## Development

```sh
pnpm install
pnpm -r type-check && pnpm -r test && pnpm -r build
```

**Releases:**
1. Run `pnpm -r test` with a `zwingd-backend` checkout beside this repo, so the saved-path fixtures test compares against the contract. CI cannot read the private repo and skips it.
2. Push a tag `vX.Y.Z`. The release workflow publishes every package after type-check, tests and build pass.

The version bump and the publish are the operator's.
