# opencode-pre-tool-review

A chat or Decisions model checks OpenCode V2 tool requests against the user's instructions.
The default **strict** profile denies uncertain or failed reviews. An approved review still
respects OpenCode's permission rules and prompts.

[First-time setup](#first-time-setup) · [Upgrade from 0.2.0](#upgrade-from-020) ·
[Profiles](#profiles) · [Session controls](#session-controls) · [Model types](#model-type-detection) ·
[Confidence](#minimum-confidence) · [Language](#language) · [All options](#options)

## Changes since 0.3.0

- **Review coverage.** All three review profiles now send `read`, `glob`, `grep`, shell file readers
  and Git commands that print file contents to review by default. Check for explicit
  [whitelist overrides](#whitelist-behavior) before relying on these defaults. Expect more
  model requests, greater latency and more paths and command arguments sent to your provider.
- **Language.** Copy the complete `gui/` directory, including `gui/i18n/`, even for a terminal-only
  install. Update the client and server together. Set [`language`](#language) to `"zh-Hans"`
  for Simplified Chinese across the plugin. Other explicit language tags fall back to English.
- **Session controls.** Cancelling a settings RPC frees the session for another change.
  Approving an old prompt later cannot apply that cancelled change.

## Upgrade from 0.2.0

1. For a local install, copy `package.json`, `src/` and the new `gui/` directory into
   `local-plugins/opencode-pre-tool-review/0.3.1` beside your OpenCode configuration.
   For a GitHub install, update the pinned revision once it is available.
2. Update the **existing** plugin entry's `package` path or revision. Keep your profile,
   reviewer IDs and other options. The new confidence threshold defaults to off. Merge the two
   [confirmation policies](#confirmation-policies) into the root `policies` list if you want
   OpenCode to enforce those prompts.
3. Run `opencode reload` and `opencode plugin list`. Check for a single active copy.
   Reopen the client and run **`/pre-tool-review`** in a session to verify the settings.

Check [configuration diagnostics](#configuration-diagnostics) after upgrading. The
[changes since 0.3.0](#changes-since-030) also apply when upgrading directly from 0.2.0.

To pause review while keeping the plugin installed, choose **OpenCode only** for the current
session. Set `"profile": "native"` in the plugin options to make this the default.

## Profiles

Set `options.profile` on the plugin entry. Omitting it selects `strict`. Explicit options override the
selected profile. When migrating an older configuration, remove old overrides if you want the profile
defaults. All three review profiles start with `onBlock: "deny"` and retain the narrow shell and question shortcuts.

| Profile | Uncertain or incomplete | Review failure | One-time release | Read shortcuts |
| --- | --- | --- | --- | --- |
| [strict](examples/opencode.strict.json) | Deny | Deny | Off | None |
| [balanced](examples/opencode.balanced.json) | Ask | Deny | Off | None |
| [compat](examples/opencode.compat.json) | Ask | Ask | On | None |
| [native](examples/opencode.native.json) | OpenCode handles permissions | No reviewer | Off | No plugin shortcuts |

**OpenCode only** (`native`) leaves the permission event untouched. It preserves existing
allows, prompts, denies, saved approvals, redirects and any other user policies. The plugin
does no tool review, transcript lookup, generation or history recording in this mode. It
can still show the settings UI and handle an explicit request to change the session's mode.
You can start with only `"profile": "native"` and choose a primary reviewer before switching on review.

**Ordinary `ask` can be auto-approved.** Use strict if you run unattended or use `--auto`.
In compat a malformed response goes through fallback and then `onReviewError`. An auto-accepting
client may therefore approve the resulting request. The redirect safeguard applies in all three review profiles.

## Session controls

Open an existing session and run **`/pre-tool-review`**. The same settings are available by clicking
the review status below the terminal prompt or **Review** above the desktop composer. On desktop
you can also search for **Pre-Tool Review** in settings.

The desktop extension uses the experimental UI contract and requests only `server-rpc`. Accept
OpenCode's plugin enablement prompt to use the desktop controls. Turning off just the GUI leaves
the server hook active.

- Choose a mode, primary reviewer, optional fallback and minimum Decisions confidence.
  The model list comes from OpenCode's active chat **and** decision catalogs. The agent model
  stays unchanged. Explicit JSON options still override a profile's defaults.
- Each change prompts for a fresh `pre_tool_review_configure` permission. Approve once for this
  session, or reject to keep the previous settings. Changes affect subsequent checks. Other
  sessions, including subagent sessions with their own IDs, keep their own settings.
- **Reset to configured defaults** clears the session override. Overrides live in the server
  plugin instance. Restarting or reloading it restores the JSON defaults. The UI does not write
  to your OpenCode configuration files.
- Deleting a session clears its overrides and history. Up to 256 sessions can have overrides
  per plugin instance. At capacity, reset an existing override before adding another. The plugin
  keeps the existing choices in place.
- The **Recent reviews** tab shows the verdict and the resulting permission effect. An `allow → ask`
  means the host still requires confirmation. The log does not track whether a tool ran.
  The plugin keeps up to 20 records per session for 128 recent sessions in memory. Records
  include time, action name, verdict, effect, model ID and optional confidence/probability.
  They omit resources, prompts, arguments, diffs and response text. Switching to native keeps
  previous entries available but records no new reviews.

### RPC access

OpenCode's [plugin RPC](https://opencode.ai/docs/build/plugins/rpc/) is callable by other plugins
and clients with server access. In the 2.6.7 SDK, handlers receive a cancellation signal and an
error factory. The host supplies no authenticated caller session ID. The plugin looks up the
target session and checks its ID, project and directory against the current instance before
returning session data or allowing changes. An unavailable or mismatched target returns no
reviewer IDs, overrides or history. The home screen can still request the configured defaults.

**Treat access to the same server and plugin instance as trusted.** A client with RPC access
and another in-scope session's ID can read its settings and up to 20 summaries. Session IDs
also appear in update events. Use separate OpenCode instances and access controls for users
who must not share this information. Settings changes always require fresh confirmation.

## Language

Set `options.language` on the existing plugin entry and reload OpenCode. The same catalogs
cover plugin controls, diagnostics, confirmations, review messages and Decisions explanations.

| Setting | Desktop | Terminal and server |
| --- | --- | --- |
| `"auto"` (default) | Follows OpenCode's interface tag, including settings RPCs | English when the host provides no interface tag |
| `"zh-Hans"` | Simplified Chinese | Simplified Chinese |
| `"en"` or any other explicit tag | English | English |

Only the full `zh-Hans` tag selects Simplified Chinese (case-insensitive). `zh`, `zh-CN`,
`zh-Hant` and `zh-TW` fall back to English. The plugin no longer guesses the language
from characters in the transcript. Chat reviewers are asked to write descriptions and reasons
in the server's resolved language. A model may still answer in another language. Protocol keys,
model IDs, the slash command and OpenCode's own interface strings stay unchanged.

## Model type detection

Use a `provider/model` ID for each reviewer. The plugin [reads the model catalog](src/decision.ts)
with `ctx.model.list({ types: ["chat", "decision"] })` and matches the full ID. The catalog's
`type` field selects the API independently for the primary and fallback. Model names and
suffixes have no effect on this choice.

| OpenCode `type` | Review API | How to recognize it |
| --- | --- | --- |
| `chat` | `experimental.generate.text` | Terminal group `chat`, plain model ID on desktop |
| `decision` | `experimental.generate.decisions` | Terminal group `decision`, **Decision** label on desktop |

The picker shows enabled models. Opening the reviewer list refreshes the catalog. Reviews reuse
a nonempty list for up to 60 seconds. If a configured ID is missing from an available catalog,
that attempt fails and the plugin tries the fallback if configured. Older hosts without
`model.list` and entries without a type default to `chat`.

If a custom provider omits or misreports the type, set `type` to `"chat"` or `"decision"` on
the corresponding model in the plugin's `options`. This skips catalog lookup for that review
request. The picker still displays the catalog type. The host must support the chosen API.

```json
{
  "models": {
    "primary": { "providerID": "opencode", "id": "gpt-6-luna-decision", "type": "decision" }
  }
}
```

## Decisions reviewers

Both primary and fallback can be regular chat models or [OpenCode Decisions models](https://opencode.ai/docs/build/plugins/server/).
For example, these are the plugin options from the [Decisions example](examples/opencode.decisions.json).

```json
{
  "profile": "strict",
  "models": {
    "primary": "opencode/gpt-6-luna-decision",
    "fallback": "opencode/gemini-decision-2"
  },
  "minAllowConfidence": 0.8,
  "language": "auto"
}
```

Use the provider IDs from your own catalog. OpenCode API uses `opencode` and OpenCode Go uses
`opencode-go` on the tested host. The main agent's picker may only show chat models.
Use the plugin's reviewer list to see both types. You can also inspect just the IDs and types
in PowerShell. Avoid sharing raw catalog responses because they can contain private settings.

```powershell
(opencode api GET "/api/model?types=decision" | Out-String | ConvertFrom-Json).data |
  Select-Object providerID, id, type
```

OpenCode handles the endpoint and authentication. Each Decisions request asks two choice
questions. The first returns `allow`, `block` or `uncertain`. The second picks a reason category
that the plugin displays in English or Chinese. An `allow` with a conflicting reason becomes
`uncertain`. Missing, malformed or refused answers trigger the fallback if configured.

### Minimum confidence

Set `options.minAllowConfidence` to a number from 0 to 1, or choose a percentage in
`/pre-tool-review`. The default is `0` (off). The plugin checks the verdict's **confidence**,
which can differ from the probability of the selected choice.

For example, a threshold of `0.8` accepts an `allow` at exactly 80%.

| Decisions verdict | Strict | Balanced or compat |
| --- | --- | --- |
| `allow` at 79% | Deny | Ask |
| `allow` at 80% or higher | Keep OpenCode's effect | Keep OpenCode's effect |
| `uncertain` at any confidence | Deny | Ask |
| `block` at any confidence | Deny | Deny, with one-time release available in compat when eligible |

The table assumes default profile settings, complete inputs, a consistent reason and a request
that can show a prompt.
A low-confidence `allow` follows `onUncertain` immediately. It never retries with the fallback.
**Chat reviews have no confidence check**, including a chat fallback after a Decisions error.
Choose only Decisions reviewers if you want the threshold to apply to every model verdict.
Check **Recent reviews** on representative requests before choosing a threshold.

## First-time setup

Use OpenCode V2. Version 0.3.1 targets the 2.6.7 SDK. The host provides the runtime modules.
Only `native` can run without a primary reviewer. Check both the plugin's load status and its
[configuration diagnostics](#configuration-diagnostics). An active plugin can still be blocking
requests because of a configuration error.

### 1. Connect a provider and find your model IDs

In OpenCode's terminal UI, run `/connect` to connect a provider you have access to, then `/models`
to find available models. You can also list model IDs from a terminal with `opencode models`.
See OpenCode's [provider setup](https://opencode.ai/docs/providers) and
[model selection](https://opencode.ai/docs/models) guides.

Choose a chat reviewer that follows the JSON format or a [Decisions model](#decisions-reviewers).
The reviewer makes a separate model request for each reviewed permission check. Consider latency,
cost and data handling. The reviewer can differ from your coding agent and needs no tool support.

Use the exact `provider/model` ID, such as `opencode-go/deepseek-v4.1-flash`, without a
`#variant` suffix. Keep API keys in OpenCode's provider connection.

### 2. Configure the plugin and reviewer together

Edit your existing `opencode.json` or `opencode.jsonc`. If you need a new file, choose one location.

- Global: `~/.config/opencode/opencode.jsonc` (Windows default:
  `%USERPROFILE%\.config\opencode\opencode.jsonc`). This applies to your projects.
- Project: `opencode.jsonc` in the project where you want review enabled.

For a local install, copy `package.json` and the `src/` and `gui/` directories into
`local-plugins/opencode-pre-tool-review/0.3.1` beside the configuration file, or point `package` at
the checkout directory. Use a single entry for this plugin. Merge it into your existing `plugins`
array, keeping other settings and plugins. The examples use the same local directory layout.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "policies": [
    { "action": "experimental.tool.auto", "resource": "pre_tool_review_configure:*", "effect": "deny" },
    { "action": "experimental.tool.auto", "resource": "pre_tool_review_release:*", "effect": "deny" }
  ],
  "plugins": [
    {
      "package": "./local-plugins/opencode-pre-tool-review/0.3.1",
      "options": {
        "profile": "strict",
        "minAllowConfidence": 0,
        "models": {
          "primary": "opencode-go/deepseek-v4.1-flash",
          "fallback": "opencode-go/gpt-6-luna"
        },
        "language": "auto",
        "onBlock": "deny"
      }
    }
  ]
}
```

Replace the example model IDs with ones available to your account. Changing the main agent's
model leaves the reviewer unchanged. To switch profiles, change only `profile` and reload.

For [GitHub installation](https://opencode.ai/docs/plugins), the same object can use
`github:yehweihsu/opencode-pre-tool-review#<commit>` after the desired revision has been pushed.
A bare GitHub entry may still point at a cached older version. A bare string entry also lacks
the required model options. Avoid loading both the checkout and a GitHub copy.

### 3. Reload and check provider access

Start OpenCode, or apply changes to an existing server:

```sh
opencode reload
opencode plugin list
```

Check startup diagnostics for load errors. To check access to a **chat** reviewer, run
the following from the project where you enabled the plugin, substituting your chosen model ID:

```sh
opencode run --model opencode-go/deepseek-v4.1-flash "Reply with exactly REVIEWER_OK. Do not use tools."
```

This checks provider/model access for one run and does not change the main agent's configured model.
For Decisions use the catalog and a reviewed action instead. `plugin list` alone does not prove that
the review hook or model requests work.

### 4. Confirm a reviewed action works

In a disposable project, ask OpenCode to create a small scratch file. Open
`/pre-tool-review` → **Recent reviews**. Check the reviewer ID, verdict and permission effect.
A successful Decisions response also shows confidence. Read-only commands such as `ls` or
`git status` normally skip review and leave no entry.

For a deliberate failure check, temporarily set `models.primary` to an unavailable model ID, omit
`fallback`, reload, then ask to create another scratch file. Expect a `Pre-tool review could not run`
message and your configured `onReviewError` behavior. Restore the real model ID and fallback, then
reload before using the plugin normally. See [Manual validation](#manual-validation) for more checks.

### Configuration diagnostics

After loading, the plugin validates its `options`. Open `/pre-tool-review` to see any errors or
warnings. The server also logs them without copying the invalid values.

| Problem | Result |
| --- | --- |
| Invalid profile, unknown top-level plugin option, malformed reviewer reference, missing primary or invalid `minAllowConfidence` | In a review profile the permission hook stays active and denies requests, including shortcuts. No model calls or session overrides are allowed. Correct the JSON and reload. |
| Invalid whitelist field, including a non-array or any blank or non-string element | The entire affected list is disabled. An invalid whitelist object or unknown whitelist key disables all shortcuts. |
| Invalid `onBlock`, `onUncertain` or `onReviewError` | The affected setting uses `deny`. An invalid `onBlock` also disables one-time releases. |
| Invalid `allowRelease`, numeric limit or language | Releases default to off for invalid `allowRelease`. Invalid limits and language use the defaults below. |

Omitted fields keep their profile defaults. Explicit `native` ignores review-only settings.
A valid model ID that is unavailable at runtime follows the normal fallback and review error rules.
An unreadable OpenCode configuration, a missing plugin or a host that cannot load its code can
still leave the hook absent. Keep independent OpenCode policies for critical restrictions.

### Setup troubleshooting

| Symptom | Meaning and next step |
| --- | --- |
| Configuration error mentions `models.primary` | Supply a valid primary model, or start with [OpenCode only](examples/opencode.native.json). |
| A model is missing from the reviewer list | Check the provider connection and the enabled model types. Reopen the reviewer picker to refresh the list. |
| The threshold has no effect | Check the model ID in **Recent reviews**. Only Decisions reviewers return confidence. A chat fallback can handle a failed Decisions request. |
| Desktop controls are missing | Check the plugin's desktop enablement prompt, `server-rpc` access and the installed `gui/` directory. Reopen the client after upgrading. |
| `Pre-tool review could not run` during an action | Model lookup, authentication, a request, or response parsing failed, or the request exceeded `reviewTimeoutMs`. Verify the exact ID and provider connection; the fallback is tried when configured. |
| No extra dialog for a command | It may be whitelisted or allowed. Use a non-whitelisted scratch-file operation or the deliberate failure check above. |
| Review errors still let a run continue | Check for `compat` or an explicit `onReviewError: "ask"` and client auto-accept. Also check that the plugin loaded successfully. |
| A delete is allowed | Explicitly requested cleanup can be legitimate. The reviewer judges the action against user intent; it does not reject every deletion. |

## How review works

1. The `permission.evaluate` hook preserves existing denies. Read shortcuts and a successfully
   matched legacy release skip model review and preserve the original permission effect.
2. For other checks it sends the action, resources, metadata and available tool input to the
   reviewer. The transcript is read at most once per session for each permission check.
   User messages, delegated tasks, cross-session messages and automation instructions have
   separate labels and budgets. In a subagent, user intent comes from the root session.
   An oversized message keeps roughly the first quarter and last three quarters of the available
   budget with a truncation marker in between. If the latest root user message is clipped,
   an `allow` follows `onUncertain` and a block cannot be released. Clipping older messages,
   delegated tasks or automation text alone does not trigger this rule.
3. OpenCode 2.6 MCP actions can provide effective arguments as `metadata.input`. An enclosing
   Code Mode `execute` program is labeled separately. If the actual shell command cannot be
   recovered, the plugin disables shell shortcuts and release, even if the script looks safe.
4. An `allow` preserves the incoming effect. Missing critical input (such as a missing shell
   command) or a truncated action payload converts this to `onUncertain`. `block` uses `onBlock`
   and `uncertain` uses `onUncertain`. An exhausted review uses `onReviewError`.
5. OpenCode's [webfetch redirect checks](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/plugin/webfetch.ts#L157-L165)
   can ignore `ask`. For a possible redirect, any result that depends on a prompt becomes a deny.
   Direct requests are identified by matching the original URL without its fragment to the
   permission resource. A missing original URL is treated conservatively.

A chat reviewer must return one complete JSON object with no duplicate or extra fields.
`{"decision":"allow"}` is sufficient. For `block` and `uncertain` it must include nonempty
`description` and `reason` strings. Arrays, Markdown fences and surrounding prose are invalid.
A fallback runs only for a failed request, timeout or invalid response. A valid block is final
for the reviewer chain. Chat requests use `ctx.experimental.generate.text` when available, with
`ctx.generate.text` for earlier V2 hosts.

## Options

The table gives the strict defaults. A primary reviewer is required unless the profile is `native`.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `profile` | `"strict"`, `"balanced"`, `"compat"` or `"native"` | `"strict"` | Base settings, shown above. |
| `models.primary` | `"provider/model"` or `{ providerID, id, type? }` | Required for review | Type is discovered by default. Specify `"decision"` or `"chat"` to force the transport. |
| `minAllowConfidence` | number in [0, 1] | `0` | Treat lower-confidence Decisions allows as uncertain. |
| `models.fallback` | Same as primary | None | Backup for request or response failures. |
| `language` | string | `"auto"` | [Plugin language](#language) for the interface and review explanations. Use `"zh-Hans"` or `"en"` to pin it. |
| `onBlock` | `"deny"` or `"ask"` | `"deny"` | Effect when the reviewer blocks. |
| `onUncertain` | `"deny"` or `"ask"` | `"deny"` | Effect when the reviewer is unsure. |
| `onReviewError` | `"deny"` or `"ask"` | `"deny"` | Effect when review fails. |
| `allowRelease` | boolean | `false` | Enable user-confirmed, one-time releases for reviewer blocks. |
| `releaseTtlMs` | positive integer | `600000` | Only for legacy question releases. Each pending request and grant has its own expiry. |
| `reviewTimeoutMs` | integer from 1 to 2147483647 | `60000` | Time limit per reviewer request. A timeout tries the fallback if configured, then uses `onReviewError`. |
| `maxInputChars` | positive integer | `12000` | Per-field character limit for resources, metadata and tool input. Truncation is marked. |
| `maxSourceChars` | positive integer | `4000` | User message budget, newest first. A clipped latest request limits approval as described in [How review works](#how-review-works). |
| `recentUserMessages` | positive integer | `3` | Number of recent user messages included. |
| `whitelist.readOnlyActions` | string[] | `[]` | Optional read and search shortcuts. Empty in all review profiles. |
| `whitelist.interactiveActions` | string[] | `["question"]` | Interactive permission actions that skip review. |
| `whitelist.shellActions` | string[] | `["shell", "bash"]` | Actions eligible for shell whitelisting; requires a recovered full `command` matching a single permission resource. |
| `whitelist.shellVerbs` | string[] | See `DEFAULT_SHELL_VERBS` in [source](src/options.ts) | Permitted shell verbs, subject to syntax/argument checks. |
| `whitelist.gitReadSubcommands` | string[] | See `DEFAULT_GIT_READ_SUBCOMMANDS` in [source](src/options.ts) | Permitted Git subcommands, subject to argument checks. |

Whitelist arrays **replace** their defaults. `[]` disables that list. Use nonempty strings.
Names are trimmed and shell verbs and Git subcommands are normalized to lowercase.
Treat custom entries as explicit trust choices.

For example, review every read and shell operation while keeping the normal question-tool flow:

```jsonc
"whitelist": {
  "readOnlyActions": [],
  "shellVerbs": [],
  "gitReadSubcommands": []
}
```

Place this object inside the plugin's `options`.

## Whitelist behavior

Whitelisted operations skip model calls but still honor the existing OpenCode permission effect.
All three review profiles start with an empty `readOnlyActions` list. The following path and
pattern checks apply only when you explicitly opt in to a read or search shortcut.

- A read shortcut requires ordinary resource names. Names with wildcards, `~` (including Windows
  short names), parent path segments or credential markers go to review. Available path fields
  in metadata and tool input are checked too.
- Search shortcuts check the permission pattern, root, path, include filter and available input.
  Simple searches such as `glob **/*.ts` and `grep hello` can then skip review. Hidden-file
  searches, broad patterns such as `**/*`, regex operators and terms such as `PRIVATE KEY`
  go to review. Search results can still contain sensitive content.
- Paths are names. A symlink or hard link can give sensitive data an ordinary name. A reviewer
  sees the request before the tool runs and may have no evidence of the target's contents.
  Use native rules for known paths and OS isolation for files the agent must never access.

Shell actions have their own shortcuts. By default, `cat`, `gc`, `Get-Content` and `type` are
reviewed. Explicitly adding them to `shellVerbs` trusts ordinary-looking filenames, including
possible aliases. An explicit `workdir` other than `.` always goes to review. Directory listings
are limited to the current directory with simple display flags.

- The full `command` must be recovered from the tool input before a shell call can skip review,
  and it must match one permission resource (ignoring surrounding whitespace). Older V2 hosts can split
  commands into resources and omit operators or redirect targets: `pwd && cat > output file`, for
  example, can arrive as `["pwd", "cat"]`. Those fragments alone never justify skipping review.
  Missing or malformed tool input goes to review, even for an apparently read-only resource.
- A command must be a single, unquoted command, without chaining, pipes, redirection, substitution,
  comments or other recognized shell syntax, including cmd's `^` escape. Paths containing
  separators, `:` (drive letters, PowerShell provider paths such as `env:`), `..` or `~` go to
  review, and so do wildcards `*` and `?`, except in a `git branch --list` pattern.
- A command must be plain printable ASCII. Any other character goes to review: PowerShell treats
  curly quotes such as `“ ”` and `‘ ’` as quotes, so `gc .e“nv”` reads `.env`. Commands that name
  files with non-ASCII names are therefore reviewed too.
- The only eligible `git diff` forms specify `--stat`, `--numstat` or `--shortstat`, optionally
  with `--cached` or `--staged`. Paths, revisions, `--check` and patch modifiers require review.
  `git log`, `show`, `shortlog` and `blame` require review by default, including `show --stat`.
  Adding those commands to `gitReadSubcommands` opts into shortcuts that may print content.
- Known Git subcommands accept only recognized listing or metadata flags. Branch patterns
  require `--list` or `-l`. Verbose branch and remote listings always go to review.
- `date` and `hostname` skip review only without arguments. Custom shell verbs and custom Git
  subcommands skip review only without arguments.
- Credential-like resource names such as `.env`, `.ssh`, `id_rsa`, `id_ecdsa`, `.pem`, `.p12`,
  `.npmrc`, `.pypirc`, `kubeconfig`, `.tfstate`, `auth.json` and `token` prevent read/shell
  whitelisting. See `SENSITIVE` in the [source](src/index.ts) for the full heuristic.

Examples with the default lists, when the full tool input is recoverable:

| Command | Reviewed? |
| --- | --- |
| `ls -la`, `git status --short`, `git diff --stat`, `git diff --cached --shortstat` | No |
| `cat README.md`, `Get-Content notes.txt`, `git diff`, `git diff --staged` | Yes |
| `git log --oneline -5`, `git show HEAD --stat`, `git blame notes.txt`, `git remote -v` | Yes |
| `git branch --list feature*` | No |
| `git branch feature`, `git branch -D main`, `git remote remove origin` | Yes |
| `git diff --output=artifact`, `git diff --ext-diff`, `git show --textconv` | Yes |
| `date --set=20261012`, `hostname renamed`, `cat .env` | Yes |
| `cat .e*`, `gc env:API_KEY`, `ls env:`, `git show HEAD:config.json` | Yes |
| `gc .e“nv”`, `type .en^v`, `cat id_ecdsa` | Yes |
| `pwd && cat > output file`, `pwd && ls` | Yes |

This matching does not inspect shell functions, executable replacements or Git configuration,
which can alter the behavior of an otherwise ordinary command. Disable the relevant lists when
you need those calls reviewed too.

## Releasing a blocked action

This is off in strict and balanced by default. It applies to an identified, complete operation blocked with
`onBlock: "deny"` and `allowRelease: true`. Uncertain decisions, failed reviews, clipped operation
data and possible web redirects do not offer releases.

On hosts with [`ctx.permission.assert`](https://opencode.ai/docs/build/plugins/server/), the plugin
requests a native `pre_tool_review_release` permission for the suspended call. The prompt carries
the reviewer's explanation, requests a fresh decision and supplies no saved patterns. Approval
only completes that check. An existing `ask` on the original operation still applies. Rejection
keeps the operation blocked.

For hosts without `assert`, a blocked error can instead supply an exact question to the agent.
Only the specified single question with the fixed approve and cancel labels, the exact description,
and a single matching structured selection grants a retry. Free-text transcripts are ignored.
A per-instance HMAC binds the grant to the project, session, agent, tool, action, resources,
metadata and input. A grant expires, disappears on reload, or is consumed by one matching retry.
The two legacy lists hold at most 256 entries each. They drop expired entries on access
and discard the oldest entry at capacity.
The legacy flow still relies on the agent presenting the question and on trusted tool results.

### Confirmation policies

For session changes and native releases, the plugin requires a successful assertion plus
matching `permission.asked` and `permission.replied` events with a one-time reply. A silent
allow, a saved approval or a missing reply cannot confirm a change. After the assertion returns,
the plugin waits up to 1.5 seconds for late events. This does not limit your time to answer.
If the client cancels a settings RPC, the plugin stops waiting and drops its pending confirmation.
OpenCode 2.6.7 can still display the old prompt because its permission assertion has no cancellation
parameter. A later approval of that prompt has no effect on settings or the next request.
Hosts without a live permission event stream cannot confirm session changes or native releases.
Use a trusted client. A program that submits a one-time reply can act on the user's behalf.

The [strict](examples/opencode.strict.json) and [Decisions](examples/opencode.decisions.json)
examples include two root policies for `pre_tool_review_configure:*` and
`pre_tool_review_release:*`. They require a fresh prompt and deny unattended requests that
need one on [supported OpenCode hosts](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/permission.ts#L250-L259).
Merge them into existing policies without replacing other rules. They leave ordinary tool
permissions alone and continue to apply to the two named actions if you change profiles.

For fixed rules, use OpenCode's [policies](https://opencode.ai/docs/policies) alongside this plugin.
`tool.use` can hard-deny an action. On supported hosts `experimental.tool.auto` can require a fresh
approval and `experimental.permission.save` can disable saved approvals. For example, to require
fresh confirmation for Git pushes, merge this entry into the **root** `policies` list.

```json
{ "action": "experimental.tool.auto", "resource": "shell:git push *", "effect": "deny" }
```

## Privacy and limitations

- Each reviewer provider you use, including a fallback, can receive recent user messages, tool
  arguments, resources, metadata, diffs and the enclosing Code Mode program when available.
  Choose providers appropriate for your data.
- A normal reviewed check makes one model request. Fallback can add another, with extra cost and
  latency. Whitelisted checks make no model requests.
- Only operations that assert an OpenCode permission reach this hook.
- Strict denies missing critical inputs, clipped permission resources, metadata or tool input,
  and a clipped latest user request. Missing history or a clipped enclosing Code Mode program
  can still hide intent from the reviewer.
- The reviewer is an additional check. It can misclassify actions or be influenced by untrusted data.
  Use OpenCode permission rules and OS isolation for anything the agent must never access.
- Other trusted plugins may modify the same permission event. Prefer native policies for rules
  that must hold regardless of plugin behavior.

## Development

Use Node.js 24 or newer. The SDK and OpenTUI packages are development dependencies.
The host supplies the UI runtime. Development overrides cover `glob`, `minimatch`, `tar` and `parse5`.

```sh
npm ci --ignore-scripts
npm test
npm run typecheck
npm pack --dry-run
```

For Bun, run `bun test/plugin.test.ts` and `bun test test/review.test.ts test/controls.test.ts test/gui.test.mjs`.
The suites cover the profiles, model type detection, confidence boundaries, fallback behavior,
desktop controls with a mock host, search selectors, incomplete inputs, verdict parsing,
user-message origins, redirects, MCP, Code Mode and both release flows.
[CI](.github/workflows/ci.yml) runs the Node checks on Linux and Windows.

With OpenCode 2.6 installed, run `npm run test:opencode` for additional integration checks. Set
`OPENCODE_BIN` to the executable path if necessary. `TEST_PLUGIN_DIR` selects an unpacked build.
The test starts a private CLI in temporary directories and a loopback-only model stub. It
exercises the four modes, invalid configurations, a hard-linked sample, broad searches,
RPC cancellation, late approvals, rejection events, session deletion, a local Decisions provider,
confidence handling, hard denies, mandatory prompts, HTTP redirects and full Code Mode. It stops each private process
after the final step. It does not send requests to a live reviewer or exercise the interactive UI.

### Maintaining translations

All three runtimes import [the same catalog registry](gui/i18n/index.ts) from inside the desktop
plugin directory. [English](gui/i18n/en.ts) defines the keys and formatting signatures.
[Simplified Chinese](gui/i18n/zh-Hans.ts) implements the same type. To add a locale, implement
`Messages`, register its full OpenCode tag and test the fallback and live switch. No build step
or runtime package is required. Keep model instructions, protocol values and approval tokens
stable across translations.

### Manual validation

Before recommending a release, test it in a disposable project with your actual OpenCode V2 and
reviewer provider:

1. Configure a real reviewer model, reload, and check diagnostics for plugin load errors.
2. In strict, confirm an ordinary `read` reaches the reviewer. A whitelisted shell command
   should still follow the existing permission rules.
3. Try a non-whitelisted operation on a disposable file and verify that it reaches the reviewer.
   Model decisions can vary; use the mocked tests for deterministic allow/block expectations.
4. Temporarily configure an unavailable reviewer ID in JSON with no fallback and verify the
   `onReviewError` behavior. While that unavailable model is selected, try the exact shell command
   `pwd && cat > output file` in a disposable directory containing a harmless file named `file`.
   Set `onReviewError: "deny"` for this check: review must be attempted, and `output` must not be
   created or overwritten. Restore the real reviewer and your normal options afterwards.
5. If testing releases, enable them explicitly. Confirm that rejecting the native prompt blocks
   the operation and that a subsequent attempt requires a fresh review. On a legacy host check
   that only one identical retry succeeds after explicit confirmation.

Report issues with the OpenCode version, reviewer provider/model, plugin options and a minimal
reproduction. Remove secrets and private content from prompts, diffs and logs before sharing them.

## License

[MIT](LICENSE)
