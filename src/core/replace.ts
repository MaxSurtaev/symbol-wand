import { Config, Finding, ResolvedState } from './types';
import { classify, findIncorrectMatches } from './classify';

export interface ReplaceEdit {
  start: number;
  end: number;
  recordId: string;
  replacement: string;
}

export interface RuleCount {
  id: string;
  label: string;
  count: number;
}

export interface ReplacePlan {
  scopeStart: number;
  scopeEnd: number;
  before: string;
  after: string;
  fullAfter: string;
  edits: ReplaceEdit[];
  counts: RuleCount[];
  total: number;
  untouched: Finding[];
}

export function computeReplacePlan(
  text: string,
  config: Config,
  state: ResolvedState,
  scopeStart: number,
  scopeEnd: number,
): ReplacePlan {
  const start = Math.max(0, Math.min(scopeStart, text.length));
  const end = Math.max(start, Math.min(scopeEnd, text.length));
  const matches = findIncorrectMatches(text, state, start, end);

  const countsById = new Map<string, RuleCount>();
  for (const record of state.replaceCandidates) {
    countsById.set(record.id, { id: record.id, label: record.label, count: 0 });
  }

  const edits: ReplaceEdit[] = [];
  for (const match of matches) {
    const replacement = match.record.replaceWith;
    if (replacement === undefined || replacement.length === 0) continue;
    const entry = countsById.get(match.record.id);
    if (entry) entry.count++;
    edits.push({
      start: match.start,
      end: match.end,
      recordId: match.record.id,
      replacement,
    });
  }

  let after = '';
  let cursor = start;
  for (const edit of edits) {
    after += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  after += text.slice(cursor, end);

  const fullAfter = text.slice(0, start) + after + text.slice(end);
  const afterScopeEnd = start + after.length;

  const remaining = classify(fullAfter, config, state);
  const untouched = remaining.filter(
    (finding) => finding.start >= start && finding.end <= afterScopeEnd,
  );

  const counts = [...countsById.values()];

  return {
    scopeStart: start,
    scopeEnd: end,
    before: text.slice(start, end),
    after,
    fullAfter,
    edits,
    counts,
    total: edits.length,
    untouched,
  };
}

export interface LineColumn {
  line: number;
  character: number;
}

export function offsetToPosition(text: string, offset: number): LineColumn {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, character: clamped - lineStart };
}

export function applyEditsToString(
  text: string,
  edits: readonly ReplaceEdit[],
): string {
  let result = '';
  let cursor = 0;
  for (const edit of edits) {
    result += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  result += text.slice(cursor);
  return result;
}
