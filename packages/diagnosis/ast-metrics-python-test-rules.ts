/**
 * Python test-quality identifier sets (mocks, skips, sleeps, assertions).
 *
 * Exact TypeScript port of lines 137-204 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

export const PY_MOCK_NAMES = new Set([
  "Mock",
  "MagicMock",
  "AsyncMock",
  "PropertyMock",
  "NonCallableMock",
  "patch",
  "create_autospec",
  "stub",
  "spy",
]);

export const PY_MONKEYPATCH_ATTRS = new Set([
  "setattr",
  "delattr",
  "setitem",
  "delitem",
  "setenv",
  "delenv",
  "chdir",
  "syspath_prepend",
]);

export const PY_MOCKER_ATTRS = new Set([
  "patch",
  "spy",
  "stub",
  "Mock",
  "MagicMock",
]);

export const PY_SKIP_NAMES = new Set([
  "skip",
  "skipif",
  "skipIf",
  "skipUnless",
  "xfail",
  "expectedFailure",
]);

export const PY_SLEEP_OWNERS = new Set<string | null>([
  null,
  "time",
  "asyncio",
  "trio",
  "anyio",
]);

export const PY_ASSERT_CALLS = new Set([
  "raises",
  "warns",
  "fail",
  "assertEqual",
  "assertNotEqual",
  "assertTrue",
  "assertFalse",
  "assertIs",
  "assertIsNot",
  "assertIsNone",
  "assertIsNotNone",
  "assertIn",
  "assertNotIn",
  "assertRaises",
  "assertRaisesRegex",
  "assertWarns",
  "assertWarnsRegex",
  "assertLogs",
  "assertNoLogs",
  "assertAlmostEqual",
  "assertNotAlmostEqual",
  "assertGreater",
  "assertGreaterEqual",
  "assertLess",
  "assertLessEqual",
  "assertRegex",
  "assertNotRegex",
  "assertIsInstance",
  "assertNotIsInstance",
  "assertCountEqual",
  "assertMultiLineEqual",
  "assertSequenceEqual",
  "assertListEqual",
  "assertTupleEqual",
  "assertSetEqual",
  "assertDictEqual",
]);
