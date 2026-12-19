import { Finding } from './types';
import { classify, CompiledConfig, findReplacements } from './classify';

export interface ReplaceEdit {
  start: number;
  end: number;
  ruleLabel: string;
  replacement: string;
}

export interface RuleCount {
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
  compiled: CompiledConfig,
  scopeStart: number,
  scopeEnd: number,
): ReplacePlan {
  const start = Math.max(0, Math.min(scopeStart, text.length));
  const end = Math.max(start, Math.min(scopeEnd, text.length));
  const matches = findReplacements(text, compiled, start, end);

  const countsByLabel = new Map<string, RuleCount>();
  for (const rule of compiled.replaceRules) {
    if (!countsByLabel.has(rule.label)) {
      countsByLabel.set(rule.label, { label: rule.label, count: 0 });
    }
  }

  const edits: ReplaceEdit[] = [];
  for (const match of matches) {
    const entry = countsByLabel.get(match.rule.label);
    if (entry) entry.count++;
    edits.push({
      start: match.start,
      end: match.end,
      ruleLabel: match.rule.label,
      replacement: match.rule.replaceWith,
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
  const untouched = classify(fullAfter, compiled).filter(
    (finding) => finding.start >= start && finding.end <= afterScopeEnd,
  );

  return {
    scopeStart: start,
    scopeEnd: end,
    before: text.slice(start, end),
    after,
    fullAfter,
    edits,
    counts: [...countsByLabel.values()],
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
