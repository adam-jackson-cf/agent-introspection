from __future__ import annotations

import re

from agent_introspection.facts import project_buckets as pb


def _sql_lit(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def _sql_list(items: tuple[str, ...]) -> str:
    return ", ".join(_sql_lit(item) for item in items)


def _resolve_alias_or_prefix_sql(var: str) -> str:
    keys = ", ".join(_sql_lit(k) for k in pb.ALIASES)
    vals = ", ".join(_sql_lit(v) for v in pb.ALIASES.values())
    prefix_arms = [
        f"startsWith({var}, {_sql_lit(pref)}), {_sql_lit(t)}" for pref, t in pb.PREFIX_ALIASES
    ]
    prefix_fallback = f"multiIf({', '.join([*prefix_arms, _sql_lit('')])})"
    return f"if({var} = '', '', transform({var}, [{keys}], [{vals}], {prefix_fallback}))"


def canon_repo_token_sql(expr: str) -> str:
    trimmed = f"trimRight(trimBoth({expr}), '/')"
    stripped = f"replaceRegexpOne(pb_raw, {_sql_lit(pb._WORKTREE_SUFFIX_RE)}, '')"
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
        for prefix, bucket_class in pb._BUCKET_PREFIX_CLASSES
    )
    return (
        "toLowCardinality(arrayMap(pb_b -> multiIf("
        "pb_b = '' OR pb_b = 'unattributed', 'unattributed', "
        f"{prefix_arms}"
        f"pb_b IN ({_sql_list(pb.CONFIG_TOOLING_BUCKETS)}), 'config_tooling', "
        f"pb_b IN ({_sql_list(pb.DOCS_PLANNING_BUCKETS)}), 'docs_planning', "
        "'code_repo'"
        f"), [toString({bucket_expr})])[1])"
    )


def _norm_path_sql(expr: str) -> str:
    norm_home = f"replaceRegexpOne(trimBoth({expr}), {_sql_lit(pb._HOME_PREFIX_RE)}, '~\\\\1')"
    norm_root = f"replaceRegexpOne({norm_home}, {_sql_lit(pb._ROOT_PREFIX_RE)}, '~\\\\1')"
    norm_tmp = f"replaceRegexpOne({norm_root}, {_sql_lit(pb._PRIVATE_TMP_RE)}, '/tmp\\\\1')"
    norm_var = (
        f"replaceRegexpOne({norm_tmp}, {_sql_lit(pb._PRIVATE_VAR_FOLDERS_RE)}, '/var/folders\\\\1')"
    )
    return (
        f"arrayMap(pb_r -> if(pb_r = '' OR pb_r = '/', pb_r, "
        f"if(replaceRegexpOne(pb_r, {_sql_lit(pb._TRAILING_SLASH_RE)}, '') = '', '/', "
        f"replaceRegexpOne(pb_r, {_sql_lit(pb._TRAILING_SLASH_RE)}, ''))), [{norm_var}])[1]"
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
        for pref, b, _ in pb.DOT_PREFIXES
    ]
    exact_arms = [
        f"pb_p = {_sql_lit(exact)}, {_sql_lit(b)}" for exact, b, _ in pb._EXACT_PATH_BUCKETS
    ]
    return [
        f"match(pb_p, {_sql_lit(pb._PR_LANDER_RE)}), concat('@@tok:', {pl_raw})",
        f"match(pb_p, {_sql_lit(pb._PROJECTS_RE)}), "
        f"concat('@@tok:', extract(pb_p, {_sql_lit(pb._PROJECTS_RE)}))",
        f"match(pb_p, {_sql_lit(pb._WORKTREES_RE)}), "
        f"if({wt_first} = 'eval' AND {wt_second} != '', "
        f"concat('@@eval:', {wt_second}), concat('@@tok:', {wt_first}))",
        f"match(pb_p, {_sql_lit(pb._ORCA_WS_RE)}), "
        f"if({orca_first} = '.agents', 'dot-agents', concat('@@tok:', {orca_first}))",
        f"match(pb_p, {_sql_lit(pb._CODEX_WT_RE)}), "
        f"concat('@@tok:', extract(pb_p, {_sql_lit(pb._CODEX_WT_RE)}))",
        *dot_arms,
        *exact_arms,
    ]


def _path_bucket_arms() -> list[str]:
    sys_checks = " OR ".join(
        f"startsWith(pb_p, {_sql_lit(pref)})" for pref in pb.IGNORED_SYSTEM_PREFIXES
    )
    slug_extract = f"extract(pb_p, {_sql_lit(pb._CLAUDE_SLUG_RE)})"
    slug_arms = [
        f"position(pb_sl, {_sql_lit(tok)}) > 0, {_sql_lit(b)}" for tok, b, _ in pb.CLAUDE_SLUG_MAP
    ]
    slug_default = _sql_lit("scratch:claude-scratchpad")
    slug_expr = (
        f"arrayMap(pb_sl -> multiIf({', '.join([*slug_arms, slug_default])}), [{slug_extract}])[1]"
    )
    tmp_regex_arms = [
        f"match(pb_p, {_sql_lit(pattern)}), {_sql_lit(bucket)}"
        for pattern, bucket, _ in pb._TMP_REGEX_RULES
    ]
    scratch_checks = " OR ".join(
        f"startsWith(pb_p, {_sql_lit(pref)})" for pref in pb._SCRATCH_TMP_PREFIXES
    )
    return [
        f"pb_p = '' OR pb_p IN ({_sql_list(pb.IGNORED_EXACT_PATHS)}) OR {sys_checks}, ''",
        "pb_p = '/tmp', 'scratch:tmp'",
        *_subdir_rule_arms(pb._ORCA_BOTS_RULE),
        *_prefix_rule_arms(pb._HOME_PREFIX_RULES),
        "(position(pb_p, '/codex-accounts/') > 0 AND position(pb_p, '/memories') > 0) "
        "OR pb_p = '~/.codex/memories' OR startsWith(pb_p, '~/.codex/memories/'), "
        "'system:codex-memories'",
        *_subdir_rule_arms(pb._PROJECTS_SCRATCH_RULE),
        *_prefix_rule_arms(pb._PERSONAL_DOCS_PREFIX_RULES),
        f"match(pb_p, {_sql_lit(pb._CLAUDE_SLUG_RE)}), {slug_expr}",
        *tmp_regex_arms,
        *_prefix_rule_arms(pb._EXTERNAL_PREFIX_RULES),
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
    fb_keys = ", ".join(_sql_lit(k) for k in pb.REPO_KEY_FALLBACKS)
    fb_vals = ", ".join(_sql_lit(b) for b, _ in pb.REPO_KEY_FALLBACKS.values())
    fallback_expr = (
        "if(startsWith(pb_rk, 'build-all-hands'), 'docs:planning', "
        f"{canon_repo_token_sql('pb_rk')})"
    )
    return (
        "arrayMap(pb_rk -> if("
        f"pb_rk = '' OR pb_rk IN ({_sql_list(pb.IGNORED_REPO_KEYS)}), '', "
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
        "pb_non_interactive_bucket_classes": _sql_list(pb.NON_INTERACTIVE_BUCKET_CLASSES),
        "pb_env_failure_categories": _sql_list(pb.ENV_FAILURE_CATEGORIES),
    }
