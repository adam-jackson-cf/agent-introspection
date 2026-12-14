# Security Policy

## Supported Versions

Security fixes are applied to the latest commit on the `main` branch.

| Version         | Supported |
| --------------- | --------- |
| `main` (latest) | Yes       |
| Older commits   | No        |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or pull requests.

Instead, report them privately using [GitHub Private Vulnerability Reporting](https://github.com/adam-jackson-cf/agent-introspection/security/advisories/new) on this repository.

When submitting a report, please include:

- A clear description of the vulnerability and its potential impact.
- Steps to reproduce or a minimal proof of concept.
- Affected files, components (for example: telemetry relay/gateway, secret redaction, ClickHouse query layer, or dashboard server), and any relevant configuration.

## Response Expectations

- We aim to acknowledge receipt of private vulnerability reports within 5 business days.
- Once confirmed, we will work on a fix and coordinate disclosure before publishing a security advisory.

## Scope Notes

- Intentional synthetic secret literals in redaction and egress test files (listed in `.github/secret_scanning.yml`) are test fixtures, not live credentials.
- Reports involving credential leakage, redaction bypasses, gateway authentication bypasses, SQL injection in ClickHouse queries, or unsafe local file/process handling are in scope and treated as high priority.
