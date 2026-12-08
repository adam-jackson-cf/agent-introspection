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

NON_INTERACTIVE_BUCKET_CLASSES: Final[tuple[str, ...]] = (
    "eval_sandbox",
    "automated_bot",
    "scratch_tmp",
    "personal_chat",
    "system_memory",
    "unattributed",
)

ENV_FAILURE_CATEGORIES: Final[tuple[str, ...]] = (
    "env_missing",
    "permission_sandbox",
    "path_not_found",
    "timeout_oom",
)

UNATTRIBUTED: Final[tuple[str, str]] = ("unattributed", "unattributed")

EVALUATION_PATH: Final[str] = r"(^|\\W)(/private)?/(tmp|var/folders)(/|$|[^\\w.-])"
AUTOMATED_TEST_SESSION: Final[str] = (
    r"(?i)(^|[^a-z0-9])(pytest|ephemeral|slow[_-]?seam|smoke[_-]?test|e2e[_-]?test|test[_-]?session)"
    r"($|[^a-z0-9])"
)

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
_RE_PR_LANDER = re.compile(_PR_LANDER_RE)
_RE_PROJECTS = re.compile(_PROJECTS_RE)
_RE_WORKTREES = re.compile(_WORKTREES_RE)
_RE_ORCA_WS = re.compile(_ORCA_WS_RE)
_RE_CODEX_WT = re.compile(_CODEX_WT_RE)


_BUCKET_PREFIX_CLASSES: Final[tuple[tuple[str, str], ...]] = (
    ("eval:", "eval_sandbox"),
    ("bot:", "automated_bot"),
    ("system:", "system_memory"),
    ("personal:", "personal_chat"),
    ("scratch:", "scratch_tmp"),
    ("docs:", "docs_planning"),
)

# (path_prefix, bucket_prefix, default_sub, bucket_class)
_ORCA_BOTS_RULE: Final[tuple[str, str, str, str]] = (
    "~/.orca/bots",
    "bot:",
    "orca-bot",
    "automated_bot",
)
_PROJECTS_SCRATCH_RULE: Final[tuple[str, str, str, str]] = (
    "~/Projects/scratch",
    "eval:scratch-",
    "misc",
    "eval_sandbox",
)

# (path_prefix, require_slash_or_exact, bucket, bucket_class)
_HOME_PREFIX_RULES: Final[tuple[tuple[str, bool, str, str], ...]] = (
    ("~/agent-workspaces/paperclip", False, "bot:paperclip-agents", "automated_bot"),
    ("~/.codex/automations", True, "bot:codex-automations", "automated_bot"),
)
_PERSONAL_DOCS_PREFIX_RULES: Final[tuple[tuple[str, bool, str, str], ...]] = (
    ("~/.gemini/antigravity-cli", True, "scratch:antigravity-brain", "scratch_tmp"),
    ("~/Documents/Codex", False, "personal:codex-chats", "personal_chat"),
    ("~/Documents/MacMaintenance", False, "personal:mac-maintenance", "personal_chat"),
    ("~/Planning", False, "docs:planning", "docs_planning"),
)
_EXTERNAL_PREFIX_RULES: Final[tuple[tuple[str, bool, str, str], ...]] = (
    ("/Volumes/UGreen-External/Paperclip", False, "paperclip", "code_repo"),
)

# (regex_str, bucket, bucket_class)
_TMP_REGEX_RULES: Final[tuple[tuple[str, str, str], ...]] = (
    (_TMP_TEST_GUIDANCE_RE, "eval:test-guidance", "eval_sandbox"),
    (_TMP_SRP_RE, "eval:setup-repo-proofs", "eval_sandbox"),
    (_TMP_SCOUT_RE, "eval:scout-benchmarks", "eval_sandbox"),
    (_TMP_ENAIBLE_RE, "eval:enaible-sandboxes", "eval_sandbox"),
    (_TMP_GS_RE, "game-system", "code_repo"),
    (_TMP_PAPERCLIP_RE, "paperclip", "code_repo"),
    (_TMP_AGENT_RAILS_RE, "eval:agent-rails-sandboxes", "eval_sandbox"),
)
_TMP_BUCKET_RULES: Final[tuple[tuple[re.Pattern[str], tuple[str, str]], ...]] = tuple(
    (re.compile(pattern), (bucket, cls)) for pattern, bucket, cls in _TMP_REGEX_RULES
)
_SCRATCH_TMP_PREFIXES: Final[tuple[str, ...]] = ("/tmp/", "/var/folders/", "~/jev-")
_EXACT_PATH_BUCKETS: Final[tuple[tuple[str, str, str], ...]] = (
    ("orchestrator", "raidar", "code_repo"),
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


def _match_prefix_rule(
    p: str, rules: tuple[tuple[str, bool, str, str], ...]
) -> tuple[str, str] | None:
    for pref, boundary, bucket, cls in rules:
        if _match_prefix_or_exact(p, pref) if boundary else p.startswith(pref):
            return (bucket, cls)
    return None


def _match_subdir_rule(p: str, rule: tuple[str, str, str, str]) -> tuple[str, str] | None:
    pref, bucket_prefix, default_sub, cls = rule
    if not _match_prefix_or_exact(p, pref):
        return None
    depth = pref.count("/") + 1
    parts = p.split("/")
    sub = parts[depth] if len(parts) > depth and parts[depth] else default_sub
    return (f"{bucket_prefix}{sub}", cls)


def _normalize_special_home_path(p: str) -> tuple[str, str] | None:
    matched = _match_subdir_rule(p, _ORCA_BOTS_RULE) or _match_prefix_rule(p, _HOME_PREFIX_RULES)
    if matched is not None:
        return matched
    if ("/codex-accounts/" in p and "/memories" in p) or _match_prefix_or_exact(
        p, "~/.codex/memories"
    ):
        return ("system:codex-memories", "system_memory")
    return _match_subdir_rule(p, _PROJECTS_SCRATCH_RULE) or _match_prefix_rule(
        p, _PERSONAL_DOCS_PREFIX_RULES
    )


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
    ext = _match_prefix_rule(p, _EXTERNAL_PREFIX_RULES)
    if ext is not None:
        return ext
    if p.startswith(_SCRATCH_TMP_PREFIXES):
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
    for exact, bucket, cls in _EXACT_PATH_BUCKETS:
        if p == exact:
            return (bucket, cls)
    return None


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


def _resolve_alias_or_prefix_sql(var: str) -> str:
    keys = ", ".join(_sql_lit(k) for k in ALIASES)
    vals = ", ".join(_sql_lit(v) for v in ALIASES.values())
    prefix_arms = [
        f"startsWith({var}, {_sql_lit(pref)}), {_sql_lit(t)}" for pref, t in PREFIX_ALIASES
    ]
    prefix_fallback = f"multiIf({', '.join([*prefix_arms, _sql_lit('')])})"
    return f"if({var} = '', '', transform({var}, [{keys}], [{vals}], {prefix_fallback}))"


def canon_repo_token_sql(expr: str) -> str:
    trimmed = f"trimRight(trimBoth({expr}), '/')"
    stripped = f"replaceRegexpOne(pb_raw, {_sql_lit(_WORKTREE_SUFFIX_RE)}, '')"
    resolved = f"arrayMap(pb_t -> {_resolve_alias_or_prefix_sql('pb_t')}, [pb_raw, pb_s])"
    body = (
        "if(pb_raw = '', '', "
        "arrayMap(pb_m -> multiIf("
        "pb_m[1] != '', pb_m[1], "
        "pb_s != '' AND pb_s != pb_raw, if(pb_m[2] != '', pb_m[2], pb_s), "
        f"pb_raw), [{resolved}])[1])"
    )
    return f"arrayMap(pb_raw -> arrayMap(pb_s -> {body}, [{stripped}])[1], [{trimmed}])[1]"


def bucket_class_sql(bucket_expr: str) -> str:
    prefix_arms = "".join(
        f"startsWith(pb_b, {_sql_lit(prefix)}), {_sql_lit(bucket_class)}, "
        for prefix, bucket_class in _BUCKET_PREFIX_CLASSES
    )
    return (
        "toLowCardinality(arrayMap(pb_b -> multiIf("
        "pb_b = '' OR pb_b = 'unattributed', 'unattributed', "
        f"{prefix_arms}"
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


def _prefix_rule_arms(rules: tuple[tuple[str, bool, str, str], ...]) -> list[str]:
    arms: list[str] = []
    for pref, boundary, bucket, _ in rules:
        cond = (
            f"pb_p = {_sql_lit(pref)} OR startsWith(pb_p, {_sql_lit(pref + '/')})"
            if boundary
            else f"startsWith(pb_p, {_sql_lit(pref)})"
        )
        arms.append(f"{cond}, {_sql_lit(bucket)}")
    return arms


def _subdir_rule_arms(rule: tuple[str, str, str, str]) -> list[str]:
    pref, bucket_prefix, default_sub, _ = rule
    sub = f"extract(pb_p, {_sql_lit(f'^{re.escape(pref)}/([^/]+)')})"
    return [
        f"startsWith(pb_p, {_sql_lit(pref + '/')}), "
        f"concat({_sql_lit(bucket_prefix)}, if({sub} != '', {sub}, {_sql_lit(default_sub)}))",
        f"pb_p = {_sql_lit(pref)}, {_sql_lit(bucket_prefix + default_sub)}",
    ]


def _repo_extract_arms() -> list[str]:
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
    exact_arms = [f"pb_p = {_sql_lit(exact)}, {_sql_lit(b)}" for exact, b, _ in _EXACT_PATH_BUCKETS]
    return [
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
        *exact_arms,
    ]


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
    tmp_regex_arms = [
        f"match(pb_p, {_sql_lit(pattern)}), {_sql_lit(bucket)}"
        for pattern, bucket, _ in _TMP_REGEX_RULES
    ]
    scratch_checks = " OR ".join(
        f"startsWith(pb_p, {_sql_lit(pref)})" for pref in _SCRATCH_TMP_PREFIXES
    )
    return [
        f"pb_p = '' OR pb_p IN ({_sql_list(IGNORED_EXACT_PATHS)}) OR {sys_checks}, ''",
        "pb_p = '/tmp', 'scratch:tmp'",
        *_subdir_rule_arms(_ORCA_BOTS_RULE),
        *_prefix_rule_arms(_HOME_PREFIX_RULES),
        "(position(pb_p, '/codex-accounts/') > 0 AND position(pb_p, '/memories') > 0) "
        "OR pb_p = '~/.codex/memories' OR startsWith(pb_p, '~/.codex/memories/'), "
        "'system:codex-memories'",
        *_subdir_rule_arms(_PROJECTS_SCRATCH_RULE),
        *_prefix_rule_arms(_PERSONAL_DOCS_PREFIX_RULES),
        f"match(pb_p, {_sql_lit(_CLAUDE_SLUG_RE)}), {slug_expr}",
        *tmp_regex_arms,
        *_prefix_rule_arms(_EXTERNAL_PREFIX_RULES),
        f"{scratch_checks}, 'scratch:tmp'",
        *_repo_extract_arms(),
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
    fallback_expr = (
        "if(startsWith(pb_rk, 'build-all-hands'), 'docs:planning', "
        f"{canon_repo_token_sql('pb_rk')})"
    )
    return (
        "arrayMap(pb_rk -> if("
        f"pb_rk = '' OR pb_rk IN ({_sql_list(IGNORED_REPO_KEYS)}), '', "
        f"transform(pb_rk, [{fb_keys}], [{fb_vals}], {fallback_expr})"
        f"), [trimBoth(toString({expr}))])[1]"
    )


def sql_parts() -> dict[str, str]:
    return {
        "pb_raw_path": path_bucket_sql("raw_path"),
        "pb_tool_workdir": path_bucket_sql("workdir"),
        "pb_tool_target_elem": path_bucket_sql("pb_t_elem"),
        "pb_tool_repo_key": repo_key_fallback_sql("repo_key"),
        "pb_diag_repo_key": repo_key_fallback_sql("repo_key"),
        "pb_bucket_class_sb": bucket_class_sql("project_bucket"),
        "pb_bucket_class_tool": bucket_class_sql("project_bucket"),
        "pb_bucket_class_diag": bucket_class_sql("project_bucket"),
        "pb_non_interactive_bucket_classes": _sql_list(NON_INTERACTIVE_BUCKET_CLASSES),
        "pb_env_failure_categories": _sql_list(ENV_FAILURE_CATEGORIES),
    }
