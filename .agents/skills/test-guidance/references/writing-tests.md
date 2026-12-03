# Writing tests

1. Identify the observable behavior, then test it through a public entry point. For example, exercise rendered SQL with `facts.render_select`.
2. Use an owned fake for clocks, process execution, or HTTP. Keep test files and SQLite stores under `tmp_path` or use the suite's isolated fixtures.
3. Assert affected outputs, recorded adapter calls, or state transitions. Verify the test fails when the behavior regresses.
4. Run the focused test, then run `bash scripts/run-ci-quality-gates.sh t1` for the guarded suites and coverage.
