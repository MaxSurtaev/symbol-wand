import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildConfig, parseAllowed, parseReplace } from '../../src/core/config';
import {
  classify,
  compileConfig,
  formatAllowedToken,
  formatCodepoint,
  isInvisibleCodepoint,
} from '../../src/core/classify';
import { computeReplacePlan, offsetToPosition } from '../../src/core/replace';
import { matchesAnyGlob } from '../../src/core/glob';
import { Finding, SimpleConfig } from '../../src/core/types';

function loadDefaults(): SimpleConfig {
  const pkg = JSON.parse(readFileSync('package.json', 'utf-8')) as {
    contributes: { configuration: { properties: Record<string, { default: unknown }> } };
  };
  const props = pkg.contributes.configuration.properties;
  const built = buildConfig(props['symbol-wand.allowed']?.default, props['symbol-wand.replace']?.default);
  assert.equal(built.errors.length, 0, JSON.stringify(built.errors));
  return built.config;
}

function custom(textAllowed: number[], rules: Array<{ label: string; codepoints: number[]; replaceWith: string }>): SimpleConfig {
  return {
    allowed: textAllowed.map((cp) => ({ from: cp, to: cp })),
    replace: rules,
  };
}

function cp(value: number): string {
  return String.fromCodePoint(value);
}

test('default settings from package.json are valid', () => {
  const config = loadDefaults();
  assert.ok(config.allowed.length > 0);
  assert.ok(config.replace.some((rule) => rule.label === 'Длинное тире'));
  assert.ok(config.replace.some((rule) => rule.label === 'Короткое тире' && rule.codepoints.includes(8211)));
  assert.equal(config.replace.some((rule) => 'when' in rule), false);
});

test('allowed parsing supports comma lists, ranges and errors', () => {
  const parsed = parseAllowed(['0009,000A,000D', '0020-007E', '2500 - 257F']);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.ranges.length, 5);
  const compiled = compileConfig({ allowed: parsed.ranges, replace: [] });
  assert.equal(compiled.allowed.contains(0x09), true);
  assert.equal(compiled.allowed.contains(0x7e), true);
  assert.equal(compiled.allowed.contains(0x7f), false);
  assert.equal(compiled.allowed.contains(0x2500), true);
  assert.equal(compiled.allowed.contains(0x257f), true);
  assert.equal(compiled.allowed.contains(0x2580), false);

  assert.ok(parseAllowed('not-an-array').errors.some((error) => error.code === 'notArray'));
  assert.ok(parseAllowed([123]).errors.some((error) => error.code === 'invalidAllowedEntry'));
  assert.ok(parseAllowed(['ZZZZ']).errors.some((error) => error.code === 'invalidAllowedToken'));
  assert.ok(parseAllowed(['0080-0020']).errors.some((error) => error.code === 'invalidAllowedToken'));
  assert.ok(parseAllowed(['110000']).errors.some((error) => error.code === 'invalidAllowedToken'));
});

test('replace parsing validates fields and ignores unknown ones', () => {
  const parsed = parseReplace([
    { label: 'Стрелка', codepoints: ['U+2190'], replaceWith: '<-', extra: true },
    { label: 'Тире', codepoints: ['x2014', '0X2013'], replaceWith: '--' },
  ]);
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rules, [
    { label: 'Стрелка', codepoints: [8592], replaceWith: '<-' },
    { label: 'Тире', codepoints: [8212, 8211], replaceWith: '--' },
  ]);

  assert.ok(parseReplace('bad').errors.some((error) => error.code === 'notArray'));
  assert.ok(parseReplace([null]).errors.some((error) => error.code === 'invalidReplaceEntry'));
  assert.ok(parseReplace([{ codepoints: ['U+0001'], replaceWith: 'x' }]).errors.some((error) => error.code === 'missingLabel'));
  assert.ok(parseReplace([{ label: 'a', codepoints: [], replaceWith: 'x' }]).errors.some((error) => error.code === 'invalidCodepoints'));
  assert.ok(parseReplace([{ label: 'a', sequence: [1], replaceWith: 'x' }]).errors.some((error) => error.code === 'invalidCodepoints'));
  assert.ok(parseReplace([{ label: 'a', codepoints: ['U+D800'], replaceWith: 'x' }]).errors.some((error) => error.code === 'invalidCodepoint'));
  assert.ok(parseReplace([{ label: 'a', codepoints: ['U+110000'], replaceWith: 'x' }]).errors.some((error) => error.code === 'invalidCodepoint'));
  assert.ok(parseReplace([{ label: 'a', codepoints: ['ZZZZ'], replaceWith: 'x' }]).errors.some((error) => error.code === 'invalidCodepoint'));
  assert.ok(parseReplace([{ label: 'a', codepoints: [8592], replaceWith: 'x' }]).errors.some((error) => error.code === 'invalidCodepoint'));
  assert.ok(parseReplace([{ label: 'a', codepoints: ['U+0041'], replaceWith: '' }]).errors.some((error) => error.code === 'emptyReplaceWith'));
});

test('codepoints accept hex strings in all documented forms', () => {
  const parsed = parseReplace([
    { label: 'hex', codepoints: ['U+22EF', 'x22ef', '0x22EF', '22EF', 'u+2192'], replaceWith: '-' },
  ]);
  assert.equal(parsed.errors.length, 0);
  assert.deepEqual(parsed.rules[0]?.codepoints, [0x22ef, 0x22ef, 0x22ef, 0x22ef, 0x2192]);
});

test('classification: allowed, replace rules and not-allowed', () => {
  const compiled = compileConfig(loadDefaults());

  const allowedText = `a b\t${cp(0x0430)}${cp(0x2500)}`;
  assert.deepEqual(classify(allowedText, compiled), []);

  const emDash = classify(`a${cp(8212)}b`, compiled);
  assert.equal(emDash.length, 1);
  const dash = emDash[0] as Finding;
  assert.equal(dash.kind, 'replace');
  assert.equal(dash.label, 'Длинное тире');
  assert.equal(dash.replaceWith, '--');
  assert.equal(dash.invisible, false);

  const arrow = classify(cp(8594), compiled)[0] as Finding;
  assert.equal(arrow.kind, 'replace');
  assert.equal(arrow.label, 'Стрелка вправо');

  const zwsp = classify(`a${cp(8203)}b`, compiled)[0] as Finding;
  assert.equal(zwsp.kind, 'not-allowed');
  assert.equal(zwsp.rule, 'not-allowed');
  assert.equal(zwsp.label, null);
  assert.equal(zwsp.invisible, true);
  assert.equal(zwsp.start, 1);
  assert.equal(zwsp.end, 2);

  const nbsp = classify(`a${cp(160)}b`, compiled)[0] as Finding;
  assert.equal(nbsp.kind, 'replace');
  assert.equal(nbsp.label, 'Неразрывный пробел');
  assert.equal(nbsp.invisible, true);

  const emoji = classify(cp(0x1f600), compiled)[0] as Finding;
  assert.equal(emoji.kind, 'not-allowed');
  assert.equal(emoji.invisible, false);
  assert.equal(emoji.start, 0);
  assert.equal(emoji.end, 2);
  assert.equal(formatCodepoint(emoji.codepoint), 'U+1F600');
});

test('mixed-script detection is removed: cyrillic letter in latin word is allowed', () => {
  const compiled = compileConfig(loadDefaults());
  assert.deepEqual(classify(`p${cp(0x0430)}ypal`, compiled), []);
  assert.deepEqual(classify('hello мир', compiled), []);
});

test('allowed list overrides replace rule and file-level allowed merges', () => {
  const defaults = loadDefaults();
  const withArrowAllowed = buildConfig(
    ['0009,000A,000D', '0020-007E', '2190-2193'],
    [
      { label: 'Стрелка вправо', codepoints: ['U+2192'], replaceWith: '->' },
      { label: 'Длинное тире', codepoints: ['U+2014'], replaceWith: '--' },
    ],
  );
  assert.equal(withArrowAllowed.errors.length, 0);
  const compiled = compileConfig(withArrowAllowed.config);
  assert.deepEqual(classify(cp(8594), compiled), []);
  const plan = computeReplacePlan(cp(8594), compiled, 0, 1);
  assert.equal(plan.total, 0);

  const extra = parseAllowed(['200B']);
  const fileConfig = {
    allowed: [...defaults.allowed, ...extra.ranges],
    replace: defaults.replace,
  };
  const fileCompiled = compileConfig(fileConfig);
  assert.deepEqual(classify(`a${cp(8203)}b`, fileCompiled), []);
});

test('invisible detection and hex token formatting', () => {
  assert.equal(isInvisibleCodepoint(0x200b), true);
  assert.equal(isInvisibleCodepoint(0xfeff), true);
  assert.equal(isInvisibleCodepoint(0x20), false);
  assert.equal(isInvisibleCodepoint(0x41), false);
  assert.equal(formatAllowedToken(0x200b), '200B');
});

test('BOM is not allowed by default and is marked invisible', () => {
  const compiled = compileConfig(loadDefaults());
  const findings = classify(`a${cp(65279)}b`, compiled);
  assert.equal(findings.length, 1);
  assert.equal((findings[0] as Finding).kind, 'not-allowed');
  assert.equal((findings[0] as Finding).invisible, true);
});

test('replacement in selection changes only selection', () => {
  const compiled = compileConfig(loadDefaults());
  const text = 'a→b → c';
  const plan = computeReplacePlan(text, compiled, 0, 4);
  assert.equal(plan.before, 'a→b ');
  assert.equal(plan.after, 'a->b ');
  assert.equal(plan.fullAfter, 'a->b → c');
  assert.equal(plan.total, 1);
  assert.equal(plan.counts.find((item) => item.label === 'Стрелка вправо')?.count, 1);
  assert.equal(plan.counts.find((item) => item.label === 'Стрелка влево')?.count, 0);
});

test('en dash from default rule is replaced with ASCII hyphen', () => {
  const compiled = compileConfig(loadDefaults());
  const findings = classify(cp(8211), compiled);
  assert.equal(findings.length, 1);
  assert.equal((findings[0] as Finding).kind, 'replace');
  assert.equal((findings[0] as Finding).label, 'Короткое тире');
  const plan = computeReplacePlan(cp(8211), compiled, 0, 1);
  assert.equal(plan.after, '-');
  assert.equal(plan.total, 1);
});

test('quotes, ellipsis and nbsp are replaced by default rules', () => {
  const compiled = compileConfig(loadDefaults());
  const text = `${cp(171)}a${cp(187)} ${cp(8230)}${cp(160)}`;
  const plan = computeReplacePlan(text, compiled, 0, text.length);
  assert.equal(plan.after, '"a" ... ');
  assert.equal(plan.total, 4);
});

test('one pass without cascade', () => {
  const config = custom([], [
    { label: 'first', codepoints: [88], replaceWith: 'Y' },
    { label: 'second', codepoints: [89], replaceWith: 'Z' },
  ]);
  const compiled = compileConfig(config);
  const first = computeReplacePlan('X', compiled, 0, 1);
  assert.equal(first.after, 'Y');
  assert.equal(first.total, 1);
  const second = computeReplacePlan(first.after, compiled, 0, 1);
  assert.equal(second.after, 'Z');
});

test('untouched suspicious symbols remain and are reported with positions', () => {
  const compiled = compileConfig(loadDefaults());
  const text = `a${cp(8212)}${cp(8203)}b`;
  const plan = computeReplacePlan(text, compiled, 0, text.length);
  assert.equal(plan.after, `a--${cp(8203)}b`);
  assert.equal(plan.total, 1);
  assert.equal(plan.untouched.length, 1);
  const finding = plan.untouched[0] as Finding;
  assert.equal(finding.kind, 'not-allowed');
  const pos = offsetToPosition(plan.fullAfter, finding.start);
  assert.equal(pos.line, 0);
  assert.equal(pos.character, 3);
});

test('CRLF is preserved', () => {
  const compiled = compileConfig(loadDefaults());
  const text = 'one\r\ntwo→\r\nthree';
  const plan = computeReplacePlan(text, compiled, 0, text.length);
  assert.equal(plan.after, 'one\r\ntwo->\r\nthree');
  assert.equal(plan.after.replace(/\r\n/g, '').includes('\n'), false);
});

test('surrogate pairs next to replacement stay intact', () => {
  const compiled = compileConfig(loadDefaults());
  const emoji = cp(0x1f600);
  const text = `${emoji}→${emoji}`;
  const plan = computeReplacePlan(text, compiled, 0, text.length);
  assert.equal(plan.after, `${emoji}->${emoji}`);
  assert.equal([...plan.after].length, 4);
});

test('repeated run does not change text when target is not a source', () => {
  const compiled = compileConfig(loadDefaults());
  const first = computeReplacePlan('→', compiled, 0, 1);
  assert.equal(first.after, '->');
  const second = computeReplacePlan(first.after, compiled, 0, first.after.length);
  assert.equal(second.after, first.after);
  assert.equal(second.total, 0);
});

test('empty replace rules: no replacements and no errors on classify', () => {
  const compiled = compileConfig({ allowed: [{ from: 32, to: 126 }], replace: [] });
  assert.equal(classify('abc', compiled).length, 0);
  const plan = computeReplacePlan('abc', compiled, 0, 3);
  assert.equal(plan.total, 0);
  assert.equal(plan.counts.length, 0);
});

test('glob matching for internal exclusions', () => {
  assert.equal(matchesAnyGlob('a.min.js', ['**/*.min.js']), true);
  assert.equal(matchesAnyGlob('src/a.min.js', ['**/*.min.js']), true);
  assert.equal(matchesAnyGlob('package-lock.json', ['**/package-lock.json']), true);
  assert.equal(matchesAnyGlob('src/main.ts', ['**/*.min.js', '**/*.map']), false);
});
