import React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Keyboard, X } from 'lucide-react';
import { useI18n } from '../../lib/i18n';

interface ShortcutRow {
  keys: string[];
  labelZh: string;
  labelEn: string;
}

const NAV_SHORTCUTS: ShortcutRow[] = [
  { keys: ['G', 'I'], labelZh: '跳转到待我处理（Inbox）', labelEn: 'Go to Inbox' },
  { keys: ['G', 'P'], labelZh: '跳转到产品与需求', labelEn: 'Go to Products & Requirements' },
  { keys: ['G', 'L'], labelZh: '跳转到交付计划', labelEn: 'Go to Delivery Plans' },
  { keys: ['G', 'S'], labelZh: '跳转到代码库规范', labelEn: 'Go to Specs' },
  { keys: ['G', 'R'], labelZh: '跳转到执行大厅', labelEn: 'Go to Runs' },
  { keys: ['G', ','], labelZh: '打开系统设置', labelEn: 'Open Settings' },
];

const GLOBAL_SHORTCUTS: ShortcutRow[] = [
  { keys: ['⌘', 'K'], labelZh: '打开全局命令面板', labelEn: 'Open Command Palette' },
  { keys: ['['], labelZh: '收起 / 展开侧边栏', labelEn: 'Toggle Sidebar' },
  { keys: ['?'], labelZh: '打开 / 关闭快捷键速查表', labelEn: 'Toggle Keyboard Shortcuts' },
];

const WORKBENCH_SHORTCUTS: ShortcutRow[] = [
  { keys: ['J', '/', 'K'], labelZh: '需求列表向下 / 向上切换', labelEn: 'Next / Previous Requirement' },
  { keys: ['1', '–', '4'], labelZh: '切换文档 / 原型 / 缺陷 / 历史标签页', labelEn: 'Switch Docs / Demo / Defects / History' },
];

function Kbd({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <kbd className="inline-flex min-w-[22px] items-center justify-center rounded border border-[var(--border-default)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--text-primary)]">
      {children}
    </kbd>
  );
}

export function KeyboardShortcutsModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
}): React.ReactElement {
  const { isZh } = useI18n();

  const renderGroup = (title: string, rows: ShortcutRow[]) => (
    <div className="space-y-1.5">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {title}
      </div>
      <div className="divide-y divide-[var(--border-subtle)] rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)]">
        {rows.map((row) => (
          <div
            key={row.labelEn}
            className="flex items-center justify-between gap-4 px-3 py-2 text-[12.5px]"
          >
            <span className="text-[var(--text-secondary)]">
              {isZh ? row.labelZh : row.labelEn}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {row.keys.map((k, idx) =>
                k === '/' || k === '–' ? (
                  <span key={idx} className="text-[11px] text-[var(--text-muted)]">
                    {k}
                  </span>
                ) : (
                  <Kbd key={idx}>{k}</Kbd>
                ),
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--backdrop-overlay)] backdrop-blur-[2px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[14%] z-50 w-[calc(100vw-2rem)] max-w-[520px] -translate-x-1/2 overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border-default)] bg-[var(--surface-elevated)] shadow-[var(--shadow-popover)] focus:outline-none"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
            <Dialog.Title className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-primary)]">
              <Keyboard className="h-4 w-4 text-[var(--text-muted)]" />
              {isZh ? '键盘快捷键' : 'Keyboard Shortcuts'}
            </Dialog.Title>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-4">
            {renderGroup(isZh ? '全局跳转（按 G 后接字母）' : 'Navigation (G then key)', NAV_SHORTCUTS)}
            {renderGroup(isZh ? '全局操作' : 'Global', GLOBAL_SHORTCUTS)}
            {renderGroup(isZh ? '产品与需求工作台' : 'Products Workbench', WORKBENCH_SHORTCUTS)}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
