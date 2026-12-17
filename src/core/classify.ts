import {
  Config,
  Finding,
  ProfileDef,
  RecordDef,
  ResolvedState,
  SettingsError,
  SettingsOverrides,
  Severity,
  SetName,
} from './types';
import { isSeverity } from './config';

export interface ResolveResult {
  state: ResolvedState;
  errors: SettingsError[];
}

export function resolveState(
  config: Config,
  settings: SettingsOverrides,
  fileDisabled: readonly string[] = [],
): ResolveResult {
  const errors: SettingsError[] = [];

  let profileId = config.defaultProfile;
  if (settings.profile !== undefined && settings.profile.length > 0) {
    if (config.profiles.has(settings.profile)) {
      profileId = settings.profile;
    } else {
      errors.push({ code: 'unknownProfile', value: settings.profile });
    }
  }
  const profile = config.profiles.get(profileId);
  if (!profile) {
    throw new Error(`Profile not found: ${profileId}`);
  }

  const enabledList = settings.recordsEnabled ?? [];
  const disabledList = settings.recordsDisabled ?? [];
  const severityOverrides: Record<string, Severity> = { ...profile.severityOverrides };

  if (settings.severityOverrides) {
    for (const [id, severity] of Object.entries(settings.severityOverrides)) {
      if (!config.records.has(id)) {
        errors.push({ code: 'unknownRecord', value: id });
      } else if (!isSeverity(severity)) {
        errors.push({ code: 'invalidSeverity', value: `${id}:${String(severity)}` });
      } else {
        severityOverrides[id] = severity;
      }
    }
  }

  const validateId = (id: string): void => {
    if (!config.records.has(id)) {
      errors.push({ code: 'unknownRecord', value: id });
    }
  };

  for (const id of enabledList) validateId(id);
  for (const id of disabledList) validateId(id);

  const disabled = new Set<string>([...disabledList, ...fileDisabled]);
  const enabledSet = new Set<string>(enabledList);

  const isActive = (id: string): boolean => {
    const record = config.records.get(id);
    if (!record || record.ignored) return false;
    if (disabled.has(id)) return false;
    if (enabledSet.has(id)) return true;
    return isInProfile(profile, id) && record.enabled;
  };

  const collect = (setName: SetName, order: readonly string[]): RecordDef[] => {
    const result: RecordDef[] = [];
    const seen = new Set<string>();
    for (const id of order) {
      if (seen.has(id)) continue;
      const record = config.records.get(id);
      if (!record || record.set !== setName) continue;
      if (isActive(id)) {
        result.push(record);
        seen.add(id);
      }
    }
    for (const id of enabledList) {
      if (seen.has(id)) continue;
      const record = config.records.get(id);
      if (!record || record.set !== setName) continue;
      if (isActive(id)) {
        result.push(record);
        seen.add(id);
      }
    }
    return result;
  };

  const activeIncorrect = collect('incorrect', profile.incorrect);
  const activeCorrect = collect('correctPrintable', profile.correctPrintable);
  const activeNonPrintable = collect('nonPrintable', [
    ...profile.nonPrintable,
    ...profile.allowedNonPrintable,
  ]);

  const allowedNonPrintableIds = new Set<string>();
  for (const id of profile.allowedNonPrintable) {
    const record = config.records.get(id);
    if (record && isActive(id)) {
      allowedNonPrintableIds.add(id);
    }
  }

  const replaceCandidates = activeIncorrect.filter(
    (record) => record.replaceWith !== undefined && record.replaceWith.length > 0,
  );

  return {
    state: {
      profileId,
      profileLabel: profile.label,
      activeCorrect,
      activeIncorrect,
      activeNonPrintable,
      allowedNonPrintableIds,
      severityOverrides,
      replaceCandidates,
    },
    errors,
  };
}

function isInProfile(profile: ProfileDef, id: string): boolean {
  return (
    profile.correctPrintable.includes(id) ||
    profile.incorrect.includes(id) ||
    profile.nonPrintable.includes(id) ||
    profile.allowedNonPrintable.includes(id)
  );
}

export function severityFor(record: RecordDef, state: ResolvedState): Severity {
  return state.severityOverrides[record.id] ?? record.severity ?? 'warning';
}

const MAX_EXPANDED_RANGE = 4096;

interface Matcher {
  singleByCodepoint: Map<number, RecordDef[]>;
  largeRanges: Array<{ from: number; to: number; record: RecordDef }>;
  sequences: Array<{ text: string; record: RecordDef; order: number }>;
  order: Map<string, number>;
}

function buildMatcher(records: readonly RecordDef[]): Matcher {
  const singleByCodepoint = new Map<number, RecordDef[]>();
  const largeRanges: Array<{ from: number; to: number; record: RecordDef }> = [];
  const sequences: Array<{ text: string; record: RecordDef; order: number }> = [];
  const order = new Map<string, number>();

  records.forEach((record, index) => {
    order.set(record.id, index);
    if (record.kind === 'sequence') {
      const text = String.fromCodePoint(...record.sequence);
      sequences.push({ text, record, order: index });
      return;
    }
    if (record.kind === 'codepoints') {
      for (const cp of record.codepoints) {
        pushSingle(singleByCodepoint, cp, record);
      }
      return;
    }
    for (const [from, to] of record.ranges) {
      if (to - from <= MAX_EXPANDED_RANGE) {
        for (let cp = from; cp <= to; cp++) {
          pushSingle(singleByCodepoint, cp, record);
        }
      } else {
        largeRanges.push({ from, to, record });
      }
    }
  });

  return { singleByCodepoint, largeRanges, sequences, order };
}

function pushSingle(map: Map<number, RecordDef[]>, cp: number, record: RecordDef): void {
  const list = map.get(cp);
  if (list) {
    list.push(record);
  } else {
    map.set(cp, [record]);
  }
}

function firstMatch(m: Matcher, cp: number): RecordDef | null {
  let best: RecordDef | null = null;
  let bestOrder = Number.POSITIVE_INFINITY;
  const direct = m.singleByCodepoint.get(cp);
  if (direct && direct.length > 0) {
    for (const record of direct) {
      const o = m.order.get(record.id) ?? 0;
      if (o < bestOrder) {
        bestOrder = o;
        best = record;
      }
    }
  }
  for (const range of m.largeRanges) {
    if (cp >= range.from && cp <= range.to) {
      const o = m.order.get(range.record.id) ?? 0;
      if (o < bestOrder) {
        bestOrder = o;
        best = range.record;
      }
    }
  }
  return best;
}

function allMatches(m: Matcher, cp: number): RecordDef[] {
  const result: RecordDef[] = [];
  const direct = m.singleByCodepoint.get(cp);
  if (direct) result.push(...direct);
  for (const range of m.largeRanges) {
    if (cp >= range.from && cp <= range.to) result.push(range.record);
  }
  result.sort((a, b) => (m.order.get(a.id) ?? 0) - (m.order.get(b.id) ?? 0));
  return result;
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}_]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export class ScriptChecker {
  private regexCache = new Map<string, RegExp | null>();

  matchesScript(codePoint: number, script: string): boolean {
    let regex = this.regexCache.get(script);
    if (regex === undefined) {
      if (/^[A-Za-z_]+$/.test(script)) {
        try {
          regex = new RegExp(`\\p{Script=${script}}`, 'u');
        } catch {
          regex = null;
        }
      } else {
        regex = null;
      }
      this.regexCache.set(script, regex);
    }
    if (!regex) return false;
    return regex.test(String.fromCodePoint(codePoint));
  }
}

function charLengthAt(text: string, index: number): number {
  const cp = text.codePointAt(index);
  if (cp === undefined) return 0;
  return cp > 0xffff ? 2 : 1;
}

function isWordAt(text: string, index: number): boolean {
  const cp = text.codePointAt(index);
  if (cp === undefined) return false;
  return WORD_CHAR.test(String.fromCodePoint(cp));
}

function prevCharStart(text: string, index: number): number {
  if (index <= 0) return 0;
  const prev = text.charCodeAt(index - 1);
  if (prev >= 0xdc00 && prev <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return index - 2;
  }
  return index - 1;
}

export interface MatchOptions {
  scriptChecker?: ScriptChecker;
}

class WordScriptResolver {
  private cache = new Map<number, Set<string>>();
  private scriptsInRules: string[];

  constructor(
    private readonly text: string,
    state: ResolvedState,
    private readonly checker: ScriptChecker,
  ) {
    const scripts = new Set<string>();
    for (const record of state.activeIncorrect) {
      if (record.when.kind === 'mixedScript') {
        for (const script of record.when.scripts) scripts.add(script);
      }
    }
    this.scriptsInRules = [...scripts];
  }

  satisfies(record: RecordDef, index: number): boolean {
    if (record.when.kind === 'always') return true;
    const required = record.when.scripts;
    if (required.length === 0) return false;
    const scripts = this.wordScriptsAt(index);
    return required.every((script) => scripts.has(script));
  }

  private wordScriptsAt(index: number): Set<string> {
    if (!isWordAt(this.text, index)) return new Set();
    let start = index;
    while (start > 0) {
      const prev = prevCharStart(this.text, start);
      if (prev === start || !isWordAt(this.text, prev)) break;
      start = prev;
    }
    const cached = this.cache.get(start);
    if (cached) return cached;

    let end = start;
    while (end < this.text.length && isWordAt(this.text, end)) {
      end += charLengthAt(this.text, end);
    }
    const scripts = new Set<string>();
    let pos = start;
    while (pos < end) {
      const cp = this.text.codePointAt(pos);
      if (cp !== undefined) {
        const ch = String.fromCodePoint(cp);
        if (LETTER_OR_DIGIT.test(ch)) {
          for (const script of this.scriptsInRules) {
            if (this.checker.matchesScript(cp, script)) scripts.add(script);
          }
        }
      }
      pos += charLengthAt(this.text, pos);
    }
    this.cache.set(start, scripts);
    return scripts;
  }
}

interface Match {
  record: RecordDef;
  length: number;
}

function bestIncorrectAt(
  text: string,
  matcher: Matcher,
  resolver: WordScriptResolver,
  index: number,
  maxLength: number,
): Match | null {
  const cp = text.codePointAt(index);
  if (cp === undefined) return null;
  const cpLen = cp > 0xffff ? 2 : 1;
  let best: Match | null = null;
  let bestOrder = Number.POSITIVE_INFINITY;

  const consider = (record: RecordDef, length: number): void => {
    if (length > maxLength) return;
    const order = matcher.order.get(record.id) ?? 0;
    if (
      !best ||
      length > best.length ||
      (length === best.length && order < bestOrder)
    ) {
      best = { record, length };
      bestOrder = order;
    }
  };

  for (const record of allMatches(matcher, cp)) {
    if (resolver.satisfies(record, index)) consider(record, cpLen);
  }
  for (const seq of matcher.sequences) {
    if (seq.text.length > maxLength) continue;
    if (index + seq.text.length > text.length) continue;
    if (!text.startsWith(seq.text, index)) continue;
    if (resolver.satisfies(seq.record, index)) consider(seq.record, seq.text.length);
  }
  return best;
}

export interface ClassifyOptions {
  scriptChecker?: ScriptChecker;
  fileStartOffset?: number;
}

export function classify(
  text: string,
  _config: Config,
  state: ResolvedState,
  options: ClassifyOptions = {},
): Finding[] {
  const findings: Finding[] = [];
  const incorrectMatcher = buildMatcher(state.activeIncorrect);
  const nonPrintableMatcher = buildMatcher(state.activeNonPrintable);
  const correctMatcher = buildMatcher(state.activeCorrect);
  const checker = options.scriptChecker ?? new ScriptChecker();
  const resolver = new WordScriptResolver(text, state, checker);
  const fileStartOffset = options.fileStartOffset ?? 0;

  let i = 0;
  while (i < text.length) {
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    const cpLen = cp > 0xffff ? 2 : 1;

    const chosen = bestIncorrectAt(
      text,
      incorrectMatcher,
      resolver,
      i,
      text.length - i,
    );
    if (chosen) {
      const end = i + chosen.length;
      findings.push({
        start: i,
        end,
        set: 'incorrect',
        recordId: chosen.record.id,
        rule: chosen.record.id,
        label: chosen.record.label,
        severity: severityFor(chosen.record, state),
        codepoint: cp,
        utf16Length: chosen.length,
        replaceWith: chosen.record.replaceWith ?? null,
        allowAtFileStart: false,
      });
      i = end;
      continue;
    }

    const npMatches = allMatches(nonPrintableMatcher, cp);
    if (npMatches.length > 0) {
      const absoluteIndex = fileStartOffset + i;
      let allowed = false;
      for (const record of npMatches) {
        if (state.allowedNonPrintableIds.has(record.id)) {
          allowed = true;
          break;
        }
        if (record.allowAtFileStart && absoluteIndex === 0) {
          allowed = true;
          break;
        }
      }
      if (!allowed) {
        const record = npMatches[0] as RecordDef;
        findings.push({
          start: i,
          end: i + cpLen,
          set: 'nonPrintable',
          recordId: record.id,
          rule: record.id,
          label: record.label,
          severity: severityFor(record, state),
          codepoint: cp,
          utf16Length: cpLen,
          replaceWith: null,
          allowAtFileStart: record.allowAtFileStart,
        });
      }
      i += cpLen;
      continue;
    }

    if (firstMatch(correctMatcher, cp)) {
      i += cpLen;
      continue;
    }

    findings.push({
      start: i,
      end: i + cpLen,
      set: 'out-of-profile',
      recordId: null,
      rule: 'out-of-profile',
      label: null,
      severity: 'warning',
      codepoint: cp,
      utf16Length: cpLen,
      replaceWith: null,
      allowAtFileStart: false,
    });
    i += cpLen;
  }

  return findings;
}

export interface IncorrectMatch {
  start: number;
  end: number;
  record: RecordDef;
}

export function findIncorrectMatches(
  text: string,
  state: ResolvedState,
  rangeStart: number,
  rangeEnd: number,
  options: MatchOptions = {},
): IncorrectMatch[] {
  const matches: IncorrectMatch[] = [];
  const active = state.replaceCandidates;
  if (active.length === 0) return matches;
  const matcher = buildMatcher(active);
  const checker = options.scriptChecker ?? new ScriptChecker();
  const resolver = new WordScriptResolver(text, state, checker);

  let i = rangeStart;
  while (i < rangeEnd) {
    const chosen = bestIncorrectAt(text, matcher, resolver, i, rangeEnd - i);
    if (chosen) {
      matches.push({ start: i, end: i + chosen.length, record: chosen.record });
      i += chosen.length;
      continue;
    }
    const cp = text.codePointAt(i);
    if (cp === undefined) break;
    i += cp > 0xffff ? 2 : 1;
  }
  return matches;
}

export function formatCodepoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}
