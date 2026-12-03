# Golden files

1. Use a checked-in fixture when a stable format or cross-runtime contract needs an exact comparison. Keep the example small and synthetic.
2. Put Python fixture data under `tests/fixtures/`. Use deterministic input and normalize only values outside the contract, such as a temporary root.
3. When behavior changes intentionally, regenerate the fixture through the public producer and inspect the diff for unrelated changes.
4. Keep credentials, personal paths, and real telemetry out of fixtures. Run every consumer of a shared fixture before committing it.
