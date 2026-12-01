export interface CodeownersRule {
  pattern: string;
  owners: string[];
}

function patternToRegex(pattern: string): RegExp {
  const clean = pattern.trim();
  const anchored = clean.startsWith('/');
  let body = anchored ? clean.slice(1) : clean;
  if (body.endsWith('/')) body += '**';

  let re = anchored ? '^' : '(?:^|/)';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch === '*' && body[i + 1] === '*') {
      if (body[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (ch === '*') {
      re += '[^/]*';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re);
}

export function parseCodeowners(text: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    rules.push({ pattern: parts[0]!, owners: parts.slice(1) });
  }
  return rules;
}

export function resolveRequiredApprovers(
  codeownersText: string,
  changedFiles: readonly string[],
): string[] {
  const rules = parseCodeowners(codeownersText);
  const compiled = rules.map((r) => ({ regex: patternToRegex(r.pattern), owners: r.owners }));
  const required = new Set<string>();

  for (const rawFile of changedFiles) {
    const file = rawFile.replace(/^\/+/, '');
    let matchedOwners: string[] = [];
    for (const rule of compiled) {
      if (rule.regex.test(file)) {
        matchedOwners = rule.owners; // last matching rule wins
      }
    }
    for (const o of matchedOwners) required.add(o);
  }

  return [...required].sort();
}
