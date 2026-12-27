# Repomix Task Context

[English](README.md) | 简体中文

Repomix Task Context 是基于 [Repomix](https://github.com/yamadashy/repomix) 的独立开源二次开发项目，采用 MIT 许可证。它面向 AI 辅助编程场景，按照具体任务检索代码上下文，并在指定的 Token 预算内返回相关代码片段。

本仓库不是官方 Repomix 发行版，与其官方 npm 软件包或网站无隶属关系。检索过程只读，不会修改源代码、生成补丁或自动修复缺陷。

## 目录

- [项目背景](#项目背景)
- [核心功能](#核心功能)
- [环境要求与安装](#环境要求与安装)
- [命令行用法](#命令行用法)
- [六种检索模式](#六种检索模式)
- [可选本地向量配置](#可选本地向量配置)
- [Token 预算计算](#token-预算计算)
- [MCP 服务](#mcp-服务)
- [架构与数据流](#架构与数据流)
- [测试与验证](#测试与验证)
- [限制与安全注意事项](#限制与安全注意事项)
- [参与贡献](#参与贡献)
- [许可证与署名](#许可证与署名)

## 项目背景

原版 Repomix 能将整个代码仓库打包为便于 AI 阅读的文件。然而，当仓库规模较大时，直接将全部文件交给模型可能浪费 Token、引入无关信息，甚至超出模型上下文窗口。

处理具体缺陷、异常堆栈或功能变更时，开发者通常只需要少量相关文件、完整的函数声明及其相邻的辅助函数。Repomix Task Context 根据任务描述对本地源代码排序，选取聚焦的代码片段，并将结果打包为一个符合调用者指定的 `o200k_base` Token 预算的 JSON 数组。

### 适用场景

- 定位缺陷、分析堆栈及阅读特定代码。
- 通过本地 CLI 或 MCP 服务向 AI 助手提供结构化、有预算限制的代码上下文。
- 探索 JavaScript / TypeScript 声明边界、私有方法（例如 `#method`）及两跳以内的本地调用关系。

### 不适用场景

- 自动修复代码或执行重构；检索只读，不会修改文件。
- 要求逐个检查全部文件的全仓库审计、迁移或合规检查。
- 未通过 `--root` 或 MCP 的 `directory` 缩小范围的大型 monorepo 全量检索。
- 将内置安全过滤当成绝对可靠的密钥泄露防护机制。

## 核心功能

- **按预算检索**：在调用者指定的 `o200k_base` Token 上限内，将排序后的代码片段及 JSON 元数据一起打包。
- **六种 CLI 检索模式**：`keyword`、`bm25`、`linked`、`structured`、`trace`、`semantic`；MCP 工具提供后四种。
- **JS/TS 结构与调用感知**：保留显式指定的符号名，优先选取完整声明，依据证据区分同名声明，匹配唯一的私有方法（`#method`），并追踪两跳以内的本地调用及函数实参。
- **可选本地 CPU 向量检索**：`semantic` 模式支持使用本地 ONNX 模型融合向量与词法排序，可传入调用者提供的英文翻译，不自动翻译。
- **只读源代码加载**：遵循 Repomix 默认配置、忽略规则、文件规模限制和安全过滤规则，不执行目标仓库提供的 JavaScript、Git 钩子或输入处理器。
- **CLI 和沙箱 MCP 集成**：终端入口为 `scripts/task-context/select.mjs`，独立二开版本的 MCP 工具名为 `select_task_context`。

## 环境要求与安装

要求 Node.js `>=22.0.0` 和 npm（详见 `package.json`）。

注意：本项目的 `package.json` 设置了 `"private": true`，尚未作为独立 npm 软件包发布。请从本仓库源代码构建；直接执行 `npx repomix` 安装的是上游官方版本，不包含本仓库新增的任务检索功能。

```sh
git clone https://github.com/ningningzuom/repomix-task-context.git
cd repomix-task-context
npm ci
npm run build
```

`npm run build` 将 TypeScript 编译到 `lib/`（含 `lib/index.js`）。`scripts/task-context/select.mjs` 和 `bin/repomix.cjs` 均依赖构建产物。

## 命令行用法

请在本仓库根目录下执行。以下使用单行命令，适用于 PowerShell 和常见 POSIX Shell。

### 示例

**1. 默认 linked 模式：根据异常位置和任务检索上下文**

```sh
node scripts/task-context/select.mjs --root . --task "src/core/taskContext/bundle.ts:50 token counter throws on zero" --budget 4096
```

**2. trace 模式：追踪声明与本地调用，只输出元数据**

```sh
node scripts/task-context/select.mjs --root src/core/taskContext --task "completeDeclaration borrows tokens for truncated helpers" --mode trace --budget 3072 --summary
```

**3. semantic 模式：中文任务、英文翻译及符号提示**

```sh
node scripts/task-context/select.mjs --root . --task "解析器如何处理嵌套的私有方法" --translation "how the parser handles nested private methods" --symbol parseDefinitions --mode semantic --budget 2304
```

**4. semantic 模式：启用可选的本地 CPU 向量检索**（需先完成后文配置）

```sh
node scripts/task-context/select.mjs --root . --task "find where secret filtering removes suspicious files" --mode semantic --vectors --budget 2304
```

也可将范围限定在相关模块，快速查看不含源码的检索摘要：

```sh
node scripts/task-context/select.mjs --root src/core/taskContext --task "select relevant code declarations" --mode semantic --budget 2304 --summary
```

### 参数与默认值

| 参数 | 简写 | 类型 | 默认值 | 约束与说明 |
| --- | --- | --- | --- | --- |
| `--task` | `-t` | `string` | 必填 | 1–2000 字符；包含 `path:line` 可优先定位堆栈位置。支持将以 `-` 开头且包含空白字符的错误文本作为单个参数。 |
| `--root` | 无 | `string` | `.` | 扫描根目录。 |
| `--budget` | 无 | `integer` | `4096` | `o200k_base` Token 预算，CLI 范围为 1–64000。 |
| `--limit` | 无 | `integer` | `8` | 最多选取 1–30 个文件。 |
| `--mode` | 无 | `string` | `linked` | `keyword`、`bm25`、`linked`、`structured`、`trace`、`semantic`。 |
| `--summary` | 无 | `boolean` | `false` | 输出不含代码片段的 JSON 元数据。 |
| `--translation` | 无 | `string` | 无 | 仅 `semantic` 模式支持；调用者提供的英文翻译，1–2000 字符。 |
| `--symbol` | 无 | `string` | 无 | 仅 `semantic` 模式支持；最多重复 5 次，ASCII JS/TS 标识符，1–80 字符，可含前导 `#`。 |
| `--vectors` | 无 | `boolean` | `false` | 仅 `semantic` 模式支持；启用本地 CPU 向量排序。 |

非 `semantic` 模式下传入 `--translation`、`--symbol` 或 `--vectors` 会报错。

### 输出格式

- **默认输出**：向 `stderr` 写入 `<tokens> / <budget> tokens, <count> files`，向 `stdout` 写入序列化的代码片段 JSON 数组（没有匹配或无法在预算内选取时为空输出）。每项包含 `path`、`start`、`end`、`lines`、`matches`（最多 8 个匹配词）、`code`，以及可选的 `via`、`line`、`symbol`、`related`。`related` 为同一文件内另一段不重叠的范围，含 `{ start, end, code }`。
- **`--summary` 输出**：通过 `scripts/task-context/metadata.mjs` 向 `stdout` 写入格式化 JSON，不包含源代码。字段包括 `tokens`、`candidates`、`selected`（文件范围、`matches`、`via`、`line`、`symbol` 及仅含起止行的 `related`）、`links`（当模式或策略为 `trace` 时）、`strategy`、`acceptedSymbol`、`translation` 和 `evidence`。摘要仍可能暴露文件路径、匹配词及调用者提供的翻译，分享前应检查内容。

## 六种检索模式

| 模式 | 排序与片段选择 | 预算分配 |
| --- | --- | --- |
| `keyword` | 分词并按查询词与文件词语的直接重合程度评分（`rank.ts`）。 | 固定每文件份额 |
| `bm25` | 结合词频、逆文档频率和文件名加权进行排序（`rank.ts`）。 | 固定每文件份额 |
| `linked` | 在词法/BM25 基础上提升相邻和关联候选文件的排名，记录来源文件 `via`，优先处理明确的 `path:line` 堆栈位置。 | 固定每文件份额 |
| `structured` | 解析 JS/TS 声明（`structured.ts`），保留明确的符号名，优先返回完整匹配声明，而非任意行窗口。 | 自适应，重新分配小文件未用完的预算 |
| `trace` | 在 `structured` 基础上追踪最多两跳的本地调用与函数实参（`trace.ts`），在 `links` 中记录可见关系，并补全预算内的相关声明和辅助函数（`borrow.ts`）。 | 自适应、周边上下文、借用预算补全 |
| `semantic` | 组合自然语言任务、可选的英文 `translation`、最多 5 个 JS/TS `symbols` 提示和可选本地向量（`semantic.ts`）。 | 回退至 trace，或融合向量与词法检索并提取周边上下文 |

### semantic 模式的处理流程

1. **高置信度直接匹配**：若任务含独立符号名、堆栈位置、私有 `#name` 或标识符形态词语，先执行 `trace`。若匹配的符号或堆栈行确实出现在结果中，直接返回（`strategy: "trace"`）。
2. **调用者提供的符号提示**：按照调用顺序尝试候选 `symbols`，先匹配精确名称，再检查已验证的唯一私有 `#name` 别名。每个提示须在主片段中包含完整声明。未启用向量时，`suggestion.ts` 会根据 `task` 和 `translation` 检查词法证据，防止猜测的同名符号挤占真正相关代码。
3. **未启用向量时回退**：使用任务描述和可选英文翻译执行 `trace`（`strategy: "trace"`）。
4. **向量融合排序（`--vectors`）**：本地编码仓库文件与 `translation || task`，通过倒数排名融合（RRF）结合语义向量排名、原始任务与翻译的 `linked` 词法排名，避免直接混合不同量纲的分数；对实现与测试的关联候选进行一跳加权，在精确多词匹配行或最优滑动窗口处定位片段，并记录每文件证据 `semanticRank`、`lexicalRank`、`translationRank`、`matchLine`、`passageLine`。

## 可选本地向量配置

向量检索默认关闭，仅在本地 CPU 上运行。检索器不会自动下载模型。若要启用 CLI `--vectors` 或 MCP 中的 `vectors: true`，请单独安装依赖并执行一次显式下载：

```sh
npm ci --prefix scripts/task-context/semantic --ignore-scripts
node scripts/task-context/semantic/setup.mjs
```

`setup.mjs` 会从 Hugging Face 下载固定版本的 `Xenova/multilingual-e5-small` ONNX 模型文件，校验 SHA 哈希后写入本地。运行期间不会自动翻译；用非英文描述检索代码时，可通过 CLI `--translation` 或 MCP `translation` 提供英文表达。

进程内的代码段向量采用 SHA-256 摘要进行缓存（最多 24,000 项）；不缓存查询，不将仓库文本写入磁盘，新进程从空缓存开始。未完成配置便启用 `--vectors` 时会返回 `ERR_TASK_MODEL_UNAVAILABLE`。

## Token 预算计算

`src/core/taskContext/bundle.ts` 使用 `TokenCounter('o200k_base')` 进行计数。

预算覆盖返回给调用端的**整个序列化 JSON 数组**，包括括号、逗号、引号、文件路径、行号及 `matches`、`via`、`symbol`、`related` 和代码文本。

追加片段后若超出 `budget`，`bundle.ts` 会依据实际序列化字符串重新调整片段，避免 JSON 标点处的 Token 边界造成超限。此预算仅衡量返回的证据包，不是大模型完整系统提示、对话历史、回答 Token 或实际计费额度。

## MCP 服务

通过本项目本地构建产物启动 MCP 服务时，传入 `--mcp` 和 `--sandbox` 即可使用 `select_task_context`。通用启动方式见[上游 MCP 服务文档](website/client/src/en/guide/mcp-server.md)。

**重要**：`npx repomix --mcp` 会启动上游官方软件包，而不是本项目。使用本项目的 MCP 扩展时，应直接指向本仓库已构建的可执行入口：

```sh
node /absolute/path/to/repomix-task-context/bin/repomix.cjs --mcp --sandbox /absolute/path/to/project
```

将示例中的绝对路径替换为实际仓库和待检索项目路径。Windows 用户在 JSON 配置中可使用正斜杠路径或正确转义反斜杠。

### MCP 客户端配置示例

将命令与各个启动参数分别写入 JSON：

```json
{
  "mcpServers": {
    "repomix-task-context": {
      "command": "node",
      "args": [
        "/absolute/path/to/repomix-task-context/bin/repomix.cjs",
        "--mcp",
        "--sandbox",
        "/absolute/path/to/project"
      ]
    }
  }
}
```

### select_task_context 输入参数

工具定义位于 `src/mcp/tools/selectTaskContextTool.ts`，带有 `readOnlyHint: true`、`destructiveHint: false`、`idempotentHint: true`、`openWorldHint: false` 注解。

| 字段 | 类型 | 默认值 | 约束与说明 |
| --- | --- | --- | --- |
| `directory` | `string` | `"."` | 相对于 `--sandbox` 根目录的路径，拒绝越界路径。 |
| `task` | `string` | 必填 | 去除首尾空白后 1–2000 字符；支持 `path:line` 堆栈定位。 |
| `budget` | `integer` | `4096` | 128–64000（返回 JSON 证据包的 `o200k_base` Token）。 |
| `limit` | `integer` | `8` | 1–30 个文件。 |
| `mode` | `enum` | `"linked"` | `linked`、`structured`、`trace`、`semantic`；MCP 有意不提供 `keyword` 和 `bm25`。 |
| `translation` | `string` | 可选 | 仅 `semantic` 模式支持；调用者提供 1–2000 字符英文翻译，不自动翻译。 |
| `symbols` | `string[]` | 可选 | 仅 `semantic` 模式支持；最多 5 个 ASCII JS/TS 标识符，匹配 `^(?=.{1,80}$)#?[a-zA-Z_$][a-zA-Z0-9_$]*$`。 |
| `vectors` | `boolean` | `false` | 仅 `semantic` 模式支持；需要先配置本地向量模型。 |

工具以单个文本内容块返回代码片段 JSON 数组；无匹配或无法放入预算时返回 `"[]"`。

### 工具调用示例

```json
{
  "directory": "src/core/taskContext",
  "task": "disambiguate same-name declarations when a symbol hint is guessed",
  "mode": "semantic",
  "symbols": ["createSuggestion"],
  "budget": 3072,
  "limit": 6
}
```

## 架构与数据流

### 核心模块

| 模块 | 职责 |
| --- | --- |
| `src/core/taskContext/local.ts` | `loadSources` 根据 Repomix 默认配置及忽略文件收集源代码，排除以点开头的路径成分，限制单文件 256 KiB、文件数量 10,000 及总大小 64 MiB；通过 `runSecurityCheck` 过滤可疑文件。`selectLocalContext` 分派检索模式。 |
| `src/core/taskContext/rank.ts` | 分词、查询词提取、`keyword` / `bm25` / `linked` 排序、堆栈位置优先及相邻文件加权。 |
| `src/core/taskContext/structured.ts`、`definitions.ts`、`definitionLookup.ts` | JS/TS 声明解析、查找、显式符号名保留与完整声明优先。 |
| `src/core/taskContext/trace.ts` | 追踪最多两跳的本地调用与函数实参，计算已选片段中的 `visibleLinks`。 |
| `src/core/taskContext/borrow.ts` | 可选的后处理 `completeDeclaration`，重新分配预算以补全相关声明与辅助函数。 |
| `src/core/taskContext/suggestion.ts` | 检查同名声明的证据，避免弱符号提示覆盖更强的词法相关性。 |
| `src/core/taskContext/semantic.ts`、`embeddings.ts`、`passages.ts` | 自然语言检索编排、可选本地 ONNX 向量及 SHA-256 LRU 缓存、倒数排名融合、关联加权与滑动片段定位。 |
| `src/core/taskContext/bundle.ts` | `o200k_base` Token 计数、主片段与关联片段窗口选择、固定/自适应/周边上下文分配、序列化 JSON 预算重新调整。 |
| `scripts/task-context/select.mjs`、`metadata.mjs` | CLI 封装与不含源码的 `--summary` 序列化。 |
| `src/mcp/tools/selectTaskContextTool.ts` | 沙箱 MCP 封装及 Zod 参数校验。 |

`loadSources` 支持常见源码扩展名：`.js`、`.jsx`、`.ts`、`.tsx`、`.mjs`、`.cjs`、`.mts`、`.cts`、`.vue`、`.svelte`、`.py`、`.rs`、`.go`、`.java`、`.kt`、`.rb`、`.php`、`.c`、`.h`、`.cpp`、`.cs`、`.sh`、`.sql`、`.css`、`.scss`、`.html`、`.swift`、`.dart`。其中声明解析与调用追踪等结构化能力主要面向 JS/TS，并不意味着所有语言拥有同样的结构化检索支持。

### 数据流示意

```text
CLI（scripts/task-context/select.mjs）
或 MCP（selectTaskContextTool.ts + 沙箱校验）
       |
       v
selectLocalContext（local.ts）
  |-- loadSources：配置、忽略规则、扩展名与路径过滤
  |                -> 文件数量及体积限制
  |                -> runSecurityCheck 安全过滤
  |-- createCounter：TokenCounter('o200k_base')
       |
       +--> keyword / bm25 / linked -> rank.ts
       |
       +--> structured / trace -----> structured.ts + definitions.ts
       |                                + trace.ts（最多两跳）
       |
       +--> semantic ----------------> semantic.ts + suggestion.ts
                                        |-- trace / 符号提示
                                        +-- 可选 embeddings.ts + passages.ts
       |
       v
bundle.ts（packCandidates）
  |-- 主片段及关联片段
  |-- 序列化 JSON 精确 Token 预算调整
  +-- borrow.ts（预算内补全声明）
       |
       v
JSON 代码片段数组（stdout / MCP 文本）
或不含源代码的 JSON 摘要（--summary）
```

## 测试与验证

完成构建后执行：

```sh
npm test -- --run
```

Windows 或资源有限的设备可以限制测试并发：

```sh
npm test -- --run --maxWorkers=4
```

本次公开快照的验证结果：

- 构建与 CLI 冒烟测试通过。例如在本仓库运行 `--mode semantic --budget 2304` 的示例，返回 8 个文件，共 2294 / 2304 Tokens。此结果仅说明功能正常，不是检索效果的基准测试结论。
- 152 项任务上下文及 MCP 工具专项测试通过；已实际启动沙箱 MCP 服务并通过 `select_task_context` 工具调用返回 4 个代码片段。
- 在 Windows 环境重新执行脱敏后的全量测试：2,694 项通过，33 项跳过。上游 4 个含凭证形态测试样例的文件未纳入公开快照。

当前项目**不宣称已验证具有普遍性的缺陷自动修复成功率**。私有评估数据集、模型回答日志及未发布研究原型均不包含在公开仓库中。

## 限制与安全注意事项

- **召回不完整**：基于启发式的词法、AST 和向量检索可能漏掉相关代码，尤其是没有 JS/TS 声明解析支持的语言、动态分派场景或两跳以外的调用关系。
- **检索范围与资源成本**：过宽的 `--root` 或 `directory` 会增加扫描、解析及可选 CPU 向量编码延迟，并可能达到 10,000 文件或 64 MiB 上限。建议限定在相关模块或子目录。
- **预算含义**：严格 Token 上限约束的是返回的 JSON 证据包，而非大模型完整上下文或费用。
- **密钥过滤仅为尽力而为**：`runSecurityCheck` 会过滤被标记的文件，但不能保证完全阻止密钥或敏感字面量泄露。
- **不可信源代码**：仓库源码和注释可能含任意或恶意文本，包括提示词注入。应将检索片段视为不可信数据，而非可执行指令。
- **只读执行边界**：针对任务检索，`loadSources` 遵循 Repomix 默认配置与忽略规则，不执行目标仓库提供的 JavaScript、Git 钩子或输入处理器。

## 参与贡献

欢迎在 [GitHub 仓库](https://github.com/ningningzuom/repomix-task-context) 提交缺陷报告、测试用例和针对性的 Pull Request。提交前请运行 `npm run build` 和 `npm test -- --run`（Windows 可加 `--maxWorkers=4`），避免提交私有数据集、日志及凭证。

## 许可证与署名

本项目采用 MIT 许可证，详见 [LICENSE](LICENSE)。

**上游项目：** [Repomix](https://github.com/yamadashy/repomix)，由 Kazuki Yamada（[@yamadashy](https://github.com/yamadashy)）及贡献者创建和维护。上游版权声明和 MIT 许可证完整保留。

**独立二开项目：** [Repomix Task Context](https://github.com/ningningzuom/repomix-task-context)，由 [@ningningzuom](https://github.com/ningningzuom) 维护。面向任务的代码检索扩展为独立开发，本仓库不隶属于上游官方 Repomix 项目，也不代表其认可或维护。
