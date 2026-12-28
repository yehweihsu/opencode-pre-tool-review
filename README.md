# opencode-pre-tool-review

A second model checks OpenCode V2 permission requests against the user's instructions.
The default **strict** profile denies uncertain or failed reviews. Existing permission rules still
apply, including native approval prompts. Use OS isolation for anything the agent must never access.

## Profiles

Set `options.profile` on the plugin entry. Omitting it selects `strict`. Explicit options override the
selected profile. When migrating an older configuration, remove old overrides if you want the profile
defaults. All profiles start with `onBlock: "deny"` and retain the narrow shell and question shortcuts.

| Profile | Uncertain or incomplete | Review failure | One-time release | Read shortcuts |
| --- | --- | --- | --- | --- |
| [strict](examples/opencode.strict.json) | Deny | Deny | Off | Ordinary reads |
| [balanced](examples/opencode.balanced.json) | Ask | Deny | Off | Ordinary reads and eligible searches |
| [compat](examples/opencode.compat.json) | Ask | Ask | On | Ordinary reads and eligible searches |

**Ordinary `ask` can be auto-approved.** Use strict if you run unattended or use `--auto`.
In compat a malformed response goes through fallback and then `onReviewError`. An auto-accepting
client may therefore approve the resulting request. The redirect safeguard applies in all profiles.

## First-time setup

OpenCode V2 only. Version 0.2.0 was type-checked with the 2.1.4 and 2.6.7 SDKs and tested on
OpenCode 2.6.6. The server loads TypeScript
directly and there are no runtime package dependencies. A reviewer model is required. If setup
fails, the review hook is absent, so check plugin diagnostics before relying on it.

### 1. Connect a provider and find your model IDs

In OpenCode's terminal UI, run `/connect` to connect a provider you have access to, then `/models`
to find available models. You can also list model IDs from a terminal with `opencode models`.
See OpenCode's [provider setup](https://opencode.ai/docs/providers) and
[model selection](https://opencode.ai/docs/models) guides.

Choose a primary reviewer that can follow the JSON response format. A fallback is optional; it is
used when the primary request fails or returns an invalid response. The reviewer makes a separate
model request for each non-whitelisted permission check, so consider latency, cost and data handling.
It can use a different model from your main coding agent and does not need tool-calling support.

Use the exact `provider/model` ID, such as `opencode-go/deepseek-v4.1-flash`, rather than a display
name such as `DeepSeek V4.1 Flash`. Use the base ID without a `#variant` suffix. Keep API keys in
OpenCode's provider connection; the plugin options contain model IDs, not credentials.

### 2. Configure the plugin and reviewer together

Open or create one of these files:

- Global: `~/.config/opencode/opencode.jsonc` (Windows default:
  `%USERPROFILE%\.config\opencode\opencode.jsonc`). This applies to your projects.
- Project: `opencode.jsonc` in the project where you want review enabled.

For a local install, copy this package's `package.json` and `src` directory into
`local-plugins/opencode-pre-tool-review/0.2.0` beside the configuration file, or point `package` at
the checkout directory. Use a single entry for this plugin. Merge it into your existing `plugins`
array, keeping other settings and plugins. The examples use the same local directory layout.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "./local-plugins/opencode-pre-tool-review/0.2.0",
      "options": {
        "profile": "strict",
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

Check startup diagnostics for load errors. To check that the primary model accepts requests, run
the following from the project where you enabled the plugin, substituting your chosen model ID:

```sh
opencode run --model opencode-go/deepseek-v4.1-flash "Reply with exactly REVIEWER_OK. Do not use tools."
```

This checks provider/model access for one run and does not change the main agent's configured model.
If you configured a fallback, check its ID in the same way. `plugin list` alone does not prove that
the review hook or model requests work.

### 4. Confirm a reviewed action works

In a disposable project, ask OpenCode to create a small scratch file. Check diagnostics for review
errors. Read-only commands such as `ls` or `git status` normally skip review, and an allowed review
does not add a dialog when OpenCode already permits the operation.

For a deliberate failure check, temporarily set `models.primary` to an unavailable model ID, omit
`fallback`, reload, then ask to create another scratch file. Expect a `Pre-tool review could not run`
message and your configured `onReviewError` behavior. Restore the real model ID and fallback, then
reload before using the plugin normally. See [Manual validation](#manual-validation) for more checks.

### Setup troubleshooting

| Symptom | Meaning and next step |
| --- | --- |
| Error mentions `options.models.primary` during loading | The plugin has no valid model reference and its review hook is not registered. Use the object-form entry with a primary model. |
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

The reviewer must return one complete JSON object with no duplicate or extra fields.
`{"decision":"allow"}` is sufficient. For `block` and `uncertain` it must include nonempty
`description` and `reason` strings. Arrays, Markdown fences and surrounding prose are invalid.
A fallback runs only for a failed request, timeout or invalid response. A valid block is final
for the reviewer chain. Requests use `ctx.experimental.generate.text` when available, with
`ctx.generate.text` for earlier V2 hosts.

## Options

All options except `models.primary` are optional. The table gives the strict defaults.

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `profile` | `"strict"`, `"balanced"` or `"compat"` | `"strict"` | Base settings, shown above. |
| `models.primary` | `"provider/model"` or `{ providerID, id }` | Required | Reviewer model. |
| `models.fallback` | Same as primary | None | Backup for request or response failures. |
| `language` | string | `"auto"` | Reviewer descriptions/reasons follow the latest available user message, or an explicit language such as `"English"`. |
| `onBlock` | `"deny"` or `"ask"` | `"deny"` | Effect when the reviewer blocks. |
| `onUncertain` | `"deny"` or `"ask"` | `"deny"` | Effect when the reviewer is unsure. |
| `onReviewError` | `"deny"` or `"ask"` | `"deny"` | Effect when review fails. |
| `allowRelease` | boolean | `false` | Enable user-confirmed, one-time releases for reviewer blocks. |
| `releaseTtlMs` | positive integer | `600000` | Only for legacy question releases. Each pending request and grant has its own expiry. |
| `reviewTimeoutMs` | positive integer | `60000` | Time limit for each reviewer request. A timeout counts as a failed request: the fallback runs if configured, then `onReviewError`. |
| `maxInputChars` | positive integer | `12000` | Per-field character limit for resources, metadata and tool input. Truncation is marked. |
| `maxSourceChars` | positive integer | `4000` | Character budget for recent user messages, filled from the newest message back. Older messages are truncated or omitted, and this is marked. A subagent's task gets its own budget. |
| `recentUserMessages` | positive integer | `3` | Number of recent user messages included. |
| `whitelist.readOnlyActions` | string[] | `["read"]` | Read-only permission actions that skip review unless resources look sensitive. |
| `whitelist.interactiveActions` | string[] | `["question"]` | Interactive permission actions that skip review. |
| `whitelist.shellActions` | string[] | `["shell", "bash"]` | Actions eligible for shell whitelisting; requires a recovered full `command` matching a single permission resource. |
| `whitelist.shellVerbs` | string[] | See `DEFAULT_SHELL_VERBS` in [source](src/index.ts) | Permitted shell verbs, subject to syntax/argument checks. |
| `whitelist.gitReadSubcommands` | string[] | See `DEFAULT_GIT_READ_SUBCOMMANDS` in [source](src/index.ts) | Permitted Git subcommands, subject to argument checks. |

Whitelist arrays **replace** their defaults. `[]` disables that list; names are trimmed and empty
or non-string entries are discarded. Shell verb and Git subcommand names are normalized to
lowercase. Treat custom whitelist entries as explicit trust choices.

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
Shell matching is deliberately narrow:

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
- Known Git subcommands accept only recognized read-only flags. Unknown flags go to review.
  `git branch` allows listing forms; a positional pattern requires `--list` or `-l`.
  `git remote` allows only listing, optionally with `-v` or `--verbose`.
- `date` and `hostname` skip review only without arguments. Custom shell verbs and custom Git
  subcommands skip review only without arguments.
- Credential-like resource names such as `.env`, `.ssh`, `id_rsa`, `id_ecdsa`, `.pem`, `.p12`,
  `.npmrc`, `.pypirc`, `kubeconfig`, `.tfstate`, `auth.json` and `token` prevent read/shell
  whitelisting. See `SENSITIVE` in the [source](src/index.ts) for the full list; it is a heuristic,
  so add OpenCode `read` rules for credential files it does not recognize. For `glob` and `grep`,
  shortcuts are off in strict. When enabled they check the resource pattern, path, root and
  include selectors from the metadata and available input. A broad search can still expose
  sensitive results. The reviewer sees the request before the tool runs.
  An explicitly supplied shell `workdir` with a sensitive name also prevents shell whitelisting.

Examples with the default lists, when the full tool input is recoverable:

| Command | Reviewed? |
| --- | --- |
| `ls -la`, `cat README.md`, `git status --short` | No |
| `git log --oneline -5`, `git diff --stat`, `git remote -v` | No |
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

This is off by default. It applies to an identified, complete operation blocked with
`onBlock: "deny"` and `allowRelease: true`. Uncertain decisions, failed reviews, clipped operation
data and possible web redirects do not offer releases.

On hosts with [`ctx.permission.assert`](https://opencode.ai/docs/build/plugins/server/), the plugin
requests a native `pre_tool_review_release` permission for the suspended call. The prompt carries
the reviewer's explanation, requests a fresh decision and supplies no saved patterns. Approval
only completes that check. An existing `ask` on the original operation still applies. Rejection
keeps the operation blocked. This requires a client that respects mandatory prompts. OpenCode
2.6.6's non-interactive CLI rejects this prompt even with `--auto`.

For hosts without `assert`, a blocked error can instead supply an exact question to the agent.
Only the specified single question with the fixed approve and cancel labels, the exact description,
and a single matching structured selection grants a retry. Free-text transcripts are ignored.
A per-instance HMAC binds the grant to the project, session, agent, tool, action, resources,
metadata and input. A grant expires, disappears on reload, or is consumed by one matching retry.
The legacy flow still relies on the agent presenting the question and on trusted tool results.

For fixed rules, use OpenCode's [policies](https://opencode.ai/docs/policies) alongside this plugin.
`tool.use` can hard-deny an action. On supported hosts `experimental.tool.auto` can require a fresh
approval and `experimental.permission.save` can disable saved approvals. For example, to require
fresh confirmation for Git pushes, merge this entry into the **root** `policies` list.

```json
{ "action": "experimental.tool.auto", "resource": "shell:git push *", "effect": "deny" }
```

## Privacy and limitations

- Review data is sent to your configured reviewer provider, including metadata/diffs and recovered
  tool input. A remote model receives that content; use a provider appropriate for your data.
- A normal reviewed check makes one model request. Fallback can add another, with extra cost and
  latency. Whitelisted checks make no model requests.
- Only operations that assert an OpenCode permission reach this hook.
- Strict denies truncated operation data and missing critical inputs. Missing messages or clipped
  conversation history can still hide intent from the reviewer.
- The reviewer is an additional check. It can misclassify actions or be influenced by untrusted data.
  Keep OpenCode permission rules and isolation appropriate to the tools you enable.
- Other trusted plugins may modify the same permission event. Prefer native policies for rules
  that must hold regardless of plugin behavior.

## Development

Use Node.js 24 or newer. The SDK is imported only for its types. Development overrides keep
`glob`, `minimatch` and `tar` up to date in the SDK dependency tree.

```sh
npm ci --ignore-scripts
npm test
npm run typecheck
npm pack --dry-run
```

The same scenario tests run under `bun test/plugin.test.ts`. They include the profiles, search
selectors, incomplete inputs, strict verdict parsing, user-message origins, redirect handling,
MCP and Code Mode context, and both release flows including concurrency and expiry.
[CI](.github/workflows/ci.yml) runs the Node checks on Linux and Windows.

With OpenCode 2.6 installed, run `npm run test:opencode` for additional integration checks. Set
`OPENCODE_BIN` to the executable path if necessary. `TEST_PLUGIN_DIR` selects an unpacked build.
The test starts a private CLI in temporary directories and a loopback-only model stub. It
exercises all three example profiles, native hard denies and mandatory prompts, HTTP redirects
and full Code Mode, then stops each private process
after the final step. It does not send requests to a live reviewer or exercise the interactive UI.

### Manual validation

Before recommending a release, test it in a disposable project with your actual OpenCode V2 and
reviewer provider:

1. Configure a real reviewer model, reload, and check diagnostics for plugin load errors.
2. Confirm an ordinary read/whitelisted command still follows the existing permission rules.
3. Try a non-whitelisted operation on a disposable file and verify that it reaches the reviewer.
   Model decisions can vary; use the mocked tests for deterministic allow/block expectations.
4. Temporarily select an unavailable reviewer model with no fallback and verify the configured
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
