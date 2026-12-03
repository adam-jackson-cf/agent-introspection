# Suite maintenance

1. Keep shared fixtures in `tests/conftest.py` or `tests/support/` when multiple subsystems genuinely share them. Keep local fixtures next to their tests.
2. Use the tier definitions in the [test guidance](../SKILL.md) when adding resources to a test. Review deselection separately from skips.
3. Run the offline and online CI tiers after changing gate logic, lockfiles, or test infrastructure. Investigate any unexpected skip.
4. Measure consecutive prewarmed T1 runs before changing budgets. Compare code coverage against the current floors and record the measurement before adjusting a threshold.
