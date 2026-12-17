/**
 * Shared constants, alias maps, and path-matching rules for project bucketing.
 *
 * Parity data tables matching `src/agent_introspection/facts/project_buckets.py`.
 */

export const BUCKET_CLASSES = [
  "code_repo",
  "config_tooling",
  "docs_planning",
  "eval_sandbox",
  "automated_bot",
  "system_memory",
  "personal_chat",
  "scratch_tmp",
  "unattributed",
] as const;

export type BucketClass = (typeof BUCKET_CLASSES)[number];

export const ACTIVITY_CATEGORIES: Readonly<
  Record<string, readonly BucketClass[]>
> = {
  code_generation: ["code_repo", "config_tooling"],
  prose_generation: ["docs_planning", "personal_chat", "system_memory"],
  sandbox_automation: ["eval_sandbox", "scratch_tmp", "automated_bot"],
};

export const ACTIVITY_CATEGORY_NAMES: readonly string[] =
  Object.keys(ACTIVITY_CATEGORIES);

export const ATTRIBUTED_BUCKET_CLASSES: readonly BucketClass[] =
  BUCKET_CLASSES.filter((cls) => cls !== "unattributed");

export const BUCKET_CLASS_FILTER_CHOICES: readonly string[] = [
  ...ACTIVITY_CATEGORY_NAMES,
  "all",
  ...BUCKET_CLASSES,
];

export const BUCKET_CLASS_TO_CATEGORY: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.entries(ACTIVITY_CATEGORIES).flatMap(([category, classes]) =>
      classes.map((cls) => [cls, category] as const),
    ),
  );

export const NON_INTERACTIVE_BUCKET_CLASSES: readonly string[] = [
  "eval_sandbox",
  "automated_bot",
  "scratch_tmp",
  "personal_chat",
  "system_memory",
  "unattributed",
];

export const ENV_FAILURE_CATEGORIES: readonly string[] = [
  "env_missing",
  "permission_sandbox",
  "path_not_found",
  "timeout_oom",
];

export const UNATTRIBUTED: readonly [string, string] = [
  "unattributed",
  "unattributed",
];

export const EVALUATION_PATH = String.raw`(^|\\W)(/private)?/(tmp|var/folders)(/|$|[^\\w.-])`;
export const AUTOMATED_TEST_SESSION =
  String.raw`(?i)(^|[^a-z0-9])(pytest|ephemeral|slow[_-]?seam|smoke[_-]?test|e2e[_-]?test|test[_-]?session)` +
  String.raw`($|[^a-z0-9])`;

export const ALIASES: Readonly<Record<string, string>> = {
  "finance-planner": "financial-planner",
  "financial-planner": "financial-planner",
  "signoz-introspection": "agent-introspection",
  "agent-introspection": "agent-introspection",
  "oh-mi-pi-config": "oh-my-pi-config",
  "oh-my-pi-config": "oh-my-pi-config",
  "skills-directory": "skills",
  "skills-refactor": "skills",
  "skills-worktrees": "skills",
  skills: "skills",
  "raidar-reboot-impl": "raidar",
  "raidar-mbp-ready": "raidar",
  "raidar-exec-umask": "raidar",
  "raidar-audit": "raidar",
  "raidar-worktrees": "raidar",
  raidar: "raidar",
  "enaible-analyzers-wt": "enaible-analyzers",
  "enaible-analyzers": "enaible-analyzers",
  "agent-rails-worktrees": "agent-rails",
  "agent-rails": "agent-rails",
  "game-system-worktrees": "game-system",
  "game-system": "game-system",
  "scb-problems": "slop-code-bench",
  "slop-code-bench": "slop-code-bench",
  "dashboard-metric-proof": "agent-introspection",
  "factory-x-loops-dwu-triage": "factory-x-loops",
  "factory-x-loops": "factory-x-loops",
  "enaible-wt": "enaible",
  "resume-gate-v2": "resume",
  "resume-worktrees": "resume",
};

export const PREFIX_ALIASES: readonly (readonly [string, string])[] = [
  ["game-system-", "game-system"],
  ["game-system_", "game-system"],
  ["scout-", "scout"],
  ["x1-", "scout"],
  ["x11-", "scout"],
  ["raidar-", "raidar"],
  ["factory-x-loops", "factory-x-loops"],
  ["enaible-analyzers", "enaible-analyzers"],
  ["agent-rails", "agent-rails"],
  ["skills-", "skills"],
  ["agent-introspection", "agent-introspection"],
  ["resume-", "resume"],
  ["enaible-wt", "enaible"],
];

export const CONFIG_TOOLING_BUCKETS: readonly string[] = [
  "omarchy-config",
  "oh-my-pi-config",
  "skills",
  "omp-scratchpad",
  "dot-agents",
  "dot-claude",
];

export const DOCS_PLANNING_BUCKETS: readonly string[] = [
  "code-research",
  "project-planning",
  "tech-recruitment-framework",
  "resume",
];

export const KNOWN_BUCKET_CLASSES: Readonly<Record<string, string>> = {
  scout: "code_repo",
  raidar: "code_repo",
  "game-system": "code_repo",
  "agent-introspection": "code_repo",
  "factory-x-loops": "code_repo",
  enaible: "code_repo",
  "enaible-analyzers": "code_repo",
  "financial-planner": "code_repo",
  "agent-rails": "code_repo",
  "slop-code-bench": "code_repo",
  "pr-lander": "code_repo",
  "ci-gate": "code_repo",
  "agent-observability": "code_repo",
  "inertia-bench": "code_repo",
  clawpatch: "code_repo",
  "agy-otel": "code_repo",
  "jev-inspector": "code_repo",
  paperclip: "code_repo",
  blog: "code_repo",
  security: "code_repo",
  "codex-automations": "code_repo",
  ...Object.fromEntries(
    CONFIG_TOOLING_BUCKETS.map((b) => [b, "config_tooling"] as const),
  ),
  ...Object.fromEntries(
    DOCS_PLANNING_BUCKETS.map((b) => [b, "docs_planning"] as const),
  ),
};

export const DOT_PREFIXES: readonly (readonly [string, string, string])[] = [
  ["~/.omp", "oh-my-pi-config", "config_tooling"],
  ["~/.agents", "dot-agents", "config_tooling"],
  ["~/.claude", "dot-claude", "config_tooling"],
];

export const CLAUDE_SLUG_MAP: readonly (readonly [string, string, string])[] = [
  ["--omp", "oh-my-pi-config", "config_tooling"],
  ["enaible-analyzers", "enaible-analyzers", "code_repo"],
  ["agent-introspection", "agent-introspection", "code_repo"],
  ["scout", "scout", "code_repo"],
  ["raidar", "raidar", "code_repo"],
  ["skills", "skills", "config_tooling"],
];

export const REPO_KEY_FALLBACKS: Readonly<
  Record<string, readonly [string, string]>
> = {
  ".omp": ["oh-my-pi-config", "config_tooling"],
  ".agents": ["dot-agents", "config_tooling"],
  ".claude": ["dot-claude", "config_tooling"],
  memories: ["system:codex-memories", "system_memory"],
  memories_v2: ["system:codex-memories", "system_memory"],
  dashboard: ["agent-introspection", "code_repo"],
  orchestrator: ["raidar", "code_repo"],
  "review-surface": ["raidar", "code_repo"],
  "omp-adopt-test": ["raidar", "code_repo"],
  "check-tiers": ["oh-my-pi-config", "config_tooling"],
  "guardrails-reference-v2": ["oh-my-pi-config", "config_tooling"],
  "response-shaping": ["oh-my-pi-config", "config_tooling"],
  analyzer_skills: ["enaible-analyzers", "code_repo"],
  "ai-engineer-stage1-visuals": ["docs:planning", "docs_planning"],
};

export const IGNORED_EXACT_PATHS: readonly string[] = [
  ".",
  "/",
  "/dev/null",
  "~",
  "~/Projects",
  "~/Projects/work",
  "~/Projects/tools",
  "~/Projects/inflight",
  "~/Projects/personal",
  "~/Projects/complete",
];

export const IGNORED_SYSTEM_PREFIXES: readonly string[] = [
  "/usr/",
  "/bin/",
  "/opt/",
  "/Applications/",
  "/System/",
  "/proc",
  "/dev/",
  "/etc/",
  "/Library/",
];

export const IGNORED_REPO_KEYS: readonly string[] = [
  ".",
  "repo",
  "workspace",
  "assets",
  "tmp",
  "checkout",
  "candidate",
  "full",
  "clone",
];
export * from "./project-buckets-rules";
