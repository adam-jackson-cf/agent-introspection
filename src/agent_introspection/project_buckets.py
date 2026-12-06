from __future__ import annotations

import re
from typing import Final

BUCKET_CLASSES: Final[tuple[str, ...]] = (
    "code_repo",
    "config_tooling",
    "docs_planning",
    "eval_sandbox",
    "automated_bot",
    "system_memory",
    "personal_chat",
    "scratch_tmp",
    "unattributed",
)

UNATTRIBUTED: Final[tuple[str, str]] = ("unattributed", "unattributed")

ALIASES: Final[dict[str, str]] = {
    "finance-planner": "financial-planner",
    "financial-planner": "financial-planner",
    "signoz-introspection": "agent-introspection",
    "agent-introspection": "agent-introspection",
    "oh-mi-pi-config": "oh-my-pi-config",
    "oh-my-pi-config": "oh-my-pi-config",
    "skills-directory": "skills",
    "skills-refactor": "skills",
    "skills-worktrees": "skills",
    "skills": "skills",
    "raidar-reboot-impl": "raidar",
    "raidar-mbp-ready": "raidar",
    "raidar-exec-umask": "raidar",
    "raidar-audit": "raidar",
    "raidar-worktrees": "raidar",
    "raidar": "raidar",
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
}

PREFIX_ALIASES: Final[tuple[tuple[str, str], ...]] = (
    ("game-system-", "game-system"),
    ("game-system_", "game-system"),
    ("scout-", "scout"),
    ("x1-", "scout"),
    ("x11-", "scout"),
    ("raidar-", "raidar"),
    ("factory-x-loops", "factory-x-loops"),
    ("enaible-analyzers", "enaible-analyzers"),
    ("agent-rails", "agent-rails"),
    ("skills-", "skills"),
    ("agent-introspection", "agent-introspection"),
    ("resume-", "resume"),
    ("enaible-wt", "enaible"),
)

CONFIG_TOOLING_BUCKETS: Final[tuple[str, ...]] = (
    "omarchy-config",
    "oh-my-pi-config",
    "skills",
    "omp-scratchpad",
    "dot-agents",
    "dot-claude",
)

DOCS_PLANNING_BUCKETS: Final[tuple[str, ...]] = (
    "code-research",
    "project-planning",
    "tech-recruitment-framework",
    "resume",
)

KNOWN_BUCKET_CLASSES: Final[dict[str, str]] = {
    "scout": "code_repo",
    "raidar": "code_repo",
    "game-system": "code_repo",
    "agent-introspection": "code_repo",
    "factory-x-loops": "code_repo",
    "enaible": "code_repo",
    "enaible-analyzers": "code_repo",
    "financial-planner": "code_repo",
    "agent-rails": "code_repo",
    "slop-code-bench": "code_repo",
    "pr-lander": "code_repo",
    "ci-gate": "code_repo",
    "agent-observability": "code_repo",
    "inertia-bench": "code_repo",
    "clawpatch": "code_repo",
    "agy-otel": "code_repo",
    "jev-inspector": "code_repo",
    "paperclip": "code_repo",
    "blog": "code_repo",
    "security": "code_repo",
    "codex-automations": "code_repo",
    **dict.fromkeys(CONFIG_TOOLING_BUCKETS, "config_tooling"),
    **dict.fromkeys(DOCS_PLANNING_BUCKETS, "docs_planning"),
}

DOT_PREFIXES: Final[tuple[tuple[str, str, str], ...]] = (
    ("~/.omp", "oh-my-pi-config", "config_tooling"),
    ("~/.agents", "dot-agents", "config_tooling"),
    ("~/.claude", "dot-claude", "config_tooling"),
)

CLAUDE_SLUG_MAP: Final[tuple[tuple[str, str, str], ...]] = (
    ("--omp", "oh-my-pi-config", "config_tooling"),
    ("enaible-analyzers", "enaible-analyzers", "code_repo"),
    ("agent-introspection", "agent-introspection", "code_repo"),
    ("scout", "scout", "code_repo"),
    ("raidar", "raidar", "code_repo"),
    ("skills", "skills", "config_tooling"),
)

REPO_KEY_FALLBACKS: Final[dict[str, tuple[str, str]]] = {
    ".omp": ("oh-my-pi-config", "config_tooling"),
    ".agents": ("dot-agents", "config_tooling"),
    ".claude": ("dot-claude", "config_tooling"),
    "memories": ("system:codex-memories", "system_memory"),
    "memories_v2": ("system:codex-memories", "system_memory"),
    "dashboard": ("agent-introspection", "code_repo"),
    "orchestrator": ("raidar", "code_repo"),
    "review-surface": ("raidar", "code_repo"),
    "omp-adopt-test": ("raidar", "code_repo"),
    "check-tiers": ("oh-my-pi-config", "config_tooling"),
    "guardrails-reference-v2": ("oh-my-pi-config", "config_tooling"),
    "response-shaping": ("oh-my-pi-config", "config_tooling"),
    "analyzer_skills": ("enaible-analyzers", "code_repo"),
    "ai-engineer-stage1-visuals": ("docs:planning", "docs_planning"),
}

IGNORED_EXACT_PATHS: Final[tuple[str, ...]] = (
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
)

IGNORED_SYSTEM_PREFIXES: Final[tuple[str, ...]] = (
    "/usr/",
    "/bin/",
    "/opt/",
    "/Applications/",
    "/System/",
    "/proc",
    "/dev/",
    "/etc/",
    "/Library/",
)

IGNORED_REPO_KEYS: Final[tuple[str, ...]] = (
    ".",
    "repo",
    "workspace",
    "assets",
    "tmp",
    "checkout",
    "candidate",
    "full",
    "clone",
)

_HOME_PREFIX_RE = r"^(?:/private)?/(?:Users|home)/[^/]+(/|$)"
_ROOT_PREFIX_RE = r"^/root(/|$)"
_PRIVATE_TMP_RE = r"^/private/tmp(/|$)"
_PRIVATE_VAR_FOLDERS_RE = r"^/private/var/folders(/|$)"
_TRAILING_SLASH_RE = r"/+$"
_WORKTREE_SUFFIX_RE = r"(?:-worktrees|-wt)$"

_CLAUDE_SLUG_RE = r"^/tmp/claude-[0-9]+/(-(Users|home)-[^/]+)"
_TMP_TEST_GUIDANCE_RE = (
    r"^/tmp/(tg-stage|tg-en2|tg-scout|tg-council|tg-notes|tg-scripts|"
    r"test-guidance|shop-test-guidance)"
)
_TMP_SRP_RE = r"^/tmp/(srp|srp2|srp3|srp-e2e)"
_TMP_SCOUT_RE = r"^/tmp/(scout-x|scout-p|scout-evidence)"
_TMP_ENAIBLE_RE = r"^/tmp/enaible-"
_TMP_GS_RE = r"^/tmp/gs-(gate|guardrails)"
_TMP_PAPERCLIP_RE = r"^/tmp/paperclip-"
_TMP_AGENT_RAILS_RE = r"^/tmp/agent-rails-"
_PR_LANDER_RE = r"^~/\.local/state/pr-lander/(?:repos|worktrees)/([^/]+)/([^/]+)"
_PROJECTS_RE = r"^~/Projects/(?:work|inflight|complete|personal|tools)/([^/]+)"
_WORKTREES_RE = r"^~/worktrees/([^/]+)(?:/([^/]+))?"
_ORCA_WS_RE = r"^~/orca/workspaces/([^/]+)"
_CODEX_WT_RE = r"^~/\.codex/worktrees/[^/]+/([^/]+)"

_RE_HOME = re.compile(_HOME_PREFIX_RE)
_RE_ROOT = re.compile(_ROOT_PREFIX_RE)
_RE_PRIVATE_TMP = re.compile(_PRIVATE_TMP_RE)
_RE_PRIVATE_VAR = re.compile(_PRIVATE_VAR_FOLDERS_RE)
_RE_WORKTREE_SUFFIX = re.compile(_WORKTREE_SUFFIX_RE)
_RE_CLAUDE_SLUG = re.compile(_CLAUDE_SLUG_RE)
_RE_TMP_TG = re.compile(_TMP_TEST_GUIDANCE_RE)
_RE_TMP_SRP = re.compile(_TMP_SRP_RE)
_RE_TMP_SCOUT = re.compile(_TMP_SCOUT_RE)
_RE_TMP_ENAIBLE = re.compile(_TMP_ENAIBLE_RE)
_RE_TMP_GS = re.compile(_TMP_GS_RE)
_RE_TMP_PAPERCLIP = re.compile(_TMP_PAPERCLIP_RE)
_RE_TMP_RAILS = re.compile(_TMP_AGENT_RAILS_RE)
_RE_PR_LANDER = re.compile(_PR_LANDER_RE)
_RE_PROJECTS = re.compile(_PROJECTS_RE)
_RE_WORKTREES = re.compile(_WORKTREES_RE)
_RE_ORCA_WS = re.compile(_ORCA_WS_RE)
_RE_CODEX_WT = re.compile(_CODEX_WT_RE)


_BUCKET_PREFIX_CLASSES: tuple[tuple[str, str], ...] = (
    ("eval:", "eval_sandbox"),
    ("bot:", "automated_bot"),
    ("system:", "system_memory"),
    ("personal:", "personal_chat"),
    ("scratch:", "scratch_tmp"),
    ("docs:", "docs_planning"),
)

_TMP_BUCKET_RULES: tuple[tuple[re.Pattern[str], tuple[str, str]], ...] = (
    (_RE_TMP_TG, ("eval:test-guidance", "eval_sandbox")),
    (_RE_TMP_SRP, ("eval:setup-repo-proofs", "eval_sandbox")),
    (_RE_TMP_SCOUT, ("eval:scout-benchmarks", "eval_sandbox")),
    (_RE_TMP_ENAIBLE, ("eval:enaible-sandboxes", "eval_sandbox")),
    (_RE_TMP_GS, ("game-system", "code_repo")),
    (_RE_TMP_PAPERCLIP, ("paperclip", "code_repo")),
    (_RE_TMP_RAILS, ("eval:agent-rails-sandboxes", "eval_sandbox")),
)


def bucket_class_for(bucket: str) -> str:
    if not bucket or bucket == "unattributed":
        return "unattributed"
    for prefix, bucket_class in _BUCKET_PREFIX_CLASSES:
        if bucket.startswith(prefix):
            return bucket_class
    if bucket in CONFIG_TOOLING_BUCKETS:
        return "config_tooling"
    if bucket in DOCS_PLANNING_BUCKETS:
        return "docs_planning"
    return KNOWN_BUCKET_CLASSES.get(bucket, "code_repo")


def _resolve_alias_or_prefix(token: str) -> str | None:
    if token in ALIASES:
        return ALIASES[token]
    for pref, target in PREFIX_ALIASES:
        if token.startswith(pref):
            return target
    return None


def canon_repo_token(tok: str) -> str:
    token = tok.strip().rstrip("/")
    if not token:
        return ""
    matched = _resolve_alias_or_prefix(token)
    if matched is not None:
        return matched
    stripped = _RE_WORKTREE_SUFFIX.sub("", token)
    if stripped and stripped != token:
        return _resolve_alias_or_prefix(stripped) or stripped
    return token


def _normalize_raw_path(raw: str) -> str:
    p = raw.strip()
    if not p:
        return ""
    p = _RE_HOME.sub(r"~\1", p, count=1)
    p = _RE_ROOT.sub(r"~\1", p, count=1)
    p = _RE_PRIVATE_TMP.sub(r"/tmp\1", p, count=1)
    p = _RE_PRIVATE_VAR.sub(r"/var/folders\1", p, count=1)
    if p != "/":
        p = p.rstrip("/") or "/"
    return p


def _match_prefix_or_exact(p: str, prefix: str) -> bool:
    return p == prefix or p.startswith(prefix + "/")


def _normalize_special_home_path(p: str) -> tuple[str, str] | None:
    if _match_prefix_or_exact(p, "~/.orca/bots"):
        parts = p.split("/")
        bot = parts[3] if len(parts) > 3 and parts[3] else "orca-bot"
        return (f"bot:{bot}", "automated_bot")
    if p.startswith("~/agent-workspaces/paperclip"):
        return ("bot:paperclip-agents", "automated_bot")
    if _match_prefix_or_exact(p, "~/.codex/automations"):
        return ("bot:codex-automations", "automated_bot")
    if ("/codex-accounts/" in p and "/memories" in p) or _match_prefix_or_exact(
        p, "~/.codex/memories"
    ):
        return ("system:codex-memories", "system_memory")
    if _match_prefix_or_exact(p, "~/Projects/scratch"):
        parts = p.split("/")
        sub = parts[3] if len(parts) > 3 and parts[3] else "misc"
        return (f"eval:scratch-{sub}", "eval_sandbox")
    return _normalize_personal_or_docs_path(p)


def _normalize_personal_or_docs_path(p: str) -> tuple[str, str] | None:
    if _match_prefix_or_exact(p, "~/.gemini/antigravity-cli"):
        return ("scratch:antigravity-brain", "scratch_tmp")
    if p.startswith("~/Documents/Codex"):
        return ("personal:codex-chats", "personal_chat")
    if p.startswith("~/Documents/MacMaintenance"):
        return ("personal:mac-maintenance", "personal_chat")
    if p.startswith("~/Planning"):
        return ("docs:planning", "docs_planning")
    return None


def _normalize_tmp_path(p: str) -> tuple[str, str] | None:
    m_cs = _RE_CLAUDE_SLUG.match(p)
    if m_cs:
        slug = m_cs.group(1)
        for token, bucket, cls in CLAUDE_SLUG_MAP:
            if token in slug:
                return (bucket, cls)
        return ("scratch:claude-scratchpad", "scratch_tmp")
    for pattern, result in _TMP_BUCKET_RULES:
        if pattern.match(p):
            return result
    if p.startswith("/Volumes/UGreen-External/Paperclip"):
        return ("paperclip", "code_repo")
    if p.startswith(("/tmp/", "/var/folders/", "~/jev-")):
        return ("scratch:tmp", "scratch_tmp")
    return None


def _canon_pair(raw_token: str) -> tuple[str, str] | None:
    canonical = canon_repo_token(raw_token)
    return (canonical, bucket_class_for(canonical)) if canonical else None


def _normalize_repo_path(p: str) -> tuple[str, str] | None:
    m_pl = _RE_PR_LANDER.match(p)
    if m_pl:
        part1, part2 = m_pl.group(1), m_pl.group(2)
        return _canon_pair(part1.split("__", 1)[1] if "__" in part1 else part2)
    m_proj = _RE_PROJECTS.match(p)
    if m_proj:
        return _canon_pair(m_proj.group(1))
    m_wt = _RE_WORKTREES.match(p)
    if m_wt:
        first, second = m_wt.group(1), m_wt.group(2)
        if first == "eval" and second:
            c_eval = canon_repo_token(second)
            return (f"eval:{c_eval}", "eval_sandbox") if c_eval else None
        return _canon_pair(first)
    return _normalize_workspace_or_dot_path(p)


def _normalize_workspace_or_dot_path(p: str) -> tuple[str, str] | None:
    m_orca = _RE_ORCA_WS.match(p)
    if m_orca:
        first = m_orca.group(1)
        return ("dot-agents", "config_tooling") if first == ".agents" else _canon_pair(first)
    m_cwt = _RE_CODEX_WT.match(p)
    if m_cwt:
        return _canon_pair(m_cwt.group(1))
    for pref, bucket, cls in DOT_PREFIXES:
        if p == pref or p.startswith(pref + "/") or p.startswith(pref + "-"):
            return (bucket, cls)
    return ("raidar", "code_repo") if p == "orchestrator" else None


def normalize_path(raw: str) -> tuple[str, str] | None:
    p = _normalize_raw_path(raw) if raw else ""
    if not p or p in IGNORED_EXACT_PATHS or p.startswith(IGNORED_SYSTEM_PREFIXES):
        return None
    if p == "/tmp":
        return ("scratch:tmp", "scratch_tmp")
    return _normalize_special_home_path(p) or _normalize_tmp_path(p) or _normalize_repo_path(p)


def normalize_repo_key_fallback(rk: str) -> tuple[str, str] | None:
    key = rk.strip()
    if not key or key in IGNORED_REPO_KEYS:
        return None
    if key in REPO_KEY_FALLBACKS:
        return REPO_KEY_FALLBACKS[key]
    if key.startswith("build-all-hands"):
        return ("docs:planning", "docs_planning")
    return _canon_pair(key)


def _sql_lit(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def _sql_list(items: tuple[str, ...]) -> str:
    return ", ".join(_sql_lit(item) for item in items)


def _canon_token_body(var: str) -> str:
    non_id_aliases = [(k, v) for k, v in ALIASES.items() if k != v]
    keys = ", ".join(_sql_lit(k) for k, _ in non_id_aliases)
    vals = ", ".join(_sql_lit(v) for _, v in non_id_aliases)
    prefix_arms = [
        f"startsWith({var}, {_sql_lit(pref)}), {_sql_lit(t)}" for pref, t in PREFIX_ALIASES
    ]
    prefix_fallback = f"multiIf({', '.join([*prefix_arms, var])})"
    return f"if({var} = '', '', transform({var}, [{keys}], [{vals}], {prefix_fallback}))"


def canon_repo_token_sql(expr: str) -> str:
    trimmed = f"trimRight(trimBoth({expr}), '/')"
    stripped = (
        f"arrayMap(pb_w -> if(replaceRegexpOne(pb_w, {_sql_lit(_WORKTREE_SUFFIX_RE)}, '') != '', "
        f"replaceRegexpOne(pb_w, {_sql_lit(_WORKTREE_SUFFIX_RE)}, ''), pb_w), [{trimmed}])[1]"
    )
    return f"arrayMap(pb_t -> {_canon_token_body('pb_t')}, [{stripped}])[1]"


def bucket_class_sql(bucket_expr: str) -> str:
    return (
        "toLowCardinality(arrayMap(pb_b -> multiIf("
        "pb_b = '' OR pb_b = 'unattributed', 'unattributed', "
        "startsWith(pb_b, 'eval:'), 'eval_sandbox', "
        "startsWith(pb_b, 'bot:'), 'automated_bot', "
        "startsWith(pb_b, 'system:'), 'system_memory', "
        "startsWith(pb_b, 'personal:'), 'personal_chat', "
        "startsWith(pb_b, 'scratch:'), 'scratch_tmp', "
        "startsWith(pb_b, 'docs:'), 'docs_planning', "
        f"pb_b IN ({_sql_list(CONFIG_TOOLING_BUCKETS)}), 'config_tooling', "
        f"pb_b IN ({_sql_list(DOCS_PLANNING_BUCKETS)}), 'docs_planning', "
        "'code_repo'"
        f"), [toString({bucket_expr})])[1])"
    )


def _norm_path_sql(expr: str) -> str:
    norm_home = f"replaceRegexpOne(trimBoth({expr}), {_sql_lit(_HOME_PREFIX_RE)}, '~\\\\1')"
    norm_root = f"replaceRegexpOne({norm_home}, {_sql_lit(_ROOT_PREFIX_RE)}, '~\\\\1')"
    norm_tmp = f"replaceRegexpOne({norm_root}, {_sql_lit(_PRIVATE_TMP_RE)}, '/tmp\\\\1')"
    norm_var = (
        f"replaceRegexpOne({norm_tmp}, {_sql_lit(_PRIVATE_VAR_FOLDERS_RE)}, '/var/folders\\\\1')"
    )
    return (
        f"arrayMap(pb_r -> if(pb_r = '' OR pb_r = '/', pb_r, "
        f"if(replaceRegexpOne(pb_r, {_sql_lit(_TRAILING_SLASH_RE)}, '') = '', '/', "
        f"replaceRegexpOne(pb_r, {_sql_lit(_TRAILING_SLASH_RE)}, ''))), [{norm_var}])[1]"
    )


def _path_bucket_arms() -> list[str]:
    sys_checks = " OR ".join(
        f"startsWith(pb_p, {_sql_lit(pref)})" for pref in IGNORED_SYSTEM_PREFIXES
    )
    slug_extract = f"extract(pb_p, {_sql_lit(_CLAUDE_SLUG_RE)})"
    slug_arms = [
        f"position(pb_sl, {_sql_lit(tok)}) > 0, {_sql_lit(b)}" for tok, b, _ in CLAUDE_SLUG_MAP
    ]
    slug_default = _sql_lit("scratch:claude-scratchpad")
    slug_expr = (
        f"arrayMap(pb_sl -> multiIf({', '.join([*slug_arms, slug_default])}), [{slug_extract}])[1]"
    )
    pl_p1 = "extract(pb_p, '^~/\\\\.local/state/pr-lander/(?:repos|worktrees)/([^/]+)/[^/]+')"
    pl_p2 = "extract(pb_p, '^~/\\\\.local/state/pr-lander/(?:repos|worktrees)/[^/]+/([^/]+)')"
    pl_raw = (
        f"if(position({pl_p1}, '__') > 0, substring({pl_p1}, position({pl_p1}, '__') + 2), {pl_p2})"
    )
    wt_first = "extract(pb_p, '^~/worktrees/([^/]+)')"
    wt_second = "extract(pb_p, '^~/worktrees/[^/]+/([^/]+)')"
    orca_first = "extract(pb_p, '^~/orca/workspaces/([^/]+)')"
    dot_arms = [
        f"pb_p = {_sql_lit(pref)} OR startsWith(pb_p, {_sql_lit(pref + '/')}) "
        f"OR startsWith(pb_p, {_sql_lit(pref + '-')}), {_sql_lit(b)}"
        for pref, b, _ in DOT_PREFIXES
    ]
    bot_sub = "extract(pb_p, '^~/\\\\.orca/bots/([^/]+)')"
    scratch_sub = "extract(pb_p, '^~/Projects/scratch/([^/]+)')"
    return [
        f"pb_p = '' OR pb_p IN ({_sql_list(IGNORED_EXACT_PATHS)}), ''",
        "pb_p = '/tmp', 'scratch:tmp'",
        f"{sys_checks}, ''",
        f"startsWith(pb_p, '~/.orca/bots/'), "
        f"concat('bot:', if({bot_sub} != '', {bot_sub}, 'orca-bot'))",
        "pb_p = '~/.orca/bots', 'bot:orca-bot'",
        "startsWith(pb_p, '~/agent-workspaces/paperclip'), 'bot:paperclip-agents'",
        "pb_p = '~/.codex/automations' OR startsWith(pb_p, '~/.codex/automations/'), "
        "'bot:codex-automations'",
        "(position(pb_p, '/codex-accounts/') > 0 AND position(pb_p, '/memories') > 0) "
        "OR pb_p = '~/.codex/memories' OR startsWith(pb_p, '~/.codex/memories/'), "
        "'system:codex-memories'",
        f"startsWith(pb_p, '~/Projects/scratch/'), "
        f"concat('eval:scratch-', if({scratch_sub} != '', {scratch_sub}, 'misc'))",
        "pb_p = '~/Projects/scratch', 'eval:scratch-misc'",
        "pb_p = '~/.gemini/antigravity-cli' OR startsWith(pb_p, '~/.gemini/antigravity-cli/'), "
        "'scratch:antigravity-brain'",
        "startsWith(pb_p, '~/Documents/Codex'), 'personal:codex-chats'",
        "startsWith(pb_p, '~/Documents/MacMaintenance'), 'personal:mac-maintenance'",
        "startsWith(pb_p, '~/Planning'), 'docs:planning'",
        f"match(pb_p, {_sql_lit(_CLAUDE_SLUG_RE)}), {slug_expr}",
        f"match(pb_p, {_sql_lit(_TMP_TEST_GUIDANCE_RE)}), 'eval:test-guidance'",
        f"match(pb_p, {_sql_lit(_TMP_SRP_RE)}), 'eval:setup-repo-proofs'",
        f"match(pb_p, {_sql_lit(_TMP_SCOUT_RE)}), 'eval:scout-benchmarks'",
        f"match(pb_p, {_sql_lit(_TMP_ENAIBLE_RE)}), 'eval:enaible-sandboxes'",
        f"match(pb_p, {_sql_lit(_TMP_GS_RE)}), 'game-system'",
        f"match(pb_p, {_sql_lit(_TMP_PAPERCLIP_RE)}) "
        "OR startsWith(pb_p, '/Volumes/UGreen-External/Paperclip'), 'paperclip'",
        f"match(pb_p, {_sql_lit(_TMP_AGENT_RAILS_RE)}), 'eval:agent-rails-sandboxes'",
        "startsWith(pb_p, '/tmp/') OR startsWith(pb_p, '/var/folders/') "
        "OR startsWith(pb_p, '~/jev-'), 'scratch:tmp'",
        f"match(pb_p, {_sql_lit(_PR_LANDER_RE)}), concat('@@tok:', {pl_raw})",
        f"match(pb_p, {_sql_lit(_PROJECTS_RE)}), "
        f"concat('@@tok:', extract(pb_p, {_sql_lit(_PROJECTS_RE)}))",
        f"match(pb_p, {_sql_lit(_WORKTREES_RE)}), "
        f"if({wt_first} = 'eval' AND {wt_second} != '', "
        f"concat('@@eval:', {wt_second}), concat('@@tok:', {wt_first}))",
        f"match(pb_p, {_sql_lit(_ORCA_WS_RE)}), "
        f"if({orca_first} = '.agents', 'dot-agents', concat('@@tok:', {orca_first}))",
        f"match(pb_p, {_sql_lit(_CODEX_WT_RE)}), "
        f"concat('@@tok:', extract(pb_p, {_sql_lit(_CODEX_WT_RE)}))",
        *dot_arms,
        "pb_p = 'orchestrator', 'raidar'",
        "''",
    ]


def path_bucket_sql(expr: str) -> str:
    norm_p = _norm_path_sql(expr)
    arms = _path_bucket_arms()
    resolved_raw = f"arrayMap(pb_p -> multiIf({', '.join(arms)}), [{norm_p}])[1]"
    canon_once = canon_repo_token_sql(
        "if(startsWith(pb_res, '@@eval:'), substring(pb_res, 8), substring(pb_res, 7))"
    )
    eval_prefix = "if(startsWith(pb_res, '@@eval:'), concat('eval:', pb_c), pb_c)"
    return (
        f"arrayMap(pb_res -> if(startsWith(pb_res, '@@'), "
        f"arrayMap(pb_c -> if(pb_c = '', '', {eval_prefix}), [{canon_once}])[1], "
        f"pb_res), [{resolved_raw}])[1]"
    )


def repo_key_fallback_sql(expr: str) -> str:
    fb_keys = ", ".join(_sql_lit(k) for k in REPO_KEY_FALLBACKS)
    fb_vals = ", ".join(_sql_lit(b) for b, _ in REPO_KEY_FALLBACKS.values())
    return (
        "arrayMap(pb_rk -> multiIf("
        f"pb_rk = '' OR pb_rk IN ({_sql_list(IGNORED_REPO_KEYS)}), '', "
        f"startsWith(pb_rk, 'build-all-hands'), 'docs:planning', "
        f"transform(pb_rk, [{fb_keys}], [{fb_vals}], {canon_repo_token_sql('pb_rk')})"
        f"), [trimBoth(toString({expr}))])[1]"
    )


def sql_parts() -> dict[str, str]:
    return {
        "pb_raw_path": path_bucket_sql("raw_path"),
        "pb_cwd_path": path_bucket_sql("attrs_string['cwd']"),
        "pb_tool_workdir": path_bucket_sql("workdir"),
        "pb_tool_target_elem": path_bucket_sql("pb_t_elem"),
        "pb_tool_repo_key": repo_key_fallback_sql("repo_key"),
        "pb_diag_repo_key": repo_key_fallback_sql("repo_key"),
        "pb_bucket_class_sb": bucket_class_sql("project_bucket"),
        "pb_bucket_class_tool": bucket_class_sql("project_bucket"),
        "pb_bucket_class_task": bucket_class_sql("project_bucket"),
        "pb_bucket_class_diag": bucket_class_sql("project_bucket"),
    }
