export type AiContextFeature = {
  id: string;
  heading: string;
  title: string;
  summary: string;
  rules: string[];
  exclusions: string[];
  acceptance: string[];
  demos: string[];
};

export type AiContextBoard = {
  conclusions: string[];
  features: AiContextFeature[];
  constraints: string[];
  pending: string[];
  dev: Array<{ key: string; value: string }>;
};

const FIELDS: Record<string, 'rules' | 'exclusions' | 'acceptance' | 'demos'> = {
  规则: 'rules',
  不做: 'exclusions',
  验收: 'acceptance',
  demo: 'demos',
};
const fieldLine = new RegExp(`^(${Object.keys(FIELDS).join('|')})\\s*[：:]\\s*(.*)$`, 'i');

const splitValues = (value: string) =>
  value
    .split(/[；;]/)
    .map((part) => part.trim())
    .filter(Boolean);

const bullet = (line: string) => /^\s*[-*+]\s+(.*)$/.exec(line)?.[1]?.trim();

export function parseAiContext(markdown: string): AiContextBoard | null {
  const board: AiContextBoard = {
    conclusions: [],
    features: [],
    constraints: [],
    pending: [],
    dev: [],
  };
  let section = '';
  let feature: AiContextFeature | undefined;
  let inFence = false;

  for (const raw of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence;
    if (inFence) continue;
    const h2 = /^##\s+(.+?)\s*#*\s*$/.exec(raw);
    if (h2) {
      section = h2[1]!.trim();
      feature = undefined;
      continue;
    }
    const h3 = /^###\s+(.+?)\s*#*\s*$/.exec(raw);
    if (h3) {
      if (section !== '功能') continue;
      const heading = h3[1]!.trim();
      const labelled = /^([A-Za-z0-9]{1,3})[\s.、:：]+(.+)$/.exec(heading);
      feature = {
        id: labelled ? labelled[1]!.toUpperCase() : String(board.features.length + 1),
        heading,
        title: labelled ? labelled[2]!.trim() : heading,
        summary: '',
        rules: [],
        exclusions: [],
        acceptance: [],
        demos: [],
      };
      board.features.push(feature);
      continue;
    }
    const item = bullet(raw);
    if (section === '功能' && feature) {
      if (item) {
        const field = fieldLine.exec(item);
        if (field) {
          const key = FIELDS[field[1]!.toLowerCase()];
          if (key) feature[key].push(...splitValues(field[2]!));
        } else {
          feature.rules.push(item);
        }
      } else if (raw.trim() && !feature.summary) {
        feature.summary = raw.trim().replace(/^一句话\s*[：:]\s*/, '');
      }
      continue;
    }
    if (!item) continue;
    if (section === '核心结论') board.conclusions.push(item);
    else if (section === '全局约束') board.constraints.push(item);
    else if (section === '待验证') board.pending.push(item);
    else if (section === '开发') {
      const pair = /^([^：:]{1,12})[：:]\s*(.+)$/.exec(item);
      board.dev.push(
        pair ? { key: pair[1]!.trim(), value: pair[2]!.trim() } : { key: '', value: item },
      );
    }
  }
  return board.features.length ? board : null;
}

export const AI_CONTEXT_TEMPLATE = `# AI Context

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
- 业务线：Platform Engineering
- 模块：Multi-Repo Delivery
- 仓库：sample-service, aidevos-open
`;
