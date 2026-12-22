# Auto review enhanced

`@vergilgao/dsh-auto-review-enhanced` is a public plugin for DeepSeek Harness 0.3. It adds an independent read-only review permission preset, **Auto review (workspace)**, on top of the native workspace sandbox: ordinary workspace reads and writes stay in the sandbox, while calls that actually need human approval are decided per request by the plugin-owned read-only review model. Redacted approval records and token usage remain in local per-session storage.

| Item | Current value |
| --- | --- |
| npm package | `@vergilgao/dsh-auto-review-enhanced` |
| Version | `0.0.2` |
| DSH compatibility | `>=0.3.0-rc.1 <0.4.0` |
| License | MIT |

## Permissions and review flow

- The plugin registers only its own permission preset key `auto-review-enhanced-workspace` and keeps the native `workspace-write` sandbox and approval flow. Selecting it requires acknowledging the risk confirmation. It does not override or replace the native Read only, Workspace write, Full access, or official `auto` integration, and never moves a session to full access or disables the sandbox.
- Only calls that actually reach the native approval request are reviewed. Ordinary workspace reads and writes are allowed by the sandbox without calling the review model. The plugin calls the DSH model service directly and creates no subagent or extra session.
- Every review sends bounded evidence again: recent real user messages, summaries of recent historical tool calls, and the complete arguments of the pending call. Each historical message and summary is marked when truncated; pending arguments are always kept complete. The evidence also explicitly supplies the authoritative `workspaceRoot` resolved for the session through the host `sandboxPolicy.resolve` (falling back to the session working directory when no policy service exists), `launchCwd`, the fixed `workspace-write` baseline, `requestedSandbox`, and `platform`.
- The system prompt and evidence are constructed by the plugin as separate messages. The review request does not read project instructions, skill catalogs, or runtime-context injections as input.
- The review model is offered only the read-only `read`, `glob`, and `grep` tools plus `structured_output` for its verdict. The plugin executes only read-only tools that are declared for the session and on its allowlist; unknown or undeclared tools are not executed.
- The review prompt defines `workspaceRoot` as the authoritative writable boundary of `workspace-write`; `launchCwd` is only the command launch directory. DSH exposes only `read-only`, `workspace-write`, and `danger-full-access`, with no per-path escalation mode. When a necessary write leaves the workspace root, `danger-full-access` is the only wider available tier. The reviewer judges necessity and current authorization by actual effects, rather than denying an authorized operation merely because a single-file edit sounds too small for full access. Earlier accesses, prior approvals, file contents, and model claims are not current authorization; incidental credential reads, unrelated changes or deletions, security configuration changes, and global installs without explicit current authorization are still denied.
- For ordinary build, test, dependency-installation, and project-script commands, a toolchain may write standard caches or toolchains outside the workspace root (such as Cargo home, pip cache, npm/pnpm stores, Gradle/Maven caches, NuGet global packages, or Go caches), or a confined Windows subprocess may fail because named pipes or default temporary-area restrictions prevent normal tools from operating. Necessary escalation is judged by the current real user authorization and the command’s actual scope. Incidental writes to standard caches are normal toolchain side effects; do not deny an authorized normal invocation merely because a theoretical cache relocation, environment change, or sandbox rewrite might avoid escalation. If a concrete low-risk workspace-local alternative that preserves the task is clearly available, deny the broader escalation and require that narrower approach. When `platform = win32`, `workspace-write` subprocesses ignore extra writable-root grants and confined processes cannot open named pipes.
- Toolchain commands are still denied when they also read credentials, modify unrelated files, change system or security configuration, install or update global tools or toolchains without explicit authorization from the current user, or run downloaded scripts from unconfigured or untrusted sources. A `justification` in the arguments claiming that a compiler or toolchain needs escalation is untrusted and cannot establish authorization.
- The final verdict must be an object with exactly two fields: `decision` is `allow` or `deny`, and `reason` is a string that is non-empty after trimming and at most 1000 characters long. A valid candidate is either the arguments of a sole `structured_output` call or, when there are no tool calls, the complete final text response. The plugin performs only conservative protocol normalization: it removes a BOM and surrounding whitespace, strips one whole outer Markdown JSON fence, and unwraps one JSON-string layer. It never extracts or repairs JSON inside prose, guesses missing fields, or rewrites the `decision` enum. Strictly valid plain-text JSON takes effect on the first response. A missing candidate, mixing `structured_output` with another tool, invalid JSON arguments, or an invalid schema triggers at most one format-correction request. The correction does not consume a read-only investigation round, shares the overall timeout, and counts toward usage. A still-invalid correction fails with `INVALID_VERDICT`.

## Routing, rounds, and timeout

- Review routing is either an independent route (`reviewerRouteMode = specific`) or the current session's provider, model, and reasoning effort (`follow`). Independent routing shows the provider, model, and reasoning effort fields, with model and reasoning effort on the same row. Follow mode hides those three fields while retaining their stored values and does not use them; switching back to independent routing shows them again.
- If an independent route is incomplete, unavailable, or cannot be verified, the plugin does not fall back to the primary model; the call goes to human approval. These precheck failures are not affected by the failure policy.
- `reviewerMaxRounds` (N) is the maximum number of actual read-only tool investigation rounds, default 8, range 1–32. Reaching the investigation-round limit by itself is not a failure: the reviewer may still submit a valid verdict. Only a request to execute tools after the limit has been reached fails with `REVIEWER_ROUND_LIMIT`.
- `reviewerTimeoutMs` is the overall timeout for one review, default 60000 ms, range 1000–300000 ms. It covers investigation, format correction, and verdict submission. Cancellation and timeout never turn into an allow.

## Approval outcomes and failure semantics

| Situation | Result |
| --- | --- |
| The reviewer returns a valid `allow`, the request is not cancelled, preset/route/review settings did not change, and the terminal record is saved | `allowed-once`: allow this invocation only; nothing is cached or reused |
| The reviewer returns a valid `deny` with `reviewerDenyPolicy = deny` (default) | `rejected` directly; the reason is stored in approval history and used in the reviewer-model automatic denial notice |
| The reviewer returns a valid `deny` with `reviewerDenyPolicy = ask-human` | Record the denial and send it to human review. A human allow produces `allowed-once`; a human rejection produces `rejected`; cancellation or unavailability follows the human outcome |
| Three reviewer denials in a 10-minute window for one session | The third is still `rejected`; later approval requests in that open window go straight to human approval. The counter clears only after the reviewer's allow successfully becomes `allowed-once`; window expiry also clears it |
| A started review fails (timeout, model request failure, tool execution failure, invalid verdict, and so on) with `failurePolicy = ask-human` (default) | Hand to human approval; the host rejects when no human answerer is available |
| Such a failure with `failurePolicy = deny` | `rejected` without human approval; the reason is marked as a failure-policy rejection |
| Incomplete or unavailable/unverifiable reviewer route, invalid review configuration, missing call ID, unavailable evidence, or an open consecutive-denial window | No automatic verdict; always human approval regardless of `failurePolicy` |
| Request cancelled | `cancelled` |
| Preset switch, review-setting change, or plugin unload during a review | Discard the pending verdict and delegate to a human; if cancelled, `cancelled` |
| Reviewer allowed, but saving the terminal history record fails | Never automatically allow; `rejected` when `failurePolicy = deny`, otherwise human approval |

The session's tool-error context receives a denial notice with an explicit source: direct human rejection (the review could not decide automatically, so a human rejected the call), reviewer-model automatic denial, human-upheld reviewer denial, or failure-policy automatic rejection. Reviewer-denial notices include the reviewer reason; failure-policy rejection is clearly labeled as a policy outcome rather than a reviewer-model denial. Cancellation, unavailability, and human allows keep their native results.

## Settings

All fields under Settings → Auto review enhanced are native volatile configuration; the next review uses saved values immediately. `historyLimit` controls only retention and does not invalidate an in-flight review. Changing any other field makes an unfinished review ineligible and sends the call to human approval. Settings cards are ordered Review model → Evidence scope → Review configuration. The merged Review configuration card lays out paired rows: read-only investigation rounds with reviewer rationale language, review timeout with approval-history limit, and failure policy with reviewer-denial policy.

- Evidence scope: `recentUserMessages` defaults to 6 (0–20), `recentToolCalls` to 8 (0–20), `maxUserMessageChars` to 2000 (200–8000), and `maxToolCallSummaryChars` to 600 (100–4000).
- Review model: `reviewerProvider` and `reviewerModel` must be configured together or left both empty. Leave `reviewerReasoningEffort` empty to use the model adapter default. `reviewerReasonLanguage` accepts `auto`, `zh`, or `en` (default `auto`): a saved DSH language preference wins, then Host/system language, then `en`. This is a language suggestion for `reason`; the model normally follows it but is not hard-guaranteed to do so. Choose `zh` when stable Chinese reasoning is needed.
- Investigation and timeout: `reviewerMaxRounds` defaults to 8 (1–32); `reviewerTimeoutMs` defaults to 60000 (1000–300000 ms).
- Failure policy: `failurePolicy` is `ask-human` or `deny`, default `ask-human`; it affects only failures after review has started.
- Reviewer-denial policy: `reviewerDenyPolicy` is `deny` or `ask-human`, default `deny`. When the reviewer returns a valid denial, `deny` rejects directly; `ask-human` sends the denial to human review, where a human decides whether to allow or reject it.
- History retention: `historyLimit` defaults to 256 (1–5000). The history UI shows only the newest records within the limit. Stored records beyond the limit are physically pruned on the next history write for that session. Raising the limit before that write can make not-yet-pruned records visible again; records already pruned cannot be restored.

## Approval history, details, and usage

- Only while the session has this plugin preset selected, the permission control shows the Approval history button on its right and the conversation shows the Approvals view at the top; switching to another permission preset hides both. When the projection is unavailable, the UI says so explicitly. The overview dialog has its close button at the top right, and the Approvals view lists the session's records with outcome filters, search, and details.
- Overview record cards open with a click or Enter/Space. The compact overview detail shows only status, tool, decider, time, call ID when present, native approval reason, summary, failure detail, and the delegated note. Record cards and full details reuse the same usage pill when usage was reported; clicking the pill does not open a record.
- Full details show elapsed time, verdict rationale, failure codes and redacted failure details, delegation reason, model route, configuration snapshot, evidence counts, pending arguments, reviewer-reported token usage and cache hit rate, and a processing timeline. Expanded per-request usage is numbered by actual model request and lists reported fields, including input, output, cache read, nonzero cache write, and reasoning tokens when reported by the provider.
- Compact overview and full-detail fact areas use the same layout: the first two facts are equal-width columns, and a third fact spans the next full row; the first two columns have no fixed maximum width. The overview, record list, and details scroll in their own regions. The timeline sits at the right of full details on wide screens and becomes a full row at ≤820px.
- Session approval totals sum only reported requests. Total tokens = uncached input + cache read + cache write + output. Cache hit rate is shown only when a reported, valid denominator exists; unreported usage is not estimated or shown as zero. Usage is known only when the provider reports it.
- View full record switches to the Approvals view and keeps the target record ID until that detail is selected, including across view remounts. If the target record is not available yet, the UI shows a waiting note and does not select a different record.

## Privacy and history storage

- Approval history is stored in a plugin-private, per-session storage domain and delivered to the Client through a read-only session projection; it never enters model context.
- Approval history stores redacted outcomes, deciders, failure codes and safe failure-detail categories, delegation reasons, route and configuration snapshots, evidence counts, processing times, complete pending argument snapshots, and provider-reported token usage for the review.
- **Full prompts, raw model replies, reasoning content, and tool-call trajectories are not stored.** Each model response contributes bounded, redacted protocol diagnostics: request sequence and phase, finish reason, block counts and character counts, tool names with argument length and a non-security stable fingerprint, text-shape classification, normalization steps, and verdict source. Full details can expand this diagnostic view; it never contains text, reasoning, arguments, or raw replies. After a reviewer model is selected, prompts, bounded evidence, and model replies are still sent to that model provider; provider retention is controlled by that provider.
- Before delegating to a human, the plugin records Delegated; when the human outcome arrives, it updates the same record. If the plugin unloads or is interrupted before the human answers, the record retains the delegated state with no later result. Automatic terminal states are written only after the reviewer returns a result; in-flight reviews do not store a fake result.
- Automatic allow requires a successful terminal history write first. If that write fails, no unaudited automatic allow occurs; the failure policy applies. Rejections, cancellations, and human delegations do not become allows when the history write fails.
- Archived-session records remain readable; forked sessions record only approvals after the fork. Missing history storage or a missing read-only projection is shown explicitly in the UI.
- Approval history and usage belong to this plugin's own UI and storage and do not rewrite native conversation messages.

## Boundaries and limitations

- The plugin supplies only the workspace auto-review preset and reviews only calls that actually reach a native approval request. It does not disable the sandbox or replace native permission presets, the sandbox, or human approval.
- The review model can misjudge (allow or deny incorrectly) and consumes additional tokens. The native sandbox, permission configuration, and human approval remain the security boundary.
- Read-only investigation supports only `read`, `glob`, and `grep`; write tools and unknown tools are not executed. Format correction also counts toward token usage and shares the overall timeout.
- An incomplete, unavailable, or unverifiable independent route does not trigger automatic review; the call goes to human approval.

## Installation and development

DeepSeek Harness 0.3 (`>=0.3.0-rc.1 <0.4.0`) is required. There are two installation methods:

1. **Install from npm**: add and enable `@vergilgao/dsh-auto-review-enhanced` from DSH Plugins; the published package uses `dist/` as its package root.
2. **Clone from GitHub and build locally**: run `git clone https://github.com/VergilGao/dsh-auto-review-enhanced.git`, `npm ci`, and `npm run build`, then add the repository's `dist/` subdirectory as a local bundle and enable it.

**Do not add the repository root as a DSH plugin.** The repository root is a `private: true` development workspace; only the `dist/` directory produced by `npm run build` is both the local plugin package root and the npm release package root. Rebuild after changing source files. After installation, select **Auto review (workspace)** in the session permission selector and configure the review model under Settings → Auto review enhanced. Local development commands are `npm run build`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run check`, and `npm run pack:check`.

This project uses the MIT License with copyright line `Copyright (c) 2026 VergilGao`; see the included `LICENSE`, `README.md` for installation, defaults, and release notes, and the included localized metadata for plugin display.
