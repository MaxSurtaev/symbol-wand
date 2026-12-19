export interface CodepointRange {
  from: number;
  to: number;
}

export interface ReplaceRule {
  label: string;
  codepoints: number[];
  replaceWith: string;
}

export interface SimpleConfig {
  allowed: CodepointRange[];
  replace: ReplaceRule[];
}

export type ConfigErrorCode =
  | 'notArray'
  | 'invalidAllowedEntry'
  | 'invalidAllowedToken'
  | 'invalidReplaceEntry'
  | 'missingLabel'
  | 'invalidCodepoints'
  | 'invalidCodepoint'
  | 'emptyReplaceWith';

export interface ConfigError {
  code: ConfigErrorCode;
  detail?: string;
}

export interface Finding {
  start: number;
  end: number;
  kind: 'replace' | 'not-allowed';
  rule: string;
  label: string | null;
  codepoint: number;
  utf16Length: number;
  replaceWith: string | null;
  invisible: boolean;
}
