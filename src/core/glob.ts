export function globToRegExp(glob: string): RegExp {
  let out = '^';
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i] as string;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i++;
      }
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      i++;
      continue;
    }
    if (ch === '{') {
      const close = glob.indexOf('}', i);
      if (close !== -1) {
        const options = glob
          .slice(i + 1, close)
          .split(',')
          .map((part) => escapeRegex(part));
        out += `(?:${options.join('|')})`;
        i = close + 1;
        continue;
      }
    }
    out += escapeRegex(ch);
    i++;
  }
  out += '$';
  return new RegExp(out);
}

function escapeRegex(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

export function matchesAnyGlob(path: string, globs: readonly string[]): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
  for (const glob of globs) {
    if (glob.length === 0) continue;
    if (globToRegExp(glob.replace(/\\/g, '/')).test(normalized)) return true;
    if (globToRegExp(glob.replace(/\\/g, '/').replace(/^\*\*\//, '')).test(normalized)) {
      return true;
    }
  }
  return false;
}
