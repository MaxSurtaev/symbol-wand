import { CodepointRange, ConfigError, ReplaceRule, SimpleConfig } from './types';

const TOKEN = /^([0-9a-fA-F]{1,6})(?:\s*-\s*([0-9a-fA-F]{1,6}))?$/;

export function isScalarCodepoint(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 0x10ffff &&
    !(value >= 0xd800 && value <= 0xdfff)
  );
}

export interface ParsedAllowed {
  ranges: CodepointRange[];
  specs: string[];
  errors: ConfigError[];
}

export function parseAllowed(raw: unknown): ParsedAllowed {
  const ranges: CodepointRange[] = [];
  const specs: string[] = [];
  const errors: ConfigError[] = [];
  if (!Array.isArray(raw)) {
    errors.push({ code: 'notArray', detail: 'allowed' });
    return { ranges, specs, errors };
  }
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      errors.push({ code: 'invalidAllowedEntry', detail: String(entry) });
      continue;
    }
    specs.push(entry);
    const tokens = entry.split(',');
    for (const rawToken of tokens) {
      const token = rawToken.trim();
      if (token.length === 0) continue;
      const match = TOKEN.exec(token);
      if (!match) {
        errors.push({ code: 'invalidAllowedToken', detail: token });
        continue;
      }
      const from = parseInt(match[1] as string, 16);
      const to = match[2] !== undefined ? parseInt(match[2], 16) : from;
      if (from > to || to > 0x10ffff) {
        errors.push({ code: 'invalidAllowedToken', detail: token });
        continue;
      }
      ranges.push({ from, to });
    }
  }
  return { ranges, specs, errors };
}

export interface ParsedReplace {
  rules: ReplaceRule[];
  errors: ConfigError[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseReplace(raw: unknown): ParsedReplace {
  const rules: ReplaceRule[] = [];
  const errors: ConfigError[] = [];
  if (!Array.isArray(raw)) {
    errors.push({ code: 'notArray', detail: 'replace' });
    return { rules, errors };
  }
  for (const entry of raw) {
    if (!isPlainObject(entry)) {
      errors.push({ code: 'invalidReplaceEntry', detail: String(entry) });
      continue;
    }
    const label = entry.label;
    if (typeof label !== 'string' || label.trim().length === 0) {
      errors.push({ code: 'missingLabel', detail: String(label ?? '') });
      continue;
    }
    const codepointsRaw = entry.codepoints;
    if (!Array.isArray(codepointsRaw) || codepointsRaw.length === 0) {
      errors.push({ code: 'invalidCodepoints', detail: label });
      continue;
    }
    const codepoints: number[] = [];
    let valid = true;
    for (const rawCp of codepointsRaw) {
      const cp = parseHexCodepoint(rawCp);
      if (cp === null) {
        errors.push({ code: 'invalidCodepoint', detail: `${label}:${String(rawCp)}` });
        valid = false;
        break;
      }
      codepoints.push(cp);
    }
    if (!valid) continue;
    const replaceWith = entry.replaceWith;
    if (typeof replaceWith !== 'string' || replaceWith.length === 0) {
      errors.push({ code: 'emptyReplaceWith', detail: label });
      continue;
    }
    rules.push({ label, codepoints, replaceWith });
  }
  return { rules, errors };
}

function parseHexCodepoint(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = /^(?:(?:u\+)|(?:0x)|x)?([0-9a-f]{1,6})$/i.exec(text);
  if (!match) return null;
  const cp = parseInt(match[1] as string, 16);
  if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return null;
  return cp;
}

export function buildConfig(allowedRaw: unknown, replaceRaw: unknown): {
  config: SimpleConfig;
  errors: ConfigError[];
  allowedSpecs: string[];
} {
  const allowed = parseAllowed(allowedRaw);
  const replace = parseReplace(replaceRaw);
  return {
    config: { allowed: allowed.ranges, replace: replace.rules },
    errors: [...allowed.errors, ...replace.errors],
    allowedSpecs: allowed.specs,
  };
}
