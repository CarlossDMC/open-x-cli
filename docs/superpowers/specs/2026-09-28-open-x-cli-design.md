# open-x-cli — Design

Date: 2026-09-28
Status: Draft (awaiting review)

## 1. Goal

Automate a personal X (x.com) account **without the official X API**. A Chrome
extension acts inside the user's real, logged-in browser session; a CLI and an
MCP server issue commands to it. The tool is driven by both shell scripts/cron
and AI agents (e.g. Claude Code). It also sends notifications to Discord.

All code, docs, and CLI output are in English.

### Success criteria

- `x post`, `x reply`, `x timeline`, `x notifications`, `x notify` work end to
  end from WSL against Chrome on Windows.
- Posting supports text, images (up to 4), and video (1).
- Writes are confirmed by X's server response (real tweet ID), not by UI state.
- Stable `--json` output and exit codes suitable for scripts.
- MCP tools usable from an AI agent.
- Discord receives action results, health alerts, new mentions/replies, and
  manual messages.
- From X's point of view, activity looks like the user using x.com normally.

### Non-goals (v1)

- Official X API usage.
- Scheduling posts (can be done externally via cron + CLI).
- Likes, reposts, quotes, deletes, DMs.
- Multiple accounts.
- Headless / server (24/7 without the user's PC) operation.
- Fingerprint spoofing, CAPTCHA bypass, or any anti-detection beyond acting
  through the real UI at human pace.

## 2. Environment

- Chrome runs on **Windows** and stays open while automating.
- CLI, daemon, and MCP server run in **WSL2** (Node 20+).
- Communication: WebSocket on `localhost` (reachable from Windows Chrome to
  WSL). Native Messaging is not used (Windows Chrome cannot easily spawn a WSL
  binary).

## 3. Approach: hybrid (passive reads, UI writes)

- **Reads are passive:** the extension navigates/scrolls x.com pages and
  intercepts the GraphQL responses the web app already loads
  (`HomeTimeline`, `NotificationsTimeline` / mentions, `TweetDetail`). No
  extra, unusual requests are made.
- **Writes go through the real UI:** the content script fills the real
  composer, attaches media via the real file input, and clicks "Post".
- **Human pacing:** randomized delays between actions, chunked typing with
  small pauses, and a configurable max-actions-per-hour limit.
- **Contained fragility:** all DOM selectors live in one file
  (`selectors.ts`), so X UI changes are fixed in one place.

Rejected alternatives:
- *DOM-only* (parse HTML for reads): poor data (no reliable IDs/metrics).
- *Direct internal GraphQL calls*: request patterns differ from the real app
  (missing client-generated headers), highest detection risk, query IDs rotate.

## 4. Architecture

```
[CLI `x`] ──┐
             ├─► daemon (Node, WSL) ◄── WebSocket localhost ──► Chrome MV3 extension (Windows)
[MCP]    ───┘   queue · rate limit                                 └─ content script on x.com
                watcher · notifier ──► Discord webhook
```

TypeScript monorepo (pnpm workspaces):

```
packages/
  shared/      protocol types + zod schemas, Tweet/Notification normalizers
  extension/   Chrome MV3 extension
  daemon/      local server: queue, rate limit, watcher, notifier
  cli/         `x` command
  mcp/         MCP server (stdio)
docs/
  smoke-test.md
```

## 5. Components

### 5.1 `shared`

- Protocol messages: `Command` (`{id, type, ...payload}`), `Result`
  (`{id, ok: true, data} | {id, ok: false, error: {code, message, details?}}`).
- Zod schemas for every command and result.
- Normalized domain types:
  - `Tweet`: `{id, url, author: {handle, name}, text, created_at, media[],
    metrics: {likes, reposts, replies, views}, in_reply_to?}`
  - `Notification`: `{id, type: mention|reply|like|repost|follow|quote, actor:
    {handle, name}, tweet?: Tweet, created_at}`
- Normalizers: X GraphQL response → `Tweet[]` / `Notification[]`. Promoted
  items/ads are dropped.
- Error code enum (see §7).

### 5.2 `extension` (Chrome MV3)

- **Service worker:** connects as a WebSocket client to
  `ws://localhost:7457`, authenticates with the pairing token, auto-reconnects
  with backoff. Receives commands and routes them to a dedicated x.com tab it
  opens and pins (reuses it if present).
- **Content script (x.com):** performs UI actions — open composer, type text in
  chunks, attach media, wait for upload/processing (Post button enabled), click
  Post; navigate to a tweet to reply; navigate/scroll `/home` and
  `/notifications`. Detects the login screen (`NOT_LOGGED_IN`).
- **Page-context script (injected):** wraps `fetch` and `XMLHttpRequest` to
  capture GraphQL responses (`HomeTimeline`, `NotificationsTimeline`,
  `TweetDetail`, `CreateTweet`) and forwards raw JSON to the content script.
- **Media:** receives file bytes from the daemon (binary frames), builds a
  `File`, assigns it to the composer's `<input type=file>` via `DataTransfer`,
  dispatches `change`.
- **Popup:** shows connection status (daemon connected, x.com logged in) and a
  field to paste the pairing token.

### 5.3 `daemon`

- Started with `x daemon start` (background) / `x daemon stop`.
- Listens on `localhost:7457`. Two connection roles:
  - **extension:** must present the pairing token and an `Origin` of
    `chrome-extension://<configured id>`. Only one extension connection at a
    time; a new one replaces the old.
  - **client** (CLI, MCP): must present the pairing token.
  Unauthenticated connections are closed. This prevents arbitrary web pages
  from issuing commands to localhost.
- **Queue:** strictly serialized; one action on the tab at a time. Every job
  (including watcher polls) goes through it.
- **Rate limit:** randomized delay between actions (configurable min/max),
  max actions per hour. Exceeding the limit returns `RATE_LIMITED_LOCAL` with
  a `retry_after`.
- **Media transfer:** CLI sends file paths; daemon reads bytes from the WSL
  filesystem and streams them to the extension in chunked binary frames, so
  Windows Chrome never needs access to WSL paths.
- **Watcher:** see §6.2.
- **Notifier:** see §6.3.
- **Config:** `~/.config/open-x/config.json`. **State:**
  `~/.config/open-x/state.json`. **Log:** `~/.config/open-x/daemon.log`.

Config shape:

```json
{
  "port": 7457,
  "token": "<generated by x pair>",
  "extensionId": "<chrome extension id>",
  "rateLimit": { "minDelaySec": 20, "maxDelaySec": 90, "maxActionsPerHour": 30 },
  "watch": { "enabled": true, "intervalMinutes": 10, "types": ["mention", "reply"] },
  "discord": {
    "webhookUrl": "https://discord.com/api/webhooks/...",
    "events": { "actions": true, "health": true, "x_events": true, "manual": true }
  }
}
```

### 5.4 `cli` (`x`)

```
x post "text" [--media <path>]...          # up to 4 images or 1 video
x reply <tweet-url|id> "text" [--media <path>]...
x timeline [--count 20] [--json]
x notifications [--count 20] [--mentions-only] [--json]
x notify "text"                            # send to Discord via daemon
x status [--json]                          # daemon / extension / login status
x pair                                     # generate token, print it for the popup
x daemon start|stop
```

- Human-readable output by default; `--json` prints the stable result schema.
- Local validation before sending: text ≤ 280 chars, media counts/types, files
  exist.
- Each error code maps to a distinct exit code (§7).

### 5.5 `mcp`

- MCP server over stdio, a thin client of the daemon (same as CLI).
- Tools: `read_timeline`, `read_notifications`, `create_post`,
  `reply_to_post`, `get_status`, `send_discord_notification`.
- Tool inputs mirror CLI flags; outputs are the JSON result schema.

## 6. Data flows

### 6.1 Post with media

`x post "hi" --media a.mp4`

1. CLI validates, sends `{id, type: "post", text, media: [path]}` to daemon.
2. Daemon enqueues; when its turn comes, waits the rate-limit delay, reads the
   file, sends command + bytes to the extension.
3. Extension ensures the x.com tab exists and is logged in, opens the composer,
   types in chunks, attaches media, waits until upload/processing finishes
   (Post button enabled), clicks Post.
4. Page-context interceptor captures the `CreateTweet` GraphQL response and
   extracts the real tweet ID. Success is based on this, not on the UI.
5. `{ok: true, data: {tweet: {id, url, text, created_at}}}` returns to the CLI.
6. Notifier sends an `actions` message to Discord (if enabled).

`x reply` is the same, except the extension first navigates to the target
tweet and uses its reply composer.

### 6.2 Reads and watcher

- **Timeline:** navigate to `/home`, scroll at human pace, collect tweets from
  `HomeTimeline` responses until `--count` is reached (or a max-scroll cap).
- **Notifications:** navigate to `/notifications` or
  `/notifications/mentions`, collect from intercepted responses, normalize.
- **Watcher:** every `intervalMinutes` (±30% jitter) enqueue a notifications
  read. Filter to configured `types`. Compare against the last-seen
  notification ID in `state.json`; send new items to Discord (`x_events`) and
  update state. **First run only records the cursor** — no backlog flood.

### 6.3 Notifier (Discord)

- Discord **webhook** (no bot).
- Four event categories, individually toggleable:
  - `actions`: result of every write (✅ with link / ❌ with error code).
  - `health`: extension disconnected/reconnected, `NOT_LOGGED_IN`,
    `RATE_LIMITED_LOCAL`, repeated `SELECTOR_NOT_FOUND`.
  - `x_events`: new mentions/replies from the watcher.
  - `manual`: `x notify` / MCP `send_discord_notification`.
- Messages use embeds (color by status, tweet link, author, error code).
- Health alerts are **debounced** (e.g. a flapping connection yields one
  alert per state change within a 5-minute window).
- Honors Discord `429` `retry_after`.
- Webhook failures are logged only; they **never** fail the originating
  action. (`x notify` itself does report failure to the caller.)

## 7. Error handling

| Code | Exit | When | Behavior |
|---|---|---|---|
| `DAEMON_DOWN` | 10 | CLI/MCP cannot connect to daemon | Suggest `x daemon start` |
| `EXTENSION_DISCONNECTED` | 11 | No extension connected | Fail fast, not queued |
| `NOT_LOGGED_IN` | 12 | x.com shows login | Fail; health alert |
| `SELECTOR_NOT_FOUND` | 13 | UI changed | Fail with selector name |
| `MEDIA_REJECTED` | 14 | X rejected media | Pass X's message through |
| `RATE_LIMITED_LOCAL` | 15 | Local limit exceeded | Return `retry_after` |
| `X_ERROR` | 16 | `CreateTweet` returned an error (duplicate, X limits) | Pass error through |
| `TIMEOUT` | 17 | A step exceeded its timeout | Close/discard composer (no leftover draft) |
| `INVALID_INPUT` | 2 | Local validation failed | Message describes the problem |
| `DISCORD_ERROR` | 18 | `x notify` webhook failed | Only for manual notify |

- **No automatic retry for writes** (risk of duplicate posts); the caller
  decides. Reads may retry once.

## 8. Testing

- **Unit (Vitest):**
  - `shared`: schemas; normalizers against recorded GraphQL fixtures
    (`HomeTimeline`, `NotificationsTimeline`, `CreateTweet`), anonymized and
    committed.
  - `daemon`: queue serialization, rate limit (fake timers), auth/origin
    rejection, media chunking, watcher dedup + first-run behavior (fake
    timers), notifier payloads, debounce, 429 handling (fake HTTP server).
  - `cli`: argument parsing, validation, error→exit-code mapping.
- **Integration:** a fake extension WebSocket client; exercise CLI → daemon →
  "extension" → result for success and every error code. MCP tools tested via
  the MCP SDK client against the same setup.
- **Content script:** Playwright against local HTML pages that mimic the X
  composer, timeline, and notifications — typing, attaching, waiting for the
  enabled Post button, clicking, interceptor wiring.
- **Manual smoke test** (`docs/smoke-test.md`): text post, image post, video
  post, reply, timeline, notifications, Discord alerts, against the real
  account. Run when selectors change; not in CI.

## 9. Risks and early spike

The implementation plan starts with a spike to validate, before building the
rest:

1. **Background tab throttling:** Chrome throttles timers and may not trigger
   infinite scroll/lazy loading in background tabs. May require a dedicated
   window for the x.com tab.
2. **Video via `DataTransfer`:** confirm X accepts injected video files and
   learn how the UI signals processing completion.
3. **WSL ↔ Windows localhost:** confirm Windows Chrome reaches the WSL daemon
   on `localhost:7457` in the user's WSL networking mode.

Spike findings may adjust tab management in §5.2; any such change is recorded
in this spec.

Other risks:
- X UI changes break selectors → contained in `selectors.ts`, smoke test.
- GraphQL operation names/response shapes change → normalizers tested against
  fixtures; update fixtures when X changes.
- Account restriction if activity volume is high → conservative default rate
  limits.
