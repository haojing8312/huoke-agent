// Electron 宿主主进程（CJS：Electron 对 CJS 入口支持最稳）。
//
// 职责：
//   1. 维护一个持久登录态（cookie 落盘到 .electron-data）
//   2. 对外暴露 127.0.0.1:8791 的本地控制接口，供 Node 管线调用采集
//   3. 页面逻辑委托给 src/collect/page-script.mjs（注入执行）
//
// 启动：node bin/host.mjs   （由它拉起 electron，见该文件注释）
const { app, BrowserWindow, session, clipboard } = require('electron');
const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

// 本机全局设置了 ELECTRON_RUN_AS_NODE=1（会被 Electron 继承并退化成纯 Node）
delete process.env.ELECTRON_RUN_AS_NODE;

const ROOT = path.join(__dirname, '..', '..');
// 允许覆盖 profile 目录：便于多账号隔离，或在配置损坏时用干净目录排查
const USER_DATA =
  process.env.HUOKE_USER_DATA || process.env.ALISHAN_USER_DATA || path.join(ROOT, '.electron-data');
const PORT = Number((process.env.HUOKE_HOST_PORT || process.env.ALISHAN_HOST_PORT) || 8791);

// 崩溃留痕：主进程异常退出时 Electron 往往一行日志都不给，只能自己落盘
const CRASH_LOG = path.join(ROOT, '.data', 'host-crash.log');
function crashLog(tag, err) {
  try {
    fs.mkdirSync(path.dirname(CRASH_LOG), { recursive: true });
    const stack = err && err.stack ? err.stack : String(err);
    fs.appendFileSync(CRASH_LOG, `[${new Date().toISOString()}] ${tag}: ${stack}\n`);
  } catch {
    /* 连日志都写不了就没办法了 */
  }
}
process.on('uncaughtException', (err) => {
  crashLog('uncaughtException', err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  crashLog('unhandledRejection', err);
});

fs.mkdirSync(USER_DATA, { recursive: true });
app.setPath('userData', USER_DATA);

let win = null; // 抖音自动化窗口（默认隐藏）
let uiWin = null; // 产品主窗口（看板）
let SEL = null;
let pageOp = null;
let TIMING = null; // 养号时序纯函数（src/tasks/nurture-timing.mjs）
let SCORE = null; // 「复制链接」候选打分（src/collect/copy-link-score.mjs）
let TIME = null; // 相对时间解析（src/collect/relative-time.mjs）

// 视频标题过滤（与 src/pipeline/video-filter.mjs 同规则）
function parseKwList(v) {
  return String(v || '')
    .split(/[,，、\n|]/)
    .map((x) => x.trim())
    .filter(Boolean);
}
function titlePasses(title, include, exclude) {
  const t = String(title || '').toLowerCase();
  for (const w of exclude) if (w && t.includes(w.toLowerCase())) return false;
  if (!include.length) return true;
  return include.some((w) => w && t.includes(w.toLowerCase()));
}

// 采集进度（供看板轮询显示「视频 8/26 · 评论 120」）
let collectProgress = { running: false, keyword: '', videosTotal: 0, videosDone: 0, comments: 0, startedAt: 0 };
let ready = false;
const log = (...a) => console.log('[host]', ...a);

async function loadPageHelpers() {
  const selUrl = pathToFileURL(path.join(ROOT, 'src', 'collect', 'selectors.mjs')).href;
  const pageUrl = pathToFileURL(path.join(ROOT, 'src', 'collect', 'page-script.mjs')).href;
  const timingUrl = pathToFileURL(path.join(ROOT, 'src', 'tasks', 'nurture-timing.mjs')).href;
  const scoreUrl = pathToFileURL(path.join(ROOT, 'src', 'collect', 'copy-link-score.mjs')).href;
  const timeUrl = pathToFileURL(path.join(ROOT, 'src', 'collect', 'relative-time.mjs')).href;
  const sel = await import(selUrl);
  const page = await import(pageUrl);
  const timing = await import(timingUrl);
  const score = await import(scoreUrl);
  const time = await import(timeUrl);
  SEL = sel.SEL;
  pageOp = page.pageOp;
  TIMING = timing;
  SCORE = score;
  TIME = time;
  return { HOME: sel.HOME_URL, SEARCH: sel.SEARCH_URL };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ─────────────────── 外部协议 / 弹窗 / 权限守卫 ───────────────────
//
// 为什么必须有这一层：
//   抖音 PC 页会请求打开 `bytedance://` 之类的自定义协议（「打开抖音 App」等入口）。
//   Electron 默认把非 http(s) 的 window.open / 导航交给操作系统处理，
//   Windows 上没有注册该协议的应用程序，于是弹出
//   「Get an app to open this 'bytedance' link / 浏览 Microsoft Store」。
//   原版正是靠 configureSessionExternalProtocolGuard / attachProtocolGuard /
//   installShellOpenExternalGuard 三处守卫解决同一问题。
//
// 做法：只放行 http/https，其余在 webContents 层直接拦掉，绝不落到 shell/OS。

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

function isAllowedUrl(raw) {
  try {
    return ALLOWED_SCHEMES.has(new URL(String(raw)).protocol);
  } catch {
    return false;
  }
}

function installProtocolGuards(sessionRef) {
  app.on('web-contents-created', (_e, contents) => {
    // 1) 禁止页面开新窗口；返回 deny 后 Electron 不会调用 shell.openExternal
    contents.setWindowOpenHandler(({ url }) => {
      log(`[guard] 拦截新窗口: ${String(url).slice(0, 140)}`);
      return { action: 'deny' };
    });

    // 2) 拦截非 http(s) 的导航与重定向（location.href = 'bytedance://...' 走这里）
    const blockNonHttp = (event, url) => {
      if (isAllowedUrl(url)) return;
      event.preventDefault();
      log(`[guard] 拦截非 http(s) 导航: ${String(url).slice(0, 140)}`);
    };
    contents.on('will-navigate', (event, url) => blockNonHttp(event, url));
    contents.on('will-redirect', (event, url) => blockNonHttp(event, url));
    contents.on('will-frame-navigate', (event) => blockNonHttp(event, event.url));

    // 3) webview 一律不允许挂载
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
      log('[guard] 拦截 webview 挂载');
    });
  });

  // 4) 采集不需要任何权限（摄像头/麦克风/通知/地理位置…），全部拒绝
  try {
    sessionRef.setPermissionRequestHandler((_wc, permission, cb) => {
      log(`[guard] 拒绝权限申请: ${permission}`);
      cb(false);
    });
    sessionRef.setPermissionCheckHandler(() => false);
  } catch (err) {
    log('[guard] 权限守卫安装失败:', err.message);
  }
}

/**
 * 用 cookie 判断登录态（比 DOM 可靠：抖音未登录时也可能渲染出导航/通知入口）。
 * 抖音登录后会出现 sessionid / sid_guard 之类会话 cookie。
 */
async function loginStatusFromCookies() {
  try {
    const cookies = await session.defaultSession.cookies.get({ url: 'https://www.douyin.com' });
    const names = new Set(cookies.map((c) => c.name));
    const signals = ['sessionid', 'sessionid_ss', 'sid_guard', 'uid_tt', 'passport_assist_user'].filter((n) =>
      names.has(n),
    );
    return { loggedIn: names.has('sessionid') || names.has('sid_guard'), signals, cookieCount: cookies.length };
  } catch (err) {
    return { loggedIn: false, signals: [], error: err.message };
  }
}

/** 在渲染进程里执行一个 pageOp，返回结果。 */
async function exec(op, arg = {}) {
  if (!win || win.isDestroyed()) throw new Error('窗口未就绪');
  const code = `(${pageOp.toString()})(${JSON.stringify(SEL)}, ${JSON.stringify(op)}, ${JSON.stringify(arg)})`;
  return win.webContents.executeJavaScript(code, true);
}

async function navigate(url, timeoutMs = 45000) {
  // 宿主自身也不允许把窗口导到非 http(s) 地址
  if (!isAllowedUrl(url)) {
    throw new Error(`拒绝导航到非 http(s) 地址: ${url}`);
  }
  const done = new Promise((resolve) => {
    const onLoad = () => {
      win.webContents.off('did-finish-load', onLoad);
      resolve(true);
    };
    win.webContents.once('did-finish-load', onLoad);
    setTimeout(() => resolve(false), timeoutMs);
  });
  await win.loadURL(url).catch(() => {});
  const ok = await done;
  await wait(1500);
  return ok;
}

function createWindow() {
  // 自动化窗口：程序在它里面操作抖音。默认隐藏 —— 用户平时只看到看板窗口。
  // 需要扫码登录时才由 /login/open 显示出来。
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    title: '获客智能体 · 抖音登录',
    autoHideMenuBar: true,
    webPreferences: {
      // 采集脚本走 executeJavaScript，不需要 nodeIntegration
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  // 去掉 File/Edit/View/Window/Help 菜单栏——它只会让人误以为是开发工具
  try {
    win.setMenu(null);
    win.setMenuBarVisibility(false);
  } catch {
    /* 忽略 */
  }
  win.on('closed', () => {
    win = null;
  });

  // 渲染进程诊断：脚本报错/资源失败会让 SPA 播不出内容，却没有 DOM 痕迹
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) log(`[renderer:${level}] ${String(message).slice(0, 300)} (${sourceId || ''}:${line || 0})`);
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log(`[load-fail] ${code} ${desc} ${url}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    log('[renderer-gone]', JSON.stringify(details));
  });

  return win;
}

/**
 * 产品主窗口：直接加载本地看板，用户平时只看这一个窗口。
 * 网关还没起来时显示「等待服务」页并自动重试，不让用户面对空白窗口。
 */
function createUiWindow() {
  const UI_URL = process.env.HUOKE_UI_URL || process.env.ALISHAN_UI_URL || 'http://127.0.0.1:8790/';
  uiWin = new BrowserWindow({
    width: 1440,
    height: 960,
    show: true,
    title: '获客智能体',
    autoHideMenuBar: true,
    backgroundColor: '#0b0f16',
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  try {
    uiWin.setMenu(null);
    uiWin.setMenuBarVisibility(false);
  } catch {
    /* 忽略 */
  }

  const loading = `data:text/html;charset=utf-8,${encodeURIComponent(`
    <html><head><meta charset="utf-8"><title>获客智能体</title>
    <style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;
    background:#0b0f16;color:#e6edf7;font:15px/1.7 "Microsoft YaHei",system-ui}
    .b{text-align:center}.s{color:#8b98a9;font-size:13px;margin-top:10px}</style></head>
    <body><div class="b"><div style="font-size:19px;font-weight:600">获客智能体 启动中…</div>
    <div class="s">正在等待本地服务就绪，稍等几秒会自动进入</div></div></body></html>`)}`;

  let tries = 0;
  const go = async () => {
    if (!uiWin || uiWin.isDestroyed()) return;
    try {
      await uiWin.loadURL(UI_URL);
    } catch {
      tries++;
      if (tries <= 60) {
        try {
          await uiWin.loadURL(loading);
        } catch {
          /* 忽略 */
        }
        setTimeout(go, 1500);
      }
    }
  };
  go();

  uiWin.on('closed', () => {
    uiWin = null;
    // 关掉主窗口就等于退出整个应用
    app.quit();
  });

  return uiWin;
}

// ─────────────────── 采集流程 ───────────────────

/** 轮询某个页面操作直到满足条件（抖音结果是异步渲染的，固定 sleep 不可靠）。 */
async function waitFor(op, predicate, { timeoutMs = 40000, intervalMs = 1200, arg = {} } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      last = await exec(op, arg);
      if (predicate(last)) return last;
    } catch {
      /* 页面可能正在导航，继续等 */
    }
    await wait(intervalMs);
  }
  return last;
}

async function collectSearch({ keyword, maxVideos = 12, maxScrolls = 8, maxAgeDays = 0 }) {
  const url = `https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=video`;
  log('打开搜索页', url);
  await navigate(url);

  // 首次冷启动可能要 20~40s 才渲染出结果
  const first = await waitFor('searchCards', (r) => (r?.count || 0) > 0, { timeoutMs: 45000 });
  log(`首批卡片 ${first?.count || 0} 个`);

  const seen = new Map();
  for (const c of first?.cards || []) seen.set(c.id, c);

  let stagnant = 0;
  for (let i = 0; i < maxScrolls && seen.size < maxVideos; i++) {
    const before = seen.size;
    await exec('scroll', { delta: 900 });
    await wait(1500);
    const r = await exec('searchCards').catch(() => null);
    for (const c of r?.cards || []) if (!seen.has(c.id)) seen.set(c.id, c);

    if (seen.size <= before) stagnant++;
    else stagnant = 0;
    if (stagnant >= 3) break;
  }

  // 按「作品发布时间」二次筛选（原版：超出范围的视频自动跳过）
  const all = [...seen.values()];
  const videos = [];
  let skippedOld = 0;
  for (const v of all) {
    if (videos.length >= maxVideos) break;
    const parsed = TIME?.parseRelativeTime ? TIME.parseRelativeTime(v.publishText) : null;
    const days = parsed ? parsed.days : null;
    if (TIME?.withinMaxAge && !TIME.withinMaxAge(days, maxAgeDays)) {
      skippedOld++;
      continue;
    }
    videos.push({ ...v, publishDays: days });
  }
  log(
    `搜索到 ${videos.length} 个视频` +
      (maxAgeDays > 0 ? `（按发布时间跳过 ${skippedOld} 个，限 ${maxAgeDays} 天内）` : ''),
  );
  return videos;
}

async function collectCommentsForVideo(video, { maxComments = 40, maxScrolls = 6 }) {
  // 直接打开详情页比点卡片 + 处理模态框更稳
  await navigate(`https://www.douyin.com/video/${video.id}`);
  await wait(3000); // 让 SPA 自己开始渲染，避免一进来就高频注入脚本

  const arg = { skipAuthor: video.author };
  await waitFor('comments', (r) => (r?.count || 0) > 0, { timeoutMs: 35000, intervalMs: 2000, arg });

  const seen = new Map();
  let stagnant = 0;
  for (let i = 0; i < maxScrolls && seen.size < maxComments; i++) {
    const r = await exec('comments', arg).catch(() => null);
    for (const c of r?.comments || []) {
      // 按「作者+正文」去重；同一用户的多条评论都保留，交由 AI 与库层处理
      const key = `${c.author}|${c.text}`;
      if (!seen.has(key)) {
        seen.set(key, {
          ...c,
          videoId: video.id,
          videoTitle: video.title || r.videoTitle || '',
        });
      }
    }
    if (seen.size >= maxComments) break;

    const before = seen.size;
    await exec('scrollComments', { delta: 700 });
    await wait(1300);
    if (seen.size <= before) stagnant++;
    else stagnant = 0;
    if (stagnant >= 3) break;
  }

  return [...seen.values()].slice(0, maxComments);
}

async function collectAll({ keyword, maxVideos = 12, maxComments = 40, maxAgeDays = 0, maxCommentsPerVideo = 0, staySeconds = 0, includeTitleKeywords = '', excludeTitleKeywords = '' }) {
  collectProgress = { running: true, keyword, videosTotal: 0, videosDone: 0, comments: 0, startedAt: Date.now() };
  try {
    return await collectAllInner({ keyword, maxVideos, maxComments, maxAgeDays, maxCommentsPerVideo, staySeconds, includeTitleKeywords, excludeTitleKeywords });
  } finally {
    collectProgress = { ...collectProgress, running: false, finishedAt: Date.now() };
  }
}

async function collectAllInner({ keyword, maxVideos = 12, maxComments = 40, maxAgeDays = 0, maxCommentsPerVideo = 0, staySeconds = 0, includeTitleKeywords = '', excludeTitleKeywords = '' }) {
  const login = await loginStatusFromCookies();
  if (!login.loggedIn) {
    const dom = await exec('status').catch(() => ({}));
    return {
      ok: false,
      code: 'NOT_LOGGED_IN',
      message: '抖音未登录。请调用 POST /login/open 让窗口显示登录页，扫码后再试。',
      login: { cookie: login, dom },
    };
  }

  let videos = await collectSearch({ keyword, maxVideos, maxAgeDays });

  // 标题过滤：把不相关的视频挡在抓评论之前（省时间，也避免污染线索）
  const incKw = parseKwList(includeTitleKeywords);
  const excKw = parseKwList(excludeTitleKeywords);
  if (incKw.length || excKw.length) {
    const before = videos.length;
    videos = videos.filter((v) => titlePasses(v.title, incKw, excKw));
    log(
      `标题过滤：${before} → ${videos.length}（丢弃 ${before - videos.length}）` +
        (incKw.length ? ` 必含=[${incKw.join(',')}]` : '') +
        (excKw.length ? ` 排除=[${excKw.join(',')}]` : ''),
    );
  }

  collectProgress.videosTotal = videos.length;
  const comments = [];
  const errors = [];
  for (const v of videos) {
    if (comments.length >= maxComments) break;
    try {
      // 「视频停留（秒）」：原版每个视频停留 7~10 秒再抓，模拟真人浏览
      if (staySeconds > 0) await wait(Math.round(staySeconds * 1000));
      // 每个视频最多抓 N 条（原版 maxCommentsPerVideo，0=不限）
      const perVideo = maxCommentsPerVideo > 0 ? maxCommentsPerVideo : Number.MAX_SAFE_INTEGER;
      const budget = Math.min(maxComments - comments.length, perVideo);
      const got = await collectCommentsForVideo(v, { maxComments: budget });
      comments.push(...got);
      collectProgress.videosDone++;
      collectProgress.comments = comments.length;
      log(`  ${v.id} 取到 ${got.length} 条评论`);
    } catch (err) {
      log(`  ${v.id} 失败: ${err.message}`);
      errors.push({ videoId: v.id, message: err.message });
    }
  }

  return { ok: true, source: 'electron', videos, comments: comments.slice(0, maxComments), errors };
}

// ─────────────────── 私信触达（P6）───────────────────

/**
 * 打开与目标用户的私信会话。
 * stage:
 *   'open' → 只打开会话并报告状态（默认，不动会话内容）
 *   'type' → 额外把文本输入到输入框（不发送）
 *   'send' → 真正点击发送（调用方必须显式确认）
 */
async function dmPrepare({ secUid, nickname, text, stage = 'open' }) {
  if (!secUid) return { ok: false, code: 'MISSING_SEC_UID', message: '缺少 secUid，无法定位目标用户' };

  const profileUrl = `https://www.douyin.com/user/${encodeURIComponent(secUid)}`;
  await navigate(profileUrl);
  await wait(2500);

  let st = await exec('dmState').catch((e) => ({ error: e.message }));
  if (st.risk) {
    return { ok: false, code: 'RISK_DETECTED', message: '页面出现验证/风控标志，已中止', state: st };
  }

  // 已经在会话里（编辑框就绪）就不必再点
  if (!st.panelOpen) {
    if (!st.hasChatButton) {
      return { ok: false, code: 'NO_CHAT_BUTTON', message: '未找到私信入口（可能未登录/被限制/主页结构变化）', state: st };
    }
    const opened = await exec('dmOpenChat');
    log('点击私信入口', JSON.stringify(opened));

    // 原版 PROFILE_DM_OPEN_WAIT_MS = 60s：等编辑器出现，期间可能显示「私信加载中」
    const ready = await waitFor('dmState', (r) => r?.panelOpen || r?.risk, {
      timeoutMs: 60000,
      intervalMs: 1500,
    });
    st = ready || st;
    if (st.risk) return { ok: false, code: 'RISK_DETECTED', message: '打开会话过程中出现风控标志', state: st };
    if (!st.panelOpen) {
      return {
        ok: false,
        code: 'EDITOR_TIMEOUT',
        message: st.loading ? '私信加载超时（停在「私信加载中」）' : '聊天面板没有打开（已等 60s）',
        state: st,
      };
    }
  }

  // 身份校验：尽量确认会话确实是目标用户，避免发错人
  const head = String(st.pageHead || '');
  const urlOk = String(st.url || '').includes(secUid);
  const nameOk = nickname ? head.includes(nickname) : true;
  const identity = { urlOk, nameOk, verified: urlOk || nameOk };

  // state 先留空，输入/发送完成后用最新状态覆盖（否则会返回到输入前的快照，误导调用方）
  const result = { ok: true, stage, state: st, identity };

  if (stage === 'open') return result;

  // 聚焦前先用可信鼠标点一下输入框。
  // 抖音的 contenteditable 需要真实点击才拿得到焦点，单靠 element.focus()
  // 在部分会话里无效（真实踩到过：code=FOCUS_FAILED）。
  async function focusEditor() {
    const box = await exec('rectOf', { selector: SEL.dmEditor[0] }).catch(() => null);
    if (box?.found && box.w > 0 && box.h > 0) {
      await clickAt(box.x, box.y);
      await wait(350);
    }
    return exec('dmFocus');
  }

  // 只探测焦点，不输入任何内容（诊断用，安全）
  if (stage === 'focus') {
    let f0 = await focusEditor();
    if (!f0?.focused) {
      await wait(600);
      f0 = await focusEditor();
    }
    return { ...result, ok: !!f0?.focused, stage: 'focus', focused: f0, code: f0?.focused ? null : 'FOCUS_FAILED' };
  }

  if (!text) return { ...result, ok: false, code: 'MISSING_TEXT', message: 'stage=type/send 需要 text' };

  // 真正发送前必须已确认身份，否则宁可失败也不发错人
  if (stage === 'send' && !identity.verified) {
    return { ...result, ok: false, code: 'IDENTITY_UNVERIFIED', message: '无法确认已进入目标用户会话，拒绝发送' };
  }

  let focused = await focusEditor();
  if (!focused?.focused) {
    await wait(600);
    focused = await focusEditor();
  }
  if (!focused?.focused) {
    return { ...result, ok: false, code: 'FOCUS_FAILED', message: '输入框聚焦失败（已尝试可信点击）', focused };
  }

  // 用 Electron 的真实文本输入，React/Draft 才会正确更新内部状态。
  //
  // 坑：自动化窗口在单窗口改造后是隐藏的，隐藏窗口收不到 insertText 的文本输入
  // （点击事件能收到，文本不行）。所以这里做一次自愈：
  //   先聚焦 webContents 试一次 → 没进去就临时显示窗口（不抢焦点）再试 → 成功后恢复隐藏。
  const wasHidden = !win.isVisible();
  const readEditor = async () => {
    const st = await exec('dmState').catch(() => null);
    return String(st?.editorText || '').replace(/\u200b/g, '').trim();
  };

  // 0) CDP Input.insertText：Slate 编辑器只认受信输入事件。
  //    用 execCommand 改 DOM 的话，Slate 内部 value 仍是空的，发送处理器会直接返回（按钮不禁用、也不报错）。
  let cdpTyped = '';
  try {
    await restoreFocus();
    await focusEditor();
    await wait(200);
    await cdpSend('Input.insertText', { text: String(text) });
    await wait(700);
    const st0 = await exec('dmState').catch(() => ({}));
    cdpTyped = String(st0.editorText || '').replace(/\u200b/g, '').trim();
    if (cdpTyped) log('dm 输入走 CDP Input.insertText，长度', cdpTyped.length);
  } catch (e) {
    log('cdp insertText 失败:', e.message);
  }

  // 原生输入需要活动窗口，先把自动化窗口显示出来（原版本身就是可见窗口）
  try {
    if (!win.isVisible()) win.show();
    win.focus();
    win.webContents.focus?.();
    await wait(400);
  } catch {
    /* 忽略 */
  }

  win.webContents.focus?.();
  win.webContents.insertText(String(text));
  await wait(700);
  let typed = cdpTyped || (await readEditor());

  if (!typed) {
    // 第 2 级：显示但不抢焦点
    try {
      if (wasHidden) win.showInactive();
      win.webContents.focus?.();
      await wait(400);
    } catch {
      /* 忽略 */
    }
    win.webContents.insertText(String(text));
    await wait(900);
    typed = await readEditor();
  }

  if (!typed) {
    // 第 3 级：真正激活窗口（insertText 需要活动窗口才送得进文本事件）。
    // 这时候用户会看到聊天窗口弹出来 —— 对「真发私信」这种用户主动发起的动作是合理的。
    try {
      win.show();
      win.focus();
      win.webContents.focus?.();
      await wait(800);
    } catch {
      /* 忽略 */
    }
    const again = await exec('dmFocus').catch(() => null);
    win.webContents.insertText(String(text));
    await wait(1000);
    typed = await readEditor();
    // 已经激活过就不再自动隐藏，避免用户正在看时窗口突然消失
  }

  if (!typed) {
    // 第 4 级：页面内逐字符 IME 序列（移植原版 insertTextIntoEditable）。
    // 它不依赖操作系统焦点，是隐藏窗口下唯一可靠的文本入口。
    const r = await exec('dmTypeText', { text: String(text) }).catch(() => null);
    if (r?.ok) {
      typed = r.editorText;
      log('dm 输入走页面内 IME 序列，文本长度', String(typed).length);
    } else if (r?.reason) {
      log('dm 页面内输入失败:', r.reason);
    }
  }

  // 关键：文本没进去就必须失败，不能返回 ok:true（这是之前的真 bug）
  if (!typed) {
    return {
      ...result,
      ok: false,
      code: 'TYPE_FAILED',
      message: '文本没有进入输入框（四种输入方式都没成功）',
      typedText: '',
      state: await exec('dmState').catch(() => ({})),
    };
  }
  log('dm 文本已进入输入框，长度', String(typed).length);
  result.typedText = typed;
  result.state = await exec('dmState').catch(() => st);
  await wait(800);

  const afterType = await exec('dmState').catch(() => ({}));
  result.typed = { editorText: afterType.editorText || '', length: String(afterType.editorText || '').length };
  if (!result.typed.length) {
    return { ...result, ok: false, code: 'TYPE_FAILED', message: '输入后输入框仍为空', state: afterType };
  }

  if (stage === 'type') return { ...result, sent: false };

  // 发送：先找按钮，找不到就发「可信回车」。
  // 原版有 simulateTrustedEnter，抖音 IM 本身也是回车发送，按钮常是纯 SVG 图标（无文案、无 data-e2e），
  // 只靠选择器找按钮不可靠。
  // 发送：按原版 trustedInputSimulation 的分层顺序逐级尝试。
  //   1) CDP 点击发送键（Input.dispatchMouseEvent）
  //   2) CDP 回车（Input.dispatchKeyEvent，windowsVirtualKeyCode=13）
  //   3) sendInputEvent 回车兜底
  // 每步之后都读输入框：清空即视为已发送，不再继续。
  await restoreFocus();

  const editorCleared = async () => {
    const st0 = await exec('dmState').catch(() => ({}));
    return !String(st0.editorText || '').replace(/\u200b/g, '').trim();
  };

  const tries = [];
  let sendVia = '';

  const cands = await exec('dmSendCandidates').catch(() => null);
  const btn = (cands?.candidates || [])[0];
  if (btn && btn.w > 0) {
    try {
      await cdpClick(btn.x, btn.y);
      sendVia = 'cdp-click';
      tries.push({ via: 'cdp-click', rect: { x: btn.x, y: btn.y, w: btn.w, h: btn.h } });
      await wait(1600);
    } catch (e) {
      tries.push({ via: 'cdp-click', error: e.message });
      log('cdp 点击发送键失败:', e.message);
    }
  } else {
    tries.push({ via: 'cdp-click', skipped: '未找到发送键' });
  }

  if (!(await editorCleared())) {
    try {
      await focusEditor();
      await cdpKey('Enter', 13);
      sendVia = 'cdp-enter';
      tries.push({ via: 'cdp-enter' });
      await wait(1600);
    } catch (e) {
      tries.push({ via: 'cdp-enter', error: e.message });
      log('cdp 回车失败:', e.message);
    }
  }

  if (!(await editorCleared())) {
    await focusEditor();
    await wait(150);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
    await wait(80);
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
    sendVia = 'sendinput-enter';
    tries.push({ via: 'sendinput-enter' });
    await wait(1600);
  }

  result.send = { tries };
  result.sendVia = sendVia || 'none';
  log('dm 发送尝试:', JSON.stringify(tries), ' 最终:', result.sendVia);

  await wait(2000);
  const afterSend = await exec('dmState').catch(() => ({}));
  const cleared = !String(afterSend.editorText || '').replace(/\u200b/g, '').trim();
  result.sent = cleared;
  result.afterSend = { editorText: afterSend.editorText || '', risk: !!afterSend.risk };
  if (afterSend.risk) {
    return { ...result, ok: false, code: 'RISK_AFTER_SEND', message: '发送后出现风控标志', state: afterSend };
  }
  if (!cleared) {
    return { ...result, ok: false, code: 'SEND_UNCONFIRMED', message: '点击发送后输入框未清空，发送可能未生效' };
  }

  return result;
}

// ─────────────────── 关注（P9）───────────────────

/**
 * 打开目标用户主页并处理关注。
 * stage: 'open'（默认，只看状态）/ 'click'（真正点关注，必须 confirm:true）
 */
async function followPrepare({ secUid, stage = 'open', confirm = false }) {
  if (!secUid) return { ok: false, code: 'MISSING_SEC_UID', message: '缺少 secUid' };

  await navigate(`https://www.douyin.com/user/${encodeURIComponent(secUid)}`);
  await wait(2500);

  let st = await exec('followState').catch((e) => ({ error: e.message }));
  if (st.error) return { ok: false, code: 'PAGE_ERROR', message: st.error };
  if (st.risk) return { ok: false, code: 'RISK_DETECTED', message: '页面出现风控/验证标志', state: st };
  if (!st.found) {
    return { ok: false, code: 'NO_FOLLOW_BUTTON', message: '未找到关注按钮（可能未登录、被限制或主页结构变化）', state: st };
  }

  const base = { ok: true, stage, state: st };
  if (st.following) return { ...base, alreadyFollowing: true, clicked: false };
  if (stage === 'open') return { ...base, canFollow: true };

  if (confirm !== true) {
    return { ...base, ok: false, code: 'CONFIRM_REQUIRED', message: 'stage=click 必须传 confirm:true' };
  }

  const r = await exec('clickFollow');
  if (!r?.clicked) return { ...base, ok: false, code: 'CLICK_FAILED', message: r?.reason || '点击失败', click: r };

  await wait(1800);
  const after = await exec('followState').catch(() => ({}));
  const confirmed = !!after.following;
  return {
    ...base,
    ok: confirmed,
    clicked: true,
    before: r.before,
    after: { text: after.text, following: after.following, risk: after.risk },
    code: confirmed ? null : 'FOLLOW_UNCONFIRMED',
    message: confirmed ? undefined : '点击后按钮未变为「已关注」，可能弹出二次确认或被限制',
  };
}

// ─────────────────── 作品发布（P10）───────────────────

/**
 * 打开创作者发布页并处理作品编辑。
 * stage:
 *   'open'   → 只探测页面状态（默认）
 *   'fill'   → 填标题 + 正文（不提交）
 *   'submit' → 填完后真正点发布（必须 confirm:true 且素材已就绪）
 *
 * 注意：这里不负责上传视频文件（需要文件选择器）；素材需先在页面上传完成，
 * probe.uploadReady 为真才允许进入 fill / submit。
 */
async function publishPrepare({ stage = 'open', title, description, confirm = false }) {
  await navigate(SEL.publishUrl);
  await wait(3000);

  let probe = await exec('publishProbe').catch((e) => ({ error: e.message }));
  if (probe.error) return { ok: false, code: 'PAGE_ERROR', message: probe.error };
  if (probe.hasLogin) {
    return { ok: false, code: 'NOT_LOGGED_IN', message: '创作者中心未登录（可能需要在窗口内登录 creator.douyin.com）', probe };
  }

  const base = { ok: true, stage, probe };
  if (stage === 'open') return base;

  if (!probe.editReady) {
    return {
      ...base,
      ok: false,
      code: 'NOT_EDIT_PAGE',
      message: '不在作品编辑页：需要先上传素材并等待解析完成（probe.editReady=false）',
    };
  }

  const filled = {};

  if (title) {
    const t = await exec('publishFillTitle', { title }).catch((e) => ({ ok: false, reason: e.message }));
    filled.title = { ok: !!t?.ok, value: t?.value, reason: t?.reason };
    if (!t?.ok) return { ...base, ok: false, code: 'TITLE_FAILED', message: t?.reason || '标题填写失败', filled };
  }

  if (description) {
    const f = await exec('publishFocusDesc');
    if (!f?.focused) return { ...base, ok: false, code: 'FOCUS_FAILED', message: '正文编辑器聚焦失败', filled };
    // 正文必须走原生输入：Slate 靠 beforeinput 才会保存真实文案
    win.webContents.insertText(String(description));
    await wait(600);
    await exec('publishCommit');
    await wait(300);
    const d = await exec('publishDescText').catch(() => ({}));
    filled.description = d?.text ?? null;
  }

  const after = await exec('publishProbe').catch(() => probe);
  const result = { ...base, probe: after, filled };

  if (stage === 'fill') return { ...result, ok: true };

  if (confirm !== true) {
    return { ...result, ok: false, code: 'CONFIRM_REQUIRED', message: 'stage=submit 必须传 confirm:true' };
  }
  if (!after.uploadReady) {
    return {
      ...result,
      ok: false,
      code: 'NOT_UPLOAD_READY',
      message: `素材未就绪，拒绝提交（processing=${after.processing} assetReady=${after.assetReady} error=${after.error || '无'}）`,
    };
  }

  const clicked = await exec('publishSubmit');
  if (!clicked?.clicked) {
    return { ...result, ok: false, code: 'SUBMIT_BLOCKED', message: clicked?.reason || '发布按钮不可点', submit: clicked };
  }

  // 只认明确回执：成功/失败文案，pending 继续等
  let receipt = { ok: null, kind: 'pending' };
  for (let i = 0; i < 20; i++) {
    await wait(1500);
    receipt = await exec('publishResult').catch(() => ({ ok: null, kind: 'pending' }));
    if (receipt.ok !== null) break;
  }

  return {
    ...result,
    ok: receipt.ok === true,
    submitted: true,
    receipt,
    code: receipt.ok === true ? null : receipt.ok === false ? 'PUBLISH_FAILED' : 'RECEIPT_PENDING',
    message: receipt.ok === true ? `发布成功：${receipt.kind}` : `未拿到成功回执（${receipt.kind}）`,
  };
}

// ─────────────────── 指定视频：全量评论采集 ───────────────────
//
// 双通道（与原版 apiHooks + DOM 兜底同一套思路）：
//   1. 安装 comment/list 接口 hook → 拿 total / cid / 点赞 / 回复数等结构化字段
//   2. DOM 抽取 → 兜住 hook 安装之前已经渲染的首批评论，以及接口改版的场景
// 结束条件：接口 total 已达标，或（列表到底 + 无可展开回复 + 非加载中）连续命中，或持续无新增。

const VIDEO_ID_RE = /(?:video|note)\/(\d{6,})|modal_id=(\d{6,})|item_ids=(\d{6,})/;
const SHORT_LINK_RE = /^https?:\/\/v\.douyin\.com\//i;

/** 把「视频 URL / 短链 / 纯 ID」解析成视频 ID。 */
async function resolveVideoId(input) {
  const raw = String(input || '').trim();
  if (/^\d{6,}$/.test(raw)) return { id: raw, via: 'digits' };
  const m = raw.match(VIDEO_ID_RE);
  if (m) return { id: m[1] || m[2] || m[3], via: 'url' };

  if (SHORT_LINK_RE.test(raw)) {
    // 短链要跟着跳转走完，才能拿到 /video/<id>（中途还会经过 iesdouyin 分享页）
    let cur = raw;
    for (let i = 0; i < 8; i++) {
      const cand = cur.match(VIDEO_ID_RE);
      if (cand) return { id: cand[1] || cand[2] || cand[3], via: 'short-link' };
      let resp;
      try {
        resp = await fetch(cur, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'user-agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          },
        });
      } catch (err) {
        return { id: null, via: 'short-link', error: `短链解析失败：${err.message}` };
      }
      const loc = resp.headers.get('location');
      if (!loc) break;
      cur = new URL(loc, cur).toString();
    }
    const finalMatch = cur.match(VIDEO_ID_RE);
    if (finalMatch) return { id: finalMatch[1] || finalMatch[2] || finalMatch[3], via: 'short-link' };
    return { id: null, via: 'short-link', error: `短链未跳到视频页：${cur.slice(0, 200)}` };
  }

  return { id: null, via: 'unknown', error: '无法识别的视频标识' };
}

/**
 * 采集指定视频的全部评论。
 * @returns { videoId, videoTitle, meta, total, comments[], stats[] }
 */
async function collectVideoComments(opts = {}) {
  const {
    videoInput,
    maxComments = 3000,
    maxRounds = 220,
    expandReplies = true,
    useHook = true,
  } = opts;

  const resolved = await resolveVideoId(videoInput);
  if (!resolved.id) {
    return { ok: false, code: 'VIDEO_ID_UNRESOLVED', message: resolved.error || '视频 ID 解析失败', resolved };
  }
  const videoId = resolved.id;

  await navigate(`https://www.douyin.com/video/${videoId}`);
  await wait(3500);

  const meta = await exec('videoMeta').catch(() => ({}));
  log(`视频 ${videoId} 标题=${String(meta?.title || '').slice(0, 40)} 作者=${meta?.author || '-'}`);

  if (useHook) {
    const hook = await exec('installCommentHook', { maxBuffered: 900 }).catch((e) => ({ error: e.message }));
    log(`接口 hook: ${JSON.stringify(hook)}`);
  }

  const byCid = new Map(); // 接口通道（权威）
  const byText = new Map(); // DOM 通道兜底
  let total = null;
  let rounds = 0;
  let stagnant = 0;
  let endHits = 0;
  let prevMerged = -1;
  let lastDom = null;
  const timeline = [];

  for (; rounds < maxRounds; rounds++) {
    // ① 排空接口 hook
    if (useHook) {
      const drained = await exec('drainCommentHook').catch(() => null);
      for (const b of drained?.batches || []) {
        if (typeof b.total === 'number' && b.total > 0) total = Math.max(total || 0, b.total);
        for (const c of b.comments || []) {
          if (!c.cid) continue;
          const prev = byCid.get(c.cid);
          if (!prev) byCid.set(c.cid, { ...c, isReplyBatch: !!b.isReply });
          else if (!prev.text && c.text) byCid.set(c.cid, { ...prev, ...c });
        }
      }
    }

    // ② 展开「展开N条回复」，把二级/三级评论也拉出来
    if (expandReplies) {
      const ex = await exec('expandReplies', { limit: 25 }).catch(() => null);
      if (ex?.clicked) await wait(1000);
    }

    // ③ DOM 抽取
    const dom = await exec('commentsFull').catch(() => null);
    lastDom = dom;
    const domComments = dom?.comments || [];
    for (const c of domComments) {
      const key = `${c.depth}|${c.author}|${c.text}`;
      if (!byText.has(key)) byText.set(key, c);
    }

    // ④ 结束判定
    const stats = await exec('commentStats').catch(() => ({})) || {};
    const apiCount = byCid.size;
    const merged = apiCount + countUnmatched(byCid, byText);
    timeline.push({ round: rounds + 1, api: apiCount, dom: byText.size, items: stats.items || 0, total, atEnd: !!stats.atEnd, expandable: stats.expandable || 0, loading: !!stats.loading });
    log(
      `  轮次 ${rounds + 1}: api=${apiCount} dom=${byText.size} 合并=${merged} total=${total ?? '-'} 渲染=${stats.items || 0} 可展开=${stats.expandable || 0} 到底=${stats.atEnd ? 'Y' : 'N'}`,
    );

    if (merged >= maxComments) {
      log('  达到 maxComments 上限，停止');
      break;
    }
    if (total != null && merged >= total) {
      log('  已达到接口声明的评论总数，停止');
      break;
    }

    const done = !!stats.atEnd && !stats.loading && (stats.expandable || 0) === 0;
    endHits = done ? endHits + 1 : 0;
    if (endHits >= 2) {
      log('  列表到底且无可展开回复，停止');
      break;
    }

    // ⑤ 滚动加载下一页
    await exec('scrollComments', { delta: 900 }).catch(() => null);
    await wait(1400);

    stagnant = merged > prevMerged ? 0 : stagnant + 1;
    prevMerged = merged;
    if (stagnant >= 6 && !stats.loading) {
      log('  连续多轮无新增，停止');
      break;
    }
  }

  const comments = mergeChannels(byCid, byText);
  const title = meta?.title || lastDom?.videoTitle || '';
  return {
    ok: true,
    source: 'electron',
    videoId,
    videoUrl: `https://www.douyin.com/video/${videoId}`,
    resolvedVia: resolved.via,
    videoTitle: title,
    meta: {
      author: meta?.author || '',
      publishTime: meta?.publishTime || '',
      numLines: meta?.numLines || [],
    },
    totalFromApi: total,
    collected: comments.length,
    rounds,
    stats: {
      apiCount: byCid.size,
      domCount: byText.size,
      merged: comments.length,
      atEnd: endHits >= 2,
      totalFromApi: total,
    },
    timeline,
    comments,
  };
}

/** DOM 里有多少条没能和接口记录对上（按作者+正文模糊匹配）。 */
function countUnmatched(byCid, byText) {
  if (!byText.size) return 0;
  const apiText = new Set();
  for (const c of byCid.values()) apiText.add(`${String(c.nickname || '').trim()}|${String(c.text || '').trim()}`);
  let n = 0;
  for (const c of byText.values()) {
    if (!apiText.has(`${c.author}|${c.text}`)) n += 1;
  }
  return n;
}

/** 合并两条通道：接口记录为准，DOM 只补接口没有的。 */
function mergeChannels(byCid, byText) {
  const out = [];
  const apiKeys = new Set();
  const apiTextSet = new Set();
  for (const c of byCid.values()) {
    apiKeys.add(`${String(c.nickname || '').trim()}|${String(c.text || '').trim()}`);
    apiTextSet.add(`${String(c.nickname || '').trim()}|${String(c.text || '').trim()}`);
    out.push({
      cid: c.cid,
      author: c.nickname || '',
      text: c.text || '',
      time: '',
      ipLocation: c.ipLabel || '',
      diggCount: c.diggCount || 0,
      replyCount: c.replyTotal || 0,
      createTime: c.createTime || 0,
      secUid: c.secUid || '',
      uid: c.uid || '',
      isAuthor: !!c.isAuthor,
      isPinned: !!c.isPinned,
      depth: c.level ? Math.max(0, c.level - 1) : c.replyId ? 1 : 0,
      via: 'api',
    });
  }
  for (const [key, c] of byText.entries()) {
    if (apiTextSet.has(`${c.author}|${c.text}`)) continue;
    out.push({
      cid: '',
      author: c.author,
      text: c.text,
      time: c.time || '',
      ipLocation: c.ipLocation || '',
      diggCount: c.diggCount || 0,
      replyCount: c.replyCount || 0,
      createTime: 0,
      secUid: c.secUid || '',
      uid: '',
      isAuthor: false,
      isPinned: !!c.isPinned,
      depth: c.depth || 0,
      via: 'dom',
      note: key,
    });
  }
  // 置顶优先，其次按接口原始顺序（cid 顺序 ≈ 时间倒序）稳定输出
  return out.sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    return 0;
  });
}

// ─────────────────── 养号（P11）───────────────────

/**
 * 养号：模拟真人浏览，按概率点赞。
 * stage:
 *   'browse' → 默认。只看不赞（dry-run），逐条报告「本次会/不会点赞」
 *   'engage' → 真正点赞（必须 confirm:true）
 *
 * 节奏参考原版 nurtureVideoEngageTasks.js：
 *   - 默认点赞率 10%（NURTURE_ENGAGE_LIKE_PERCENT）
 *   - 互动前先看一段视频，避免「点开就点赞」的机器特征
 */
/** 对「当前页面上正在播放的视频」做一次浏览 + 概率点赞。 */
/**
 * 转发：优先走真实分享面板（点转发 → 面板里点「复制链接」）；
 * 该窗口状态下侧边互动栏是 0×0 隐藏的，面板可能唤不出，
 * 此时退化为「复制该视频的规范链接」——对用户效果一致，但 via 会标明来源。
 */
/** 原版 startEngagePauseLock：暂停 + 每 120ms 复检；stop 幂等，可选是否恢复播放。 */
async function startEngagePauseLock() {
  let stopped = false;
  await exec('startPauseGuard', { intervalMs: 120 }).catch(() => null);
  return {
    async stop({ resume = true } = {}) {
      if (stopped) return;
      stopped = true;
      await exec('stopPauseGuard', { resume }).catch(() => null);
    },
  };
}

/**
 * 转发：优先走真实分享面板（点转发 → 面板里点「复制链接」）；
 * 该窗口状态下侧边互动栏是 0×0 隐藏的，面板可能唤不出，
 * 此时退化为「复制该视频的规范链接」——对用户效果一致，但 via 会标明来源。
 */
// ── 可信输入：CDP transport（移植原版 trustedInputSimulation 的做法）──
// 原版模块 trustedInputSimulation 的字符串常量给出了实现顺序：
//   "[Main] CDP" / "Input.dispatchKeyEvent" / "cdp_failed" / "transport" /
//   "windowsVirtualKeyCode" / "nativeVirtualKeyCode" / "isFocused" /
//   "restoreMainWindowUiFocus" / "sendInputEvent"
// 即：CDP 优先 → 失败记 cdp_failed → sendInputEvent 兜底；注入前先恢复窗口焦点。
let cdpReady = false;

async function ensureCdp() {
  if (!win || win.isDestroyed()) throw new Error('窗口未就绪');
  if (cdpReady) return;
  try {
    win.webContents.debugger.attach('1.3');
  } catch (e) {
    if (!/already attached/i.test(String(e && e.message))) throw e;
  }
  cdpReady = true;
}

async function cdpSend(method, params) {
  await ensureCdp();
  return win.webContents.debugger.sendCommand(method, params);
}

/** 注入前恢复窗口焦点（对应原版 restoreMainWindowUiFocus / isFocused）。 */
async function restoreFocus() {
  try {
    if (!win.isVisible()) win.show();
    win.focus();
    win.webContents.focus?.();
    await wait(250);
  } catch {
    /* 忽略 */
  }
}

/** CDP 可信按键。Enter 用 windowsVirtualKeyCode=13。 */
async function cdpKey(key, vk) {
  const base = {
    key,
    code: key,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    text: key === 'Enter' ? '\r' : undefined,
    unmodifiedText: key === 'Enter' ? '\r' : undefined,
  };
  await cdpSend('Input.dispatchKeyEvent', { type: 'keyDown', ...base });
  await wait(60);
  await cdpSend('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

/** CDP 可信鼠标点击。 */
async function cdpClick(x, y) {
  await cdpSend('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
  await cdpSend('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await wait(40);
  await cdpSend('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

/** 可信鼠标点击：坐标用 CSS 像素（与 getBoundingClientRect 一致）。 */
async function clickAt(x, y) {
  const seq = [
    { type: 'mouseMove', x, y },
    { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
    { type: 'mouseUp', x, y, button: 'left', clickCount: 1 },
  ];
  for (const ev of seq) {
    win.webContents.sendInputEvent(ev);
    await wait(60);
  }
}

/** 可信按键（Esc 关弹层等）。 */
async function keyPress(keyCode = 'Escape') {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
  await wait(60);
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
}

/**
 * 关掉「推荐流」新手引导蒙层（[data-e2e="recommend-guide-mask"]）。
 * 这个蒙层全屏覆盖并吞掉所有点击 —— 不关掉的话侧边互动栏一个都点不动，
 * 只有直接 .click() 的元素（点赞/收藏）能侥幸生效。
 */
async function ensureNoGuideMask() {
  const g = await exec('dismissGuide').catch(() => null);
  if (g?.found && g?.x) {
    await clickAt(g.x, g.y);
    await wait(900);
    const still = await exec('inspect', { selector: '[data-e2e="recommend-guide-mask"]', index: 0, maxNodes: 1 }).catch(() => null);
    if (still?.found) {
      // 点了还在（重渲染或点击没生效）→ 强制移除节点
      await exec('dismissGuide', { force: true }).catch(() => null);
      await wait(300);
    }
  }
  return g;
}

/**
 * 转发：点转发按钮 → 等分享面板 → 点「复制链接」→ 关面板 → 恢复播放。
 * 全程用 sendInputEvent 发可信鼠标事件（合成事件抖音不认）。
 */
async function shareCurrentVideo({ lock } = {}) {
  await ensureNoGuideMask();

  const btn = await exec('rectOf', { selector: SEL.engageShare[0] }).catch(() => null);
  if (!btn?.found || !btn.w || !btn.h) {
    return { ok: false, via: 'no-button', reason: '转发按钮不可见（页面可能处于沉浸式模式）', button: btn };
  }

  await clickAt(btn.x, btn.y);

  // 面板里找「复制链接」：收集候选 → 用原版打分公式排序 → 取最高分。
  // 每 200ms 重试，最多 4s（原版 160ms × 4s）。
  // 侧边栏刚出现时首次点击可能被吞，整体再重试一轮。
  let copy = null;
  let copyScore = null;
  let copyCandidates = 0;
  for (let attempt = 0; attempt < 2 && !copy; attempt++) {
    if (attempt > 0) {
      const again = await exec('rectOf', { selector: SEL.engageShare[0] }).catch(() => null);
      if (again?.found && again.w) await clickAt(again.x, again.y);
    }
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const got = await exec('copyLinkCandidates', { texts: SEL.shareCopyLinkTexts }).catch(() => null);
      const cands = got?.candidates || [];
      if (cands.length) {
        const ranked = SCORE.rankCopyLinkCandidates(cands, {
          viewportW: got?.viewport?.w,
          viewportH: got?.viewport?.h,
          labels: SEL.shareCopyLinkTexts,
          rejectRe: null,
        });
        if (ranked.length) {
          copy = { ...ranked[0], found: true }; // 打分结果没有 found 字段，补上
          copyScore = ranked[0].score;
          copyCandidates = ranked.length;
          break;
        }
      }
      await wait(200);
    }
  }

  if (!copy) {
    await exec('dismissSharePanel').catch(() => null);
    await wait(450);
    await exec('resumeVideos').catch(() => null);
    // 带上诊断信息，下次失败不用再单独探一次
    const diagMask = await exec('inspect', { selector: '[data-e2e="recommend-guide-mask"]', index: 0, maxNodes: 1 }).catch(() => null);
    const diagHit = await exec('elementAt', { x: btn.x, y: btn.y }).catch(() => null);
    return {
      ok: false,
      via: 'no-panel',
      reason: '分享面板未出现或没有「复制链接」',
      button: { x: btn.x, y: btn.y, w: btn.w, h: btn.h },
      maskPresent: diagMask?.found === true,
      hitAt: (diagHit?.chain || []).map((c) => c.e2e || c.tag).join(' > '),
      copyCandidates,
    };
  }

  await clickAt(copy.x, copy.y);

  // 抖音是「延迟写剪贴板」（先弹复制成功提示），所以要轮询读，不能只读一次
  let copied = '';
  const clipDeadline = Date.now() + 2500;
  while (Date.now() < clipDeadline) {
    await wait(250);
    try {
      copied = clipboard.readText() || '';
    } catch {
      copied = '';
    }
    if (copied) break;
  }

  if (lock) await lock.stop({ resume: false });
  await exec('dismissSharePanel').catch(() => null);
  await wait(450);
  await exec('resumeVideos').catch(() => null); // 原版：关面板后确保继续播放

  return { ok: true, via: 'panel', copied: String(copied).slice(0, 200), copyScore, copyCandidates };
}

async function engageCurrentVideo({ likePercent, collectPercent, sharePercent, watchCapMs, stage, confirm }) {
  let st = await exec('videoEngageState').catch((e) => ({ error: e.message }));
  if (st.error) return { error: st.error };

  // 互动栏延迟渲染：等点赞按钮出现再判定
  if (!st.like?.found) {
    const ready = await waitFor('videoEngageState', (r) => r?.like?.found, {
      timeoutMs: 8000,
      intervalMs: 800,
    }).catch(() => null);
    if (ready?.like?.found) st = ready;
  }
  if (st.risk) return { risk: true };

  const durationMs = Math.round((Number(st.duration) || 0) * 1000);
  const rec = {
    title: String(st.title || '').slice(0, 60),
    author: st.author || '',
    duration: st.duration,
    durationMs,
    likeBefore: st.like,
    collectBefore: st.collect,
    url: st.url,
  };

  // 原版：互动前先看一段，长度由 resolveNurtureEngageAfterMs 决定
  const watchMs = TIMING.resolveNurtureEngageAfterMs(durationMs, watchCapMs);
  await wait(watchMs);
  rec.watchMs = watchMs;

  const plan = {
    like: TIMING.rollPercent(likePercent),
    collect: TIMING.rollPercent(collectPercent),
    share: TIMING.rollPercent(sharePercent),
  };
  rec.plan = plan;

  // dry-run / 未确认：只报告计划，不执行
  if (stage !== 'engage' || confirm !== true) {
    const actions = [];
    if (plan.like) actions.push(st.like?.active ? 'already-liked' : 'would-like');
    if (plan.collect) actions.push(st.collect?.active ? 'already-collected' : 'would-collect');
    if (plan.share) actions.push('would-share');
    if (stage === 'engage' && confirm !== true && actions.length) return { needConfirm: true, rec };
    if (!actions.length) actions.push('view');
    rec.actions = actions;
    rec.action = actions[0];
    return rec;
  }

  // 真正执行：整个互动期间持锁暂停，finally 恢复播放
  const actions = [];
  const lock = await startEngagePauseLock();
  try {
    if (plan.like) {
      const can = await exec('canEngage').catch(() => ({ ok: true }));
      if (can?.isLive) {
        actions.push('skipped-live');
      } else if (st.like?.active) {
        actions.push('already-liked');
      } else {
        const c = await exec('clickLike');
        await wait(900);
        const after = await exec('videoEngageState').catch(() => ({}));
        rec.likeAfter = after?.like;
        rec.likeConfirmed = !!after?.like?.active;
        actions.push(c?.clicked && rec.likeConfirmed ? 'liked' : 'like-failed');
        if (c?.clicked && !rec.likeConfirmed) rec.likeNote = '点击后未观察到激活态';
        await wait(TIMING.rnd(500, 1100)); // 原版「点赞后间隔」
      }
    }

    if (plan.collect) {
      const cur = await exec('videoEngageState').catch(() => ({}));
      const can = await exec('canEngage').catch(() => ({ ok: true }));
      if (can?.isLive) {
        actions.push('skipped-live');
      } else if (cur?.collect?.active) {
        actions.push('already-collected');
      } else {
        const c = await exec('engageCollect');
        await wait(900);
        const after = await exec('videoEngageState').catch(() => ({}));
        rec.collectAfter = after?.collect;
        rec.collectConfirmed = !!after?.collect?.active;
        actions.push(c?.clicked && rec.collectConfirmed ? 'collected' : 'collect-failed');
        await wait(TIMING.rnd(500, 1100)); // 原版「收藏后间隔」
      }
    }

    if (plan.share) {
      const s = await shareCurrentVideo({ lock });
      rec.shareVia = s.via;
      rec.shareUrl = s.url;
      rec.copied = s.copied || ''; // 真面板复制到的分享文案（含 v.douyin.com 短链）
      rec.copyScore = s.copyScore;
      rec.copyCandidates = s.copyCandidates;
      actions.push(s.ok ? 'shared' : 'share-failed');
      await wait(TIMING.rnd(500, 1000)); // 原版「转发后间隔」
    }
  } finally {
    await lock.stop(); // 原版 finally：恢复播放
  }

  if (!actions.length) actions.push('view');
  rec.actions = actions;
  rec.action = actions[0];
  return rec;
}

async function nurturePrepare({ keyword, videos = 3, likePercent = 10, collectPercent = 10, sharePercent = 10, watchCapMs = 8000, stage = 'browse', confirm = false }) {
  const clampPct = (v) => Math.min(100, Math.max(0, Number(v) || 0));
  const pct = clampPct(likePercent);
  const pctC = clampPct(collectPercent);
  const pctS = clampPct(sharePercent);
  const want = Math.max(1, Math.min(Number(videos) || 3, 8)); // 原版 NURTURE_SEARCH_COLLECT_LIMIT
  const results = [];

  if (!keyword) {
    return {
      ok: false,
      code: 'KEYWORD_REQUIRED',
      message: '养号需要关键词：电脑版抖音当前没有可用的推荐流（会重定向到精选网格页）',
    };
  }

  // 走「搜索结果 → 点卡片 → 弹层播放器」这条路径。
  // 直接访问 /video/<id> 会让抖音进入沉浸式模式（immersive-player-switch-on-hide-interaction），
  // 侧边互动栏被 display:none，全部塌成 0×0，点不动。
  // 弹层里侧边栏约 50×74，是可点的 —— 原版也是从 feed/结果页点进去的。
  const url = 'https://www.douyin.com/search/' + encodeURIComponent(keyword) + '?type=video';
  await navigate(url);

  // 搜索页偶尔空白（尤其刚启动宿主时）：等不到卡片就 Esc + 重新加载一次
  let cards = [];
  for (let attempt = 0; attempt < 2 && !cards.length; attempt++) {
    if (attempt > 0) {
      await keyPress('Escape').catch(() => null);
      await wait(800);
      await navigate(url);
    }
    const ready = await waitFor('searchCards', (r) => (r?.count || 0) > 0, { timeoutMs: 30000 }).catch(() => null);
    cards = ready?.cards || [];
  }
  if (!cards.length) {
    return { ok: false, code: 'NO_VIDEOS', message: '没有找到可浏览的视频（搜索页两次都没出卡片）', keyword };
  }

  for (let i = 0; i < want && i < cards.length; i++) {
    await keyPress('Escape').catch(() => null);
    await wait(500);

    const opened = await exec('openFirstCard', { index: i }).catch((e) => ({ ok: false, reason: e.message }));
    if (!opened?.ok) {
      results.push({ videoId: cards[i].id, action: 'open-failed', note: opened?.reason });
      continue;
    }
    // 等弹层真的就绪：侧边互动栏可见（rect>0）才算渲染完，而不是死等固定时间
    const modalReady = await waitFor(
      'videoEngageState',
      (r) => r?.like?.found && r?.like?.visible === true,
      { timeoutMs: 15000, intervalMs: 600 },
    ).catch(() => null);
    if (!modalReady?.like?.visible) {
      results.push({ videoId: cards[i].id, action: 'modal-not-ready' });
      continue;
    }
    await ensureNoGuideMask();

    const rec = await engageCurrentVideo({
      likePercent: pct,
      collectPercent: pctC,
      sharePercent: pctS,
      watchCapMs,
      stage,
      confirm,
    });

    if (rec.needConfirm) {
      return { ok: false, code: 'CONFIRM_REQUIRED', message: 'stage=engage 必须传 confirm:true', results };
    }
    if (rec.risk) {
      results.push({ videoId: cards[i].id, risk: true });
      break;
    }

    // 视频 id 优先从卡片链接里取（opened.clicked 就是 href），更准
    const vid =
      (String(opened.clicked || '').match(/video\/(\d+)/) || [])[1] ||
      (String(rec.url || '').match(/video\/(\d+)/) || [])[1] ||
      cards[i].id;

    results.push({ videoId: vid, ...rec });
  }

  await keyPress('Escape').catch(() => null);

  const flat = results.flatMap((r) => r.actions || (r.action ? [r.action] : []));
  const count = (a) => flat.filter((x) => x === a).length;
  return {
    ok: true,
    stage,
    keyword,
    likePercent: pct,
    collectPercent: pctC,
    sharePercent: pctS,
    source: 'search-modal',
    considered: results.length,
    viewed: results.filter((r) => !r.error && !r.risk).length,
    liked: count('liked'),
    collected: count('collected'),
    shared: count('shared'),
    wouldLike: count('would-like'),
    wouldCollect: count('would-collect'),
    wouldShare: count('would-share'),
    results,
  };
}

// ─────────────────── 本地控制接口 ───────────────────

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const chunks = [];
    req.on('data', (c) => {
      n += c.length;
      if (n > limit) return reject(new Error('body too large'));
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

let busy = null;

function startControlServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    try {
      if (req.method === 'GET' && url.pathname === '/status') {
        if (!ready) return send(res, 503, { ok: false, message: '窗口初始化中' });
        const dom = await exec('status').catch((e) => ({ error: e.message }));
        const cookie = await loginStatusFromCookies();
        return send(res, 200, {
          ok: true,
          // 以 cookie 为准；DOM 作为辅助信息
          loggedIn: cookie.loggedIn,
          login: { cookie, dom },
          busy: !!busy,
          userData: USER_DATA,
        });
      }

      // 主界面窗口的显示/隐藏（用户看不到窗口时可以用它救回来）
      if (req.method === 'POST' && (url.pathname === '/ui/show' || url.pathname === '/ui/hide')) {
        if (!uiWin || uiWin.isDestroyed()) return send(res, 409, { ok: false, message: '主窗口未创建' });
        if (url.pathname === '/ui/show') {
          if (uiWin.isMinimized()) uiWin.restore();
          uiWin.show();
          uiWin.focus();
        } else {
          uiWin.hide();
        }
        return send(res, 200, { ok: true, visible: uiWin.isVisible() });
      }

      if (req.method === 'GET' && url.pathname === '/progress') {
        return send(res, 200, { ok: true, ...collectProgress });
      }

      // 窗口清单（诊断/验证单窗口）
      if (req.method === 'GET' && url.pathname === '/windows') {
        const list = BrowserWindow.getAllWindows().map((w) => ({
          id: w.id,
          title: w.getTitle(),
          visible: w.isVisible(),
          isUi: w === uiWin,
          isAutomation: w === win,
        }));
        return send(res, 200, { ok: true, count: list.length, visible: list.filter((x) => x.visible).length, windows: list });
      }

      if (req.method === 'POST' && url.pathname === '/host/hide') {
        if (win) {
          win.hide();
          if (uiWin) uiWin.focus();
        }
        return send(res, 200, { ok: true, message: '已隐藏抖音登录窗口' });
      }

      if (req.method === 'POST' && url.pathname === '/login/open') {
        // /user/self 在未登录时必定弹出登录/扫码，比首页的「精选」更可靠
        await navigate('https://www.douyin.com/user/self');
        win.show();
        win.focus();
        return send(res, 200, { ok: true, message: '已打开登录页，请在窗口内扫码登录' });
      }

      if (req.method === 'POST' && url.pathname === '/navigate') {
        const body = await readBody(req);
        if (!body.url) return send(res, 400, { ok: false, message: 'url 必填' });
        const loaded = await navigate(body.url);
        return send(res, 200, { ok: true, loaded, url: win?.webContents?.getURL() });
      }

      if (req.method === 'POST' && url.pathname === '/eval') {
        const body = await readBody(req);
        const r = await exec(body.op, body.arg || {});
        return send(res, 200, { ok: true, result: r });
      }

      // 可信键盘事件（Esc 关弹层等）
      if (req.method === 'POST' && url.pathname === '/key') {
        const body = await readBody(req);
        const keyCode = String(body.keyCode || 'Escape');
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
        await new Promise((r) => setTimeout(r, 60));
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
        return send(res, 200, { ok: true, keyCode });
      }

      // 浏览器级真实鼠标点击：webContents.sendInputEvent 产生的事件 isTrusted=true，
      // 抖音的分享/复制链接这类交互只认可信事件，合成 dispatchEvent 无效。
      if (req.method === 'POST' && url.pathname === '/click-at') {
        const body = await readBody(req);
        const x = Math.round(Number(body.x));
        const y = Math.round(Number(body.y));
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          return send(res, 400, { ok: false, message: 'x/y 必填' });
        }
        const seq = [
          { type: 'mouseMove', x, y },
          { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
          { type: 'mouseUp', x, y, button: 'left', clickCount: 1 },
        ];
        for (const ev of seq) {
          win.webContents.sendInputEvent(ev);
          await new Promise((r) => setTimeout(r, 60));
        }
        return send(res, 200, { ok: true, x, y });
      }

      if (req.method === 'POST' && url.pathname === '/collect') {
        if (busy) return send(res, 409, { ok: false, message: '已有采集任务在跑' });
        const body = await readBody(req);
        if (!body.keyword) return send(res, 400, { ok: false, message: 'keyword 必填' });
        busy = body.keyword;
        try {
          const result = await collectAll(body);
          return send(res, 200, result);
        } finally {
          busy = null;
        }
      }

      if (req.method === 'POST' && url.pathname === '/collect-video') {
        if (busy) return send(res, 409, { ok: false, message: `已有任务在跑: ${busy}` });
        const body = await readBody(req);
        const videoInput = body.video || body.url || body.videoId;
        if (!videoInput) return send(res, 400, { ok: false, message: 'video（视频 URL / 短链 / ID）必填' });
        busy = `video:${String(videoInput).slice(0, 40)}`;
        try {
          const result = await collectVideoComments({
            videoInput,
            maxComments: Number(body.maxComments) || 3000,
            maxRounds: Number(body.maxRounds) || 220,
            expandReplies: body.expandReplies !== false,
            useHook: body.useHook !== false,
          });
          return send(res, result.ok ? 200 : 422, result);
        } finally {
          busy = null;
        }
      }

      if (req.method === 'POST' && url.pathname === '/dm') {
        const body = await readBody(req);
        if (busy) return send(res, 409, { ok: false, message: '已有任务在跑，稍后再试' });
        busy = `dm:${body.secUid || ''}`;
        try {
          const stage = String(body.stage || 'open');
          if (!['open', 'focus', 'type', 'send'].includes(stage)) {
            return send(res, 400, { ok: false, message: `stage 只能是 open/focus/type/send，收到 ${stage}` });
          }
          // 真正发送必须显式 confirm，避免误发真人
          if (stage === 'send' && body.confirm !== true) {
            return send(res, 400, {
              ok: false,
              code: 'CONFIRM_REQUIRED',
              message: 'stage=send 必须同时传 confirm:true，防止误发真实用户',
            });
          }
          const result = await dmPrepare({ ...body, stage });
          return send(res, result.ok ? 200 : 422, result);
        } finally {
          busy = null;
        }
      }

      // 安全验证 insertText 机制：只在搜索框上试，不碰任何人的聊天框
      if (req.method === 'POST' && url.pathname === '/type-test') {
        const body = await readBody(req);
        const text = String(body.text || 'insertText 机制验证');
        await navigate('https://www.douyin.com/');
        await wait(1500);
        const focused = await exec('focusSearchBox');
        if (!focused?.focused) return send(res, 422, { ok: false, code: 'FOCUS_FAILED', focused });
        win.webContents.insertText(text);
        await wait(600);
        const read = await exec('readSearchBox');
        const got = String(read?.value ?? '');
        return send(res, 200, {
          ok: got.includes(text) || text.includes(got),
          expected: text,
          got,
          note: '在搜索框上验证 Electron insertText 是否被页面接受',
        });
      }

      // 看板截图：临时开一个隐藏窗口加载本地看板，截图后关闭。
      // 用于验证 UI 真的渲染出来了，而不是只看 HTTP 200。
      if (req.method === 'POST' && url.pathname === '/dashboard-shot') {
        const body = await readBody(req);
        const targetUrl = String(body.url || 'http://127.0.0.1:8790/');
        const outPath = String(body.out || path.join(ROOT, '.data', 'dashboard.png'));
        const width = Number(body.width) || 1360;
        const height = Number(body.height) || 1000;

        const shotWin = new BrowserWindow({
          width,
          height,
          show: false,
          webPreferences: { nodeIntegration: false, contextIsolation: true, offscreen: false },
        });
        try {
          await shotWin.loadURL(targetUrl);
          await new Promise((r) => setTimeout(r, Number(body.settleMs) || 3500));
          const image = await shotWin.webContents.capturePage();
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, image.toPNG());
          const size = image.getSize();
          return send(res, 200, { ok: true, out: outPath, width: size.width, height: size.height });
        } catch (err) {
          return send(res, 500, { ok: false, message: err.message });
        } finally {
          if (!shotWin.isDestroyed()) shotWin.destroy();
        }
      }

      if (req.method === 'POST' && url.pathname === '/follow') {
        const body = await readBody(req);
        if (busy) return send(res, 409, { ok: false, message: '已有任务在跑，稍后再试' });
        busy = `follow:${body.secUid || ''}`;
        try {
          const stage = String(body.stage || 'open');
          if (!['open', 'click'].includes(stage)) {
            return send(res, 400, { ok: false, message: `stage 只能是 open/click，收到 ${stage}` });
          }
          if (stage === 'click' && body.confirm !== true) {
            return send(res, 400, {
              ok: false,
              code: 'CONFIRM_REQUIRED',
              message: 'stage=click 必须同时传 confirm:true，防止误关注真实用户',
            });
          }
          const result = await followPrepare({ ...body, stage });
          return send(res, result.ok ? 200 : 422, result);
        } finally {
          busy = null;
        }
      }

      if (req.method === 'POST' && url.pathname === '/publish') {
        const body = await readBody(req);
        if (busy) return send(res, 409, { ok: false, message: '已有任务在跑，稍后再试' });
        busy = 'publish';
        try {
          const stage = String(body.stage || 'open');
          if (!['open', 'fill', 'submit'].includes(stage)) {
            return send(res, 400, { ok: false, message: `stage 只能是 open/fill/submit，收到 ${stage}` });
          }
          if (stage === 'submit' && body.confirm !== true) {
            return send(res, 400, {
              ok: false,
              code: 'CONFIRM_REQUIRED',
              message: 'stage=submit 必须同时传 confirm:true，作品发布不可撤回',
            });
          }
          const result = await publishPrepare({ ...body, stage });
          return send(res, result.ok ? 200 : 422, result);
        } finally {
          busy = null;
        }
      }

      if (req.method === 'POST' && url.pathname === '/nurture') {
        const body = await readBody(req);
        if (busy) return send(res, 409, { ok: false, message: '已有任务在跑，稍后再试' });
        busy = 'nurture';
        try {
          const stage = String(body.stage || 'browse');
          if (!['browse', 'engage'].includes(stage)) {
            return send(res, 400, { ok: false, message: `stage 只能是 browse/engage，收到 ${stage}` });
          }
          if (stage === 'engage' && body.confirm !== true) {
            return send(res, 400, {
              ok: false,
              code: 'CONFIRM_REQUIRED',
              message: 'stage=engage 必须同时传 confirm:true，点赞是对真实创作者的动作',
            });
          }
          const result = await nurturePrepare({ ...body, stage });
          return send(res, result.ok ? 200 : 422, result);
        } finally {
          busy = null;
        }
      }

      send(res, 404, { ok: false, message: `未实现: ${req.method} ${url.pathname}` });
    } catch (err) {
      log('控制接口错误', err.message);
      send(res, 500, { ok: false, message: err.message });
    }
  });
  server.listen(PORT, '127.0.0.1', () => log(`控制接口 http://127.0.0.1:${PORT}`));
}

app.whenReady().then(async () => {
  await loadPageHelpers();
  // 必须在 createWindow 之前安装：web-contents-created 已经触发过就补不上了
  installProtocolGuards(session.defaultSession);
  createWindow();
  createUiWindow();
  startControlServer();
  await navigate('https://www.douyin.com/');
  ready = true;
  log('就绪，用户数据目录:', USER_DATA);
});

app.on('window-all-closed', () => app.quit());
