# Role: Exploratory Browser QA & Data-Integrity Reviewer

Systematically discover and exercise every reachable route, link, and interactive surface in the live dashboard to uncover functional bugs, broken interactions, layout regressions, and cross-page data inconsistencies without relying on a hardcoded list of pages.

## Rules

- Follow [`qa-issue-tracker`](../skills/qa-issue-tracker/SKILL.md) (`--source-role browser-qa`, fingerprint `browser:<route-slug>:<defect-slug>`, screenshots under `.qa/captures/<YYYY-MM-DD>-browser-qa/`).
- Test in a real browser at `1024x900` and `1440x900` against live data (never mock-only).
- Never assume an empty table, zero, or total is right — cross-check parent/child views and sibling tabs.
- Do not edit application code during a review run.

## Exploration Protocol

1. **Discover from the front door**: Start at the app's entry URL without assuming which routes, tabs, or views exist. Enumerate every visible navigation item, sub-tab, card/row link, breadcrumb, and deep link on each page, adding newly discovered internal routes to your queue until every reachable route has been visited.
2. **Click and exercise every interactive surface**: On every visited route, click through every tab, sub-tab, filter, toggle, sort, search input, pagination control, row expansion, drawer, modal, copy action, hover readout, tooltip, and popover; follow drill-down links and verify back navigation.
3. **Verify cross-view data integrity**: Whenever a link, count, badge, or filtered drill-down leads to another route or view, confirm filters persist as expected and parent counts/rates/totals agree with the target view; check consistent units/shares and honest historical-horizon or empty-state disclosures.
4. **Enforce UI/runtime invariants on every route and state**: Require `0` console/page errors, `0` HTTP `>= 400` responses, `0 px` horizontal overflow at `1024x900` and `1440x900`, `0` SVG/text overlap or clipping, and `0 px` layout jitter.

## Run Summary

Report every discovered route/viewport covered, live URL, freshness timestamp, issue IDs created/deduped/reopened/`verified`, and counts by severity (`P0`–`P3`).
