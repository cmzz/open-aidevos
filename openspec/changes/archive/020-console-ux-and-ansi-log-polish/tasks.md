# Tasks: 020-console-ux-and-ansi-log-polish

- [ ] Fix `.badge` styling in `apps/web/src/styles.css` (`white-space: nowrap; flex-shrink: 0;`) so long spec titles never distort status pills.
- [ ] Add `apps/web/src/log-format.ts` exporting `stripAnsiCodes(text: string): string`.
- [ ] Wire `stripAnsiCodes` into Screen 4 verification/review log panels and add one-click `Copy` buttons in Screen 1 (`+ Compile Issue`) and Screen 4 (`HEAD` SHA) in `apps/web/src/App.tsx`.
- [ ] Verify with `pnpm --filter @aidevos-open/web typecheck` and `pnpm --filter @aidevos-open/web build`.
