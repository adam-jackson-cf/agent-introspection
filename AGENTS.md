# Agent Introspection

- Read [test guidance](.agents/skills/test-guidance/SKILL.md) for test tiers, isolation, and verification.
- Module import boundaries live in [`checks/architecture.py`](checks/architecture.py) and static/test gates run via [`checks/run.sh`](checks/run.sh).
- For product workflows, use the skills for [onboarding](.agents/skills/introspection-onboarding/SKILL.md), [health](.agents/skills/introspection-health/SKILL.md), [dashboard analysis](.agents/skills/introspection-analysis/SKILL.md), [signals](.agents/skills/introspection-signals/SKILL.md), and [improvement](.agents/skills/introspection-improvement/SKILL.md).
- Run `bash checks/install.sh` to prepare locked dependencies and install the staged-only commit gate.
