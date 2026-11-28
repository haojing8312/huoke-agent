# 获客智能体 —— 设计与实施规划
> 目标：一套**本地可运行、不依赖厂商云端**的抖音获客引擎，AI 能力由本地 `codex` / `codebuddy` CLI 提供。
> 起因：对 `阿里山AI获客 3.7.39` 的逆向评估结论为「改造型二开可行、重建型不可行」（见 `../_analysis/二开级别评估.md`）。

版本：`v0.1.0` ｜ 日期：2026-11-23 ｜ 运行环境：Windows / Node 24 / Electron 30.5.1

---

## 1. 目标与非目标

### 1.1 目标

1. **本地闭环**：AI 判定、私信生成、线索评分全部走本地 CLI，无云端 API、无授权票据。
2. **功能对齐**：覆盖原版的获客主链路 —— 账号/会话 → 搜索采集 → 评论/私信触达 → 线索入库 → 监控复访。
3. **可维护**：TypeScript/ESM 分层代码，模块可单测，接口有契约。
4. **可替换**：AI 后端、自动化宿主、存储层都可插拔。

### 1.2 非目标（明确不做）

- 不复刻原版的商业授权体系、云端账号同步、热更新通道。
- 不做多租户 SaaS、不做云端控制面。
- 不分发原版受版权保护的二进制/素材；本工程为独立实现。

### 1.3 合规边界

- 抖音自动化操作需遵守平台规则与当地法律；本工程提供技术框架，使用者的账号行为由使用者负责。
- 默认**限速 + 拟人化节奏 + 单账号并发 1**，避免触发风控。

---

## 2. 从逆向得到的关键事实

| # | 事实 | 对本设计的影响 |
|---|---|---|
| 1 | `shared/` 167 个文件、`renderer/` 95 个文件 **100% 语法可解析** | 抖音 DOM 自动化策略可复用/参考，不必从零试错 |
| 2 | `shared/` 由 preload 用 `require("./shared/xxx")` 直接注入 20 个控制器 | 自动化层是「页面内控制器」模型，宿主只需提供 BrowserView + 通道 |
| 3 | 187 个主进程模块**只有字节码**（6.5 MB） | 宿主必须自建；但宿主逻辑可写得很薄 |
| 4 | 10 个未编译模块含 `dbManager`（174 KB） | **DB schema 可直接还原**（15 表 / 26 DDL） |
| 5 | 入口字节码含 58 个 `./main/*`、`./shared/*` 相对路径 | 模块边界清晰，可据此划分本工程目录 |
| 6 | 云 API 端点在明文层 **0 条** | 云侧契约无法静态还原 → 本工程**自建**本地 API，不试图复刻厂商云 |
| 7 | 授权/票据/设备指纹全在字节码 | 本地版**直接不实现授权**，用本地 entitlements 开关替代 |
| 8 | `codebuddy -p`：11~15s、stdout 干净；`codex exec -m gpt-5.6-sol`：44s、28k tokens/次 | **codebuddy 为首选**，codex 作为高价值任务的备份 |

---

## 3. 总体架构

```
┌──────────────────────────────────────────────────────────────┐
│  UI 层  (Electron Renderer)                                  │
│  看板 / 账号 / 任务 / 线索池 / 私信中心 / 设置               │
└───────────────┬──────────────────────────────────────────────┘
                │ IPC（typed channel）
┌───────────────▼──────────────────────────────────────────────┐
│  主进程 Host  (本工程设计重点)                                │
│  ┌────────────┬────────────┬────────────┬─────────────────┐ │
│  │ 任务编排   │ 账号/会话  │ 代理链路   │ 存储( SQLite )  │ │
│  │ scheduler  │ pool       │ proxy      │ repo            │ │
│  └────────────┴────────────┴────────────┴─────────────────┘ │
└───────┬──────────────────────────────────┬───────────────────┘
        │ BrowserView + preload           │ HTTP (localhost)
┌───────▼──────────────┐        ┌──────────▼───────────────────┐
│ 自动化执行层          │        │  AI 网关 (本阶段已交付)      │
│ preload 控制器        │        │  codebuddy / codex adapter   │
│ 20 个 douyin 控制器   │        │  队列 · 缓存 · 结构化校验    │
└───────┬──────────────┘        └──────────┬───────────────────┘
        │ webContents                     │ spawn
┌───────▼──────────────┐        ┌──────────▼───────────────────┐
│ douyin.com H5         │        │ 本地 CLI: codebuddy / codex  │
└───────────────────────┘        └──────────────────────────────┘
```

**为什么把 AI 做成独立 HTTP 网关而不是直接在主进程里 spawn：**

1. 调试与观测独立（curl 即可验），Web 版/CLI 版都能复用。
2. CLI 调用是**秒级到分钟级**的慢操作，必须队列化；放独立进程可以限并发、限内存。
3. 换后端（codebuddy ↔ codex ↔ 未来本地小模型）只改一处。
4. 主进程重建/崩溃不影响 AI 会话。

---

## 4. 模块划分

```
alishan-local/
├─ bin/
│  ├─ start.mjs        # 启动 AI 网关
│  └─ doctor.mjs       # 环境体检（不消耗额度）
├─ src/
│  ├─ config.mjs       # 配置 + CLI 定位（PATH 扫描，离线）
│  ├─ core.mjs         # 日志 / 并发闸门 / TTL 缓存 / JSON 抽取 / Schema 校验
│  ├─ backends.mjs     # codebuddy、codex 两个适配器
│  ├─ prompts.mjs      # 获客域提示词 + 输出契约（SCHEMAS）
│  └─ server.mjs       # HTTP 网关路由
├─ test/
│  ├─ unit.test.mjs    # 纯函数与基础设施（13 例）
│  └─ live.test.mjs    # 真实 CLI 端到端（5 例）
└─ .aiwork/            # CLI 工作目录（隔离 codebuddy 记忆/会话）
```

后续阶段将新增：

```
├─ src/host/           # Electron 主进程：窗口、BrowserView 生命周期、IPC 路由
├─ src/automation/     # preload 控制器（参考 shared/ 的策略，独立实现）
├─ src/store/          # SQLite 仓储层（schema 见 §6）
├─ src/tasks/          # 任务编排：采集 / 评论 / 私信 / 关注 / 养号
└─ ui/                 # 前端（React + Vite）
```

---

## 5. AI 层设计（本阶段已实现并验证）

### 5.1 后端对比（实测）

| 项 | `codebuddy -p` | `codex exec -m` |
|---|---|---|
| 可用性 | ✅ 开箱可用 | ✅ 需显式指定 `-m gpt-5.6-sol`（默认 `gpt-6.2-sol` 对 ChatGPT 账号不支持） |
| 单次延迟 | **11~15 s** | 44 s |
| token 开销 | 未强制打印 | **28,369 tokens/次**（系统提示很重） |
| 输出形态 | text 模式 stdout 干净 | stdout 带 header/footer → 必须用 `-o <file>` |
| 定位 | **默认后端** | 高价值、低频任务 |

> 结论：默认 `codebuddy`；`codex` 通过 `?backend=codex` 或 `HUOKE_BACKEND=codex` 切换。

### 5.2 调用方式

两者都用 **stdin 传 prompt**（不拼接命令行），彻底规避引号/中文/换行的转义问题：

```js
spawn(process.execPath, [entry, '-p', '--output-format', 'text', '--no-session-persistence'], …)
// stdin ← prompt
```

CLI 真实入口由 `config.mjs` 解析（本机 npm 全局根被重定位到 `F:\worksoftdata\node\node_gobal`，因此用 **PATH 扫描**而非写死 `%APPDATA%\npm`）：

- `node_modules/@tencent-ai/codebuddy-code/bin/codebuddy`
- `node_modules/@openai/codex/bin/codex.js`

可用 `HUOKE_CODEBUDDY_ENTRY` / `HUOKE_CODEX_ENTRY` 覆盖。

### 5.3 稳定性设计

| 机制 | 说明 |
|---|---|
| 并发闸门 | 默认 `HUOKE_AI_CONCURRENCY=2`，避免同时拉起过多 Node 子进程 |
| 超时与杀进程 | 默认 180 s；超时用 `taskkill /T /F` 杀进程树（子进程会再派生子进程） |
| TTL 缓存 | 键 = `backend + model + prompt` 的 sha256；默认 10 min / 500 条，LRU 淘汰 |
| 结构化输出 | 输出骨架由 `SCHEMAS` **自动生成**并写进提示词（要求模型照抄字段名）→ `extractJson()` 容错（围栏/散文/嵌套）→ `pickCandidate()` 拆掉多余包装层 → `validate()` 校验 → 不符则**纠错重试一次**，仍不符报 `SCHEMA_MISMATCH` 并回传模型原文 |
| 失败可诊断 | `CliError` 携带 `backend / exit code / stderr 尾部 / 是否超时` |

### 5.4 HTTP 契约

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 后端可用性、队列深度、缓存命中、累计统计 |
| GET | `/v1/models` | 暴露两个虚拟模型 id |
| POST | `/v1/chat/completions` | **OpenAI 兼容**，现有客户端可直接指向本地 |
| POST | `/api/ai/judge-comment` | 评论意向判定 → `{isLead, intent, confidence, reason, suggestedReply, keywords}` |
| POST | `/api/ai/score-lead` | 主页线索评分 → `{score, tier, reason, tags, nextAction}` |
| POST | `/api/ai/dm-reply` | 私信回复生成 → `{reply, tone, followUp}` |

请求可选 `backend: "codex"` 覆盖后端。

### 5.5 已知限制

- **单次 11 s+**：不适合「每个字实时」场景；设计上按**批次 + 异步队列 + 结果落库**使用。
- codebuddy 会加载一套很大的系统提示（含记忆系统说明），token 成本不可忽略 → 缓存与批处理是必需品。
- CLI 升级可能改变输出格式；`cleanText()` 与 `extractJson()` 已做防御，但仍需回归 `npm run test:live`。

---

## 6. 数据契约（已从 `dbManager` 还原）

15 张表，26 条 DDL。核心：

| 表 | 用途 |
|---|---|
| `accounts` | 抖音账号（含 cookie/指纹/代理/状态） |
| `leads` | 采集到的线索（`account_id`、`captured_at`） |
| `entity_leadgen_tasks` / `entity_leadgen_leads` | 实体获客任务与产出 |
| `monitor_task_cycles` / `monitor_task_matches` / `monitor_task_video_comments` | 监控任务的轮次、命中、评论 |
| `leadgen_task_video_comments` | 采集任务下的评论文本 |
| `processed_videos` | 已处理视频去重 |
| `self_warmup_events` | 养号行为流水 |
| `ai_agents` / `ai_agent_state` | AI 人格与状态 |
| `sys_kv` / `sys_migrations` | 配置与迁移 |
| `monitor_notified_keys` | 通知去重 |

> 实施时以 `../recovered/dist-protected/main/dbManager.js` 为准逐表对齐字段。

---

## 7. 分阶段路线图

| 阶段 | 内容 | 交付物 | 验收标准 | 状态 |
|---|---|---|---|---|
| **P0** | 逆向评估、契约提取 | `_analysis/二开级别评估.md` | 结论有 Evidence 支撑 | ✅ |
| **P1** | AI 网关 | `src/*`、`bin/*`、`test/*` | `doctor` 7/7；单测 13/13；实调 5/5 | ✅ |
| **P2** | 存储层 | `src/store/`（schema 由原版 DDL 生成） | 15 表建表 + 迁移 + 仓储单测 | ✅ 12/12 |
| **P3** | 自动化宿主 | `src/host/main.cjs` | 持久登录态（cookie 落盘）+ 本地控制接口 + 渲染进程诊断 | ✅ 真站已登录 |
| **P4** | 只读采集 | `src/collect/*`、`HttpCollector` | 搜索卡片 + 评论结构化抽取（昵称/正文/时间/IP 分离） | ✅ 已跑通 |
| **P5** | AI 介入 | 管线接入 P1 | 评论判定入库 + 线索落库 + 统计 | ✅ 已跑通（64s/4 条） |
| **P6** | 主动触达 | `src/tasks/touch.mjs`、`src/store/outreach.mjs` | 私信会话打开 + 输入 + 发送；限速/重试/风控熔断/留痕 | 🟡 全链路就绪，真人发送待授权 |
| **P7** | UI 与打包 | `src/ui/dashboard.html` | 单文件看板，网关直接托管 | ✅ 已上线 |
| **P8** | 监控任务 | `src/tasks/monitor.mjs`、`src/store/monitor.mjs` | 轮次化监控：预筛 → AI 判定 → 按用户去重 → 告警去重 → 自动轮询 | ✅ 真机跑通 1 轮 |
| **P9** | 关注 | `src/tasks/follow.mjs` | 关注状态探测 + 批量关注；复用私信的安全边界与留痕 | 🟡 dry-run 验证，真人点击待授权 |
| **P10** | 作品发布 | `src/tasks/publish.mjs` | 发布页探测 + 标题/正文填写 + 带遮挡检测的提交 | 🟡 探测已验证；fill/submit 需先上传素材 |
| **P11** | 养号 | `src/tasks/nurture.mjs`、`src/tasks/nurture-timing.mjs`、`src/store/nurture.mjs` | 浏览 + 点赞/收藏/转发（各 10%）；原版时序公式；暂停守卫；转发走真实分享面板 | ✅ 三个动作真机验证 |

**每一步都必须有可运行的验证命令**，不写不能跑通的代码。

---

## 8. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 抖音 DOM 结构变化 | 采集中断 | 选择器集中在 `src/automation/selectors`，一处可改；加「结构自检」任务 |
| 账号风控 | 封号 | 单账号并发 1、随机延迟、行为分布拟人化；失败即退避 |
| CLI 延迟抖动 | 任务超时 | 队列 + 超时 + 重试；AI 结果落库可续跑 |
| CLI 额度/限流 | 批量任务卡住 | 缓存优先；`codex` 作为备用；失败降级为规则判定 |
| 原版升级导致契约漂移 | 参考失效 | 本工程已与字节码解耦，仅参考 `shared/` 策略 |
| `ELECTRON_RUN_AS_NODE=1` 被全局设置 | Electron 退化成纯 Node，窗口起不来且报错莫名 | **本机已确认该变量为 `1`**：宿主启动前必须显式 `delete process.env.ELECTRON_RUN_AS_NODE`；否则 `electron --version` 返回 `v20.16.0`（Node 版本）而非 `v30.5.1` |

---

## 9. 本阶段（P1）交付清单

- [x] `src/config.mjs` —— 配置 + 离线 CLI 定位（PATH 扫描）
- [x] `src/core.mjs` —— 日志 / 并发闸门 / TTL 缓存 / JSON 抽取 / Schema 校验
- [x] `src/backends.mjs` —— codebuddy、codex 适配器（stdin 传参、超时杀树、输出清洗）
- [x] `src/prompts.mjs` —— 3 个获客域提示词 + 输出契约
- [x] `src/server.mjs` —— 6 个 HTTP 路由（含 OpenAI 兼容）
- [x] `bin/start.mjs` / `bin/doctor.mjs` / `bin/probe.mjs`（提示词探针）
- [x] `test/unit.test.mjs`（13 例）/ `test/live.test.mjs`（5 例）

### 9.1 实施中暴露并修掉的两个真问题

1. **BigInt 混算导致请求永不返回**：`latencySince()` 里写成 `Number(bigint/1e6n) - t0`，Number 减 BigInt 直接抛 `TypeError`。该异常发生在子进程 `close` 回调里，使 Promise 既不 resolve 也不 reject，HTTP 请求挂到 `fetch` 头超时（首轮集成测试因此跑了 13 分钟）。修法：统一按 BigInt 相减再转 ms，并把整个收尾路径包进 try + `safeMs()`。
2. **结构化输出不可靠**：初版只在提示词里用散文描述字段，模型输出缺 `isLead` / `reason` 等字段。修法：改为由 schema **生成 JSON 骨架**写进提示词，并加包装层拆解与一次纠错重试。修复后 `probe.mjs intent`、`probe.mjs score` 均一次通过契约校验。

### 9.2 真站联调阶段（P3/P4）暴露的问题

按「先读原版源码、再动手」的顺序排查，四个问题的根因都落到了实处：

| # | 现象 | 根因 | 修法 |
|---|---|---|---|
| 1 | 全部任务 0 评论，27s 就结束 | 传入 `openIfNeeded: true`，但 `/video/<id>` 页没有 `[data-e2e="video-detail-container"]`，每次都误判「已点开评论图标」→ `continue`，永远走不到抽取 | 详情页不传 `openIfNeeded`；`detailContainer` 补 `[data-e2e="video-detail"]` |
| 2 | 搜索页 0 卡片，URL 变成 `/search/%3F%3F` | PowerShell `Invoke-WebRequest -Body '<含中文>'` 按非 UTF-8 编码，关键字成了 `??` | 测试一律走 Node（`bin/collect-once.mjs` / `bin/task.mjs`），或在脚本里打印关键字的 hex 自证 |
| 3 | 评论正文混入「3月前·浙江 展开2834条回复」 | 用 `innerText` 整段拼接再字符串截断，属于猜测式修补 | 改按原版 `parseDouyinCommentNode` 的契约：**拆成 `author / text / time / ipLocation` 独立字段**，用行级 `META_LINE` 正则分离 |
| 4 | 搜到的视频评论区全是「入股/捐OC」等无关互动 | 关键词「起号」吸引的是同行与玩梗人群 | 换商业意图关键词（如「一件代发」）复测；这属于选词问题，不是程序缺陷 |

原版实现给的两个关键设计，已吸收进本工程：

- **按用户去重而非按评论去重**：`buildEntityUserKey(userUrl, nickname)`，一个用户只产出一条线索。
- **跳过视频作者本人的评论**：`isVideoAuthorComment`，否则作者自评会被当成潜客。

### 9.3 私信触达（P6）的设计取舍

原版 `douyinProfileDmOpen.js` 给出的流程与阈值直接沿用：

- 入口：`[data-e2e="user-info-chat-btn"]`，文本兜底「私信/发私信/聊一聊/发送消息/发消息」
- 编辑器：`[data-e2e="msg-input"]`、`.messageEditor`、`[contenteditable]`、`[role="textbox"]`
- 等待：`PROFILE_DM_OPEN_WAIT_MS = 60s`，最多点 2 次（等「私信加载中」消失）
- **身份校验**：发之前确认会话确实是目标用户，否则宁可失败也不发错人

本工程在此基础上加了三道安全边界：

| 边界 | 做法 | 理由 |
|---|---|---|
| **默认 dry-run** | 不传 `dryRun:false` 就只开到会话/输入框，绝不点发送 | 私信是**不可撤回的对外行为**，默认必须是安全的 |
| **强制 confirm** | `stage=send` 时宿主与编排层双重校验 `confirm:true`，缺一即拒 | 防止脚本参数笔误把测试变成真实群发 |
| **风控熔断** | 命中 `RISK_DETECTED` / `RISK_AFTER_SEND` 立即中止**整批**，不是只跳过当前条 | 继续发只会加重风控，及时停手才能保住账号 |

另外两个实现细节值得记录：

1. `dryRun` 是**代码层不变量**：即使底层 client 谎报 `sent:true`，也只记 `typed/opened`。否则审计记录与限速都会失真（单测里专门覆盖了这一点）。
2. **placeholder 会被误当成已输入文本**：抖音把「发送消息」渲染成真实 DOM 文本，`innerText` 读出来非空。必须对比 `data-placeholder` 后归零，否则「是否输入成功」的判断全部失真。

### 9.4 监控任务（P8）如何复用原版语义

原版 `monitorTaskDetailsStore.js` 把监控拆成三张表，本工程**直接沿用其语义**（表由原版 DDL 生成）：

| 表 | 原版语义 | 本工程用法 |
|---|---|---|
| `monitor_task_matches` | 按**用户**去重，`matched` 标志 + 动作状态 JSON | 一个用户一行，`raw_data` 存 verdict/评论正文/轮次 |
| `monitor_task_cycles` | 每轮一行（round / started_at / ended_at / status） | 严格按轮次记录，支持 `max_rounds` 截止 |
| `monitor_task_video_comments` | 原始抓取留痕 | 记录 success / prefiltered 两类 |

原版把任务定义存在文件（`enc` + 迁移），本工程**增量**加了 `monitor_tasks` 表——这是唯一非还原的表，已在代码注释里标明。

三个关键设计：

1. **预筛先于 AI**：`filter_keywords` 命中不了的评论直接跳过判定。实测一轮 11 条评论里 **8 条被预筛掉**，省下 8 次 AI 调用（约 3 分钟）。
2. **告警去重分两层**：`matched` 按用户去重（跨轮次保留历史命中，不回退）；`monitor_notified_keys` 按「任务+用户+正文」去重，保证同一句话只在第一次命中时告警。
3. **自动轮询默认关闭**：`HUOKE_MONITOR_AUTORUN=1` 才开启，每 60s 检查一次到期任务、串行执行一轮。自动轮询会持续消耗 AI 额度，不能默默打开。

### 9.5 作品发布（P10）从原版学到的四个硬约束

`workPublishDom.js` 是明文模块，逻辑可直接读，因此这一块几乎是把原版的判定契约搬了过来：

| 约束 | 原版依据 | 为什么重要 |
|---|---|---|
| **视频预览的 src 必须是远程 http 地址**才算传完 | `remoteAsset(video.getAttribute('src'))` + `readyState>=1` + `videoWidth>0` | 本地 blob 能播放 ≠ 已上传。只看「有视频元素」会提前点发布 |
| **正文不能直接设 innerText** | `fill` 只做 `selectDescription` 准备选区，正文由宿主原生输入 | Slate 靠 `beforeinput` 才保存真实文案；直接改 DOM 会被编辑器覆盖回空 |
| **提交前做遮挡检测** | `elementFromPoint(中心)` 必须命中按钮本身 | 有弹窗/浮层时点击会落到别处，静默失败 |
| **常驻说明不是进度** | 先 `replace` 掉「点击发布后…请勿关闭页面」再判 `上传中/文件解析中/转码中` | 否则页面永远「在上传」，永远不 ready |

另外两点实现细节：

- 标题输入框用 `placeholder` 精确定位（`添加作品标题` / `填写作品标题，为作品获得更多流量`），赋值必须走**原生 value setter + 派发 input/change**，否则 React 不认。
- 成功判定只认明确回执文案（`发布成功/作品已发布/提交成功/…`），`pending` 一律视为未成功——导航到作品管理页、显示「审核中」都不算。

发布页实测（`node bin/publish.mjs open`）：

```
path=/creator-micro/content/upload
hasLogin=false          ← 创作者中心已登录（共享 .douyin.com 的 cookie）
editReady=false         ← 未上传素材，如实报未就绪
titleReady=false  descriptionReady=false
hasFileInput=true       ← 上传控件存在
uploadReady=false
```

**保守判定是对的**：没有素材时 `uploadReady=false`，`submit` 会被 `NOT_UPLOAD_READY` 拦住，不会出现「传半截就发布」。

### 9.6 由用户反馈暴露的真 bug：`bytedance://` 被交给操作系统

**症状**（用户报告）：电脑持续弹出 Windows 对话框
「Get an app to open this 'bytedance' link / Your PC doesn't have an app that can open this link」。

**根因**：宿主 `main.cjs` 里**完全没有外部协议防护**——没有 `setWindowOpenHandler`、没有 `will-navigate` 守卫、没有权限处理。抖音 PC 页会请求打开自定义协议：

```
[guard] 拦截非 http(s) 导航: bytedance://dispatch_message/
```

Electron 对非 http(s) 的 `window.open` / 导航默认交给操作系统处理，Windows 找不到注册该协议的应用程序，于是弹框。原版正是靠 `configureSessionExternalProtocolGuard` / `attachProtocolGuard` / `installShellOpenExternalGuard` 三处守卫解决同一问题——这解释了为什么这些字符串会出现在它的字节码里。

**修法**：三层防护，只放行 http/https。

| 层 | 位置 | 作用 |
|---|---|---|
| 1 | `web-contents-created` → `setWindowOpenHandler` 返回 `deny` | 页面 `window.open` 任何地址都不创建窗口，也不触发 `shell.openExternal` |
| 2 | `will-navigate` / `will-redirect` / `will-frame-navigate` | 拦掉 `location.href='bytedance://…'` 与重定向 |
| 3 | `navigate()` 内联校验 | 宿主自身也不许把窗口导到非 http(s)，返回 500 |

附带把权限申请全拒（`sensors` / `persistent-storage` 等采集用不到），并禁止挂载 `webview`。

**验证证据**（实测日志）：

```
[guard] 拦截非 http(s) 导航: bytedance://dispatch_message/   ×7
[guard] 拒绝权限申请: sensors / persistent-storage
[guard] 拦截新窗口: bytedance://guard-probe
→ guardProbe 返回 openedNull=true
→ POST /navigate {url:"bytedance://…"} 返回 HTTP 500「拒绝导航到非 http(s) 地址」
```

**教训**：用 Electron 加载第三方站点时，外部协议守卫不是可选项。缺了它，用户会持续看到 OS 级弹窗，而应用侧没有任何报错——这类问题只能靠用户反馈发现。

**下一步（P2）**：落地 SQLite 存储层，用还原的 15 张表建库，并让 AI 判定结果先落到 `leadgen_task_video_comments` + `leads`，形成第一条端到端数据链路。
