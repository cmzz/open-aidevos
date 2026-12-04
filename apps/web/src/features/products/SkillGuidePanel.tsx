import React, { useState } from 'react';
import { BookOpen, Check, Copy, KeyRound, Terminal } from 'lucide-react';
import { AI_CONTEXT_TEMPLATE } from './aiContextParser';

export function SkillGuidePanel({ productId }: { productId?: string | null }): React.ReactElement {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:14100';

  const packageTemplate = JSON.stringify(
    {
      productId: productId ?? '<PRODUCT_UUID>',
      slug: 'feature-v1-6',
      title: '需求标题 v1.6',
      versionLabel: 'v1.6',
      requestId: '<UUID_PER_SUBMISSION>',
      baseSnapshotId: null,
      changeSummary: '首次发布需求包与交互原型',
      changeReason: '产品迭代评审',
      source: 'cli',
      entryPrdPath: 'docs/prd.md',
      entryDemoPath: 'demo/index.html',
      aiContextPath: 'docs/ai-context.md',
      files: [
        { path: 'docs/prd.md', kind: 'prd', contentUtf8: '# 1. 背景与目标\n...' },
        { path: 'docs/solution.md', kind: 'prd', contentUtf8: '# 方案说明\n...' },
        { path: 'docs/ai-context.md', kind: 'prd', contentUtf8: '# AI Context\n...' },
        { path: 'demo/index.html', kind: 'demo_html', contentUtf8: '<!doctype html>...' },
      ],
    },
    null,
    2,
  );

  const cliSnippet = `# 1. 读取平台机器规范
curl -sS -H "Authorization: Bearer $AIDEVOS_TOKEN" "${origin}/api/v1/delivery-spec"

# 2. 上传前干跑校验（不落库，返回 errors / fixes / warnings）
curl -sS -X POST "${origin}/api/v1/packages/validate" \\
  -H "Authorization: Bearer $AIDEVOS_TOKEN" \\
  -H "Content-Type: application/json" -d @package.json

# 3. 幂等发布不可变快照（重试复用 requestId；更新传 baseSnapshotId）
curl -sS -X POST "${origin}/api/v1/packages/upload" \\
  -H "Authorization: Bearer $AIDEVOS_TOKEN" \\
  -H "Content-Type: application/json" -d @package.json

# 4. 存量 qlj-product-delivery 需求包无损导入
AIDEVOS_URL="${origin}" AIDEVOS_TOKEN="$AIDEVOS_TOKEN" \\
  node scripts/import-qlj-delivery.mjs "${productId ?? '<PRODUCT_UUID>'}" ./exported-package-dir`;

  async function copy(key: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000);
  }

  return (
    <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
        <div>
          <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text-primary)]">
            <BookOpen className="h-4 w-4 text-[var(--accent-primary)]" />
            Product Delivery Organizer Skill 与接入指南
          </div>
          <p className="mt-1 text-[13px] text-[var(--text-muted)]">
            仓内内置官方 Skill <code className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[12px]">skills/product-delivery-organizer/SKILL.md</code>，兼容 Claude Code / Codex / Cursor / OpenCode / Antigravity。每次提交保存不可变快照，修改自动重置待确认。
          </p>
        </div>
        <a
          href="/settings/tokens"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
        >
          <KeyRound className="h-3.5 w-3.5" />
          前往生成 aid_pat_ 令牌
        </a>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
              <Terminal className="h-3.5 w-3.5" /> CLI / Agent 校验与上传命令
            </span>
            <button
              type="button"
              onClick={() => copy('cli', cliSnippet)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11.5px]"
            >
              {copiedKey === 'cli' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              {copiedKey === 'cli' ? '已复制' : '复制'}
            </button>
          </div>
          <pre className="overflow-auto rounded-lg bg-[var(--surface-canvas)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
            {cliSnippet}
          </pre>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
              结构化 AI Context 模板（自动渲染看板）
            </span>
            <button
              type="button"
              onClick={() => copy('ai', AI_CONTEXT_TEMPLATE)}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11.5px]"
            >
              {copiedKey === 'ai' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
              {copiedKey === 'ai' ? '已复制' : '复制'}
            </button>
          </div>
          <pre className="max-h-[260px] overflow-auto rounded-lg bg-[var(--surface-canvas)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
            {AI_CONTEXT_TEMPLATE}
          </pre>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            标准 JSON 需求包格式（最大 20MB，支持幂等 requestId + 并发锁 baseSnapshotId）
          </span>
          <button
            type="button"
            onClick={() => copy('pkg', packageTemplate)}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11.5px]"
          >
            {copiedKey === 'pkg' ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
            {copiedKey === 'pkg' ? '已复制' : '复制'}
          </button>
        </div>
        <pre className="max-h-[240px] overflow-auto rounded-lg bg-[var(--surface-canvas)] p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
          {packageTemplate}
        </pre>
      </div>
    </div>
  );
}
