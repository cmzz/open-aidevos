# Proposal: OpenSpec Trusted Verification Command Allowlist & Issue Compiler Fixes (Wave 7A-2b)

## Why
Before untrusted GitHub/GitLab/Gitea Issues influence OpenSpec drafting (`030`–`032`), two security and compatibility gaps in `packages/openspec` must be closed:
1. `lintOpenSpec` accepts arbitrary shell strings in `verificationCommands`, which would create a command-injection vector if an AI-authored spec from an untrusted issue emits shell metacharacters or unapproved commands.
2. `compileIssueToOpenSpecDraft` in `packages/openspec/src/issue-compiler.ts` can emit `changeKey` values exceeding 63 characters or containing invalid characters, and emits H2 `## Scenario:` headings that `repo-scanner.ts` (which expects H3 `### Scenario:`) ignores.

## What Changes
- **Trusted `verificationCommands` Validation (`packages/openspec/src/index.ts`)**:
  - Export `validateVerificationCommands(commands: readonly string[], allowedPrefixes?: readonly string[])` returning `{ valid: boolean; violations: Array<{ command: string; reason: string }> }`.
  - Reject any command containing shell metacharacters / command chaining (`;`, `&&`, `||`, `|`, backtick, `$(`, `>`, `<`, newline).
  - When `allowedPrefixes` is provided and non-empty, reject any command that does not match an allowed command prefix (trimmed exact match or prefix followed by whitespace).
  - Wire optional `allowedVerificationCommandPrefixes?: readonly string[]` into `lintOpenSpec` (preserving backwards-compatible signature when omitted, while always flagging shell metacharacters as lint issues).
- **Issue Compiler Fixes (`packages/openspec/src/issue-compiler.ts`)**:
  - Enforce canonical lowercase slug `changeKey` (`^[a-z0-9][a-z0-9-]*$`, length `<= 63`, trimmed trailing hyphens).
  - Emit H3 `### Scenario:` headings recognized by `scanOpenSpecChangesFromDir` in `repo-scanner.ts`.
- **Unit Tests (`packages/openspec/src/`)**:
  - Add unit tests covering `validateVerificationCommands` (shell metacharacters, allowlist enforcement, safe commands), `lintOpenSpec` integration, and `compileIssueToOpenSpecDraft` round-trip compatibility with `scanOpenSpecChangesFromDir`.

## Target Paths
- `packages/openspec/src/`

## Acceptance Criteria
- `validateVerificationCommands` fails closed on shell metacharacters and disallowed command prefixes.
- `compileIssueToOpenSpecDraft` always produces a valid lowercase slug `changeKey` (`<= 63` chars) and H3 `### Scenario:` headings discovered cleanly by `scanOpenSpecChangesFromDir`.
- All tests in `packages/openspec` pass cleanly.

## Verification Commands
- `pnpm --filter @aidevos-open/contracts build`
- `pnpm --filter @aidevos-open/openspec build`
- `pnpm --filter @aidevos-open/openspec typecheck`
- `pnpm --filter @aidevos-open/openspec test`
