# Boundary tests

1. Use `pytest.mark.boundary` when a regression can only be detected with a real local process, socket, loopback service, or build.
2. Start the smallest service needed, wait on a readiness signal, and bound subprocess and network timeouts. Clean up children, sockets, and temporary files on failure.
3. Use temporary directories for state and preserve the home guard. Sanitize inherited Git environment when driving a separate test repository.
4. Add `pytest.mark.deferred` as well when the test requires repository-managed ClickHouse. Use `bash scripts/run-ci-quality-gates.sh t2` for local boundary tests and `install` for the ClickHouse tests.
