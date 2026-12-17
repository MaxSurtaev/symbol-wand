import {
  Config,
  Finding,
  ResolvedState,
  RecordDef,
  Severity,
} from './types';
import { resolveState } from './classify';

export { resolveState };
export type { ResolveResult } from './classify';

export type { Finding, RecordDef, Severity, Config, ResolvedState };
