/**
 * Path-matching regex patterns and ordered bucket rules for project bucketing.
 *
 * Parity rule tables matching `src/agent_introspection/facts/project_buckets.py`.
 */

export const HOME_PREFIX_RE = String.raw`^(?:/private)?/(?:Users|home)/[^/]+(/|$)`;
export const ROOT_PREFIX_RE = String.raw`^/root(/|$)`;
export const PRIVATE_TMP_RE = String.raw`^/private/tmp(/|$)`;
export const PRIVATE_VAR_FOLDERS_RE = String.raw`^/private/var/folders(/|$)`;
export const TRAILING_SLASH_RE = String.raw`/+$`;
export const WORKTREE_SUFFIX_RE = String.raw`(?:-worktrees|-wt)$`;

export const CLAUDE_SLUG_RE = String.raw`^/tmp/claude-[0-9]+/(-(Users|home)-[^/]+)`;
export const TMP_TEST_GUIDANCE_RE =
  String.raw`^/tmp/(tg-stage|tg-en2|tg-scout|tg-council|tg-notes|tg-scripts|` +
  String.raw`test-guidance|shop-test-guidance)`;
export const TMP_SRP_RE = String.raw`^/tmp/(srp|srp2|srp3|srp-e2e)`;
export const TMP_SCOUT_RE = String.raw`^/tmp/(scout-x|scout-p|scout-evidence)`;
export const TMP_ENAIBLE_RE = String.raw`^/tmp/enaible-`;
export const TMP_GS_RE = String.raw`^/tmp/gs-(gate|guardrails)`;
export const TMP_PAPERCLIP_RE = String.raw`^/tmp/paperclip-`;
export const TMP_AGENT_RAILS_RE = String.raw`^/tmp/agent-rails-`;
export const PR_LANDER_RE = String.raw`^~/\.local/state/pr-lander/(?:repos|worktrees)/([^/]+)/([^/]+)`;
export const PROJECTS_RE = String.raw`^~/Projects/(?:work|inflight|complete|personal|tools)/([^/]+)`;
export const WORKTREES_RE = String.raw`^~/worktrees/([^/]+)(?:/([^/]+))?`;
export const ORCA_WS_RE = String.raw`^~/orca/workspaces/([^/]+)`;
export const CODEX_WT_RE = String.raw`^~/\.codex/worktrees/[^/]+/([^/]+)`;

export type PrefixRule = readonly [string, boolean, string, string];
export type SubdirRule = readonly [string, string, string, string];
export type RegexBucketRule = readonly [string, string, string];

export const BUCKET_PREFIX_CLASSES: readonly (readonly [string, string])[] = [
  ["eval:", "eval_sandbox"],
  ["bot:", "automated_bot"],
  ["system:", "system_memory"],
  ["personal:", "personal_chat"],
  ["scratch:", "scratch_tmp"],
  ["docs:", "docs_planning"],
];

export const ORCA_BOTS_RULE: SubdirRule = [
  "~/.orca/bots",
  "bot:",
  "orca-bot",
  "automated_bot",
];

export const PROJECTS_SCRATCH_RULE: SubdirRule = [
  "~/Projects/scratch",
  "eval:scratch-",
  "misc",
  "eval_sandbox",
];

export const HOME_PREFIX_RULES: readonly PrefixRule[] = [
  [
    "~/agent-workspaces/paperclip",
    false,
    "bot:paperclip-agents",
    "automated_bot",
  ],
  ["~/.codex/automations", true, "bot:codex-automations", "automated_bot"],
];

export const PERSONAL_DOCS_PREFIX_RULES: readonly PrefixRule[] = [
  [
    "~/.gemini/antigravity-cli",
    true,
    "scratch:antigravity-brain",
    "scratch_tmp",
  ],
  ["~/Documents/Codex", false, "personal:codex-chats", "personal_chat"],
  [
    "~/Documents/MacMaintenance",
    false,
    "personal:mac-maintenance",
    "personal_chat",
  ],
  ["~/Planning", false, "docs:planning", "docs_planning"],
];

export const EXTERNAL_PREFIX_RULES: readonly PrefixRule[] = [
  ["/Volumes/UGreen-External/Paperclip", false, "paperclip", "code_repo"],
];

export const TMP_REGEX_RULES: readonly RegexBucketRule[] = [
  [TMP_TEST_GUIDANCE_RE, "eval:test-guidance", "eval_sandbox"],
  [TMP_SRP_RE, "eval:setup-repo-proofs", "eval_sandbox"],
  [TMP_SCOUT_RE, "eval:scout-benchmarks", "eval_sandbox"],
  [TMP_ENAIBLE_RE, "eval:enaible-sandboxes", "eval_sandbox"],
  [TMP_GS_RE, "game-system", "code_repo"],
  [TMP_PAPERCLIP_RE, "paperclip", "code_repo"],
  [TMP_AGENT_RAILS_RE, "eval:agent-rails-sandboxes", "eval_sandbox"],
];

export const SCRATCH_TMP_PREFIXES: readonly string[] = [
  "/tmp/",
  "/var/folders/",
  "~/jev-",
];

export const EXACT_PATH_BUCKETS: readonly (readonly [
  string,
  string,
  string,
])[] = [["orchestrator", "raidar", "code_repo"]];
