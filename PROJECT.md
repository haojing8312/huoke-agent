# 获客智能体（huoke-agent）

> 本地运行的抖音获客引擎：搜索采集 → AI 意向判定 → 线索库 → 私信/关注触达。
> AI 由本机 `codebuddy` / `codex` CLI 提供，不依赖任何厂商云端服务。

---

## 快速开始

```bash
# 1. 安装依赖
npm install
npm run web:install

# 2. 构建前端（网关直接托管 web/dist）
npm run web:build

# 3. 启动（网关 8790 + 抖音宿主 8791 + 主窗口）
npm start

# 4. 停止
npm run stop
```

Windows 下也可以直接双击 **`启动获客智能体.bat`** / **`停止获客智能体.bat`**。

启动后：

- 主窗口标题 `获客智能体`，所有操作都在里面
- 需要登录抖音时点右上角「抖音宿主」
- 旧版单文件看板保留在 `http://127.0.0.1:8790/legacy`

---

## 目录结构

```
bin/          启动、停止、诊断、验收等命令行入口
src/
  server.mjs      本地网关（REST API + 前端托管）
  host/main.cjs   Electron 宿主（抖音自动化）
  collect/        页面脚本与选择器（注入到渲染进程执行）
  pipeline/       采集→判定→入库管道、默认配置、过滤器
  judge/          本地规则 + 分层判定
  tasks/          私信/关注/养号/监控/发布等任务编排
  store/          SQLite 存储层（node:sqlite，无原生依赖）
  ui/             （已下线）旧版单文件看板
web/          前端（React 18 + Ant Design 5 + Vite）
test/         离线测试（node --test）
docs/         文档与界面截图
DESIGN.md     设计说明
```

---

## 文档

| 文档 | 内容 |
|---|---|
| [操作手册](docs/操作手册.md) | 每个功能怎么用、会发生什么 |
| [ROADMAP](docs/ROADMAP.md) | 未完成功能与优先级 |
| [DESIGN.md](DESIGN.md) | 架构与关键设计决策 |
| [README 完整版](README.md) | 全部技术细节（判定标准、私信实现、模型配置等） |

---

## 关键约定

- **动作是真实的**：私信、关注、点赞/收藏/转发、发布都会真实执行，界面上只有一步确认弹窗
- **数据在本地**：SQLite 在 `.data/alishan.db`，浏览器配置在 `.electron-data/`，都不入库
- **零运行时依赖**：核心只用 Node 内置模块（`node:sqlite`、`node:http`），唯一依赖是 Electron
- **不缓存前端**：网关对 `index.html` 与静态资源都发 `no-store`，重新构建后刷新即生效

---

## 要求

- Node.js ≥ 22（用到内置 `node:sqlite`）
- 本机可用的 AI CLI：`codebuddy`（默认）或 `codex`
- 抖音账号（扫码登录）
