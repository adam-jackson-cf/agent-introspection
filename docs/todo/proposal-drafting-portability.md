# Proposal drafting portability

Track: deprioritised: improvement-loop fix cycle

## Problem

`proposal draft` always selects the single highest-impact finding and cannot target a chosen
finding. When drafting runs on the SigNoz host rather than the machine where a failure occurred,
the host often cannot see the repository behind the finding and falls back to `Path.cwd()`.

## Evidence

- `src/agent_introspection/candidates.py`: `CANDIDATE_QUERY` uses `LIMIT 1` to take only the
  highest-impact actionable finding without a proposal.
- `src/agent_introspection/drafting.py`: `working_directory` falls back to `Path.cwd()` when none
  of the evidence pack's failure workdirs exist on the drafting machine.

## Proposed change

1. Add `proposal draft --finding-id` so operators can draft a proposal for a specific finding.
2. Decide where drafting runs when the SigNoz host cannot access the repositories behind the
   failures.

## Acceptance check

- `proposal draft --finding-id <id>` targets the specified actionable finding instead of taking the
  top-ranked candidate.
- A documented decision defines how drafting accesses target repositories when they do not live on
  the SigNoz host.
