import { CodepointRange, Finding, ReplaceRule, SimpleConfig } from './types';

export class RangeIndex {
  private readonly ranges: CodepointRange[];

  constructor(ranges: readonly CodepointRange[]) {
    const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
    const merged: CodepointRange[] = [];
    for (const range of sorted) {
      const last = merged[merged.length - 1];
      if (last && range.from <= last.to + 1) {
        if (range.to > last.to) last.to = range.to;
      } else {
        merged.push({ from: range.from, to: range.to });
      }
    }
    this.ranges = merged;
  }

  contains(cp: number): boolean {
    let low = 0;
    let high = this.ranges.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const range = this.ranges[mid] as CodepointRange;
      if (cp < range.from) {
        high = mid - 1;
      } else if (cp > range.to) {
        low = mid + 1;
      } else {
        return true;
      }
    }
    return false;
  }
}

export interface CompiledConfig {
  allowed: RangeIndex;
  replaceByCodepoint: Map<number, ReplaceRule>;
  replaceRules: ReplaceRule[];
}

export function compileConfig(config: SimpleConfig): CompiledConfig {
  const replaceByCodepoint = new Map<number, ReplaceRule>();
  for (const rule of config.replace) {
    for (const cp of rule.codepoints) {
      if (!replaceByCodepoint.has(cp)) {
        replaceByCodepoint.set(cp, rule);
      }
    }
  }
  return {
    allowed: new RangeIndex(config.allowed),
    replaceByCodepoint,
    replaceRules: config.replace,
  };
}

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}]/u;

export function isInvisibleCodepoint(cp: number): boolean {
  if (cp === 0x20) return false;
  return INVISIBLE.test(String.fromCodePoint(cp));
}

export function formatCodepoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function formatAllowedToken(cp: number): string {
  return cp.toString(16).toUpperCase().padStart(4, '0');
}

export function classify(text: string, compiled: CompiledConfig): Finding[] {
  const findings: Finding[] = [];
  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const cpLen = cp > 0xffff ? 2 : 1;
    if (compiled.allowed.contains(cp)) {
      i += cpLen;
      continue;
    }
    const rule = compiled.replaceByCodepoint.get(cp);
    const invisible = isInvisibleCodepoint(cp);
    if (rule) {
      findings.push({
        start: i,
        end: i + cpLen,
        kind: 'replace',
        rule: rule.label,
        label: rule.label,
        codepoint: cp,
        utf16Length: cpLen,
        replaceWith: rule.replaceWith,
        invisible,
      });
    } else {
      findings.push({
        start: i,
        end: i + cpLen,
        kind: 'not-allowed',
        rule: 'not-allowed',
        label: null,
        codepoint: cp,
        utf16Length: cpLen,
        replaceWith: null,
        invisible,
      });
    }
    i += cpLen;
  }
  return findings;
}

export interface ReplaceMatch {
  start: number;
  end: number;
  rule: ReplaceRule;
}

export function findReplacements(
  text: string,
  compiled: CompiledConfig,
  rangeStart: number,
  rangeEnd: number,
): ReplaceMatch[] {
  const matches: ReplaceMatch[] = [];
  const start = Math.max(0, Math.min(rangeStart, text.length));
  const end = Math.max(start, Math.min(rangeEnd, text.length));
  let i = start;
  while (i < end) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const cpLen = cp > 0xffff ? 2 : 1;
    if (i + cpLen > end) break;
    if (!compiled.allowed.contains(cp)) {
      const rule = compiled.replaceByCodepoint.get(cp);
      if (rule) {
        matches.push({ start: i, end: i + cpLen, rule });
      }
    }
    i += cpLen;
  }
  return matches;
}
