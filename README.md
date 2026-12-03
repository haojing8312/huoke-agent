# 获客智能体

本地化抖音获客引擎。AI 能力由**本机** `codex` / `codebuddy` CLI 提供，不走任何厂商云端接口、不需要授权票据。

当前版本 `v0.1.0` 已覆盖：本地 AI 网关、SQLite 存储、Electron 抖音宿主、真站采集、评论意向判定、线索库、看板控制台、监控轮询、私信/关注/发布三个对外动作（含安全边界）。完整路线图见 [DESIGN.md](./DESIGN.md)。

---

## 界面（React + Ant Design）

前端在 `web/`，技术栈对齐原版：**React 18 + Ant Design 5 + react-router**，深色主题，左侧导航。

### 构建与运行

```bash
npm run web:install   # 首次：安装前端依赖
npm run web:build     # 构建到 web/dist（网关直接托管）
npm start             # 仅启动网关（宿主窗口用桌面启动脚本，或另开终端 node bin/host.mjs）
```

```
http://127.0.0.1:8790/         → 新版界面（React）
http://127.0.0.1:8790/legacy   → 旧版单文件看板（回退用）
```

开发时可 `npm run web:dev`（Vite 5173，接口代理到 8790）。

### 页面

| 页面 | 路由 | 状态 |
|---|---|---|
| 数据看板 | `/dashboard` | ✅ 指标卡 + 意向分布 + 最近运行 |
| 线索库 | `/leads` | ✅ 筛选/排序/分页/批量勾选/批量私信/批量关注/导出 CSV/**详情抽屉（判定理由 + 触达历史）** |
| 采集任务 | `/collect` | ✅ 表单（含原版默认值）+ 实时进度 + **停止** + 运行记录 + **历史任务（可重跑）** |
| 评论判定 | `/judge` | ✅ 按意向分段筛选 + 判定依据 |
| **智能体** | `/personas` | ✅ 内置 6 个行业人设 + 自定义；判定时作为业务上下文 |
| **消息中心** | `/messages` | ✅ 话术模板 CRUD + 批量私信队列（带进度）+ 触达记录 |
| 触达记录 | `/outreach` | ✅ 统计 + 明细 |
| 监控任务 | `/monitor` | ✅ 新建 + 跑一轮 |
| 养号 | `/nurture` | ✅ 关键词/视频数/点赞率/收藏率/转发率 + 记录 |
| 作品发布 | `/publish` | 🟡 分阶段表单（打开/填写/提交/真实发布） |
| 设置 | `/settings` | ✅ 运行状态 + AI 参数 + 采集默认值 |

### 任务管理

| 接口 | 说明 |
|---|---|
| `GET /api/tasks/list` | 历史任务（含保存的参数） |
| `POST /api/tasks/rerun` | 按原参数取回 `{id}` 的配置，用于重跑 |
| `POST /api/runs/cancel` | 停止一个运行中的任务（当前批次结束后退出） |

任务参数在创建时写入 `entity_leadgen_tasks.raw_data.params`，所以「重跑」能完全还原：
关键词、数据源、视频区间、每视频上限、评论时间、停留、匹配模式、我方业务、智能体。

停止的行为：判定阶段不再开新批次 → 任务状态记为 `cancelled`，已判定的结果保留入库。

### 智能体（persona）

对齐原版的做法：**判定提示词保持通用**（只讲购买意图和需求强度），行业上下文由 persona 提供。

| 接口 | 说明 |
|---|---|
| `GET /api/personas` | 列表（首次访问自动写入 6 个内置人设） |
| `POST /api/personas` | 新建/更新 `{id?, name, identity, goal, style, prompt}` |
| `DELETE /api/personas?id=` | 删除 |

采集任务里选智能体后，判定时会把它拼成「我方业务」上下文：

```
身份：我做抖音数字人与 AI 工具服务；目标：找想用数字人做口播的商家；风格：直接、给案例
```

不选智能体、也不填「我方业务」时，按通用标准判（不引入任何行业假设）。

---
### 消息中心相关接口

| 接口 | 说明 |
|---|---|
| `GET /api/dm-templates` | 话术模板列表 |
| `POST /api/dm-templates` | 新建/更新模板 `{id?, name, text}` |
| `DELETE /api/dm-templates?id=` | 删除模板 |
| `GET /api/leads/detail?id=` | 线索详情：`{lead, verdict, comment, outreach[]}` |
| `POST /api/outreach/queue` | 批量私信队列，返回 `runId`；用 `GET /api/runs?id=` 轮询进度 |

批量私信队列的进度形如 `{phase:'dm', done, total, ok, fail}`，前端「消息中心」顶部有进度条。

### 注意

- 网关**不缓存** `index.html` 和静态资源：前端重新构建后刷新页面即可看到新版，不会被旧 bundle 粘住。
- 静态资源必须是普通文件，目录请求直接 404（否则 `createReadStream` 抛 EISDIR 会把网关带崩）。

---

## 快速开始

**最简：双击 `启动获客智能体.bat`**，等几秒会弹出一个窗口（获客智能体 · 看板），所有功能都在那个窗口里。用完双击 `停止获客智能体.bat`。

需要抖音登录时，点界面右上角「抖音宿主」那一格扫码。

---

下面是想手工控制时用的命令：

```bash
cd huoke-agent   # 项目根目录，例如 E:\code\huoke-agent

# 1) 体检（只探测，不消耗 AI 额度）
node bin/doctor.mjs

# 2) 仅启动网关（不弹宿主窗口）
node bin/start.mjs
#   → http://127.0.0.1:8790

# 3) 启动远端（抖音自动化宿主，同时会开出产品主窗口）
node bin/host.mjs
```

启动后网关即可用 curl 或任意 OpenAI 兼容客户端访问：

```bash
curl http://127.0.0.1:8790/health

curl -X POST http://127.0.0.1:8790/api/ai/judge-comment \
  -H "content-type: application/json" \
  -d '{"comment":"这个怎么卖？多少钱一套，求链接","videoTitle":"抖音小店起号实操"}'
```


```jsonc
{
  "ok": true,
  "data": {
    "isLead": true,
    "intent": "high",
    "confidence": 0.95,
    "reason": "直接询问价格与购买方式",
    "suggestedReply": "私信发你，方便说下你的情况吗",
    "keywords": ["多少钱", "怎么卖", "链接"]
  },
  "meta": { "backend": "codebuddy", "ms": 12345, "cached": false }
}
```

---

## 真站采集（Electron 宿主）

### 1. 启动宿主并扫码登录

```bash
node bin/host.mjs          # 弹出抖音窗口
# 首次：调用登录接口把窗口导到登录页
curl -X POST http://127.0.0.1:8791/login/open
node bin/wait-login.mjs 300   # 轮询直到检测到会话 cookie
```

登录态以 **cookie 为准**（`sessionid` / `sid_guard` 等），落盘在 `.electron-data/`，下次启动自动复用。

### 2. 采集

```bash
# 调试：直接调宿主，看原始采集结果
node bin/collect-once.mjs 一件代发 2 10

# 正式：走网关完整管线（采集 → AI 判定 → 入库）
node bin/task.mjs 一件代发 electron 2 10
```

实测（真站，关键词「一件代发」）：

```
视频 2 / 评论 10 / 判定 10 / 线索 3
意向分布: {"low":6,"medium":3,"none":1}
线索:
  [中] Sean: 如果直接用1688上面的产品图会侵权吗？
  [中] 浅 眠 sera: 一件代发 需要什么软件？
  [中] ૡ: 我也想做一件代发，求带不要签字
```

评论抽取的字段契约对齐原版 `parseDouyinCommentNode`：**昵称 / 正文 / 时间 / IP 属地**分别独立，而不是从整段文本里截；并**跳过视频作者本人的评论**。

### ⚠️ 编码坑

不要在 PowerShell 里用 `Invoke-WebRequest -Body '<含中文的 JSON>'` 调这些接口——PowerShell 会按非 UTF-8 编码，中文关键词会变成 `??`，搜索页直接返回 0 条结果。一律用 `node bin/*.mjs`（Node fetch 发的是标准 UTF-8）。

---
## 意向判定（分层漏斗）

对齐原版 `shared/localCommentAnalysis.js` 的设计：**判定不是一次 AI 调用**，能本地判掉的绝不花 AI。

```
地区/作者过滤 → 排除评论关键词 → 意向匹配模式 → 本地判定层 → 云端 AI
```

| 层 | 做什么 | 调 AI |
|---|---|---|
| 1. 地区 / 排除作者 | 不在白名单、或评论者是视频作者 → **跳过不记录** | ❌ |
| 2. 排除评论关键词 | 命中即判**低意向**并记原因（`命中排除评论关键词「x」，直接判定为低意向`） | ❌ |
| 3. 意向匹配模式 | `keyword`＝只按意向关键词判，跳过 AI；`all`＝全部视为命中；`ai`＝继续往下 | keyword ❌ |
| 4. 本地判定层 | 长度<2 / 纯数字灌水 / 常见噪声词 / 纯表情 → **忽略**；命中高意向短语 → **直接高意向** | ❌ |
| 5. 云端 AI | 以上都判不了的才提交 | ✅ |

本地判定层的算法是**逐字移植**的（`src/judge/local-rules.mjs`）：

- `normalizeCommentText`：去空白 + 去零宽字符
- `stripTailParticles`：去掉句末「吗嘛呢啊呀哦吧哈？!。…~」
- `isPureNumericComment`：纯数字；6 位以内重复数字（如 111111）
- `isEmojiOrSymbolOnly`：只有表情/标点
- `matchesStandalonePhraseList`：去语气词后精确匹配；或 ≤12 字且以短语开头、长度不超过「短语+3」

> 差异说明：原版的**规则表**（`genericNoiseExact` / `highIntentPhrases`）是服务端下发的，源码里没有。
> 本工程的**算法一致、词表是我们自己整理的**，可按行业改。词表在 `src/judge/local-rules.mjs` 顶部。

### 实测（真站）

一次 6 条评论的采集，**AI 只被调用 1 次**：

```
666 / 哈哈哈哈 / 多少钱 / 加我微信领资料 / 作者本人评论  → 本地判掉
教程                                              → 交 AI
```

`keyword` 模式实测 **0 次** AI 调用。

### 采集时可配

| 选项 | 说明 |
|---|---|
| 发布时间 | 不限 / 7天 / 30天 / 90天 / 半年 —— 超出范围的视频自动跳过 |
| 排除评论关键词 | 逗号分隔，命中即低意向且不调 AI |
| 意向匹配 | AI 判断 / 只按关键词 / 全部视为命中 |

环境变量也能配：`HUOKE_MAX_AGE_DAYS`、`HUOKE_EXCLUDED_KEYWORDS`、`HUOKE_MATCH_MODE`、`HUOKE_INTENTION_KEYWORDS`、`HUOKE_EXCLUDE_AUTHOR=1`、`HUOKE_ALLOWED_REGIONS`。

### 实测：发布时间过滤

```
搜索到 4 个视频（按发布时间跳过 9 个，限 30 天内）
```

### 实测：判定质量

同一批 8 条评论，0 条线索——但每条理由都对（AI 结合业务定位判断「他要的是不是我卖的」）：

| 评论 | 判定 | 理由 |
|---|---|---|
| `要尾货` | none | 指向商品货源，不是我方数字人/AI 服务 |
| `怎么学` ×2 | low | 纯学习诉求 |
| `母婴尾货供应链有吗` | low | 求资源类 |
| `怎么能买到2块钱的货` | none | 问的是货，不是我们的服务 |

---
## 判定标准（收紧后）

判据只有一条：**有没有「对外求助 / 找人做 / 选型」的动作**，不看有没有描述痛苦。

| 等级 | 判据 | 进线索库 |
|---|---|---|
| high | 明确购买：询价、要联系方式、要链接、要下单、「多少钱」「加我」 | ✅ |
| medium | 对外求助/选型但没谈钱：「能不能帮我做」「有推荐吗」「哪个好」「想找人指导」「你们在哪个城市」 | ❌（只进判定表） |
| low | 只描述自身痛苦、病情、情绪，或转述家人朋友；纯学习索取（教程/求资料/求带） | ❌ |
| none | 无意义、纯表情、@别人、广告、与业务无关的闲聊 | ❌ |

**为什么改**：之前 medium 的定义是「说出具体需求或痛点」，结果在减肥/健康这类话题下，
几乎每条评论都在描述痛苦，于是 89% 判 none、剩下全是「倾诉型线索」。实测一次采集出 10 条线索，
0 条有购买意图——等于制造噪音，还会污染私信名单。

**收紧后实测**（同一批真实评论回测）：

```
10 条倾诉型（我老公打呼噜 / 我月经乱了 / 我姐三百斤 …） → 全部 low
4 条购买型（多少钱 / 求联系方式 / 在哪买 / 能不能帮我做，付费也行） → 全部 high
```

medium 仍然记录在「评论判定」页，供人工筛；只是不再自动进线索库。

---

## 本地 AI 的模型与思考强度

默认调用：

```
codebuddy -p --output-format text --no-session-persistence \
          --model deepseek-v4.1-flash --effort low
```

### 为什么这么配

判定「这条评论有没有购买意向」是**分类任务**，不需要长思考，也不需要重模型。
CLI 默认是 `hy4-preview` + 默认思考强度，实测很慢：

| 配置 | 同一条 5 评论批次 |
|---|---|
| `hy4-preview` + 默认思考 | 107.6 秒 |
| **`deepseek-v4.1-flash` + `--effort low`** | **14.0 秒** |

简单任务计时对比（同一句提示）：

| 配置 | 耗时 |
|---|---|
| 默认（hy4-preview，默认思考） | 23.7 秒 |
| `--effort minimal` | 7.3 秒 |
| `--effort low` | 10.2 秒 |

### 可调项

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `HUOKE_MODEL` | `deepseek-v4.1-flash` | 换模型；可选 `hy4flash`、`glm-5.3-flash`、`deepseek-v4-pro` 等 |
| `HUOKE_EFFORT` | `low` | `minimal` / `low` / `medium` / `high` / `xhigh` / `max`；`off` = 用 CLI 默认 |
| `HUOKE_BATCH_SIZE` | `5` | 每批判定条数；`1` = 退回逐条 |

### 实测端到端

```
1 个视频 · 10 条评论 · 判定 10 条（AI 8 + 本地 2）· 0 错误 · 全程 84 秒
```

（同一任务在换模型前需要 10 分钟以上。）

---

## 判定吞吐：批量提交（对齐原版）

原版不是靠并发提速，而是**批处理**。`commentAutomationController.js:8973`：

```js
// 本地判定（高意向/灌水等）先筛掉，剩下的每 10 条一批
for (let i = 0; i < forBackend.length; i += 10) {
  const batch = forBackend.slice(i, i + 10);
  const res = await ipc.invoke('ai-intelligent-analyze-batch', {
    leads: batch,
    config: { personaId, aiRole, aiGoal, aiStyle, aiPrompt },
  });
  // 返回 data 是数组，与 batch 按序一一对应
  res.data.forEach((verdict, idx) => { ... });
}
```

要点：

1. **本地先筛** —— 高意向短语 / 噪音词命中就直接出结论，一次 AI 都不调
2. **每批 10 条** —— 一次调用判 10 条，返回数组按 `index` 对应
3. **批次串行** —— 不并发，避免触发上游限流
4. **失败兜底** —— 整批失败退回逐条，不影响其它批次

本工程按同样逻辑实现（`src/pipeline/index.mjs`）：

```
本地判定 → pending 队列 → 每 10 条一批 judgeBatch()
        → 返回 results[]（按 index 对齐）→ 漏项/失败逐条补判 → 落库出线索
```

实测（`/api/ai/judge-comment-batch`，5 条一批）：**61 秒返回 5 条判定**，
逐条调用需要约 250 秒 —— 快 4 倍，批量 10 条时更快。

### 与逐条判定的速度对比

| 方式 | 40 条评论耗时 |
|---|---|
| 逐条（改之前） | 10 分钟以上 |
| 每批 10 条（现在） | 约 4 批 × 60 秒 ≈ 4 分钟 |

---

## 采集默认值（对齐原版）

数值来自原版 renderer 的默认配置函数 `Fp()`（`index-CaANchlj.js:35896`）与监控配置 `D5()`（`:41545`）。
本工程集中在 `src/pipeline/defaults.mjs`，UI / 管道 / 测试都从这里取，只有一份。

| 项 | 默认值 | 说明 |
|---|---|---|
| 视频数量（每个入口/词） | **50 ~ 60**（随机区间） | 原版是区间，不是固定值 |
| 视频停留 | **7 ~ 10 秒** | 打开视频后先停一会儿再抓 |
| 动作间隔 | **300 ~ 600 秒** | 互动类动作的节流 |
| 每个视频抓取上限 | **200 条** | 0 = 不限，硬上限 2000 |
| 评论时间范围 | **3 天** | 超出窗的评论不进入判定 |
| 视频发布时间 | **不限** | 自定义时默认 30 天 |
| 搜索排序/时长/范围/格式 | 全部默认 | 对应抖音官方筛选 |
| 意向匹配模式 | `ai` | 另有 keyword / all |
| 意向关键词 | `多少钱，怎么做，怎么联系` | keyword 模式用 |
| 意向分阈值 | 60 | |
| 每个视频回复数量 | 3 ~ 6 | |
| 互动总量 | 20 ~ 30 | |
| 每个视频点赞 | 1 | |
| 主视频点赞率 | 20% | |
| 关注 / 私信 / 点赞 | 默认关闭 | 只有评论回复默认开 |
| 私信模板 | `{nickname}，你好` | |
| 关注→私信延迟 | 10 ~ 20 秒 | |

监控任务（另一套）：

| 项 | 默认值 |
|---|---|
| 检测间隔 | 60 ~ 120 秒 |
| 评论时间窗 | 60 分钟 |
| 每视频抓取上限 | 200 |
| 动作间隔 | 300 ~ 600 秒 |
| 自动回复 | 开（配额 10~20）；点赞/关注/私信默认关 |

养号：

| 项 | 默认值 |
|---|---|
| 单关键词最多处理 | 8 个视频 |
| 点赞率 / 收藏率 / 转发率 | 各 10% |
| 同关键词冷却 | 12 分钟 |

### 界面上的「高级采集设置」

看板采集条下面一行就是这些参数：每视频上限、评论时间、视频停留（秒）、动作间隔（秒）。默认值即上表。

### 实测（真机，用小值验证）

```json
{ "videos": 2, "comments": 10, "commentsKept": 5,
  "commentsTimeDropped": 5, "maxAgeDays": 30, "commentMaxAgeDays": 3,
  "maxCommentsPerVideo": 5 }
```

四项同时生效：区间取视频数（2）、每视频上限（5×2=10 条）、评论 3 天过滤（丢掉 5 条陈年评论）、视频发布时间 30 天过滤（host 日志：`按发布时间跳过 5 个`）。

---

## 私信触达（P6）

私信是全项目最麻烦的一块，三个坑都踩过，记在这里避免重犯：

### 1. 编辑器必须找对

抖音聊天输入框是 **Slate**：

```html
<div data-slate-editor="true" contenteditable="true"
     data-placeholder="发送消息" class="editor-kit-container ...">
```

`[data-e2e="msg-input"]` 是**外层容器 div，不可编辑**。把它当编辑器，文字会打到输入框外面去（真人一眼就能看出来："文字跑到框外面，点不了发送"）。

所以 `dmEditor` 把 `[data-slate-editor="true"][contenteditable="true"]` 放最前，并强制要求 `el.isContentEditable`。

### 2. 输入必须逐字符走 IME 序列

Slate 靠 `beforeinput/input` 维护内部模型。一次性 `execCommand` 只改 DOM，Slate 认为输入框是空的 —— 表现是：按钮不禁用、点击不报错、但就是发不出去。

移植原版 `insertTextIntoEditable`（`douyinDomInteractionController.js:1100-1160`）：

```
compositionstart → 每字符(keydown → beforeinput → execCommand → input → keyup，间隔 120~400ms)
→ compositionend → input(insertCompositionText)
```

### 3. 发送必须用 CDP 可信事件

原版主进程有专门的 `trustedInputSimulation` 模块。它的字符串常量直接写明了实现顺序：

```
[Main] CDP / Input.dispatchKeyEvent / windowsVirtualKeyCode / nativeVirtualKeyCode
cdp_failed / transport / isFocused / restoreMainWindowUiFocus / sendInputEvent
```

即：**CDP 优先 → 失败记 cdp_failed → sendInputEvent 兜底，注入前先恢复窗口焦点**。本工程按这个顺序实现：

| 顺序 | 方式 | 实测 |
|---|---|---|
| 1 | CDP `Input.dispatchMouseEvent` 点发送键 | ✅ **成功** |
| 2 | CDP `Input.dispatchKeyEvent` 回车（vk=13） | 备选 |
| 3 | `webContents.sendInputEvent` 回车 | 兜底 |

### 4. 成功判断要忽略零宽字符

发送成功后输入框不是空的，而是残留一个零宽占位符 `\u200b`。`trim()` 去不掉它，必须显式 `replace(/\u200b/g,'')`，否则会把「已发送」误判成「未发送」。

### 实测

```
HTTP 200  ok=true  sendVia=cdp-click  sent=true
typedText = 你好，看到你问「它怎么收费」，这个我们有现成的方案，方便说下你想做哪种视频吗？(39 字)
afterSend.editorText = (已清空)
```

### 平台限制

陌生人私信有额度：**「对方回复或关注你之前，只能发送一条文字消息」**。第二次会被静默拦（按钮可点、无报错、输入框不清空）。产品层要把这个当正常业务失败处理，不能当 bug。

---

## 看板（P7）

启动网关后直接打开：

```
http://127.0.0.1:8790/
```

单文件 HTML（`src/ui/dashboard.html`），无构建步骤、无前端依赖。包含：

- 总览卡片：线索 / 高意向 / 评论判定 / 任务 / 视频 / 已触达
- 意向分布条形图（high / medium / low / none）
- 四个明细页签：线索、评论判定、任务运行、触达记录
- 网关与抖音宿主两个健康指示灯
- 自动刷新 15s（可暂停）+ 手动刷新

---

## 监控任务（P8）

持续盯住一个关键词，每轮把**新出现的**意向评论挑出来，跨轮次不重复告警。

```bash
# 创建（中文参数用 hex，绕开 PowerShell 丢中文的问题）
node bin/monitor.mjs create \
  --keyword-hex=e4b880e4bbb6e4bba3e58f91 \
  --filter-hex=e6808ee4b988e58d962ce6b182e5b8a62ce8b4a7e6ba90 \
  --videos=2 --comments=12 --interval-min=30

node bin/monitor.mjs list
node bin/monitor.mjs run <id> --source=electron
node bin/monitor.mjs detail <id>
```

生成 hex：`node -e "console.log(Buffer.from('一件代发').toString('hex'))"`

实测一轮（真站）：

```
第 1 轮 | 视频 2 | 评论 11 | 预筛掉 8 | 判定 3
命中 0（新告警 0） | 累计命中用户 0
```

**预筛掉 8 条**意味着省下 8 次 AI 调用。被判定的 3 条都被正确驳回，理由清晰：

| 评论 | 判定 | AI 给的依据 |
|---|---|---|
| 「一件代发挺方便，我做了一年多，但是你货源不行」 | `low` | 有经验者在反驳，无询价意向 |
| 「单号填到抖店订单有限制，超过就提示怀疑」 | `none` | 技术纠错，非咨询 |
| 「1688无货源其实最好做」 | `low` | 观点分享，泛互动 |

看板「监控」页签可以查看任务状态、轮次、命中用户，并有「跑一轮」按钮：

### 自动轮询

默认**关闭**。需要持续监控时显式开启：

```bash
set HUOKE_MONITOR_AUTORUN=1
node bin/start.mjs
```

开启后网关每 60s 检查一次到期任务，串行跑一轮（同时只跑一个，避免压垮宿主与 AI）。自动轮询会持续消耗 AI 额度。

---

## 关注（P9）

```bash
node bin/follow.mjs open  --max=1            # 只打开主页探测关注状态（默认，最安全）
node bin/follow.mjs click --max=1 --confirm  # 真正点关注（必须 --confirm）
```

实测（真站，目标为采集到的真实线索）：

```
node bin/follow.mjs open --max=1
→ stage=open / canFollow=1 / followed=0 / 耗时 5s
```

`canFollow=1` 表示正确识别出「该用户未被关注且关注按钮可点」，全程只读、未点击。

### 一个必须防的坑

主页里「关注 12」这种**统计文字**也含「关注」。如果按文本乱匹配，会点到统计区。所以定位做了三层防护：

1. 优先 `[data-e2e="user-info-follow-btn"]`
2. 兜底**只认 `button` / `[role=button]`**（统计标签是 div/span）
3. 排除 `[class*="count"]` / `[class*="stats"]` 容器

### 与私信共用的安全边界

同样的三道：**确认弹窗后才执行**、**`click` 需 `confirm:true`**、**风控立即熔断整批**。

去重独立于私信：关注成功记 `status='followed'`、私信成功记 `'sent'`，两者共用 `outreach_log` 表但按 `channel` 区分——单测专门覆盖了「私信记录不能让关注任务跳过」。

---

## 作品发布（P10）

```bash
node bin/publish.mjs open                                  # 只探测发布页状态（默认）
node bin/publish.mjs fill   --title-hex=<hex> --desc-hex=<hex>   # 填标题+正文，不提交
node bin/publish.mjs submit --confirm                       # 真正点发布（必须 --confirm）
```

实测（`open`）：

```
path=/creator-micro/content/upload
hasLogin=false         ← 创作者中心已登录（共享 .douyin.com 的 cookie）
editReady=false        ← 未上传素材，如实报未就绪
titleReady=false  descriptionReady=false
hasFileInput=true
uploadReady=false
```

### 前置条件

**必须先在该页面手动上传视频并等解析完成**，`probe.uploadReady=true` 后 `fill`/`submit` 才会执行。本工程不负责选文件上传（需要系统文件选择器）。

### 四个硬约束（来自 `workPublishDom.js`）

| 约束 | 说明 |
|---|---|
| **远程 src 才算传完** | 视频预览的 `src` 必须是 http 地址且 `readyState>=1`；本地 blob 能播放 ≠ 已上传 |
| **正文走原生输入** | 不能直接设 `innerText`，Slate 靠 `beforeinput` 才保存；本工程用 Electron `insertText` |
| **提交前遮挡检测** | `elementFromPoint` 命中的必须是发布按钮本身，否则说明被弹窗挡住 |
| **常驻说明不是进度** | 「点击发布后…请勿关闭页面」是静态文案，必须先剥掉再判 `上传中/解析中/转码中` |

成功只认明确回执（`发布成功 / 作品已发布 / 提交成功 / …`），`pending` 一律视为未成功。

---

## 交付验收

一条命令逐项检查这套东西真的能跑：

```bash
node bin/acceptance.mjs          # 离线 + 服务连通，不消耗 AI（约 15s）
node bin/acceptance.mjs --live   # 额外跑一次真站采集，会消耗 AI（约 3 分钟）
```

离线验收输出（实测）：

```
[1] 运行时与工具链      PASS Node ≥22 / doctor 7/7 / Electron 就位
[2] 离线测试            PASS pass=66 fail=0
[3] 存储层              PASS 15 张表可建 / 数据文件已生成
[4] AI 网关 (8790)      PASS 健康检查 / CLI 可用 / 看板可访问 / 线索接口
[5] 抖音宿主 (8791)     PASS 可访问 / 已登录（cookie 判定）
通过 12/12      exit=0
```

真站闭环（`--live`）最近一次实测：

```
视频 1 | 评论 4 | 判定 4 | 线索 4
意向分布: {"medium":3,"high":1}
```

其中高意向线索：`平先森 —「22222我有需要，怎么联系」`（明确表达需求并索要联系方式）。

> 长轮询在某些 Windows 作业运行器下会被中断，因此另提供两段式驱动：
> `node bin/task-submit.mjs --keyword-hex=<hex> --source=electron` 提交后立即返回，
> 再用 `node bin/task-status.mjs` 单独查询。

---

## 常见问题

### 电脑反复弹出「Get an app to open this 'bytedance' link」

**这是宿主缺外部协议守卫导致的，已在当前版本修复。** 抖音 PC 页会请求打开 `bytedance://dispatch_message/` 这类自定义协议，Electron 默认把它交给操作系统，Windows 找不到注册程序就弹框。

修复方式是三层拦截（只放行 http/https）：

1. `setWindowOpenHandler` 返回 `deny`，页面 `window.open` 不创建窗口、不触发 `shell.openExternal`
2. `will-navigate` / `will-redirect` / `will-frame-navigate` 拦掉非 http(s) 导航
3. `navigate()` 内联校验，宿主自身也不许导到非 http(s) 地址

命中时宿主日志会打印 `[guard] 拦截…`。**如果你还在看到这个弹框，说明跑的是旧进程**——按下面步骤重启：

```bash
# 停掉所有残留
Get-Process electron | Stop-Process -Force
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'bin/host\.mjs' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

# 重新启动
node bin/host.mjs
```

### 宿主一启动就退出，`code=2147483651`，没有任何日志

这是 Chromium 沙箱初始化失败：Electron 被放在 Windows Job Object 里时，无法 `CREATE_BREAKAWAY_FROM_JOB`，会直接以 `STATUS_BREAKPOINT(0x80000003)` 中止，且一行日志都不打印（不是你的代码问题，JS 根本没执行）。

`bin/host.mjs` 现在**默认带 `--no-sandbox`**。如果你的环境本来就能正常启动，可以关掉：

```powershell
$env:HUOKE_NO_SANDBOX = "0"
node bin/host.mjs
```

如果仍然退出，先确认 Electron 包完整（`dist` 应有 73 个文件）：

```powershell
(Get-ChildItem node_modules\electron\dist -Recurse -File).Count
# 不是 73 → 删掉重装
Remove-Item node_modules\electron -Recurse -Force
npm install electron@30.5.1
```

### 服务改了代码但行为没变

Node 在进程启动时加载模块，**改完 `src/` 必须重启对应服务**（`bin/start.mjs` 或 `bin/host.mjs`）。看板上看到的 `[guard]`/接口 404 之类差异，十有八九是旧进程。

另外：判断服务是否存活要用**真实 HTTP 请求**（`curl http://127.0.0.1:8790/health`），不要依赖 `Get-NetTCPConnection`——本机实测它在端口确实可通时会误报为空闲。

---

### 采集跑了 5 分钟就失败，报 `fetch failed`

已修。原因是 Node 的 `fetch`（undici）默认 **300 秒 headers 超时**，且不受 `AbortSignal` 控制；
10 个视频的采集很容易超过 5 分钟，于是连接被掐断、已采集的数据全丢。

现在 `HttpCollector` 改用 `node:http` 发这个长请求，超时自己控制（默认 30 分钟）。
实测修复：10 视频 / 81 条评论、耗时 **396 秒**，正常返回。

## 养号（P11）

模拟真人浏览：打开视频 → 看一段时间 → 按概率点赞 / 收藏 / 转发。

```bash
# 只浏览，不互动（--engage 才会真的点赞/收藏/转发）
node bin/nurture.mjs --keyword-hex=e4b880e4bbb6e4bba3e58f91 --videos=2 --like=10 --collect=10 --share=10

# 真实互动（必须 --confirm）
node bin/nurture.mjs --keyword-hex=<hex> --videos=2 --like=10 --collect=10 --share=10 --engage --confirm
```

界面：看板「养号」页签，填关键词 / 视频数 / 点赞率 / 收藏率 / 转发率，勾「真实互动」后还要过一次确认弹窗。

### 实测（真站真实互动，已授权小号）

| 动作 | 结果 | 证据 |
|---|---|---|
| **点赞** | ✅ | `no-digged` → `is-digged`，`matched=1`，重新加载仍为 `is-digged` |
| **收藏** | ✅ | `no-collect` → `is-collected`，`matched=1`，重新加载仍为 `is-collected` |
| **转发** | ✅ 但走降级路径 | `shareVia=clipboard-fallback`（原因见下） |

统计按动作分别计数：`liked / collected / shared` 各自独立，互不混淆。
### 转发是真面板，不是降级

点转发 → 等分享面板 → 点「复制链接」→ 关面板 → 恢复播放。剪贴板里拿到的是抖音真实分享文案（含 `v.douyin.com` 短链），不是自己拼的 URL。

```
[liked+collected+shared] 自制95羽绒服！！！  @小大人童装-娜娜
转发=panel  已复制: 8.23 08/20 :1pm z@T.lC daN:/ ... https://v.douyin.com/iSV7xf0Nb1E/ 复制此链接，打开Dou音搜索，直接观看视频！
mode=live · 赞=1 · 藏=1 · 转=1 · 落库=3
```

为此踩通了三个前置条件（缺一个都点不动，且都不报错）：

| # | 条件 | 现象 | 原因 |
|---|---|---|---|
| 1 | **从搜索结果点卡片进弹层** | 直接访问 `/video/<id>` 时侧边栏全塌成 `0×0` | 该路径会进入沉浸式模式：`immersive-player-switch-on-hide-interaction`，孙节点 `display:none`。弹层里侧边栏约 `50×74`，可点 |
| 2 | **关掉新手引导蒙层** | 点击后 DOM 完全不变，像没点 | `[data-e2e="recommend-guide-mask"]` 全屏覆盖（1267×791）吞掉所有点击，按钮文案「我知道了」 |
| 3 | **用可信事件点击** | `dispatchEvent` 合成点击无效 | 转发/复制链接只认 `isTrusted` 事件，必须走 Electron `webContents.sendInputEvent` |

好在这个蒙层只出现一次（首次进弹层），但保险起见每轮都检查并关掉。

另外「复制链接」是**延迟写剪贴板**（先弹复制成功提示），所以读剪贴板要轮询，不能只读一次。

### 「复制链接」是靠打分挑出来的

原版 `findSharePanelCopyLinkButton` 不是取第一个匹配，而是打分排序。这段已逐字移植到 `src/collect/copy-link-score.mjs`（纯函数，有单测）：

| 维度 | 权重 |
|---|---|
| 位置：`top > vh×0.42` / `> vh×0.28` | +120 / +40 |
| 文案完全相等 | +80 |
| 宽度 88~280 | +30 |
| 靠左（`left < vw×0.55`） | +20 |
| `min(宽度, 180) × 0.15` | 连续加分 |

过滤条件也一致：文案（含 `aria-label`）必须包含目标文案、排除 reject 正则、文案长度 ≤24、矩形 ≥ 24×16。

页面只负责收集候选（`copyLinkCandidates` 返回几何信息），排序由宿主的纯函数做 —— 这样打分公式只有一份实现，不会和页面里的副本漂移。

### 另外两个边界

1. **必须给关键词**。电脑版抖音没有可用的竖向推荐流——`/` 和 `?recommend=1` 都会重定向到 `/jingxuan` 网格页，页面上不存在 `[data-e2e="video-player-digg"]`。原版有 `ensureDouyinRecommendFeed`，但本环境拿不到，所以直接要求关键词。
2. **同关键词 12 分钟冷却**（原版 `NURTURE_SEARCH_KEYWORD_COOLDOWN_MS = 720000`），`--force` 可跳过。

### 与原版对齐情况

| 原版 | 本工程 |
|---|---|
| 点赞率 / 收藏率 / 转发率 各 10%（`NURTURE_ENGAGE_*_PERCENT`） | ✅ 同默认值，可配 |
| 互动前先看一段，防切条 | ✅ 时长 35%（上限 8s），未知时 4s 兜底 |
| 已赞/已藏不重复做（`looksAlreadyActive`） | ✅ `data-e2e-state` 判定，四类信号回退 |
| 单次搜索最多 8 个（`NURTURE_SEARCH_COLLECT_LIMIT`） | ✅ |
| 关键词 12 分钟冷却 | ✅ |
| 分享面板点「复制链接」 | ✅ 真实面板：可信点击开面板 → 点「复制链接」→ 关面板 → 恢复播放 |
| 互动期间暂停视频（`startEngagePauseLock`） | ✅ 逐字移植：暂停 + 120ms 复检 + `finally` 恢复 |

### 互动前看多久：原版公式逐字移植

`resolveNurtureEngageAfterMs` 在 `src/tasks/nurture-timing.mjs`，不是估的：

| 视频时长 | 观看时长 | 真站实测 |
|---|---|---|
| ≤ 12s | **800ms** | 9.7s 视频 → 800ms |
| > 14s | `max(1500, min(5500, 时长-14000))` | 530.7s / 332.0s / 206.9s → 均 5500ms |
| 未知（0） | `min(5000, max(2000, cap×0.2))` | 时长未解析 → 2000ms |

### 暂停守卫实测

互动期间整个流程持锁，`finally` 恢复播放。直接验证守卫：

| 步骤 | 结果 |
|---|---|
| 开启守卫 | `paused=True`，`currentTime` 冻结在 3.40 |
| 等 2 秒 | 仍 `paused=True`，时间仍 3.40（压住了） |
| 手动 `resumeVideos`（模拟站点自动续播） | 120ms 内被重新暂停，时间只走了 0.09s |
| `stopPauseGuard{resume:true}` | `paused=False`，时间继续走 |

另外转发路径按原版语义**先 `releasePauseBeforeDismiss`（停守卫不恢复）、关面板后再显式 `resumeVideos`**，所以转发结束后视频是播放状态。

动作流水写进原版还原的 `self_warmup_events` 表（`seen_key = videoId:action` 去重，`matched=1` 表示动作确实生效）。同一个视频的点赞/收藏/转发各自独立去重。

## 环境要求

| 项 | 要求 | 说明 |
|---|---|---|
| Node | ≥ 22（实测 24.0.0） | 无第三方依赖，无需 `npm install` |
| AI CLI | `codebuddy` 或 `codex` 任一 | 需已登录 |
| OS | Windows / macOS / Linux | 本机实测 Windows |

CLI 定位方式：`HUOKE_*_ENTRY` 覆盖（旧前缀 `ALISHAN_*_ENTRY` 仍兼容）→ `%APPDATA%\npm` → **PATH 中含 `node_modules` 的目录**（本机 npm 全局根被重定位到 `F:\worksoftdata\node\node_gobal`，故必须扫 PATH）。

找不到时可显式指定：

```bat
set HUOKE_CODEBUDDY_ENTRY=F:\...\node_modules\@tencent-ai\codebuddy-code\bin\codebuddy
set HUOKE_CODEX_ENTRY=F:\...\node_modules\@openai\codex\bin\codex.js
```

---

## 配置

全部通过环境变量，均有默认值：

| 变量 | 默认 | 说明 |
|---|---|---|
| `HUOKE_HOST` | `127.0.0.1` | 监听地址（勿随意改 0.0.0.0） |
| `HUOKE_PORT` | `8790` | 端口，`0` 表示随机 |
| `HUOKE_BACKEND` | `codebuddy` | 默认后端 `codebuddy` / `codex` |
| `HUOKE_AI_TIMEOUT_MS` | `180000` | 单次 CLI 超时 |
| `HUOKE_AI_CONCURRENCY` | `2` | 并发上限 |
| `HUOKE_CACHE_TTL_MS` | `600000` | 结果缓存 TTL |
| `HUOKE_AI_WORKDIR` | `<repo>/.aiwork` | CLI 工作目录（隔离其会话文件） |
| `HUOKE_VERBOSE` | `0` | `1` 打开 debug 日志 |

---

## HTTP 接口

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/health` | 后端可用性 / 队列 / 缓存 / 统计 |
| GET | `/v1/models` | 虚拟模型列表 |
| POST | `/v1/chat/completions` | **OpenAI 兼容** |
| POST | `/api/ai/judge-comment` | 评论意向判定 |
| POST | `/api/ai/score-lead` | 主页线索评分 |
| POST | `/api/ai/dm-reply` | 私信回复生成 |
| GET | `/api/dashboard` | 看板统计（线索数、高意向、意向分布） |
| GET | `/api/leads?limit=&high=1` | 线索列表 |
| GET | `/api/comments?taskId=` | 评论判定记录 |
| POST | `/api/tasks` | 启动一次采集任务（异步，返回 `runId`） |
| GET | `/api/runs?id=` | 查询任务进度 / 结果 |

### 垂直切片：搜索 → 采集 → AI 判定 → 入库 → 看板

一键演示（会真实调用本地 AI，4 条评论约 1 分钟）：

```bash
node bin/demo.mjs          # 默认关键词「起号」
node bin/demo.mjs 女装货源  # 自定义关键词
```

手工走一遍：

```bash
# 1) 起任务（source=fixture 用内置样例，真站联调时换 electron）
curl -X POST http://127.0.0.1:8790/api/tasks \
  -H "content-type: application/json" \
  -d '{"keyword":"起号","source":"fixture"}'
# → {"ok":true,"runId":"run_1795442684768_za2di",...}

# 2) 查进度
curl "http://127.0.0.1:8790/api/runs?id=run_1795442684768_za2di"

# 3) 看结果
curl http://127.0.0.1:8790/api/dashboard
curl "http://127.0.0.1:8790/api/leads?high=1"
```

实测输出（真实本地 AI，64 秒判定 4 条评论）：

```
视频 2 / 评论 4 / 判定 4 / 线索 2（高意向 1）
意向分布: {"high":1,"medium":1,"low":2}
线索:
  [高] 小王: 这个怎么卖？多少钱一套，求链接
  [中] 做女装的李姐: 我在做女装，货源一直不稳，能带带我吗
```

结构化端点返回固定 shape，不符合契约会返回 `502` + `code: "SCHEMA_MISMATCH"` 与模型原文，便于定位。

指定后端：请求体加 `"backend": "codex"`。

### 用 OpenAI 客户端接入

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:8790/v1", api_key="local")
print(client.chat.completions.create(
    model="alishan-codebuddy",
    messages=[{"role": "user", "content": "一句话介绍抖音获客"}],
).choices[0].message.content)
```

---

## 测试

```bash
node --test test/unit.test.mjs       # 13 例，纯函数，秒级，不耗额度
node --test test/store.test.mjs      # 12 例，SQLite 存储层，内存库，不耗额度
node --test test/pipeline.test.mjs   #  6 例，垂直切片（夹具采集 + 假判定），不耗额度
node --test test/live.test.mjs       #  5 例，真实 CLI，约 70 秒，会消耗额度
```

合计 **36 例**：31 例离线（`unit` + `store` + `pipeline`）+ 5 例实调。

`live` 用例包含：健康检查、OpenAI 兼容回复非空、评论判定契约与语义正确、缓存命中一致性、404。

调提示词时不必起服务，直接用探针打一次模型并打印原始输出：

```bash
node bin/probe.mjs intent    # 评论意向判定
node bin/probe.mjs score     # 主页线索评分
node bin/probe.mjs dm        # 私信回复
node bin/probe.mjs intent --backend codex   # 换后端
```

---

## 设计要点

完整设计见 [DESIGN.md](./DESIGN.md)。三条最关键的取舍：

1. **AI 做成独立 HTTP 网关**，而不是在主进程里直接 spawn。原因是 CLI 调用是 11 秒级的慢操作，必须队列化；独立进程还能限并发、独立调试、随时换后端。
2. **prompt 走 stdin**，不拼命令行。中文、引号、换行全都不需要转义。
3. **默认 codebuddy**：实测 11~15 秒、stdout 干净；`codex` 需显式 `-m gpt-5.6-sol` 且单次约 44 秒 / 2.8 万 tokens，定位为高价值低频任务的备份。

---

## 后续（P2+）

见 [DESIGN.md](./DESIGN.md) §7。下一阶段：用从原版 `dbManager` 还原的 15 张表落地 SQLite 存储层，把 AI 判定结果写入 `leadgen_task_video_comments` 与 `leads`，打通第一条端到端数据链路。

---

## 许可证（非商业使用）

本项目采用 [PolyForm Noncommercial License 1.0.0](./LICENSE)（SPDX：`PolyForm-Noncommercial-1.0.0`）。

版权所有 © 2026 haojing8312。

**允许免费使用**：个人学习、研究、实验、爱好项目；以及慈善机构、教育机构、公共研究机构、公共安全与卫生机构、环保组织、政府机构的使用。

**不允许商业使用**：包括但不限于集成进商业产品或服务、用于企业内部业务、对第三方提供付费或免费但有商业目的的服务、部署到生产环境。
如需商业授权，请通过仓库 Issue 联系作者。

> 说明：带「非商业」限制的许可证不符合[开源定义](https://opensource.org/osd)第 5 条（不得歧视使用领域），
> 因此本项目属于**源码公开（source-available）**，不是 OSI 认证的开源项目。
>
> 本项目早期版本曾以 MIT 发布，已按 MIT 获得授权的那部分副本不受本次变更影响。

## 免责声明

本项目仅用于技术学习与研究。自动化访问与消息触达可能违反目标平台的服务条款，并受当地法律法规约束。
使用者需自行承担使用风险与合规责任，作者不对因使用本项目产生的任何后果负责。
建议在遵守平台规则、取得账号所有者授权的前提下使用，并控制访问频率。
