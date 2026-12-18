    arrayMap(
        u -> replaceRegexpAll(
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
                                                    match(u, {shell_c}),
                                                    replaceRegexpAll(extract(u, {shell_c}), {quotes}, ''),
                                                    u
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
        ),
        [
            replaceRegexpAll(
                replaceRegexpAll(
                    cmd,
                    {shell_c_dbl},
                    '\\1\\2'
                ),
                {shell_c_sgl},
                '\\1\\2'
            )
        ]
    )[1] AS cs_text,
    arrayMap(
        t -> arrayMap(
            cs_has_group -> arrayMap(
                s -> arrayFilter(
                    tok -> tok != '',
                    splitByRegexp(
                        {whitespace},
                        if(
                            cs_has_group,
                            replaceRegexpOne(replaceRegexpOne(s, {group_open}, ''), {group_close}, ''),
                            replaceRegexpOne(s, {group_open}, '')
                        )
                    )
                ),
                splitByRegexp({separator}, t)
            ),
            [position(t, '(') > 0 OR position(t, '{') > 0]
        )[1],
        [cs_text]
    )[1] AS cs_raw,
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
    arrayMap(
        cs_shaped -> tuple(
            arrayMap(
                cs_main -> arrayMap(
                    ch -> tuple(
                        ch,
                        multiIf(
                            ch IN ({script_runners}) AND cs_main[2] = 'run' AND length(cs_main) > 2,
                            if(match(cs_main[3], {subcommand}), cs_main[3], ''),
                            match(ch, {python}) AND endsWith(cs_main[2], '.py'),
                            if(match(arrayElement(splitByChar('/', cs_main[2]), -1), {subcommand}), arrayElement(splitByChar('/', cs_main[2]), -1), ''),
                            ch IN ({subcommand_heads}) AND match(cs_main[2], {subcommand}),
                            cs_main[2],
                            ''
                        )
                    ),
                    [if(empty(cs_main), '', arrayElement(splitByChar('/', cs_main[1]), -1))]
                )[1],
                [
                    arrayMap(
                        cs_first -> arrayMap(
                            cs_git_mutating -> if(
                                length(cs_shaped) > 1
                                    AND notEmpty(cs_git_mutating)
                                    AND arrayElement(splitByChar('/', cs_first[1]), -1) = 'git'
                                    AND cs_first[2] IN ({git_chain_subs}),
                                cs_git_mutating,
                                cs_first
                            ),
                            [
                                arrayLast(
                                    s -> arrayElement(splitByChar('/', s[1]), -1) = 'git' AND s[2] IN ({git_mutating_subs}),
                                    cs_shaped
                                )
                            ]
                        )[1],
                        [
                            arrayMap(
                                picked -> if(empty(picked), cs_shaped[1], picked),
                                [
                                    arrayFirst(
                                        s -> arrayElement(splitByChar('/', s[1]), -1) NOT IN ({skipped_heads})
                                            AND NOT (arrayElement(splitByChar('/', s[1]), -1) = 'git' AND s[2] IN ({skipped_git_subs})),
                                        cs_shaped
                                    )
                                ]
                            )[1]
                        ]
                    )[1]
                ]
            )[1],
            length(cs_shaped),
            arrayMap(
                cs_shapes -> tuple(
                    arraySort(arrayFilter(k -> k != '', {kinds})),
                    toUInt8(arrayExists(j -> {gate}, cs_shapes))
                ),
                [
                    arrayMap(
                        s -> concat(
                            arrayElement(splitByChar('/', s[1]), -1),
                            if(length(s) > 1, ' ', ''),
                            arrayStringConcat(arraySlice(s, 2), ' ')
                        ),
                        cs_shaped
                    )
                ]
            )[1]
        ),
        [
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
            )
        ]
    )[1] AS cs_pack,
    tupleElement(tupleElement(cs_pack, 1), 1) AS command_head,
    tupleElement(tupleElement(cs_pack, 1), 2) AS command_sub,
    tupleElement(cs_pack, 2) AS segments,
    tupleElement(tupleElement(cs_pack, 3), 1) AS verification_kinds,
    tupleElement(tupleElement(cs_pack, 3), 2) AS gate_run,
