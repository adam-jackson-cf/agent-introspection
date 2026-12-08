import { type Registry, type SignalDefinition } from "../contracts";
import { plain } from "../format";
import { groupOf, VIEWS } from "../routes";

type ConceptTerm = {
  id: string;
  title: string;
  summary: string;
  detail: string;
};

const FACTS_V2_TERMS: readonly ConceptTerm[] = [
  {
    id: "term-ae19-trends",
    title: "AE-19 trend states",
    summary:
      "Longitudinal classification comparing the most recent 14 days against the prior 42 days (in calendar or active-day window mode).",
    detail:
      "States: Improving (resolved), Improving (partial), Persistent (flat), Worsening (emerging), Episodic spike, and Insufficient history (fewer than 20 tasks or 14 active days).",
  },
  {
    id: "term-project-bucket",
    title: "Project bucket",
    summary:
      "Canonical repository or workspace anchor grouping tasks across harnesses and machines.",
    detail:
      "Derived from Git repository identity or normalized workspace root so longitudinal trends compare like-for-like work.",
  },
  {
    id: "term-bucket-class",
    title: "Bucket class",
    summary:
      "Nine-tier classification separating interactive engineering work from noise and background activity.",
    detail:
      "Classes: Code repository, Config and tooling, Docs and planning, Evaluation sandbox, Scratch and temp, Automated bot, Personal chat, System memory, and Unattributed. Analytical views default to clean-interactive work unless filtered.",
  },
  {
    id: "term-verify-depth",
    title: "Verification depth",
    summary:
      "Highest verification tier reached after the final source edit in a task.",
    detail:
      "Ordered from Full gate green, Unit tests green, Type check green, Lint only, and Remote CI down to Failed verification, Stale verification, and No verification.",
  },
  {
    id: "term-behavioral-regime",
    title: "Behavioral regime",
    summary:
      "Mutually exclusive workflow classification summarizing how a task unfolded.",
    detail:
      "Distinguishes verified clean edits, clean execution, and recovered errors from blind edits, unverified edits, verification thrash, abandoned red checks, environment/tool friction, clarification turns, and cache cliffs.",
  },
  {
    id: "term-outcome-state",
    title: "Outcome state",
    summary:
      "Terminal outcome hierarchy capturing how a task ended across user signals, tool states, and Jev prompt labels.",
    detail:
      "Values: Corrected (frustrated), Corrected, Interrupted, Errored, Abandoned red verify, Ended on failed tool, Steered, Frustrated, Continued, Censored, Clean accepted, and Accepted.",
  },
  {
    id: "term-structural-clean",
    title: "Structural clean",
    summary:
      "Outcome-free provenance, volume, timing, and input-structure hygiene filter separating genuine interactive work from synthetic or automated noise.",
    detail:
      "Excludes codex_exec runs, test/smoke/watchdog fixtures, clone sessions, and rapid-fire, cron, burst, or zero-output noise; intentionally never checks task outcomes so failure and correction rates remain unbiased.",
  },
  {
    id: "term-friction-target",
    title: "Friction target",
    summary:
      "Jev v2 attribution separating assistant mistakes from environment/tooling or external/user friction.",
    detail:
      "Allows Assistant correction rate to exclude environment or external friction that the model did not cause.",
  },
  {
    id: "term-proactive-gap",
    title: "Proactive gap",
    summary:
      "Jev v2 judgment marking when the user's next prompt flagged an obvious next step the agent omitted.",
    detail:
      "Evaluated on follow-up prompts for v2-labelled tasks to measure proactive follow-through.",
  },
  {
    id: "term-jev-decisions",
    title: "Jev decisions",
    summary:
      "Prompt classification runs evaluating 11 structured judgments across choice, binary (noul), and 0–2 score primitives.",
    detail:
      "Tracked on Pipeline with decision volume, attempts and retry rate, spend, P50/P95 latency, v2 vs v1 coverage, per-judgment trigger rates, and failure reasons.",
  },
  {
    id: "term-sidecar-judges",
    title: "Sidecar judges",
    summary:
      "Out-of-band LLM judges monitoring guardrails and execution quality alongside primary agent sessions.",
    detail:
      "Tracked on Pipeline and Cost by judge kind, call volume, non-noop fire rate, runtime, and spend.",
  },
];

const alignmentClass = (alignment: string) => alignment.replaceAll(" ", "-");

function SupportTable({
  registry,
  signal,
}: {
  registry: Registry;
  signal: string;
}) {
  const rows = registry.support.filter((entry) => entry.signal === signal);
  if (rows.length === 0) return null;
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Harness</th>
          <th scope="col">Alignment</th>
          <th scope="col">Note</th>
          <th scope="col">How it is captured</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((entry) => {
          const route = registry.routes.find(
            (candidate) =>
              candidate.route === entry.route &&
              candidate.harness === entry.harness,
          );
          return (
            <tr key={entry.harness}>
              <th scope="row">{entry.harness_label}</th>
              <td>
                <span
                  className={`alignment ${alignmentClass(entry.alignment)}`}
                >
                  {entry.alignment}
                </span>
              </td>
              <td>{plain(entry.note)}</td>
              <td>
                {entry.route && <code>{entry.route}</code>}
                {route && <small>{plain(route.description)}</small>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Entry({
  registry,
  definition,
}: {
  registry: Registry;
  definition: SignalDefinition;
}) {
  return (
    <article className="glossary-entry" id={definition.signal}>
      <h3>{definition.title}</h3>
      <p>{definition.question}</p>
      <p className="formula">{plain(definition.formula)}</p>
      {definition.scope === "harness" ? (
        <SupportTable registry={registry} signal={definition.signal} />
      ) : (
        <p className="formula">
          System-wide: it describes the pipeline, not a harness.
        </p>
      )}
    </article>
  );
}

export function Glossary({ registry }: { registry: Registry }) {
  return (
    <>
      <section className="view-section">
        <h2>
          Core concepts <small>Facts v2</small>
        </h2>
        {FACTS_V2_TERMS.map((term) => (
          <article className="glossary-entry" id={term.id} key={term.id}>
            <h3>{term.title}</h3>
            <p>{term.summary}</p>
            <p className="formula">{term.detail}</p>
          </article>
        ))}
      </section>
      {VIEWS.map((view) => {
        const signals = registry.signals.filter(
          (entry) => entry.view === view.id,
        );
        if (signals.length === 0) return null;
        return (
          <section className="view-section" key={view.id}>
            <h2>
              {view.title} <small>{groupOf(view.id)}</small>
            </h2>
            {signals.map((definition) => (
              <Entry
                key={definition.signal}
                registry={registry}
                definition={definition}
              />
            ))}
          </section>
        );
      })}
      {registry.exclusions.length > 0 && (
        <section className="view-section">
          <h2>Not shown</h2>
          {registry.exclusions.map((entry) => (
            <article className="glossary-entry" key={entry.signal}>
              <h3>{entry.title}</h3>
              <p className="formula">
                No producer emits it ({entry.missing}). {plain(entry.reason)}
              </p>
            </article>
          ))}
        </section>
      )}
    </>
  );
}

export default Glossary;
