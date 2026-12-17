export type Severity = 'info' | 'warning' | 'error';

export type SetName = 'correctPrintable' | 'incorrect' | 'nonPrintable';

export const SET_NAMES: readonly SetName[] = ['correctPrintable', 'incorrect', 'nonPrintable'];

export type When = { kind: 'always' } | { kind: 'mixedScript'; scripts: string[] };

export type RecordSourceKind = 'codepoints' | 'ranges' | 'sequence';

export interface RecordDef {
  id: string;
  set: SetName;
  label: string;
  kind: RecordSourceKind;
  codepoints: number[];
  ranges: Array<[number, number]>;
  sequence: number[];
  severity: Severity;
  enabled: boolean;
  allowAtFileStart: boolean;
  replaceWith?: string;
  when: When;
  ignored: boolean;
}

export interface ProfileDef {
  id: string;
  label: string;
  correctPrintable: string[];
  incorrect: string[];
  nonPrintable: string[];
  allowedNonPrintable: string[];
  severityOverrides: Record<string, Severity>;
}

export interface Config {
  schemaVersion: number;
  defaultProfile: string;
  sets: Record<SetName, RecordDef[]>;
  records: Map<string, RecordDef>;
  profiles: Map<string, ProfileDef>;
  warnings: ConfigWarning[];
}

export type ConfigError = {
  code: string;
  id?: string;
  profile?: string;
  setName?: string;
  detail?: string;
};

export type ConfigWarning =
  | { code: 'recordNotInProfile'; id: string }
  | { code: 'replaceWithIncorrect'; id: string; profile: string }
  | { code: 'unknownWhenKind'; id: string }
  | { code: 'emptyMixedScript'; id: string };

export interface Finding {
  start: number;
  end: number;
  set: SetName | 'out-of-profile';
  recordId: string | null;
  rule: string;
  label: string | null;
  severity: Severity;
  codepoint: number | null;
  utf16Length: number;
  replaceWith: string | null;
  allowAtFileStart: boolean;
}

export interface SettingsOverrides {
  profile?: string;
  recordsEnabled?: string[];
  recordsDisabled?: string[];
  severityOverrides?: Record<string, Severity>;
}

export interface SettingsError {
  code: 'unknownProfile' | 'unknownRecord' | 'invalidSeverity';
  value: string;
}

export interface ResolvedState {
  profileId: string;
  profileLabel: string;
  activeCorrect: RecordDef[];
  activeIncorrect: RecordDef[];
  activeNonPrintable: RecordDef[];
  allowedNonPrintableIds: Set<string>;
  severityOverrides: Record<string, Severity>;
  replaceCandidates: RecordDef[];
}
