import { describe, expect, it } from 'vitest';
import { resolveRequiredApprovers } from './codeowners.js';

describe('007 CODEOWNERS approver routing', () => {
  it('applies standard last-matching-rule-wins semantics across changed files', () => {
    const codeowners = `
# Default owners
* @platform-team
/src/auth/** @security-team @lead-alice
*.sql @dba-team
`;
    expect(resolveRequiredApprovers(codeowners, ['src/auth/oidc.ts'])).toEqual([
      '@lead-alice',
      '@security-team',
    ]);
    expect(resolveRequiredApprovers(codeowners, ['src/app.ts', 'migrations/001.sql'])).toEqual([
      '@dba-team',
      '@platform-team',
    ]);
  });
});
