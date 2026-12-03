# Flaky tests

1. Capture the failing test ID, observed order, and resource or environment dependency.
2. Replace timer delays with an explicit readiness or release signal. For concurrent Bun work, a controlled promise lets the test choose when pending queries complete.
3. Use a fake clock for expiration and retry logic. Keep a bounded deadline for polling when a real local process owns readiness.
4. Repeat the focused test and its full tier. Compare timings from pytest's slowest-duration report and Bun's test output.
