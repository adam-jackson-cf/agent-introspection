/**
 * Comment taxonomy and commit-subject classification for git extraction.
 *
 * Parity port of comment and commit classifiers in
 * `src/agent_introspection/diagnosis/git_extract.py`.
 */

export const COMMENT_SUBTYPES = [
  "doc_or_explanatory",
  "todo_fixme_hack",
  "suppression_bypass",
  "narration_boilerplate",
] as const;

export type CommentSubtype = (typeof COMMENT_SUBTYPES)[number];
export type CommitKind = "revert" | "fixup" | "fix" | "regular";

const SUPPRESSION_RE =
  /(?:type:\s*ignore\b|noqa\b|pylint:\s*disable\b|pragma:\s*no\s*cover\b|@ts-ignore\b|@ts-expect-error\b|@ts-nocheck\b|eslint-disable\b|oxlint-disable\b|prettier-ignore\b|biome-ignore\b|nolint\b|nosec\b|noinspection\b|ruff:\s*noqa\b)/i;

const TODO_RE =
  /\b(?:TODO|FIXME|HACK|XXX|WORKAROUND|KLUDGE)\b|\b(?:todo|fixme|hack)\s*:/;

const NARRATION_RE =
  /^(?:(?:step|phase)\s+\d+\b|(?:helper|utility|main)\s+(?:function|method|class|helpers?)\b|(?:imports?|constants?|types?|interfaces?|exports?|constructor|getters?|setters?|variables?|initialization|initialize|setup|cleanup)\s*:?$|(?:return\s+the\s+result|handle\s+errors?|check\s+if|loop\s+(?:through|over)|iterate\s+over|define\s+(?:the|a)|create\s+(?:the|a)|update\s+(?:the|a)|set\s+(?:the|a)|get\s+(?:the|a))\b|(?:added|updated|fixed|changed|removed|refactored)\s+(?:by|for|to)\b|[-=*#_~]{3,}|(?:end\s+of|begin|start\s+of)\s+\w+)/i;

const REVERT_SUBJECT_RE = /^revert(?:\s+["']|\s*[:(])/i;
const FIXUP_SUBJECT_RE = /^(?:fixup|squash|amend)!/i;
const FIX_SUBJECT_RE = /^fix(?:\([^)]*\))?!?\s*:/i;

const C_BLOCK_COMMENT_RE = /\/\*(.*?)(?:\*\/|$)/;
const HTML_COMMENT_RE = /<!--(.*?)(?:-->|$)/;

export function emptyCommentCounts(): Record<CommentSubtype, number> {
  return {
    doc_or_explanatory: 0,
    todo_fixme_hack: 0,
    suppression_bypass: 0,
    narration_boilerplate: 0,
  };
}

function findUnquotedMarker(
  line: string,
  marker: string,
  quotes: string,
): number {
  let active: string | null = null;
  let escaped = false;
  const end = Math.max(0, line.length - marker.length + 1);
  for (let idx = 0; idx < end; idx += 1) {
    const ch = line[idx]!;
    if (active !== null) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === active) active = null;
      continue;
    }
    if (quotes.includes(ch)) {
      active = ch;
      continue;
    }
    if (line.startsWith(marker, idx)) {
      return idx;
    }
  }
  return -1;
}

function extractCStyleComment(line: string, stripped: string): string | null {
  const pos = findUnquotedMarker(line, "//", "'\"`");
  if (pos >= 0) return line.slice(pos + 2).trim();
  const block = C_BLOCK_COMMENT_RE.exec(stripped);
  if (block !== null) return block[1]!.trim();
  if (stripped.startsWith("* ") || stripped === "*") {
    return stripped.slice(1).trim();
  }
  return null;
}

function extractSqlComment(line: string, stripped: string): string | null {
  const pos = findUnquotedMarker(line, "--", "'");
  if (pos >= 0) return line.slice(pos + 2).trim();
  const block = C_BLOCK_COMMENT_RE.exec(stripped);
  return block !== null ? block[1]!.trim() : null;
}

function extractHashComment(line: string): string | null {
  const pos = findUnquotedMarker(line, "#", "'\"");
  return pos >= 0 ? line.slice(pos + 1).trim() : null;
}

function extractHtmlComment(stripped: string): string | null {
  const html = HTML_COMMENT_RE.exec(stripped);
  return html !== null ? html[1]!.trim() : null;
}

const C_STYLE_LANGUAGES = new Set(["typescript", "javascript", "go"]);

export function extractCommentText(
  line: string,
  language: string,
): string | null {
  const stripped = line.trim();
  if (!stripped) return null;
  if (language === "python" || language === "shell") {
    return extractHashComment(line);
  }
  if (C_STYLE_LANGUAGES.has(language)) {
    return extractCStyleComment(line, stripped);
  }
  if (language === "sql") return extractSqlComment(line, stripped);
  if (language === "markdown") return extractHtmlComment(stripped);
  return null;
}

function classifyCommentText(text: string): CommentSubtype {
  if (SUPPRESSION_RE.test(text)) return "suppression_bypass";
  if (TODO_RE.test(text)) return "todo_fixme_hack";
  if (NARRATION_RE.test(text)) return "narration_boilerplate";
  return "doc_or_explanatory";
}

export function classifyComments(
  addedLines: readonly string[],
  language: string,
): Record<CommentSubtype, number> {
  const counts = emptyCommentCounts();
  for (const line of addedLines) {
    const comment = extractCommentText(line, language);
    if (!comment) continue;
    counts[classifyCommentText(comment)] += 1;
  }
  return counts;
}

export function classifyCommitKind(subject: string): CommitKind {
  const cleaned = subject.trim();
  if (REVERT_SUBJECT_RE.test(cleaned)) return "revert";
  if (FIXUP_SUBJECT_RE.test(cleaned)) return "fixup";
  if (FIX_SUBJECT_RE.test(cleaned)) return "fix";
  return "regular";
}
