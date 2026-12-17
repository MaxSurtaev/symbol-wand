import {
  Config,
  ConfigError,
  ConfigWarning,
  ProfileDef,
  RecordDef,
  SetName,
  SET_NAMES,
  Severity,
  When,
} from './types';

export const KNOWN_SCHEMA_VERSION = 1;

const SEVERITIES: readonly Severity[] = ['info', 'warning', 'error'];

export function isSeverity(value: unknown): value is Severity {
  return value === 'info' || value === 'warning' || value === 'error';
}

export function isScalarCodepoint(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 0x10ffff &&
    !(value >= 0xd800 && value <= 0xdfff)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export type ParseResult =
  | { ok: true; config: Config; warnings: ConfigWarning[] }
  | { ok: false; errors: ConfigError[] };

export function parseConfig(raw: unknown): ParseResult {
  const errors: ConfigError[] = [];
  const warnings: ConfigWarning[] = [];

  if (!isPlainObject(raw)) {
    return { ok: false, errors: [{ code: 'invalidRoot' }] };
  }

  if (raw.schemaVersion !== KNOWN_SCHEMA_VERSION) {
    errors.push({ code: 'unsupportedSchemaVersion', detail: String(raw.schemaVersion) });
  }

  const rawSets = raw.sets;
  if (!isPlainObject(rawSets)) {
    errors.push({ code: 'invalidSets' });
  } else {
    const keys = Object.keys(rawSets);
    if (keys.length !== SET_NAMES.length || SET_NAMES.some((name) => !(name in rawSets))) {
      errors.push({ code: 'invalidSets' });
    }
  }

  const rawProfiles = raw.profiles;
  if (!isPlainObject(rawProfiles)) {
    errors.push({ code: 'invalidField', detail: 'profiles' });
  }

  const sets: Record<SetName, RecordDef[]> = {
    correctPrintable: [],
    incorrect: [],
    nonPrintable: [],
  };
  const records = new Map<string, RecordDef>();

  if (isPlainObject(rawSets)) {
    for (const setName of SET_NAMES) {
      const section = rawSets[setName];
      if (!isPlainObject(section)) {
        errors.push({ code: 'invalidSets' });
        continue;
      }
      for (const [id, rawRecord] of Object.entries(section)) {
        if (records.has(id)) {
          errors.push({ code: 'duplicateId', id });
          continue;
        }
        const parsed = parseRecord(id, setName, rawRecord, errors, warnings);
        if (parsed) {
          records.set(id, parsed);
          sets[setName].push(parsed);
        }
      }
    }
  }

  const profiles = new Map<string, ProfileDef>();
  if (isPlainObject(rawProfiles)) {
    for (const [id, rawProfile] of Object.entries(rawProfiles)) {
      if (!isPlainObject(rawProfile)) {
        errors.push({ code: 'invalidProfile', profile: id });
        continue;
      }
      const profile = parseProfile(id, rawProfile, records, errors);
      if (profile) {
        profiles.set(id, profile);
      }
    }
  }

  const defaultProfile = raw.defaultProfile;
  if (typeof defaultProfile !== 'string' || defaultProfile.length === 0) {
    errors.push({ code: 'missingDefaultProfile' });
  } else if (!profiles.has(defaultProfile)) {
    errors.push({ code: 'unknownDefaultProfile', profile: defaultProfile });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  // Warnings: records not included in any profile.
  const referenced = new Set<string>();
  for (const profile of profiles.values()) {
    for (const id of profile.correctPrintable) referenced.add(id);
    for (const id of profile.incorrect) referenced.add(id);
    for (const id of profile.nonPrintable) referenced.add(id);
    for (const id of profile.allowedNonPrintable) referenced.add(id);
  }
  for (const id of records.keys()) {
    if (!referenced.has(id)) {
      warnings.push({ code: 'recordNotInProfile', id });
    }
  }

  // Warnings: replaceWith contains a character considered incorrect in the profile.
  for (const profile of profiles.values()) {
    const activeIncorrectIds = profile.incorrect.filter((id) => {
      const record = records.get(id);
      return record !== undefined && !record.ignored;
    });
    for (const id of activeIncorrectIds) {
      const record = records.get(id);
      if (!record || record.replaceWith === undefined) continue;
      if (replaceWithHasIncorrectChar(record.replaceWith, activeIncorrectIds, records)) {
        warnings.push({ code: 'replaceWithIncorrect', id, profile: profile.id });
      }
    }
  }

  return {
    ok: true,
    config: {
      schemaVersion: KNOWN_SCHEMA_VERSION,
      defaultProfile: defaultProfile as string,
      sets,
      records,
      profiles,
      warnings,
    },
    warnings,
  };
}

function parseRecord(
  id: string,
  setName: SetName,
  raw: unknown,
  errors: ConfigError[],
  warnings: ConfigWarning[],
): RecordDef | null {
  if (!isPlainObject(raw)) {
    errors.push({ code: 'invalidRecord', id });
    return null;
  }

  if (typeof raw.label !== 'string' || raw.label.length === 0) {
    errors.push({ code: 'missingField', id, detail: 'label' });
    return null;
  }

  const hasCodepoints = 'codepoints' in raw && raw.codepoints !== undefined;
  const hasRanges = 'ranges' in raw && raw.ranges !== undefined;
  const hasSequence = 'sequence' in raw && raw.sequence !== undefined;
  const sourceCount = Number(hasCodepoints) + Number(hasRanges) + Number(hasSequence);
  if (sourceCount === 0) {
    errors.push({ code: 'missingSource', id });
    return null;
  }
  if (sourceCount > 1) {
    errors.push({ code: 'multipleSources', id });
    return null;
  }

  const codepoints: number[] = [];
  const ranges: Array<[number, number]> = [];
  const sequence: number[] = [];
  let kind: RecordDef['kind'] = 'codepoints';

  if (hasCodepoints) {
    kind = 'codepoints';
    if (!Array.isArray(raw.codepoints)) {
      errors.push({ code: 'invalidField', id, detail: 'codepoints' });
      return null;
    }
    for (const cp of raw.codepoints) {
      if (!isScalarCodepoint(cp)) {
        errors.push({ code: 'invalidCodepoint', id });
        return null;
      }
      codepoints.push(cp);
    }
  } else if (hasRanges) {
    kind = 'ranges';
    if (!Array.isArray(raw.ranges)) {
      errors.push({ code: 'invalidField', id, detail: 'ranges' });
      return null;
    }
    for (const pair of raw.ranges) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        errors.push({ code: 'invalidRange', id });
        return null;
      }
      const [from, to] = pair as [unknown, unknown];
      if (
        !isScalarCodepoint(from) ||
        !isScalarCodepoint(to) ||
        from > to ||
        (from <= 0xdfff && to >= 0xd800)
      ) {
        errors.push({ code: 'invalidRange', id });
        return null;
      }
      ranges.push([from, to]);
    }
  } else if (hasSequence) {
    kind = 'sequence';
    if (setName !== 'incorrect') {
      errors.push({ code: 'sequenceOutsideIncorrect', id });
      return null;
    }
    if (!Array.isArray(raw.sequence) || raw.sequence.length === 0) {
      errors.push({ code: 'emptySequence', id });
      return null;
    }
    for (const cp of raw.sequence) {
      if (!isScalarCodepoint(cp)) {
        errors.push({ code: 'invalidCodepoint', id });
        return null;
      }
      sequence.push(cp);
    }
  }

  let severity: Severity = 'warning';
  if (raw.severity !== undefined) {
    if (!isSeverity(raw.severity)) {
      errors.push({ code: 'invalidField', id, detail: 'severity' });
      return null;
    }
    severity = raw.severity;
  }

  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== 'boolean') {
    errors.push({ code: 'invalidField', id, detail: 'enabled' });
    return null;
  }

  const allowAtFileStart = raw.allowAtFileStart === undefined ? false : raw.allowAtFileStart;
  if (typeof allowAtFileStart !== 'boolean') {
    errors.push({ code: 'invalidField', id, detail: 'allowAtFileStart' });
    return null;
  }

  let replaceWith: string | undefined;
  if (setName === 'incorrect') {
    if (raw.replaceWith === undefined) {
      errors.push({ code: 'missingReplaceWith', id });
      return null;
    }
    if (typeof raw.replaceWith !== 'string' || raw.replaceWith.length === 0) {
      errors.push({ code: 'emptyReplaceWith', id });
      return null;
    }
    replaceWith = raw.replaceWith;
  }

  let when: When = { kind: 'always' };
  let ignored = false;
  if (raw.when !== undefined) {
    if (!isPlainObject(raw.when)) {
      warnings.push({ code: 'unknownWhenKind', id });
      ignored = true;
    } else if (raw.when.kind === undefined || raw.when.kind === 'always') {
      when = { kind: 'always' };
    } else if (raw.when.kind === 'mixedScript') {
      const scripts = raw.when.scripts;
      if (!isStringArray(scripts) || scripts.length === 0) {
        warnings.push({ code: 'emptyMixedScript', id });
        ignored = true;
      } else {
        when = { kind: 'mixedScript', scripts: scripts.filter((name) => name.length > 0) };
        if (when.scripts.length === 0) {
          warnings.push({ code: 'emptyMixedScript', id });
          ignored = true;
        }
      }
    } else {
      warnings.push({ code: 'unknownWhenKind', id });
      ignored = true;
    }
  }

  return {
    id,
    set: setName,
    label: raw.label,
    kind,
    codepoints,
    ranges,
    sequence,
    severity,
    enabled,
    allowAtFileStart,
    replaceWith,
    when,
    ignored,
  };
}

function parseProfile(
  id: string,
  raw: Record<string, unknown>,
  records: Map<string, RecordDef>,
  errors: ConfigError[],
): ProfileDef | null {
  if (typeof raw.label !== 'string' || raw.label.length === 0) {
    errors.push({ code: 'missingField', profile: id, detail: 'label' });
    return null;
  }

  const readRefs = (field: string, expectedSet: SetName): string[] => {
    const value = raw[field];
    if (value === undefined) return [];
    if (!isStringArray(value)) {
      errors.push({ code: 'invalidField', profile: id, detail: field });
      return [];
    }
    const result: string[] = [];
    for (const ref of value) {
      const record = records.get(ref);
      if (!record) {
        errors.push({ code: 'unknownProfileReference', profile: id, id: ref, setName: field });
      } else if (record.set !== expectedSet) {
        if (field === 'allowedNonPrintable') {
          errors.push({ code: 'allowedNonPrintableOutside', profile: id, id: ref });
        } else {
          errors.push({ code: 'unknownProfileReference', profile: id, id: ref, setName: field });
        }
      } else {
        result.push(ref);
      }
    }
    return result;
  };

  const correctPrintable = readRefs('correctPrintable', 'correctPrintable');
  const incorrect = readRefs('incorrect', 'incorrect');
  const nonPrintable = readRefs('nonPrintable', 'nonPrintable');
  const allowedNonPrintable = readRefs('allowedNonPrintable', 'nonPrintable');

  const severityOverrides: Record<string, Severity> = {};
  if (raw.severityOverrides !== undefined) {
    if (!isPlainObject(raw.severityOverrides)) {
      errors.push({ code: 'invalidField', profile: id, detail: 'severityOverrides' });
    } else {
      for (const [ref, severity] of Object.entries(raw.severityOverrides)) {
        if (!records.has(ref)) {
          errors.push({ code: 'unknownSeverityOverride', profile: id, id: ref });
        } else if (!isSeverity(severity)) {
          errors.push({ code: 'invalidField', profile: id, detail: `severityOverrides.${ref}` });
        } else {
          severityOverrides[ref] = severity;
        }
      }
    }
  }

  return {
    id,
    label: raw.label,
    correctPrintable,
    incorrect,
    nonPrintable,
    allowedNonPrintable,
    severityOverrides,
  };
}

function replaceWithHasIncorrectChar(
  replaceWith: string,
  activeIncorrectIds: string[],
  records: Map<string, RecordDef>,
): boolean {
  for (const char of replaceWith) {
    const cp = char.codePointAt(0);
    if (cp === undefined) continue;
    for (const id of activeIncorrectIds) {
      const record = records.get(id);
      if (!record) continue;
      if (record.kind === 'sequence') {
        if (record.sequence.length === 1 && record.sequence[0] === cp) return true;
        continue;
      }
      if (record.kind === 'codepoints') {
        if (record.codepoints.includes(cp)) return true;
      } else {
        for (const [from, to] of record.ranges) {
          if (cp >= from && cp <= to) return true;
        }
      }
    }
  }
  return false;
}

export { SEVERITIES };
