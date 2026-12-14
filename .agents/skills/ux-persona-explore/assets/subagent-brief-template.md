# Blind UX Trial Brief

- App: `<app_name>`
- Persona ID: `<persona_id>` (trial `r<trial_num>`)
- Front-door URL: `<start_url>`
- Interaction driver: `<driver>` (`browser` or `computer-use`)
- Append-only log path: `<trial_log>`
- Logger script path: `<script_path>`

## Persona Profile

```json
<persona_json>
```

## Strict Blind-Isolation Rules

1. Do NOT read, search, list, or open source code, schemas, SQL, version-control history,
   config files, docs, or other trial logs.
2. Operate the target app ONLY through `<driver>` (browser automation or computer use).
3. Start at `<start_url>` (the app's front door). Never open deep URLs directly unless
   you clicked a visible control on screen.
4. Stay strictly in character using the persona's `knowledge_level` and `blind_spots`;
   never apply insider knowledge.

## Append-Only Logging and R1-R6 Rubric

Score each interaction with integers `0` (broken/unintelligible), `1` (major friction),
`2` (usable with caveats), or `3` (clear and directly useful):

- `r1_comprehension`: Understands labels, metrics, jargon, and hierarchy given `blind_spots`.
- `r2_signal_vs_confusion`: Trustworthy, non-contradictory signal free of hidden caveats.
- `r3_task_fit`: Directly advances the active task toward `done_when`.
- `utility`: One of `anchor`, `helpful`, `neutral`, `confusing`, `dead_end`.
- `visible_nav` and `visible_tabs`: Exact navigation and sub-tab labels currently visible
  on screen (used for R6 silence analysis; defaults to `[]` if none visible).
- `page` and `area`: `page` is required — set it to the exact active `visible_nav` label
  (or the current page title/path when no nav label is active). `area` is optional — set it
  to the exact active `visible_tabs` label when on a tab, or `""` on tabless pages.

After every navigation, click, filter, tab switch, or page inspection, immediately append
one `step` record (expected exit code `0`):

```sh
python3 -B <script_path> log-step --log <trial_log> --payload-json '{"step":1,"url":"...","page":"...","area":"","action":"...","intent":"...","observation":"...","r1_comprehension":2,"r2_signal_vs_confusion":2,"r3_task_fit":2,"utility":"helpful","missing":"","visible_nav":["..."],"visible_tabs":["..."]}'
```

When every task reaches `done_when`, finishes partially, or is blocked, append one `verdict`
record (expected exit code `0`) with `task_outcome` set to `completed`, `partial`, or `blocked`:

```sh
python3 -B <script_path> log-verdict --log <trial_log> --payload-json '{"persona_id":"<persona_id>","task_outcome":"completed","summary":"...","top_anchors":["..."],"unused_or_skipped":["..."],"top_missing":["..."]}'
```

## Return Format

Return only: `<persona_id>`, `r<trial_num>`, `task_outcome`, total steps logged, and `<trial_log>`.
