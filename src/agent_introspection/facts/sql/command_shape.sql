    replaceRegexpAll(
        replaceRegexpAll(
            cmd,
            {shell_c_dbl},
            '\\1\\2'
        ),
        {shell_c_sgl},
        '\\1\\2'
    ) AS cs_unquoted_shell,
    replaceRegexpAll(
        replaceRegexpAll(
            replaceRegexpAll(
                replaceRegexpAll(
                    replaceRegexpAll(
                        replaceRegexpAll(
                            replaceRegexpAll(
                                replaceRegexpAll(
                                    replaceRegexpAll(
                                        replaceRegexpAll(
                                            if(
                                                match(cs_unquoted_shell, {shell_c}),
                                                replaceRegexpAll(extract(cs_unquoted_shell, {shell_c}), {quotes}, ''),
                                                cs_unquoted_shell
                                            ),
                                            {heredoc_named},
                                            '\n'
                                        ),
                                        {heredoc_tail},
                                        ' '
                                    ),
                                    {quoted_head},
                                    '\\1\\2\\3'
                                ),
                                {quoted_text},
                                '_'
                            ),
                            {arith_sub},
                            '_'
                        ),
                        {cmd_sub},
                        '_'
                    ),
                    {cmd_sub},
                    '_'
                ),
                {cmd_sub_unclosed},
                '_'
            ),
            {backtick_sub},
            '_'
        ),
        {array_assign},
        '\\1_'
    ) AS cs_text,
    (position(cs_text, '(') > 0 OR position(cs_text, '{') > 0) AS cs_has_group,
    arrayMap(
        s -> arrayFilter(
            t -> t != '',
            splitByRegexp(
                {whitespace},
                if(
                    cs_has_group,
                    replaceRegexpOne(replaceRegexpOne(s, {group_open}, ''), {group_close}, ''),
                    replaceRegexpOne(s, {group_open}, '')
                )
            )
        ),
        splitByRegexp({separator}, cs_text)
    ) AS cs_raw,
    arrayFilter(
        s -> notEmpty(s),
        arrayMap(
            s -> arraySlice(
                s,
                if(
                    arrayFirstIndex(t -> NOT match(t, {env_assignment}), s) = 0,
                    length(s) + 1,
                    arrayFirstIndex(t -> NOT match(t, {env_assignment}), s)
                )
            ),
            cs_raw
        )
    ) AS cs_pre_env,
    arrayMap(
        s -> if(
            arrayElement(splitByChar('/', s[1]), -1) = 'env',
            arrayMap(
                r -> if(notEmpty(r), r, [s[1]]),
                [arrayFold((eacc, estep) -> {env_unwrap_step}, range({max_env_flag_skips}), arraySlice(s, 2))]
            )[1],
            s
        ),
        cs_pre_env
    ) AS cs_segs,
    arrayFilter(
        sf -> notEmpty(sf) AND match(arrayElement(splitByChar('/', sf[1]), -1), {valid_head}),
        arrayMap(
            s -> arrayFold(
                (gacc, gstep) -> {git_flag_step},
                range({max_git_flag_skips}),
                arrayMap(
                    w -> if(
                        arrayElement(splitByChar('/', w[1]), -1) = 'env',
                        arrayMap(
                            r -> if(notEmpty(r), r, [w[1]]),
                            [arrayFold((eacc, estep) -> {env_unwrap_step}, range({max_env_flag_skips}), arraySlice(w, 2))]
                        )[1],
                        w
                    ),
                    [arrayFold((acc, step) -> {wrapper_step}, range({max_unwraps}), s)]
                )[1]
            ),
            cs_segs
        )
    ) AS cs_shaped,
    if(
        empty(
            arrayFirst(
                s -> arrayElement(splitByChar('/', s[1]), -1) NOT IN ({skipped_heads})
                    AND NOT (arrayElement(splitByChar('/', s[1]), -1) = 'git' AND s[2] IN ({skipped_git_subs})),
                cs_shaped
            )
        ),
        cs_shaped[1],
        arrayFirst(
            s -> arrayElement(splitByChar('/', s[1]), -1) NOT IN ({skipped_heads})
                AND NOT (arrayElement(splitByChar('/', s[1]), -1) = 'git' AND s[2] IN ({skipped_git_subs})),
            cs_shaped
        )
    ) AS cs_first,
    arrayLast(
        s -> arrayElement(splitByChar('/', s[1]), -1) = 'git' AND s[2] IN ({git_mutating_subs}),
        cs_shaped
    ) AS cs_git_mutating,
    if(
        length(cs_shaped) > 1
            AND notEmpty(cs_git_mutating)
            AND arrayElement(splitByChar('/', cs_first[1]), -1) = 'git'
            AND cs_first[2] IN ({git_chain_subs}),
        cs_git_mutating,
        cs_first
    ) AS cs_main,
    arrayMap(
        s -> concat(
            arrayElement(splitByChar('/', s[1]), -1),
            if(length(s) > 1, ' ', ''),
            arrayStringConcat(arraySlice(s, 2), ' ')
        ),
        cs_shaped
    ) AS cs_shapes,
    if(empty(cs_main), '', arrayElement(splitByChar('/', cs_main[1]), -1)) AS command_head,
    multiIf(
        command_head IN ({script_runners}) AND cs_main[2] = 'run' AND length(cs_main) > 2,
        if(match(cs_main[3], {subcommand}), cs_main[3], ''),
        match(command_head, {python}) AND endsWith(cs_main[2], '.py'),
        if(match(arrayElement(splitByChar('/', cs_main[2]), -1), {subcommand}), arrayElement(splitByChar('/', cs_main[2]), -1), ''),
        command_head IN ({subcommand_heads}) AND match(cs_main[2], {subcommand}),
        cs_main[2],
        ''
    ) AS command_sub,
    length(cs_shaped) AS segments,
    arraySort(arrayFilter(k -> k != '', {kinds})) AS verification_kinds,
    toUInt8(arrayExists(j -> {gate}, cs_shapes)) AS gate_run,
