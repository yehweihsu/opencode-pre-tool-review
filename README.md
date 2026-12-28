# opencode-pre-tool-review

Review OpenCode V2 tool requests against the user's instructions with a chat or Decisions
model. The default **strict** profile denies uncertain or failed reviews. A reviewer's
approval leaves OpenCode's own permission checks and prompts in place.

[Install](#first-time-setup) · [Configure](#configure) · [Update](#update) ·
[Uninstall](#uninstall) · [Session controls](#session-controls) · [Options](#options) ·
[Troubleshooting](#setup-troubleshooting)

## First-time setup

### Install from GitHub

1. In OpenCode, [connect a provider](https://opencode.ai/docs/providers) with `/connect`.
   Pick a `provider/model` ID from `/models` or `opencode models`. Omit any `#variant`
   suffix. Keep API keys in the provider connection.
2. Open your existing [OpenCode config](https://opencode.ai/docs/config/) or create
   `~/.config/opencode/opencode.json` (`%USERPROFILE%\.config\opencode\opencode.json`
   on Windows). For one project, use `opencode.jsonc` in the project root instead.
3. Replace `YOUR_PROVIDER/YOUR_MODEL` below. For an existing config, append the entries to
   your `plugins` and `policies` arrays, preserving the other entries. Install one copy.
   OpenCode [fetches the GitHub package](https://opencode.ai/docs/plugins/) on load.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:yehweihsu/opencode-pre-tool-review#v0.3.4",
      "options": {
        "profile": "strict",
        "models": { "primary": "YOUR_PROVIDER/YOUR_MODEL" }
      }
    }
  ],
  "policies": [
    { "action": "experimental.tool.auto", "resource": "pre_tool_review_configure:*", "effect": "deny" },
    { "action": "experimental.tool.auto", "resource": "pre_tool_review_release:*", "effect": "deny" }
  ]
}
```

The two [confirmation policies](#confirmation-policies) protect settings changes and
one-time releases. A bare `opencode plugin add` leaves out `models.primary`. In strict
mode, a missing reviewer blocks tool requests. Check [what the reviewer receives](#privacy-and-limitations)
before using it on private projects.

### Local install

Use the same config with `"package": "./local-plugins/opencode-pre-tool-review/0.3.4"`.
Extract the release into that folder beside the config file. It must contain `package.json`,
`src/` and the complete `gui/` directory, including `gui/i18n/` for terminal users.
A checkout directory also works. [Local examples](examples/opencode.strict.json) use this layout.

### Apply and verify

After changing the config, run these commands in the project and reopen the client.

```sh
opencode reload
opencode plugin list
```

Look for one `pre-tool-review` entry. The first download can take a moment. Ask the agent
to create a scratch file in a disposable project, then check **`/pre-tool-review` → Recent
reviews**. A shortcut such as `git status` normally leaves no entry.

## Configure

- **This session** — Open `/pre-tool-review` or click **Review**. Select a mode, reviewer,
  fallback or confidence threshold and confirm once. [Session controls](#session-controls)
  leave the config file unchanged.
- **Persistent defaults** — Edit the existing plugin's `options` and [reload](#apply-and-verify).
  Set `profile`, `models.primary`, optional `models.fallback`, `language` or
  `minAllowConfidence`. See [all options](#options) and the [Decisions example](#decisions-reviewers).
- **Pause review** — Choose **OpenCode only** for this session or set `"profile": "native"`
  for future sessions. Disabling the desktop extension alone hides the UI and leaves the
  server hook running.

## Update

Keep your `options` and policies. Change the existing `package` value in the same config file.

| Install | What to change for v0.3.4 |
| --- | --- |
| GitHub | Change the tag at the end to `#v0.3.4`. |
| Local | Put the new files in a separate `0.3.4` folder and update the path to it. |

[Reload and verify](#apply-and-verify). To roll back, restore the previous tag or folder
path and reload. Explicit [whitelist](#whitelist-behavior) overrides still apply.

## Uninstall

For a global install, pass the exact `package` string from your config to
`opencode plugin remove`. For the GitHub example above, run

```sh
opencode plugin remove "github:yehweihsu/opencode-pre-tool-review#v0.3.4"
```

For a project install or manual removal, delete just this plugin's object from `plugins`.
In either case, remove the `pre_tool_review_configure:*` and `pre_tool_review_release:*`
policies if you added them for this plugin. Keep unrelated rules. [Reload](#apply-and-verify)
and check that `pre-tool-review` is gone. You can then delete the local copy if unused.

## Profiles

Set `options.profile` or change the mode for one session. Explicit options override profile
defaults. The three review profiles deny a reviewer block by default.

| Profile | Uncertain or incomplete | Review failure | One-time release |
| --- | --- | --- | --- |
| [strict](examples/opencode.strict.json) (default) | Deny | Deny | Off |
| [balanced](examples/opencode.balanced.json) | Ask | Deny | Off |
| [compat](examples/opencode.compat.json) | Ask | Ask | On |
| [native](examples/opencode.native.json) | OpenCode decides | No reviewer | Off |

Choose **OpenCode only** (`native`) to pause review. The plugin leaves the host's permission
events untouched and skips transcript lookups, model calls and new history entries for that
session. Settings remain accessible. Only this mode can start without a primary reviewer.

**Unattended clients can auto-approve ordinary `ask` requests.** Use strict with `--auto`.
Possible web redirects have an additional [safeguard](#how-review-works).

## Session controls

Run **`/pre-tool-review`**, click the terminal's review status or choose **Review** above
the desktop composer. Desktop also offers **Pre-Tool Review** in settings. Enable the
experimental desktop extension and its `server-rpc` capability for these controls.

- Choose a profile, primary reviewer, fallback and minimum Decisions confidence. Each change
  requires fresh confirmation and applies to future checks in this session. The agent model,
  other sessions and configuration file stay unchanged.
- **Reset to configured defaults** removes the override. Deleting a session clears its settings.
  Reloading the server plugin clears all overrides. At the 256-session limit, reset an existing
  override before adding another.

### Recent reviews

The newest 20 reviews include the current session and its subagents. **Subagent** followed
by the last six characters of a session ID identifies the source. Open **Recent reviews**
in a child's desktop header or terminal sidebar to see its branch alone. If the host hides
these controls, use the parent's history. The plugin verifies the full parent chain in the
same project and directory before sharing a summary with ancestors.

An `allow → ask` row means OpenCode still requires confirmation. The log shows the permission
outcome, which does not establish whether the tool ran. Allowed reviews stay silent.
The plugin keeps up to 20 summaries per source session for 128 recent sessions in memory.
Rows contain time, action, verdict, effect, reviewer ID and optional confidence/probability.
They omit paths, arguments, prompts, diffs and reviewer text. Moving or deleting a session
clears its branch. Reloading the server plugin clears the log.

### Language

`language: "auto"` follows the desktop locale and uses English when the host supplies no
locale. Set `"zh-Hans"` for Simplified Chinese across clients and the server. Other explicit tags,
including `"zh-CN"`, fall back to English. Chat reviewers receive a language instruction
but may respond in another language.

## Model type detection

The reviewer picker lists enabled chat and Decisions models, independently of the main agent.
The plugin [matches the full model ID](src/decision.ts) against OpenCode's `model.list`
catalog and uses its `type` for each reviewer. Opening the picker refreshes the list.
Reviews reuse a nonempty list for up to 60 seconds.

| Type | OpenCode API | Expected response |
| --- | --- | --- |
| `chat` | `experimental.generate.text` or legacy `generate.text` | One JSON verdict |
| `decision` | `experimental.generate.decisions` | Verdict and reason choices |

On older hosts without a catalog, or for entries without a type, the plugin assumes `chat`.
A missing ID in an available catalog fails that attempt. To override an incorrect catalog
type, use an object such as `{"providerID":"opencode","id":"gpt-6-luna-decision","type":"decision"}`
in `models.primary` or `models.fallback`. The picker still displays the catalog type.

### Decisions reviewers

Use the exact provider IDs in your catalog. OpenCode handles authentication and routing.
The [Decisions example](examples/opencode.decisions.json) uses these plugin options.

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

[Decisions](https://opencode.ai/docs/build/plugins/server/) returns a verdict and a reason
category. A conflicting reason turns an `allow` into `uncertain`. Chat reviewers must return
one JSON object such as `{"decision":"allow"}`. A `block` or `uncertain` also requires
nonempty `description` and `reason` strings. Extra fields, duplicate keys and prose are invalid.

Only a failed request, timeout or invalid response triggers the fallback. A valid `block` or
`uncertain` ends the review.

### Minimum confidence

`minAllowConfidence` checks a Decisions verdict's confidence, which can differ from the
selected choice's probability. At `0.8`, a consistent `allow` at 80% passes this check.
At 79% it follows `onUncertain` immediately. The threshold never softens a block.
Chat reviewers have no confidence check, including a chat fallback. Choose two Decisions
models or omit the fallback if every verdict must use this threshold.

## Options

Set these fields inside the plugin's `options`. Defaults below use `strict`.
See [profiles](#profiles) for the differences in `balanced` and `compat`.

| Option | Default | Accepted values or behavior |
| --- | --- | --- |
| `profile` | `"strict"` | `strict`, `balanced`, `compat`, `native` |
| `models.primary` | Required for review | `"provider/model"` or `{ providerID, id, type? }` |
| `models.fallback` | None | Same formats as primary |
| `minAllowConfidence` | `0` (off) | Number from 0 to 1, [Decisions only](#minimum-confidence) |
| `language` | `"auto"` | [Locale selection](#language) |
| `onBlock` | `"deny"` | `deny` or `ask` for reviewer blocks |
| `onUncertain` | `"deny"` | `deny` or `ask` for uncertainty or incomplete input |
| `onReviewError` | `"deny"` | `deny` or `ask` after all reviewer attempts fail |
| `allowRelease` | `false` | Allow [one-time releases](#releasing-a-blocked-action) |
| `releaseTtlMs` | `600000` | Lifetime of each pending legacy question and retry grant |
| `reviewTimeoutMs` | `60000` | Per reviewer attempt, 1 to 2147483647 ms |
| `maxInputChars` | `12000` | Separate limits for resources, metadata and tool input |
| `maxSourceChars` | `4000` | Character budget per message group and separately for [question answers](#interactive-answers) |
| `recentUserMessages` | `3` | Number of recent user messages and, separately, completed question forms |
| `whitelist.readOnlyActions` | `[]` | Optional read or search shortcuts |
| `whitelist.interactiveActions` | `["question"]` | Interactive actions eligible to skip review |
| `whitelist.shellActions` | `["shell", "bash"]` | Actions eligible for shell shortcuts |
| `whitelist.shellVerbs` | [Default verbs](src/options.ts) | Simple commands with argument checks |
| `whitelist.gitReadSubcommands` | [Default Git list](src/options.ts) | Git subcommands with argument checks |

Limits and timeouts take positive integers. Whitelist arrays replace defaults. Use `[]` to
disable a list. For example, keep interactive questions while reviewing all reads and shell
operations with `"whitelist": {"readOnlyActions": [], "shellActions": []}`.

## How review works

1. The `permission.evaluate` hook preserves existing denies. Eligible shortcuts and exact
   legacy retry grants keep OpenCode's original permission effect.
2. For other checks, the reviewer receives the action, resources, metadata, available tool
   input and recent instructions. In a subagent, the root user's messages establish intent.
   Delegated tasks, cross-session messages and automation instructions are labeled separately.
3. Oversized messages keep the beginning and end. Clipping the latest root request,
   truncating an action field or missing critical input converts an `allow` to `onUncertain`
   and prevents a one-time release. Clipping older messages or delegated tasks alone
   does not trigger this rule.
4. MCP calls may supply effective arguments in `metadata.input`. A Code Mode `execute`
   program is labeled separately. A missing shell command disables shortcuts and releases.
5. An `allow` preserves OpenCode's effect. Other results use the [configured effects](#options).
   OpenCode can skip prompts during [web redirects](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/tool/plugin/webfetch.ts#L157-L165).
   If the original URL is missing or a redirect is possible, a required `ask` becomes `deny`.

### Interactive answers

If you ask the agent to wait for a decision and then select **Combine both approaches** in
OpenCode's [question tool](https://opencode.ai/docs/tools/#question), the reviewer sees that
choice alongside your request. Chat and Decisions reviewers receive the question, your selected
labels and their descriptions, and any custom answer. The agent wrote the question and options.
The reviewer still evaluates each tool call against the scope of your reply.

- Answers apply to the latest direct request in the root session. A new user message,
  forwarded task or automation starts a new scope. Subagents can use the root's answers
  when the plugin verifies their parent chain in the same project and directory.
- Only completed local `question` calls with structured answers qualify. The plugin skips
  dismissed forms, unselected options, rendered tool output and one-time release questions.
- The plugin considers the newest `recentUserMessages` forms in completion order. Forms have
  their own `maxSourceChars` budget. If a form is malformed or cannot fit, the plugin omits it,
  routes an `allow` through `onUncertain` and disables one-time release for that check.

### Whitelist behavior

All three review profiles send `read`, `glob` and `grep` to review by default. Optional
shortcuts check available paths, patterns and inputs for credential names, hidden files,
broad searches and other [warning signs](src/index.ts). A harmless filename can still
refer to a sensitive target through a link. Search results can contain sensitive content.

Shell shortcuts require a recovered command that matches a single permission resource.
The command must be printable ASCII with no quotes, chaining, redirects, substitutions
or other recognized shell syntax. Explicit working directories other than `.`, path
separators, `..`, `~`, credential-like names and wildcards go to review. Shell functions,
executable replacements and Git configuration can change a command's behavior.

| Default behavior | Examples |
| --- | --- |
| Skip model review | `ls -la`, `git status --short`, `git branch --list feature` |
| Skip model review for Git diff statistics | `git diff --stat`, `git diff --cached --shortstat`, `git diff --staged --numstat` |
| Review file contents or history | `cat README.md`, `Get-Content notes.txt`, `git diff`, `git log --oneline`, `git show HEAD --stat` |
| Review other effects or ambiguous input | `git branch feature`, `git branch --list feature*`, `git remote -v`, `git diff --output=artifact`, `pwd && ls` |

Only the three statistics flags above, optionally with `--cached` or `--staged`, qualify
for a `git diff` shortcut. Enabling file readers or content-producing Git commands
explicitly can expose data without review.

### Releasing a blocked action

With `allowRelease: true` and `onBlock: "deny"`, a complete, identified operation that
the reviewer blocks can receive a one-time approval. Uncertain results, errors, incomplete
operations and possible web redirects are ineligible.

On hosts with `permission.assert`, `pre_tool_review_release` asks about the suspended
call. Approval leaves any original prompt in force. Older hosts can offer the agent a
fixed question. Only an exact structured answer grants one matching retry. The legacy
grant is bound to the project, session, agent and operation. It expires after `releaseTtlMs`
or reload. Pending requests and grants are each capped at 256. This flow relies on the
agent presenting the question and on trusted tool results.

### Confirmation policies

Settings changes (`pre_tool_review_configure`) and native releases require a successful
assertion plus matching `permission.asked` and `permission.replied` events with a one-time
reply. Saved or silent approvals cannot confirm them. The plugin waits up to 1.5 seconds
for late events after the host returns. Cancelling a settings request releases the lock.
A leftover prompt can still appear, but approving it cannot apply the cancelled change.

The [strict example](examples/opencode.strict.json) uses `experimental.tool.auto` to
[require a fresh prompt](https://github.com/anomalyco/opencode/blob/v2.6.7/packages/core/src/permission.ts#L250-L259)
for both actions. Use [OpenCode policies](https://opencode.ai/docs/policies) for fixed
restrictions. `tool.use` can deny a tool and `experimental.permission.save` can disable
saved approvals.

## Privacy and limitations

- Reviewers, including fallbacks, can receive recent user messages, [interactive answers](#interactive-answers)
  (including custom text), arguments, paths, metadata, diffs and enclosing Code Mode programs.
  Choose providers accordingly. The plugin leaves form contents out of its review history.
- The hook only sees operations that request permission. Missing context, truncated
  history, other plugins and model mistakes can affect the result. Use native rules and
  OS isolation for files and operations that must remain inaccessible.

### RPC access

Treat clients with access to the same server and plugin instance as trusted. OpenCode's
[plugin RPC](https://opencode.ai/docs/build/plugins/rpc/) supplies no authenticated caller
session ID. The plugin checks the target's ID, project and directory. A client that knows
an in-scope session ID can read its settings and 20 recent summaries, including subagent
activity. Update events include session IDs. A client able to submit permission replies
can approve prompts. Use separate instances and access controls across trust boundaries.

## Setup troubleshooting

Open `/pre-tool-review` for diagnostics. A loaded plugin can still deny requests because of
invalid settings. If OpenCode cannot load the configuration or plugin at all, the hook may
be absent.

| Symptom | What to check |
| --- | --- |
| No history entry | Check `opencode plugin list`, the session profile and [shortcuts](#whitelist-behavior). Try creating a scratch file. |
| Missing subagent reviews | Check the child's own history, project and directory. Deleted, moved or unverified branches do not appear in a parent view. |
| Missing desktop controls | Install all of `gui/`, enable the extension and `server-rpc`, then reopen the client. |
| Model missing or review failed | Check the connection and exact model ID. Reopen the picker. Check `reviewTimeoutMs` and the fallback. |
| Confidence setting appears ineffective | Check the reviewer ID in history. Chat fallbacks have no confidence score. |
| A failed review allows execution | Check `compat`, `onReviewError` and automatic approval of ordinary prompts. |

### Configuration diagnostics

In review mode, an invalid profile, unknown top-level option, missing primary reviewer, malformed
model reference or invalid confidence threshold blocks requests, including shortcuts. Correct the configuration
and reload. An unavailable but valid model ID follows the normal fallback rules.

- An invalid whitelist entry disables its list. A malformed whitelist or unknown key disables
  all shortcuts.
- Invalid effects use `deny`. Invalid `onBlock` or `allowRelease` disables releases.
- Invalid limits and language settings use their defaults. Diagnostics omit invalid values.

## Development

Use Node.js 24+ and the OpenCode 2.6.7 SDK pinned in `package.json`. OpenCode provides the
runtime modules. [CI](.github/workflows/ci.yml) checks Linux and Windows.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm pack --dry-run
```

With OpenCode 2.6 installed, `npm run test:opencode` runs isolated CLI sessions and a local
model stub. Set `OPENCODE_BIN` for a specific executable or `TEST_PLUGIN_DIR` for an unpacked
build. The tests cover profiles, confirmations, interactive forms, Decisions, subagent history
and Code Mode.
The desktop and terminal UI tests use mock hosts.

Keep [English](gui/i18n/en.ts) and [Simplified Chinese](gui/i18n/zh-Hans.ts) in sync through
the shared [catalog registry](gui/i18n/index.ts). Keep protocol values and model instructions
stable across locales.

### Manual validation

In a disposable project, verify a reviewed read, a shortcut and an unavailable reviewer
without a fallback. Confirm that a subagent's review appears in its parent and stays out of
sibling sessions. If releases are enabled, reject one and confirm that retrying requires a
new review. Remove secrets and private content from reports.

## License

[MIT](LICENSE)
