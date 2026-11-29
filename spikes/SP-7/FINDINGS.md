# SP-7 Findings: pairing cookie and SSE in browsers

## 1. Question

> Does the pairing link and `HttpOnly`, `SameSite=Strict` cookie on `127.0.0.1` work in the default browsers and in an embedded browser pane (Orca's), and does the SSE stream stay connected there for 30 minutes?

*(Source: `spec/plan/items.md` row SP-7. Feeds SV-4.)*

## 2. Answers

| Browser | Pairing link + cookie | Cookie sent on later requests | SSE connected 30 min | Events handled by the page while the screen was off |
|---|---|---|---|---|
| Safari 27.2 (macOS 27.2.1) | **Yes** | **Yes** (navigation, `fetch`, `EventSource`) | **Yes**: 30.96 min, 0 disconnects, 0 reconnects | **No**: 0 of 30 `change` frames handled (page suspended, see 6.3) |
| Chrome 158.0.8127.37 | **Yes** | **Yes** | **Yes**: 30.96 min, 0 disconnects, 0 reconnects | **Yes**: 30 of 30 |
| Orca 1.4.278 embedded browser (Electron) | **Yes** | **Yes** | **Yes**: 30.77 min, 0 disconnects, 0 reconnects | **Yes**: 30 of 30 |

The soak was stopped by the spike, not by a browser: all three streams were still open when the server shut down at 12:49:54 UTC.

Two problems SV-4 must handle (section 7):

1. **A pairing link opened from another site does not sign the page in**, in all three browsers. The cookie is stored, but the `303` follow-up `GET /` is a cross-site navigation, so the `SameSite=Strict` cookie is not sent and the user sees the sign-in page. A `200` page that navigates to `/` itself fixes this in all three (6.2).
2. **Cookies ignore the port.** Every server on `127.0.0.1`, whatever its port, receives the browser's `plexus_session` cookie, and pairing with one replaces the cookie for all of them (6.4).

## 3. Environment

- macOS 27.2.1 (26B131), Apple silicon; Node v26.3.1 (spike tests also pass on Node 22.13.0).
- Safari 27.2, Google Chrome 158.0.8127.37, Orca 1.4.278. Firefox not installed.
- All servers bound to `127.0.0.1` on a random free port (port 0). Nothing installed.
- The run was at about 01:20 local time: the display had been asleep for hours (`HIDIdleTime` 10,004 s, `displaysleep 60`), with system sleep held off by `caffeinate`. So every browser window was "not visible" for the whole run. This matters for Safari (6.3).

## 4. Method and scripts

Observation is server-side only: every request, cookie presence, ping and disconnect is logged with a timestamp. Safari and Chrome were opened with `open -a`; Orca's pane with `orca tab create --url`, and inspected with `orca cookie get` and `orca eval`.

| File | Purpose |
|---|---|
| `pair-server.mjs` | `createSpikeServer({ now, newCode, newSessionId, log })`: H1/H2 checks, `/pair` (60 s, single use, `303` + cookie; `?via=page` variant), `/api/events` (hello, `: ping` on `tick()`, `change` frames on `change()`), `/api/q`, `/` (page with `EventSource` that fetches `/api/q?seen=<rev>` for each frame), `/__spike/xsite` (cross-site launcher), `/__spike/raw` (reads the stream with `fetch`), `/__spike/link` (issues a code; needs the control token) |
| `run-server.mjs` | Live runner: real clock and `crypto.randomBytes(32)` codes and ids, ping every 20 s (S5), `change` every 60 s, stops after N minutes, writes `state.json` and `log.jsonl` |
| `link.mjs` | Prints a one-time pairing link for a browser label |
| `summarize.mjs` | One row per SSE connection: opened, pings, changes, alive minutes, close; `/api/q` count per browser |
| `sp7.test.mjs` | `plan:SP-7-1` … `plan:SP-7-5`: deterministic tests of the server with an injected clock and ids |

Reproduce:

```text
node spikes/SP-7/run-server.mjs <out> 40
node spikes/SP-7/link.mjs <out> safari     # open the printed link within 60 s
node spikes/SP-7/summarize.mjs <out>
```

## 5. Cookie attributes and headers observed

### 5.1 Response to a valid code (all browsers)

```http
HTTP/1.1 303 See Other
Cache-Control: no-store
Location: /
Set-Cookie: plexus_session=<43-char base64url>; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000
```

All three accepted it. Orca's cookie store (`orca cookie get`) holds:

```json
{ "name": "plexus_session", "domain": "127.0.0.1", "path": "/", "httpOnly": true,
  "sameSite": "Strict", "secure": false, "session": false, "size": 57,
  "expires": 1798546747.6 }
```

`expires` is exactly the `Set-Cookie` time plus 2,592,000 s. The cookie is host-only (no `Domain`), not `Secure` (plain http on loopback is accepted without it), and `document.cookie` in the page is `""` (HttpOnly works). Safari and Chrome stores were not read (no GUI automation); their behaviour is shown by the server log.

### 5.2 Request headers the server saw (identical in Safari, Chrome and Orca)

| Request | `Host` | `Origin` | `Sec-Fetch-Site` | `Sec-Fetch-Mode` | Cookie sent |
|---|---|---|---|---|---|
| `GET /pair?code=…` opened from outside the browser (`open -a`, `orca tab create`) | `127.0.0.1:<port>` | absent | `none` | `navigate` | n/a |
| `GET /` after the `303` | `127.0.0.1:<port>` | absent | `none` | `navigate` | **yes** |
| `fetch('/api/q')` (GET, custom header) | `127.0.0.1:<port>` | absent | `same-origin` | `cors` | yes |
| `new EventSource('/api/events')` | `127.0.0.1:<port>` | absent | `same-origin` | `cors` | yes |
| `GET /pair` script-navigated from `http://localhost:<port>` | `127.0.0.1:<port>` | absent | `cross-site` | `navigate` | **no** |
| `GET /` after that `303` | `127.0.0.1:<port>` | absent | `cross-site` | `navigate` | **no** (even when a valid cookie was already stored) |

Same-origin `GET` requests, including `EventSource`, carry no `Origin` header in any of the three, so H2 never applies to them and H4 (Origin required for non-`GET` cookie requests) is the check that matters. `localhost` and `127.0.0.1` are different sites to all three browsers.

## 6. Results in detail

### 6.1 Pairing from outside the browser

Opening the link from a terminal or Orca (`Sec-Fetch-Site: none`) works everywhere: `303`, cookie stored, `GET /` 1–10 ms later with the cookie, then `/api/q` and `/api/events` with the cookie.

### 6.2 Pairing started from another site

A page on another site (here `http://localhost:<port>`) navigates to the `127.0.0.1` pairing link. In all three browsers the server issues the cookie, but the `303` target `GET /` arrives with `Sec-Fetch-Site: cross-site` and **no cookie**, so the user lands on the sign-in page with a now-used code. A reload keeps the cross-site context (Orca re-sent `GET /` as `cross-site`, no cookie).

Variant `/pair?code=…&via=page`: answer `200` with the same `Set-Cookie` and a page that does `location.replace('/')` (plus `<meta http-equiv="refresh" content="0;url=/">`). The next `GET /` is `same-origin` **with the cookie** in Safari, Chrome and Orca, and `/api/events` opens. It also keeps `/pair?code=` out of history, as `ux/settings.md` 3.2 wants.

The same applies to any plain dashboard link (no code) followed from another site, for example from a web page in Jira or GitHub: an already signed-in browser does not send the cookie on that navigation and gets the sign-in page. Inferred from the second row above; not separately tested.

### 6.3 SSE soak (30 minutes)

```text
conn  browser  opened (UTC)    pings  changes  alive at close  closed by
1     safari   12:18:56.555    92     30       30.96 min       server shutdown 12:49:54
2     chrome   12:18:56.949    92     30       30.96 min       server shutdown 12:49:54
3     orca     12:19:08.018    92     30       30.77 min       server shutdown 12:49:54
/api/q requests (1 on load + 1 per change handled): safari 1, chrome 31, orca 31
```

- No browser closed or reopened its stream; no `Last-Event-ID` reconnects. Every server write succeeded.
- Chrome and Orca handled every `change` frame within milliseconds, with the display asleep.
- Safari kept the TCP stream open but its page handled none of the 30 frames. Further checks:
  - A fresh Safari page handled `hello` at once, with or without a 2 KB padding comment first, so it is not response buffering.
  - A page reading the stream with `fetch` saw the `hello` chunk and one `: ping` chunk 16 s later, then nothing more, while the server kept writing.
  - `open -a Safari` to bring it forward did not change this; the display was asleep throughout.
  - Conclusion (inference): Safari suspends script in pages it considers not visible, here because the display was off. Whether the page catches up when it becomes visible again was not observed; see 9.

### 6.4 Cookies ignore the port

Chrome and Safari sent the `plexus_session` cookie set by the server on port 50038 to a second spike server on port 51449. A second pairing replaces the one cookie for every tab: after the cross-site pairings (6.2), the earlier Chrome and Orca tabs' `/api/q` requests carried the new session. Since the cookie is keyed by host, name and path only, pairing with a server on one port replaces the cookie for servers on every other port. A server on `127.0.0.1` receives the cookie whatever its port.

## 7. What SV-4 must do

1. **Answer a valid `/pair` with a `200` page, not a `303`.** Same `Set-Cookie`; the body navigates to `/` with `location.replace('/')` and a `<meta http-equiv="refresh" content="0;url=/">` fallback; `Cache-Control: no-store`. This makes pairing work when the link is opened from another site (6.2) and keeps the code out of history. `api/http.md` 5 step 3 says `303 See Other`; this needs a spec change request (SCR) before SV-4.
2. **Keep the cookie exactly as specified:** `plexus_session=<id>; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`, host-only, no `Secure`. All three browsers accept and send it.
3. **Treat an unknown `plexus_session` value as no credential (401), not an error.** Cookies are shared across ports (6.4), so the cookie may come from another Plexus instance or an old run.
4. **Sign-in page: on a navigation with `Sec-Fetch-Site: cross-site` and no cookie, navigate to the same URL once from the page** (same mechanism as item 1) before showing the sign-in text. This makes dashboard links followed from other sites work in an already signed-in browser. Optional for everyday use; inferred, not tested.
5. **SSE:** a 20 s `: ping` keeps the stream open for at least 30 minutes in all three browsers; no change needed. The dashboard should refetch what it shows when the page becomes visible again (`visibilitychange`), because Safari may not run handlers while hidden (6.3).
6. Use `127.0.0.1` in the pairing link, as specified. A page on `localhost` is a different site and has a different cookie jar entry.

## 8. Scenarios

`node --test spikes/SP-7/sp7.test.mjs` (Node 26.3.1 and 22.13.0): 5 pass.

| Test | Checks |
|---|---|
| `plan:SP-7-1` | Valid code: `303`, `Location: /`, `Cache-Control: no-store`, exact `Set-Cookie` |
| `plan:SP-7-2` | Used, expired (60 s + 1 ms on the injected clock) and unknown codes: `403`, expired text, no cookie |
| `plan:SP-7-3` | Bad `Host` is refused before the code is used |
| `plan:SP-7-4` | `/api/events` needs the cookie; `hello`, `: ping` and `change` frames; open and ping logged |
| `plan:SP-7-5` | `via=page` variant: `200`, same cookie, page navigates to `/` |

## 9. Open questions and not done

- **Safari when visible again:** not observed whether a suspended Safari page dispatches the queued frames or reconnects when the display wakes. Run the soak in the daytime with the Safari tab in front, then hide and show it. Item 7.5 covers it either way.
- **Windows browsers** (Edge, Chrome) not run; the items row lists Windows. Steps: same commands as section 4 on Windows with `start msedge <link>`.
- **Safari and Chrome cookie stores** were not read directly; their attributes are inferred from the server log (the cookie was sent back as expected and not visible to scripts in Orca).
- **Cross-site dashboard links** (7.4) inferred, not tested end to end.
- Not handled, by choice: `Last-Event-ID` replay, connection limits, sliding expiry, sign-out. These are SV-4/SV-5 behaviour, not browser questions.
- Safari and Chrome tabs opened by the spike were left open: closing them needs AppleScript, which raised a macOS automation prompt and was abandoned. They point at stopped servers.
