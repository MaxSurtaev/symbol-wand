import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseConfig } from '../../src/core/config';
import { classify, resolveState, formatCodepoint } from '../../src/core/classify';
import { computeReplacePlan, offsetToPosition } from '../../src/core/replace';
import { matchesAnyGlob } from '../../src/core/glob';
import { Config, Finding, ResolvedState } from '../../src/core/types';

function loadDefault(): Config {
  const raw: unknown = JSON.parse(readFileSync('config/symbol-wand.default.json', 'utf-8'));
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true, parsed.ok ? '' : JSON.stringify(parsed.errors));
  if (!parsed.ok) throw new Error('unreachable');
  return parsed.config;
}

function resolved(config: Config, profile?: string): ResolvedState {
  return resolveState(config, profile ? { profile } : {}).state;
}

function rules(findings: Finding[]): string[] {
  return findings.map((item) => item.rule);
}

test('default configuration is valid', () => {
  const config = loadDefault();
  assert.equal(config.profiles.has('default'), true);
  assert.equal(config.profiles.has('strict'), true);
  assert.equal(config.warnings.length, 0, JSON.stringify(config.warnings));
});

test('validation rejects broken configurations', () => {
  const base = (): Record<string, any> => ({
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: { ok: { label: 'ok', codepoints: [65] } },
      incorrect: { bad: { label: 'bad', codepoints: [66], replaceWith: 'x' } },
      nonPrintable: { np: { label: 'np', codepoints: [67] } },
    },
    profiles: {
      p: {
        label: 'P',
        correctPrintable: ['ok'],
        incorrect: ['bad'],
        nonPrintable: ['np'],
        allowedNonPrintable: [],
        severityOverrides: {},
      },
    },
  });

  const expectError = (mutate: (raw: Record<string, any>) => void, code: string): void => {
    const raw = base();
    mutate(raw);
    const result = parseConfig(raw);
    assert.equal(result.ok, false, `expected failure ${code}`);
    if (!result.ok) {
      assert.ok(
        result.errors.some((error) => error.code === code),
        `expected ${code}, got ${JSON.stringify(result.errors)}`,
      );
    }
  };

  expectError((raw) => { raw.schemaVersion = 99; }, 'unsupportedSchemaVersion');
  expectError((raw) => { raw.sets.correctPrintable.ok.codepoints = [66]; raw.sets.correctPrintable.bad = { label: 'dup', codepoints: [68] }; }, 'duplicateId');
  expectError((raw) => { raw.defaultProfile = 'missing'; }, 'unknownDefaultProfile');
  expectError((raw) => { raw.profiles.p.incorrect = ['missing']; }, 'unknownProfileReference');
  expectError((raw) => { raw.profiles.p.incorrect = ['np']; }, 'unknownProfileReference');
  expectError((raw) => { raw.profiles.p.allowedNonPrintable = ['bad']; }, 'allowedNonPrintableOutside');
  expectError((raw) => { raw.profiles.p.severityOverrides = { missing: 'error' }; }, 'unknownSeverityOverride');
  expectError((raw) => { delete raw.sets.incorrect.bad.codepoints; }, 'missingSource');
  expectError((raw) => { raw.sets.incorrect.bad.ranges = [[1, 2]]; }, 'multipleSources');
  expectError((raw) => { raw.sets.incorrect.bad.codepoints = [0xd800]; }, 'invalidCodepoint');
  expectError((raw) => { raw.sets.incorrect.bad.codepoints = [0x110000]; }, 'invalidCodepoint');
  expectError((raw) => { delete raw.sets.correctPrintable.ok.codepoints; raw.sets.correctPrintable.ok.ranges = [[10, 5]]; }, 'invalidRange');
  expectError((raw) => { delete raw.sets.correctPrintable.ok.codepoints; raw.sets.correctPrintable.ok.sequence = [1, 2]; }, 'sequenceOutsideIncorrect');
  expectError((raw) => { delete raw.sets.incorrect.bad.codepoints; raw.sets.incorrect.bad.sequence = []; }, 'emptySequence');
  expectError((raw) => { raw.sets.incorrect.bad.replaceWith = ''; }, 'emptyReplaceWith');
  expectError((raw) => { delete raw.sets.incorrect.bad.replaceWith; }, 'missingReplaceWith');
  expectError((raw) => { delete raw.sets.incorrect.bad.label; }, 'missingField');
});

test('validation warnings do not reject the configuration', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: { ok: { label: 'ok', codepoints: [65] } },
      incorrect: {
        w1: { label: 'w1', codepoints: [66], replaceWith: 'x', when: { kind: 'unknown' } },
        w2: { label: 'w2', codepoints: [67], replaceWith: 'x', when: { kind: 'mixedScript', scripts: [] } },
        w3: { label: 'w3', codepoints: [68], replaceWith: 'x' },
      },
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: ['ok'], incorrect: ['w1', 'w2', 'w3'], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.ok(parsed.warnings.some((w) => w.code === 'unknownWhenKind' && w.id === 'w1'));
  assert.ok(parsed.warnings.some((w) => w.code === 'emptyMixedScript' && w.id === 'w2'));
  const state = resolveState(parsed.config, {}).state;
  assert.deepEqual(state.activeIncorrect.map((r) => r.id), ['w3']);
});

test('record not in any profile gives warning', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: { ok: { label: 'ok', codepoints: [65] }, unused: { label: 'u', codepoints: [70] } },
      incorrect: {},
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: ['ok'], incorrect: [], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.ok(parsed.warnings.some((w) => w.code === 'recordNotInProfile' && w.id === 'unused'));
});

test('A1/A2: profile decides whether a symbol is suspicious', () => {
  const config = loadDefault();
  const emDash = 8212;
  const text = `a${String.fromCodePoint(emDash)}b`;
  const strictFindings = classify(text, config, resolved(config, 'strict'));
  assert.deepEqual(rules(strictFindings), ['em-dash']);
  const defaultFindings = classify(text, config, resolved(config, 'default'));
  assert.deepEqual(rules(defaultFindings), []);
});

test('A3/A4: zero-width-space and consecutive findings', () => {
  const config = loadDefault();
  const zwsp = String.fromCodePoint(8203);
  const text = `a${zwsp}${zwsp}b`;
  const findings = classify(text, config, resolved(config));
  assert.deepEqual(rules(findings), ['zero-width-space', 'zero-width-space']);
  assert.equal(findings[0]?.start, 1);
  assert.equal(findings[0]?.end, 2);
  assert.equal(findings[1]?.start, 2);
  assert.equal(findings[1]?.set, 'nonPrintable');
});

test('allowed non-printable and tab are not flagged', () => {
  const config = loadDefault();
  const text = 'a\tb\nc';
  assert.deepEqual(rules(classify(text, config, resolved(config))), []);
});

test('bom is allowed at file start but flagged inside', () => {
  const config = loadDefault();
  const bom = String.fromCodePoint(65279);
  assert.deepEqual(rules(classify(`${bom}abc`, config, resolved(config))), []);
  const inside = classify(`a${bom}bc`, config, resolved(config));
  assert.deepEqual(rules(inside), ['bom']);
  assert.equal(inside[0]?.start, 1);
});

test('A10/A11: mixedScript triggers only inside a mixed word', () => {
  const config = loadDefault();
  const cyrillicA = String.fromCodePoint(1072);
  const mixed = classify(`p${cyrillicA}ypal`, config, resolved(config));
  assert.deepEqual(rules(mixed), ['cyrillic-a-as-latin']);
  assert.equal(mixed[0]?.set, 'incorrect');
  assert.equal(mixed[0]?.replaceWith, 'a');

  const pureLatin = classify('paypal', config, resolved(config));
  assert.deepEqual(rules(pureLatin), []);

  const bilingual = classify('hello мир', config, resolved(config));
  assert.deepEqual(rules(bilingual), []);
});

test('A27: underscore joins word; separate words are independent', () => {
  const config = loadDefault();
  const cyrillicA = String.fromCodePoint(1072);
  const mixed = classify(`p${cyrillicA}ypal_test`, config, resolved(config));
  assert.deepEqual(rules(mixed), ['cyrillic-a-as-latin']);
  const separate = classify(`p${cyrillicA}ypal test`, config, resolved(config));
  assert.deepEqual(rules(separate), ['cyrillic-a-as-latin']);
  const cyrWord = classify('мир paypal', config, resolved(config));
  assert.deepEqual(rules(cyrWord), []);
});

test('A25: out-of-profile symbol warns with codepoint', () => {
  const config = loadDefault();
  const emoji = String.fromCodePoint(0x1f600);
  const findings = classify(`a${emoji}b`, config, resolved(config));
  assert.equal(findings.length, 1);
  const finding = findings[0] as Finding;
  assert.equal(finding.rule, 'out-of-profile');
  assert.equal(finding.set, 'out-of-profile');
  assert.equal(finding.severity, 'warning');
  assert.equal(finding.start, 1);
  assert.equal(finding.end, 3);
  assert.equal(formatCodepoint(finding.codepoint ?? 0), 'U+1F600');
});

test('settings: enabled/disabled and enabled:false', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: {},
      incorrect: {
        off: { label: 'off', codepoints: [66], replaceWith: 'x', enabled: false },
        on: { label: 'on', codepoints: [67], replaceWith: 'y' },
      },
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: [], incorrect: ['off', 'on'], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const config = parsed.config;

  const plain = resolveState(config, {}).state;
  assert.deepEqual(plain.activeIncorrect.map((r) => r.id), ['on']);

  const enabled = resolveState(config, { recordsEnabled: ['off'] }).state;
  assert.deepEqual(enabled.activeIncorrect.map((r) => r.id), ['off', 'on']);

  const disabled = resolveState(config, { recordsEnabled: ['off'], recordsDisabled: ['off'] }).state;
  assert.deepEqual(disabled.activeIncorrect.map((r) => r.id), ['on']);

  const unknown = resolveState(config, { recordsDisabled: ['nope'] });
  assert.ok(unknown.errors.some((e) => e.code === 'unknownRecord' && e.value === 'nope'));

  const badProfile = resolveState(config, { profile: 'missing' });
  assert.ok(badProfile.errors.some((e) => e.code === 'unknownProfile'));
  assert.equal(badProfile.state.profileId, 'p');
});

test('severity priority: settings overrides profile overrides record', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: {},
      incorrect: { a: { label: 'a', codepoints: [66], replaceWith: 'x', severity: 'error' }, b: { label: 'b', codepoints: [67], replaceWith: 'y', severity: 'info' } },
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: [], incorrect: ['a', 'b'], nonPrintable: [], allowedNonPrintable: [], severityOverrides: { a: 'warning' } } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const config = parsed.config;
  const state = resolveState(config, { severityOverrides: { a: 'info' } }).state;
  const findings = classify('BC', config, state);
  assert.equal(findings[0]?.severity, 'info');
  assert.equal(findings[1]?.severity, 'info');
});

test('file-level disabled removes a record for the file only', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: { ascii: { label: 'ascii', ranges: [[32, 126]] } },
      incorrect: { marker: { label: 'marker', codepoints: [8594], replaceWith: 'A' } },
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: ['ascii'], incorrect: ['marker'], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const config = parsed.config;
  const active = resolveState(config, {}).state;
  assert.deepEqual(rules(classify('→', config, active)), ['marker']);
  const disabled = resolveState(config, {}, ['marker']).state;
  assert.deepEqual(rules(classify('→', config, disabled)), ['out-of-profile']);
  const plan = computeReplacePlan('→', config, disabled, 0, 1);
  assert.equal(plan.total, 0);
});

test('A5/A6: replacement scope and replaceWith', () => {
  const config = loadDefault();
  const content = split('a→b → c');
  const strict = resolveState(config, { profile: 'strict' }).state;
  const first = computeReplacePlan(content, config, strict, 0, 4);
  assert.equal(first.before, 'a→b ');
  assert.equal(first.after, 'a->b ');
  assert.equal(first.fullAfter, 'a->b → c');
  assert.equal(first.total, 1);
  assert.equal(first.counts.find((c) => c.id === 'arrow-right')?.count, 1);
  assert.equal(first.counts.find((c) => c.id === 'arrow-left')?.count, 0);

  const quoteText = split('«a»');
  const plan = computeReplacePlan(quoteText, config, strict, 0, quoteText.length);
  assert.equal(plan.total, 2);
  assert.equal(plan.after, '"a"');
});

function split(value: string): string {
  return value;
}

test('A7: one pass without cascade', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: { ascii: { label: 'ascii', ranges: [[32, 126]] } },
      incorrect: {
        first: { label: 'first', codepoints: [88], replaceWith: 'Y' },
        second: { label: 'second', codepoints: [89], replaceWith: 'Z' },
      },
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: ['ascii'], incorrect: ['first', 'second'], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const config = parsed.config;
  const state = resolveState(config, {}).state;
  const plan = computeReplacePlan('X', config, state, 0, 1);
  assert.equal(plan.after, 'Y');
  assert.equal(plan.total, 1);
  const second = computeReplacePlan(plan.after, config, state, 0, 1);
  assert.equal(second.after, 'Z');
});

test('A8: untouched suspicious symbol remains and is listed', () => {
  const config = loadDefault();
  const zwsp = String.fromCodePoint(8203);
  const text = `a${String.fromCodePoint(8212)}${zwsp}b`;
  const strict = resolveState(config, { profile: 'strict' }).state;
  const plan = computeReplacePlan(text, config, strict, 0, text.length);
  assert.equal(plan.after, `a--${zwsp}b`);
  assert.equal(plan.total, 1);
  assert.equal(plan.untouched.length, 1);
  assert.equal(plan.untouched[0]?.rule, 'zero-width-space');
  const pos = offsetToPosition(plan.fullAfter, plan.untouched[0]?.start ?? 0);
  assert.equal(pos.line, 0);
  assert.equal(pos.character, 3);
});

test('A12: CRLF is preserved', () => {
  const config = loadDefault();
  const text = 'one\r\ntwo→\r\nthree';
  const state = resolveState(config, {}).state;
  const plan = computeReplacePlan(text, config, state, 0, text.length);
  assert.equal(plan.after, 'one\r\ntwo->\r\nthree');
  assert.equal(plan.after.includes('\r\n'), true);
  assert.equal(plan.after.replace(/\r\n/g, '').includes('\n'), false);
});

test('A14: surrogate pair next to replacement stays intact', () => {
  const config = loadDefault();
  const emoji = String.fromCodePoint(0x1f600);
  const text = `${emoji}→${emoji}`;
  const state = resolveState(config, {}).state;
  const plan = computeReplacePlan(text, config, state, 0, text.length);
  assert.equal(plan.after, `${emoji}->${emoji}`);
  assert.equal([...plan.after].length, 4);
});

test('A20: repeated run does not change text when target is not a source', () => {
  const config = loadDefault();
  const state = resolveState(config, {}).state;
  const first = computeReplacePlan('→', config, state, 0, 1);
  assert.equal(first.after, '->');
  const second = computeReplacePlan(first.after, config, state, 0, first.after.length);
  assert.equal(second.after, first.after);
  assert.equal(second.total, 0);
});

test('A19: profile without incorrect has no replace candidates', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: { ascii: { label: 'ascii', ranges: [[32, 126]] } },
      incorrect: {},
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: ['ascii'], incorrect: [], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const state = resolveState(parsed.config, {}).state;
  assert.equal(state.replaceCandidates.length, 0);
});

test('A24: sequence record replaces whole sequence and diagnostics cover it', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: { ascii: { label: 'ascii', ranges: [[32, 126]] } },
      incorrect: {
        seq: { label: 'seq', sequence: [46, 46], replaceWith: '.' },
        longest: { label: 'longest', sequence: [46, 46, 46], replaceWith: '...' },
      },
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: ['ascii'], incorrect: ['seq', 'longest'], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const config = parsed.config;
  const state = resolveState(config, {}).state;
  const findings = classify('a...b', config, state);
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.rule, 'longest');
  assert.equal(findings[0]?.start, 1);
  assert.equal(findings[0]?.end, 4);
  const plan = computeReplacePlan('a...b', config, state, 1, 4);
  assert.equal(plan.after, '...');
  assert.equal(plan.fullAfter, 'a...b');
  const plan2 = computeReplacePlan('a..b', config, state, 1, 3);
  assert.equal(plan2.after, '.');
  assert.equal(plan2.fullAfter, 'a.b');
});

test('equal-length overlap uses profile order', () => {
  const raw = {
    schemaVersion: 1,
    defaultProfile: 'p',
    sets: {
      correctPrintable: {},
      incorrect: {
        first: { label: 'first', codepoints: [88], replaceWith: 'A' },
        second: { label: 'second', codepoints: [88], replaceWith: 'B' },
      },
      nonPrintable: {},
    },
    profiles: { p: { label: 'P', correctPrintable: [], incorrect: ['first', 'second'], nonPrintable: [], allowedNonPrintable: [] } },
  };
  const parsed = parseConfig(raw);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const state = resolveState(parsed.config, {}).state;
  const plan = computeReplacePlan('X', parsed.config, state, 0, 1);
  assert.equal(plan.after, 'A');
  assert.equal(plan.counts.find((c) => c.id === 'second')?.count, 0);
});

test('glob matching for files.exclude', () => {
  assert.equal(matchesAnyGlob('a.min.js', ['**/*.min.js']), true);
  assert.equal(matchesAnyGlob('src/a.min.js', ['**/*.min.js']), true);
  assert.equal(matchesAnyGlob('package-lock.json', ['**/package-lock.json']), true);
  assert.equal(matchesAnyGlob('src/main.ts', ['**/*.min.js', '**/*.map']), false);
});
