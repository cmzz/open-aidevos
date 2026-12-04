# `aidevos-open` Design System & 交互体验规范（Codex × Antigravity Carbon）

> **版本**：v1.0（Draft for Approval）  
> **定位**：`aidevos-open` 全平台（`/inbox`、`/products`、`/plans`、`/specs`、`/runs`、`/settings`、`/prototype`）统一的设计语言、视觉 Token、组件原语与交互契约。  
> **设计哲学**：**Codex Precision × Antigravity Carbon × Linear Ergonomics** — 克制、高信噪比、单色主导、零框中框、键盘优先、编辑级文档排版。

---

## 1. 现状问题根因诊断（为什么之前糟糕）

经过交互设计师、视觉与排版总监、前端架构师三方联合审计，定位出 6 个硬伤：

1. **7 层顶部 Chrome 叠罗汉（吞噬 ~420px 视口）**：`AppShell Topbar` → `页面 H1` → `内联新建表单` → `产品切换条` → `需求标题与 5 按钮操作栏` → `4 个详情 Tab` → `3 个文档子 Tab`，导致 1440×900 视口下核心文档阅读区不足 40%。
2. **幽灵 Token + Light 模式零明度差（惨白塌陷）**：
   - `ProductsPage.tsx` 20+ 处引用了 `var(--surface-card)`，但 `tokens.css` 根本未声明该变量，全部回退为 `transparent`。
   - `[data-theme='light']` 中 `--surface-canvas` 与 `--surface-elevated` 同为 `#ffffff`（明度差 = 0），整屏糊成一片白。
   - Tailwind v4 未声明 `@custom-variant dark`，组件里硬编码的 `dark:*` 与手动切换 `[data-theme]` 彻底脱节。
3. **Markdown 排版彻底失效**：`package.json` 未安装 `@tailwindcss/typography`，导致 `prose prose-sm` 成为死类名；Tailwind v4 Preflight 清空了 `h1–h4` 字号粗细与 `ul/ol` 列表符号，PRD 全部拍平为等大纯文本墙。
4. **4 个实心黑按钮同屏互殴**：`上传需求包`、`保存产品`、`派发跨仓计划`、`发表章节评审` 全用 `bg-zinc-900` 实心黑块，外加浅绿底 `签字确认`，彻底失去视觉焦点。
5. **内联表单暴力推挤布局（CLS 灾难）**：新建产品、上传需求包、在线编辑、备注、警告抽屉全部直接插入文档流，把主工作区硬顶下去 80px–500px。
6. **4 栏强行并排 + 四重滚动条**：Sidebar (`244px`) + 需求列表 (`260px`) + PRD (`~580px`) + 常驻空评审栏 (`320px`)，空评审栏白白吞掉 320px 空间，且页面套了 3 层圆角边框与 4 个独立滚动条。

---

## 2. 视觉语言与 5 层表面 Token 体系（Light / Dark / OLED）

### 2.1 核心色彩预算（90 / 8 / 2 法则）
- **90% 中性阶梯**：底布、侧栏、工作面、描边、文字、普通控件一律无彩色中性阶梯（Paper Studio / Carbon Obsidian / True Black OLED）。
- **8% 唯一品牌色（Indigo）**：仅用于 Focus Ring、超链接、激活指示线与 AI 能力微点缀，**禁止大面积铺底**。
- **2% 状态语义色**：绿（已签字/通过）、琥珀（待确认/警告）、红（阻断/缺陷/破坏性）、青（密码学 Attestation 封签）。优先使用 `6px` 语义圆点或轻 tint 徽标，不与主按钮争面积。

### 2.2 表面层级（Surface Elevation）规范

| 层级 | Token | Light（Paper Studio） | Dark（Carbon Obsidian） | OLED（True Black） | 用途 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **L-1 凹陷槽** | `--surface-recessed` | `#eceef2` | `#080a0d` | `#000000` | 分段控件轨道、代码块、搜索框底 |
| **L0 底布** | `--surface-canvas` | `#f5f6f8`（冷灰纸感） | `#0c0e12` | `#000000` | 页面背景底布（**绝不再用纯白**） |
| **L0.5 侧轨** | `--surface-sidebar` | `#eff1f5` | `#111419` | `#050608` | 全局 Sidebar、Master List Rail |
| **L1 浮起面** | `--surface-elevated` | `#ffffff` + 微投影 | `#161a22` + 顶部 1px 高光 | `#0a0c10` + 16% 描边 | 主阅读纸张、工作卡片、分段激活滑块 |
| **L2 弹层** | `--surface-popover` | `#ffffff` + 深投影 | `#1c212b` | `#10131a` | Modal、Drawer、Dropdown、Command Palette |

> **工程强制**：在 `globals.css` 声明 `@custom-variant dark (&:where([data-theme='dark'], [data-theme='dark'] *, [data-theme='oled'], [data-theme='oled'] *));`，并在 `tokens.css` 统一提供 `--action-primary-bg / --action-primary-fg / --text-body` 与 `--surface-card: var(--surface-elevated)` 兼容别名，**禁止任何业务组件写裸 `bg-zinc-*` 或 `dark:*` 绕过主题系统**。

---

## 3. 按钮层级与「单视口 1 Primary CTA」铁律

> **硬性约束**：任意时刻、任意视口内，**最多只允许出现 1 个实心高对比 `Primary` 按钮**；当 Modal / Drawer 打开时，主焦点转移至弹层 Footer 的确认按钮，背景主按钮视觉让位。

| 级别 | Variant | 视觉定义 | `ProductsPage` 具体映射 |
| :--- | :--- | :--- | :--- |
| **L1 主推进** | `primary` | `var(--action-primary-bg)` / `var(--action-primary-fg)` | **全屏唯一**：未签字时=`签字确认`；已签字时=`派发跨仓计划` |
| **L2 标准操作** | `secondary` | `var(--surface-elevated)` + `1px var(--border-default)` + 微投影 | 顶栏 `上传需求包`、抽屉内 `发表评审`（右对齐紧凑按钮，严禁整宽黑块） |
| **L3 轻辅助** | `ghost` | 透明底 + `hover:var(--surface-hover)` | `新建产品`、`在线编辑`、`复制给 Agent`、`取消` |
| **L4 破坏性** | `danger` / `danger-solid` | 页面内一律轻红 `danger`；仅二次确认 Modal 用 `danger-solid` | 删除评论、归档需求、取消 Run |

---

## 4. 空间布局与信息架构规范（消除 Chrome 叠罗汉）

### 4.1 顶部 Chrome 硬上限：≤ 2 层 / ≤ 88px
- **禁止页面在 `AppShell Topbar (44px)` 下方再画一层重复的 `<h1>页面名</h1>` 大标题条**。
- **Org-Scope 路由**（`/products`、`/plans`、`/inbox`）：Topbar 面包屑不再错误显示单仓 `demo/aidevos-open`，改为 `产品/组织上下文 / 当前模块`。
- **双标准布局模板**（`<main>` 下只允许存在以下两种模板）：
  1. **模板 A：Edge-to-Edge Master-Detail（全出血工作台）** — 用于 `/products`、`/inbox`、`/runs/:runId`
     - 容器：`flex h-full min-h-0 flex-col overflow-hidden`（零外边距、无外层圆角卡片套壳、栏间仅用 **1px `var(--border-subtle)` 发丝分割线**）。
     - **最大 3 栏并发上限**：
       - **L0 全局 Sidebar**（`220px` / 折叠 `52px`，快捷键 `[`）
       - **L1 实体列表 Rail**（`260px` 固定，独立滚动，顶部仅 1 行 `36px` 搜索框 + 1 个 `Filter` Popover 图标）
       - **L2 主工作/阅读画布**（`flex-1 min-w-0`，保证 ≥ 680px；文档区居中限宽 **`max-w-[740px] mx-auto px-10 py-8`**）
       - **L3 右侧上下文 Inspector（`340px`，默认收起！）**：点击评审/目录/属性图标或正文划词时滑出，快捷键 `]` 收起；无评论时绝不默认占屏。
     - **滚动条唯一性**：严禁 `max-h-[580px]` 等局部滚动盒，每栏各自拥有唯一的 `h-full overflow-y-auto`。
  2. **模板 B：Console Page（滚动控制台）** — 用于 `/plans`、`/specs`、`/runs`、`/settings/*`
     - 容器：`mx-auto max-w-[1440px] p-6 space-y-5`，由 `<main>` 承担唯一纵向滚动。

### 4.2 弹层分层决策矩阵（零 Inline Layout-Shifting Form）

| 场景 | 指定容器 | 像素规格 |
| :--- | :--- | :--- |
| **新建产品 / 保存视图 / 二次确认** | Centered **Modal** (`size="sm"`) | 宽 `440px–480px`，遮罩 `backdrop-blur-[2px]`，`Esc` 关闭 |
| **上传需求包 / 在线编辑 Markdown** | Wide **Modal** (`size="xl"`) 或 **Right Drawer** | 宽 `760px–920px`，固定 Header + 滚动 Body + 固定 Footer |
| **章节评审 / 文档目录 / 备注 / 规范化警告** | Collapsible **Right Inspector** | 宽 `340px`，**默认收起**，由图标按钮或正文划词浮条唤起 |
| **产品切换 / 快照切换 / 状态切换 / 列表筛选** | **Popover**（替代原生 `<select>` 与满屏按钮） | 宽 `220px–280px`，支持键盘上下键选择 |

---

## 5. 编辑级 Markdown 排版规范（`.md-editorial`）

不再依赖缺失的 `@tailwindcss/typography`，在 `apps/web/src/styles/markdown.css` 构建原生三主题排版引擎 `.md-editorial`：
- **阅读节奏**：`font-size: 14.5px; line-height: 1.72; max-width: 68ch; color: var(--text-body);`
- **标题阶梯**：`h1` (`1.45em / 650` + 底部发丝线)、`h2` (`1.2em / 600` + `mt 1.75em` + 底部发丝线)、`h3` (`1.05em / 600`)，章节间距一目了然。
- **列表显式恢复**：`ul { list-style-type: disc; padding-left: 1.55em; }`、`ol { list-style-type: decimal; }`、`li::marker { color: var(--text-muted); }`，彻底恢复圆点、编号、缩进与 GFM 任务勾选框。
- **代码、引用与表格**：行内代码 `--surface-recessed` + `1px` 细框；代码块圆角 `8px` 等宽字体；Blockquote 左侧 `2.5px` 强调竖线；GFM 表格带凹槽表头与圆角外框。

---

## 6. 几何纪律与共享原语规范

| 维度 | 统一标尺 |
| :--- | :--- |
| **圆角（同心圆法则）** | `xs: 4px`（Badge/行内代码） / `sm: 6px`（按钮/输入框/分段滑块） / `md: 8px`（卡片/面板/分段轨道） / `lg: 10px`（Modal） |
| **控件高度（同行等高）** | `xs: 24px` / `sm: 28px`（工作区工具栏统一） / `md: 32px`（顶栏与表单统一） |
| **共享 UI 原语** | 业务页**禁止**私写按钮/弹窗样式，统一使用 `components/ui/{Button, Badge, Input, Modal, Drawer, SegmentedControl, UnderlineTabs, InlineBanner, EmptyState}` |
| **代码复杂度护栏** | 单文件超 500 行必须按子域拆分（`ProductsPage` 拆分为顶栏/左轨/详情画布/上传弹窗/编辑弹窗/评审抽屉） |

---

## 7. 批准后的落地执行路线

待你确认本规范后，我们将严格按以下 4 步执行并双主题（Light + Dark）真浏览器截图验收：
1. **底座层**：升级 `tokens.css`（5 层 Surface + Light 纸灰画布 + Carbon 主操作 Token）、`globals.css`（`@custom-variant dark`）、新增 `markdown.css`（`.md-editorial` 编辑级排版），补齐 `Button` / `Modal` / `SegmentedControl` / `UnderlineTabs` 共享原语。
2. **工作台重构**：按 **Edge-to-Edge Master-Detail** 规范彻底重构 `ProductsPage` 与 `DefectsWorkbench`——砍掉 5 层多余 Chrome、所有创建/上传/编辑迁入 Modal、右侧评审 Inspector 默认收起按需滑出、文档区居中 `740px` 黄金行宽 + `.md-editorial` 渲染、严格执行单视口 1 Primary CTA。
3. **全站一致性对齐**：同步修复 `AppShell` Org-Scope 面包屑与 `/inbox`、`/plans` 表面 Token 一致性。
4. **验证与验收**：`pnpm build && pnpm typecheck && pnpm test` 全通过 + Docker 重建 + `ego-browser` 亮色/暗色双主题实测截图验收。
