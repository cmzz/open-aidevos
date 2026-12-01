# Proposal: Multi-CLI Fresh-Context Workers and Cross-Model Adversarial Review

## Why
Long single-session coding chats suffer from context rot, while having the same model family both write and review code leads to blind-spot "self-review fallacy". Enterprise teams also need pluggable support for Claude Code, Codex CLI, OpenCode, and internal CLIs without vendor lock-in.

## What Changes
- Implement stateless Fresh-Context CLI invocation builders & adapters in `packages/coder` for `claude-code`, `codex`, and `opencode` (with strict cross-backend credential stripping and `readOnly` sandbox flags).
- Implement `parseCrossModelReview()` and `evaluateCrossModelGate()` enforcing structured `Blocker / Warning / Nit` findings, Scope Creep detection against OpenSpec `targetPaths`, and implementer ≠ reviewer model-family separation.
- Expose `POST /api/v1/review/evaluate` in Control Plane for structured adversarial review gating.

## Blueprint & Benchmark Heritage
- Inherits cross-backend `coder-bridge` credential stripping from `aidevos`.
- Absorbs **Factory.ai Missions** Fresh-Context Worker isolation, **Tencent LoopForge** multi-CLI & role separation, and **Thoughtworks Radar** Adversarial Verifier Pattern.

## Explicit Non-Goals
- No interactive persistent chat terminals or IDE extensions.

## Target Paths
- `packages/coder/src/`
- `apps/control-plane/src/`
