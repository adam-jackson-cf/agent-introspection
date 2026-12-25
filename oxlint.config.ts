const SYNC_ZLIB_EXPORTS = [
  "gunzipSync",
  "gzipSync",
  "deflateSync",
  "inflateSync",
  "brotliCompressSync",
  "brotliDecompressSync",
];

export default {
  plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "react"],
  categories: {
    correctness: "error",
    suspicious: "error",
  },
  rules: {
    "no-debugger": "error",
    complexity: ["error", { max: 10 }],
    "max-params": ["error", { max: 5 }],
    "max-depth": ["error", { max: 4 }],
    "max-statements": ["error", { max: 50 }],
    "max-nested-callbacks": ["error", { max: 3 }],
    "import/max-dependencies": ["error", { max: 10 }],
    "import/no-cycle": "error",
    "import/no-unassigned-import": ["error", { allow: ["**/*.css"] }],
    "no-empty": ["error", { allowEmptyCatch: false }],
    "no-restricted-imports": [
      "error",
      {
        paths: [
          {
            name: "node:zlib",
            importNames: SYNC_ZLIB_EXPORTS,
            message:
              "Use async zlib (promisify(gunzip)/streaming) to avoid blocking the event loop.",
          },
          {
            name: "zlib",
            importNames: SYNC_ZLIB_EXPORTS,
            message:
              "Use async zlib (promisify(gunzip)/streaming) to avoid blocking the event loop.",
          },
        ],
      },
    ],
    "react/react-in-jsx-scope": "off",
    "react/rules-of-hooks": "error",
    "react/exhaustive-deps": "error",
    "react/jsx-no-constructed-context-values": "error",
    "react/capitalized-calls": "off",
    "react/set-state-in-effect": "off",
    "react/exhaustive-effect-dependencies": "off",
    "react/refs": "off",
    "react/immutability": "off",
    "typescript/ban-ts-comment": "error",
    "typescript/no-explicit-any": "error",
  },
  overrides: [
    {
      files: [
        "telemetry/**/*.ts",
        "packages/**/*.ts",
        "dashboard/server/trend-classifier.ts",
      ],
      rules: {
        "unicorn/no-array-sort": "off",
      },
    },
    {
      files: ["**/*.test.ts", "**/*.test.tsx", "tests/sandbox/**/*.ts"],
      rules: {
        "no-restricted-imports": "off",
        "react/jsx-no-constructed-context-values": "off",
      },
    },
  ],
};
