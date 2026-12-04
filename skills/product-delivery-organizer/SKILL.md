---
name: product-delivery-organizer
description: Organize Claude/Codex-generated PRDs, solution docs, structured AI Context, interactive HTML demos, and assets into a validated immutable product requirement package and publish it to aidevos-open (also supports reading review comments/【采纳】 decisions and managing defects).
---

# Product Delivery Organizer Skill (`aidevos-open`)

Use this skill whenever a PM, designer, or engineer wants to package and publish a product requirement (PRD + Solution + AI Context + Interactive HTML Demos + Assets) into `aidevos-open`, inspect review feedback, or pull/log acceptance defects.

## 1. Prerequisites & Auth

- Base URL: `AIDEVOS_URL` (e.g. `http://127.0.0.1:14100` or your enterprise console URL)
- Auth: `Authorization: Bearer $AIDEVOS_TOKEN` (`aid_pat_...` Personal Access Token from `/settings/tokens`)

## 2. Always Read Live Spec First

Before assembling a package, fetch the platform's machine-readable specification:

```bash
curl -sS -H "Authorization: Bearer $AIDEVOS_TOKEN" "$AIDEVOS_URL/api/v1/delivery-spec"
```

## 3. Standard Package Structure

Every requirement package MUST contain:
- `docs/prd.md` (`entryPrdPath`): Full Product Requirements Document (recommended sections: 背景与目标、核心功能范围、边界与异常、验收标准).
- `docs/ai-context.md` (`aiContextPath`, recommended): Structured AI Context readable by both the **AI Context Board** UI and downstream coding agents:

```markdown
# AI Context

## 核心结论
- 一句话说清本次迭代做成什么样，**关键词**加粗
- 最重要的规则或边界

## 功能
### A 功能名
一句话说明这个功能（30 字内）。
- 规则：规则一；规则二
- 不做：明确不做的事
- 验收：可检查的结果一；结果二
- Demo：demo/index.html

## 全局约束
- 所有功能都要遵守的约束

## 待验证
- 尚未确认的事实（标明所属功能）

## 开发
- 业务线：…
- 模块：…
- 涉及仓库：repo-a, repo-b
```

- `docs/solution.md` (optional): Solution / architecture overview.
- `demo/*.html` (`entryDemoPath`, optional): Self-contained interactive HTML prototypes (note: rendered inside a zero-cookie isolated sandbox with `connect-src 'none'`; `localStorage`/`sessionStorage` works automatically via `prototypeStorageShim`).

## 4. Validate Before Upload (Dry-Run)

Always run pre-flight validation to catch hard errors (unsafe paths, >20MB, missing entry files) and inspect auto-fixes/warnings:

```bash
curl -sS -X POST "$AIDEVOS_URL/api/v1/packages/validate" \
  -H "Authorization: Bearer $AIDEVOS_TOKEN" \
  -H "Content-Type: application/json" \
  -d @package.json
```

## 5. Publish Immutable Snapshot (Idempotent + CAS)

Generate a fresh UUID `requestId` per logical submission (reuse the same `requestId` on network retry for safe idempotent replay). On updates, pass `baseSnapshotId` (the current `latestSnapshotId`) to prevent overwriting concurrent edits.

```bash
curl -sS -X POST "$AIDEVOS_URL/api/v1/packages/upload" \
  -H "Authorization: Bearer $AIDEVOS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "productId": "<PRODUCT_UUID>",
    "slug": "checkout-v1-6",
    "title": "多币种结算 v1.6",
    "versionLabel": "v1.6",
    "requestId": "<UUID>",
    "baseSnapshotId": null,
    "changeSummary": "首次发布需求包与交互原型",
    "changeReason": "产品迭代评审",
    "source": "cli",
    "entryPrdPath": "docs/prd.md",
    "entryDemoPath": "demo/index.html",
    "aiContextPath": "docs/ai-context.md",
    "files": [
      { "path": "docs/prd.md", "kind": "prd", "contentUtf8": "# ..." },
      { "path": "docs/ai-context.md", "kind": "prd", "contentUtf8": "# AI Context\n..." },
      { "path": "demo/index.html", "kind": "demo_html", "contentUtf8": "<!doctype html>..." }
    ]
  }'
```

## 6. Pull Review Decisions (`【采纳】`) & Defects for Iteration

- Fetch anti-prompt-injection review context for a snapshot:
  `GET $AIDEVOS_URL/api/v1/requirements/<slug>/snapshots/<snapshotId>/context`
- List open defects for a requirement:
  `GET $AIDEVOS_URL/api/v1/requirements/<slug>/defects`
- Fetch single defect Markdown context for bugfix agents:
  `GET $AIDEVOS_URL/api/v1/requirements/<slug>/defects/<defectId>/context`
