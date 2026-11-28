// 在页面上下文中执行的采集逻辑。
//
// 重要约束：本文件导出的函数会被 .toString() 注入到渲染进程执行，
// 因此它**不能引用任何外部作用域**（不能 import、不能用外层变量）。
// 选择器通过参数传入。

export async function pageOp(SEL, op, arg = {}) {
  const q = (root, cands) => {
    if (!root) return null;
    for (const s of cands || []) {
      try {
        const el = root.querySelector(s);
        if (el) return el;
      } catch {
        /* 选择器语法不合法，跳过 */
      }
    }
    return null;
  };
  const qa = (root, cands) => {
    if (!root) return [];
    for (const s of cands || []) {
      try {
        const els = root.querySelectorAll(s);
        if (els && els.length) return Array.from(els);
      } catch {
        /* 跳过 */
      }
    }
    return [];
  };
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const txt = (el) => (el?.innerText || el?.textContent || '').trim();
  const firstText = (root, cands) => {
    for (const s of cands || []) {
      try {
        const el = root.querySelector(s);
        const t = txt(el);
        if (t) return t;
      } catch {
        /* 跳过 */
      }
    }
    return '';
  };

  if (op === 'status') {
    const loginBtn = q(document, SEL.loginButton);
    const avatar = q(document, SEL.userAvatar);
    const marker = qa(document, SEL.loggedInMarkers).find(visible) || null;
    // 判定：有登录按钮且没有头像/标记 → 未登录
    const loggedIn = !loginBtn && !!(avatar || marker);
    return {
      url: location.href,
      title: document.title,
      loggedIn,
      hasLoginButton: !!loginBtn,
      hasAvatar: !!avatar,
      nickname: txt(avatar) || txt(marker),
    };
  }

  if (op === 'searchCards') {
    // 在多个候选容器里找卡片；取命中数量最多的那个选择器
    let best = [];
    for (const s of SEL.resultCard) {
      try {
        const els = Array.from(document.querySelectorAll(s)).filter(visible);
        if (els.length > best.length) best = els;
      } catch {
        /* 跳过 */
      }
    }

    // 卡片内的时长/播放量/发布时间等元信息行，需从标题里剔除
    const TIME_LINE = /^(刚刚|刚才|\d+\s*(秒|分钟|个小时|小时|天|周|个月|月|年)前)$/;
    const isMeta = (l) =>
      /^\d{1,2}:\d{2}$/.test(l) || // 00:18
      /^[\d.]+\s*万?$/.test(l) || // 8.1万 / 494
      TIME_LINE.test(l) || // 3月前 / 1周前 / 刚刚
      /^(合集|置顶|广告|直播|图文)$/.test(l);

    const seen = new Set();
    const cards = [];
    for (const el of best) {
      const link = q(el, SEL.cardVideoLink) || (el.matches?.('a[href]') ? el : null);
      const href = link?.getAttribute?.('href') || '';
      const m = href.match(/\/(?:video|note)\/(\d+)/) || href.match(/modal_id=(\d+)/);
      const id = m ? m[1] : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);

      // 类名是 CSS Modules 哈希，不可依赖；改为解析卡片的可见文本行
      const lines = String(el.innerText || '')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const author = (lines.find((l) => l.startsWith('@')) || '').replace(/^@/, '').trim();
      const title =
        lines
          .filter((l) => !isMeta(l) && !l.startsWith('@'))
          .sort((a, b) => b.length - a.length)[0] || '';

      // 发布时间：卡片文本里那条「3月前 / 1周前 / 刚刚」
      const rawTime = lines.find((l) => TIME_LINE.test(l)) || '';

      cards.push({
        id,
        title,
        author: author || firstText(el, SEL.cardAuthor),
        href: href.startsWith('http')
          ? href
          : href.startsWith('//')
            ? location.protocol + href
            : location.origin + href,
        publishText: rawTime,
      });
    }

    return { count: cards.length, cards };
  }

  if (op === 'scroll') {
    const delta = Number(arg.delta) || 800;
    const container = q(document, SEL.scrollList);
    if (container && container.scrollBy) {
      container.scrollBy(0, delta);
      return { scrolled: 'container', top: container.scrollTop, height: container.scrollHeight };
    }
    window.scrollBy(0, delta);
    return { scrolled: 'window', top: window.scrollY, height: document.documentElement.scrollHeight };
  }

  if (op === 'openFirstCard') {
    let best = [];
    for (const s of SEL.resultCard) {
      try {
        const els = Array.from(document.querySelectorAll(s)).filter(visible);
        if (els.length > best.length) best = els;
      } catch {
        /* 跳过 */
      }
    }
    const el = best[Number(arg.index) || 0];
    if (!el) return { ok: false, reason: '没有可点击的卡片' };
    const link = q(el, SEL.cardVideoLink) || (el.matches?.('a[href]') ? el : null);
    const target = link || el;
    target.click?.();
    return { ok: true, clicked: target.getAttribute?.('href') || target.tagName };
  }

  if (op === 'comments') {
    const detail = q(document, SEL.detailContainer);
    // 某些入口（搜索结果页的模态框）需要先点开评论图标；/video/<id> 页不需要
    if (arg.openIfNeeded && !q(document, SEL.commentItem)) {
      const icon = qa(document, SEL.openCommentIcon).find(visible);
      if (icon) icon.click?.();
      return { opened: !!icon, count: 0, comments: [] };
    }

    // 面板根优先用评论列表容器，其次详情容器，最后整页
    const scope = q(document, SEL.commentPanelRoot) || detail || document;
    let items = qa(scope, SEL.commentItem);
    if (!items.length) items = qa(document, SEL.commentItem);

    // 原版契约：把昵称/正文/时间/IP 拆成独立字段（而不是从整段文本里截）
    const NOISE = ['.comment-item-avatar', '.comment-item-info-wrap', '[data-e2e="video-comment-more"]', '.comment-item-tag'];
    const META_LINE = /^(\d+\s*(?:秒|分钟|小时|天|周|月|年)前|刚刚|\d{2,4}-\d{1,2}-\d{1,2})(?:\s*[·•]\s*(.+))?$/;
    const ACTION_LINE = /^(分享|回复|展开\s*\d+\s*条回复|作者赞过|朋友|互关)$/;

    const comments = [];
    const seen = new Set();
    for (const it of items) {
      if (!visible(it)) continue;

      const userWrap = it.querySelector('.comment-item-info-wrap');
      // 昵称：优先取用户主页链接，去掉末尾的「作者」等徽标文本
      const userLink = userWrap?.querySelector('a[href*="/user/"]');
      const rawAuthor = String(userWrap?.innerText || '').split('\n')[0].trim();
      const author = rawAuthor.replace(/^@+/, '').replace(/\s*(作者|朋友|互关)\s*$/, '').trim();
      const href = userLink?.getAttribute?.('href') || '';
      const secMatch = href.match(/\/user\/([^/?#]+)/);

      // 跳过视频作者本人的评论
      if (arg.skipAuthor && author && author === String(arg.skipAuthor).trim()) continue;

      // 取正文前要剔掉两类东西：
      //   1) 噪声块（头像/昵称区/...菜单/标签）
      //   2) **嵌套的评论项** —— 作者对这条评论的回复会作为子 comment-item 嵌进来，
      //      不剔掉就会把「求教程」和「教程在群公告」粘成一条（真实踩过的 bug）。
      // 注意必须用 innerText（真实节点有布局才会按块分行）；
      // textContent 不含换行，会把正文和「N久前·地区/分享/回复」粘成一整行。
      const nestedItems = Array.from(it.querySelectorAll('[data-e2e="comment-item"]'));
      const noise = [...NOISE.flatMap((s) => Array.from(it.querySelectorAll(s))), ...nestedItems];
      const prev = noise.map((n) => n.style.display);
      for (const n of noise) n.style.display = 'none';
      let lines = [];
      try {
        lines = String(it.innerText || '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
      } finally {
        noise.forEach((n, i) => {
          n.style.display = prev[i];
        });
      }

      let time = '';
      let ipLocation = '';
      const contentParts = [];
      for (const line of lines) {
        const m = line.match(META_LINE);
        if (m) {
          time = m[1] || '';
          ipLocation = (m[2] || '').trim();
          continue;
        }
        if (ACTION_LINE.test(line)) continue;
        if (/^\d+$/.test(line)) continue; // 点赞数
        contentParts.push(line);
      }

      const content = contentParts.join(' ').trim();
      const key = `${author}|${content}`;
      if (!content || !author || seen.has(key)) continue;
      seen.add(key);
      comments.push({
        author,
        text: content,
        time,
        ipLocation,
        secUid: secMatch ? secMatch[1] : undefined,
        href: href || undefined,
      });
    }

    return {
      count: comments.length,
      comments,
      videoTitle: txt(q(scope, SEL.videoDesc)) || document.title.replace(/\s*-\s*抖音$/, ''),
      url: location.href,
    };
  }

  if (op === 'scrollToSentinel') {
    // 抖音评论列表底部有个「加载中」哨兵，只有当它进入视口才会请求下一页。
    // 固定位移滚动经常把它留在屏幕外（评论面板比视口高），所以这里直接把哨兵滚进视口。
    const list = q(document, SEL.commentList) || q(document, SEL.commentPanelRoot);
    if (!list) return { ok: false, reason: '找不到评论列表' };

    const kids = Array.from(list.children);
    const last = kids[kids.length - 1] || null;
    const lastText = txt(last).replace(/\s+/g, '');
    const isSentinel = /加载中|加载更多|查看更多|没有更多|到底了/.test(lastText);

    const target = isSentinel ? last : last;
    if (!target) return { ok: false, reason: '列表为空' };
    try {
      target.scrollIntoView({ block: 'end', inline: 'nearest' });
    } catch {
      /* 忽略 */
    }

    // scrollIntoView 受最近可滚动祖先约束，若还有余量再补一点
    const before = window.scrollY;
    window.scrollBy(0, 1);
    window.scrollTo(0, before);

    const lr = list.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    const listLast = { tag: target.tagName, e2e: target.getAttribute('data-e2e') || '', cls: String(target.className || '').slice(0, 40), text: lastText.slice(0, 20) };
    return {
      ok: true,
      wasSentinel: isSentinel,
      listLast,
      listTop: Math.round(lr.top),
      listBottom: Math.round(lr.bottom),
      targetTop: Math.round(tr.top),
      vh: window.innerHeight,
      inView: tr.top < window.innerHeight && tr.bottom > 0,
    };
  }

  if (op === 'scrollComments') {
    // 实测：评论列表自身常常 overflow:visible，真正能滚的是它的某个祖先
    // （详情页是 .parent-route-container.route-scroll-container）。所以先向上找可滚动祖先，
    // 找不到再退化为「把最后一条评论滚进视口」。
    const start = q(document, SEL.commentList) || q(document, SEL.commentPanelRoot) || q(document, SEL.detailContainer);
    const scrollable = (el) => {
      if (!el || el === document || el === document.body) return false;
      const cs = getComputedStyle(el);
      return /(auto|scroll|overlay)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 20;
    };
    let sc = null;
    let node = start;
    for (let i = 0; i < 14 && node; i++) {
      if (scrollable(node)) {
        sc = node;
        break;
      }
      node = node.parentElement;
    }

    const delta = Number(arg.delta) || 0;
    if (sc) {
      const step = delta || Math.round(sc.clientHeight * 0.85);
      const before = sc.scrollTop;
      sc.scrollBy(0, step);
      return {
        scrolled: 'ancestor',
        cls: String(sc.className || '').slice(0, 60),
        before,
        top: sc.scrollTop,
        height: sc.scrollHeight,
        client: sc.clientHeight,
      };
    }

    const items = qa(document, SEL.commentItem).filter(visible);
    const last = items[items.length - 1];
    if (last) {
      last.scrollIntoView({ block: 'end' });
      return { scrolled: 'intoView', count: items.length };
    }
    window.scrollBy(0, delta || 800);
    return { scrolled: 'window', top: window.scrollY };
  }

  if (op === 'closeDetail') {
    const btn =
      document.querySelector('[data-e2e="video-player-close-icon"]') ||
      document.querySelector('[aria-label="关闭"]') ||
      document.querySelector('[class*="close"]');
    if (btn) {
      btn.click?.();
      return { ok: true };
    }
    history.back();
    return { ok: false, viaBack: true };
  }

  if (op === 'probe') {
    // 调试用：报告各关键选择器的命中数，并给一小段可见文本
    const count = (cands) => {
      for (const s of cands || []) {
        try {
          const n = document.querySelectorAll(s).length;
          if (n) return { selector: s, n };
        } catch {
          /* 跳过 */
        }
      }
      return { selector: null, n: 0 };
    };
    return {
      url: location.href,
      title: document.title,
      resultCard: count(SEL.resultCard),
      detailContainer: count(SEL.detailContainer),
      commentList: count(SEL.commentList),
      commentItem: count(SEL.commentItem),
      commentContent: count(SEL.commentContent),
      openCommentIcon: count(SEL.openCommentIcon),
      bodyLen: (document.body?.innerText || '').length,
      bodyHead: (document.body?.innerText || '').slice(0, 600),
      hasVideo: !!document.querySelector('video'),
      e2eSample: Array.from(document.querySelectorAll('[data-e2e]'))
        .slice(0, 40)
        .map((el) => el.getAttribute('data-e2e')),
    };
  }

  if (op === 'inspect') {
    // 通用 DOM 结构探针：给定选择器，返回首个匹配的文本与后代节点摘要
    const sel = String(arg.selector || '');
    const idx = Number(arg.index) || 0;
    const maxNodes = Number(arg.maxNodes) || 40;
    let el = null;
    try {
      el = document.querySelectorAll(sel)[idx] || null;
    } catch {
      return { error: '选择器语法不合法: ' + sel };
    }
    if (!el) return { found: false, selector: sel, idx };

    const nodes = Array.from(el.querySelectorAll('*'))
      .slice(0, maxNodes)
      .map((n) => ({
        tag: n.tagName,
        cls: String(n.className || '').slice(0, 60),
        e2e: n.getAttribute('data-e2e') || '',
        text: txt(n).slice(0, 60),
      }));

    return {
      found: true,
      selector: sel,
      idx,
      visible: visible(el),
      text: txt(el).slice(0, 500),
      self: {
        tag: el.tagName,
        cls: String(el.className || '').slice(0, 120),
        e2e: el.getAttribute('data-e2e') || '',
      },
      // 关键属性：判断「已点赞/已收藏」这类激活态靠它们
      attrs: Object.fromEntries(
        Array.from(el.attributes || [])
          .filter((a) => /^(aria-|data-|class$|id$|title$)/.test(a.name))
          .slice(0, 20)
          .map((a) => [a.name, String(a.value).slice(0, 120)]),
      ),
      nodes,
    };
  }

  // ─────────── 私信（P6 触达）───────────

  // 页面内输入文本（不依赖操作系统焦点）。
  // 单窗口改造后自动化窗口默认隐藏，Electron 的 insertText 送不进文本事件；
  // execCommand('insertText') 在页面上下文里直接产生 beforeinput/input，Draft/React 也能收到。
  // 页面内逐字符 IME 输入（移植原版 douyinDomInteractionController.js:1100-1160 的 insertTextIntoEditable）。
  //
  // 为什么不能一次性 execCommand：抖音的输入框是 Draft 类编辑器，
  // 它靠 beforeinput/input 维护内部模型；只改 DOM 文本，模型不认，下一次渲染就清空。
  // 原版的做法是「每个字符派发 keydown → beforeinput → execCommand → input → keyup」，
  // 并用 compositionstart/end 包住，字符之间随机停 120~400ms，模拟真实输入法。
  if (op === 'dmTypeText') {
    const panelEl = qa(document, SEL.dmPanel).find(visible) || null;
    const inPanel = (el) => {
      if (!el) return false;
      try {
        if (panelEl && panelEl.contains(el)) return true;
      } catch {
        /* 忽略 */
      }
      let n = el;
      for (let k = 0; k < 6 && n; k++) {
        const sig = String(n.className || '') + ' ' + (n.getAttribute?.('data-e2e') || '');
        if (/message|chat|conversation|msg-|dialog/i.test(sig)) return true;
        n = n.parentElement;
      }
      return false;
    };
    const editor =
      SEL.dmEditor
        .flatMap((sel) => qa(document, [sel]))
        .filter(visible)
        .filter((el) => el.isContentEditable || ['INPUT', 'TEXTAREA'].includes(el.tagName))
        .find(inPanel) || null;
    if (!editor) return { ok: false, reason: '聊天面板未打开（找不到面板内的输入框）' };

    const text = String(arg.text || '');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // 普通输入框：直接写 value 并派发 input/change
    if (!editor.isContentEditable && 'value' in editor) {
      try {
        editor.focus?.();
        const prev = editor.value;
        editor.value = prev + text;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));
      } catch {
        return { ok: false, reason: 'value 写入失败' };
      }
      return { ok: true, method: 'value', editorText: String(editor.value || '').slice(0, 120) };
    }

    // contenteditable：IME 序列
    try {
      editor.focus?.();
    } catch {
      /* 忽略 */
    }
    editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    const sel = window.getSelection();
    const range = document.createRange();
    try {
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      /* 忽略 */
    }

    for (const ch of text) {
      try {
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
        editor.dispatchEvent(
          new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: ch, inputType: 'insertText' }),
        );
        const done = document.execCommand('insertText', false, ch);
        if (!done) {
          const node = document.createTextNode(ch);
          range.insertNode(node);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch, inputType: 'insertText' }));
        editor.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
      } catch {
        /* 单字符失败不中断整段 */
      }
      await sleep(120 + Math.floor(Math.random() * 280));
    }

    editor.dispatchEvent(new CompositionEvent('compositionend', { data: text, bubbles: true }));
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText' }));

    const got = String(editor.innerText || '')
      .replace(/\u200b/g, '')
      .trim();
    return {
      ok: !!got,
      method: 'ime-sequence',
      editorText: got.slice(0, 120),
      length: got.length,
    };
  }

  if (op === 'dmState') {
    const vis = (el) => el && visible(el);
    const firstOf = (cands) => {
      for (const s of cands) {
        const el = qa(document, [s]).find(vis);
        if (el) return el;
      }
      return null;
    };

    // 编辑器必须在聊天面板容器里，否则会把主页的搜索框当成输入框（真实踩过的坑：
    // dmState 报 editorReady=true，实际聊天面板根本没打开，后续聚焦必然失败）。
    const panelEl = firstOf(SEL.dmPanel);
    const inPanel = (el) => {
      if (!el) return false;
      try {
        if (panelEl && panelEl.contains(el)) return true;
      } catch {
        /* 忽略 */
      }
      let n = el;
      for (let i = 0; i < 6 && n; i++) {
        const sig = String(n.className || '') + ' ' + (n.getAttribute?.('data-e2e') || '');
        if (/message|chat|conversation|msg-|dialog/i.test(sig)) return true;
        n = n.parentElement;
      }
      return false;
    };
    const editor =
      SEL.dmEditor
        .flatMap((sel) => qa(document, [sel]))
        .filter(vis)
        .filter((el) => el.isContentEditable || ['INPUT', 'TEXTAREA'].includes(el.tagName))
        .find(inPanel) || null;
    const hint = editor
      ? [
          editor.getAttribute('placeholder'),
          editor.getAttribute('data-placeholder'),
          editor.getAttribute('aria-placeholder'),
          editor.getAttribute('aria-label'),
        ]
          .filter(Boolean)
          .join(' ')
      : '';

    // 主页「私信」按钮：先按 data-e2e，再按文本兜底
    let chatBtn = firstOf(SEL.profileChatButton);
    let chatBtnText = chatBtn ? txt(chatBtn) : '';
    if (!chatBtn) {
      const labels = new Set(SEL.chatButtonTexts || []);
      const found = Array.from(document.querySelectorAll('button, [role="button"], a, div, span')).find((el) => {
        if (!vis(el)) return false;
        const t = txt(el).replace(/\s+/g, '');
        return t.length > 0 && t.length <= 8 && labels.has(t);
      });
      if (found) {
        chatBtn = found;
        chatBtnText = txt(found);
      }
    }

    const sendBtn = firstOf(SEL.dmSendButton);
    const bodyText = String(document.body?.innerText || '');
    const risk = SEL.riskMarkers.some((s) => {
      try {
        return !!document.querySelector(s);
      } catch {
        return false;
      }
    });
    const loading = (SEL.dmLoadingTexts || []).some((t) => bodyText.includes(t));

    // 抖音会把 placeholder 渲染成真实 DOM 文本，直接读 innerText 会把它当成已输入内容
    const rawText = editor ? String(editor.innerText || '').trim() : '';
    const ph = editor
      ? [editor.getAttribute('data-placeholder'), editor.getAttribute('placeholder')].filter(Boolean).join('')
      : '';
    const isPlaceholder = !!ph && rawText.replace(/\s+/g, '') === ph.replace(/\s+/g, '');

    return {
      url: location.href,
      panelOpen: !!editor,
      editorReady: !!editor,
      editorText: isPlaceholder ? '' : rawText,
      editorTextIsPlaceholder: isPlaceholder,
      editorHint: hint,
      hasChatButton: !!chatBtn,
      chatButtonText: chatBtnText,
      sendButton: sendBtn
        ? {
            text: txt(sendBtn).replace(/\s+/g, ''),
            disabled: !!sendBtn.disabled || sendBtn.getAttribute('aria-disabled') === 'true',
          }
        : null,
      risk,
      loading,
      pageHead: bodyText.slice(0, 200),
    };
  }

  if (op === 'dmOpenChat') {
    const vis = (el) => el && visible(el);
    let btn = qa(document, SEL.profileChatButton).find(vis);
    let text = btn ? txt(btn) : '';
    if (!btn) {
      const labels = new Set(SEL.chatButtonTexts || []);
      btn = Array.from(document.querySelectorAll('button, [role="button"], a, div, span')).find((el) => {
        if (!vis(el)) return false;
        const t = txt(el).replace(/\s+/g, '');
        return t.length > 0 && t.length <= 8 && labels.has(t);
      });
      text = btn ? txt(btn) : '';
    }
    if (!btn) return { clicked: false, reason: '未找到私信入口' };
    btn.click?.();
    return { clicked: true, text: text.replace(/\s+/g, '') };
  }

  if (op === 'dmFocus') {
    const editor = qa(document, SEL.dmEditor).find(visible);
    if (!editor) return { focused: false, reason: '未找到输入框' };
    editor.focus?.();
    // 把光标移到末尾，保证后续输入追加而不是覆盖
    try {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      /* 非 contenteditable 时忽略 */
    }
    return {
      focused: document.activeElement === editor || editor.contains(document.activeElement),
      hint: editor.getAttribute('data-placeholder') || editor.getAttribute('placeholder') || '',
      tag: editor.tagName,
    };
  }

  if (op === 'dmSendCandidates') {
    const out = [];
    const seen = new Set();
    for (const sel of SEL.dmSendButton) {
      let els = [];
      try {
        els = Array.from(document.querySelectorAll(sel));
      } catch {
        continue;
      }
      for (const el of els.slice(0, 6)) {
        if (seen.has(el)) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        const parent = el.parentElement;
        out.push({
          sel,
          tag: el.tagName,
          cls: typeof el.className === 'string' ? el.className.slice(0, 60) : '(svg)',
          w: Math.round(r.width),
          h: Math.round(r.height),
          x: Math.round(r.left + r.width / 2),
          y: Math.round(r.top + r.height / 2),
          parentTag: parent?.tagName || '',
          parentCls: typeof parent?.className === 'string' ? parent.className.slice(0, 60) : '(svg)',
        });
      }
    }
    return { count: out.length, candidates: out };
  }

  if (op === 'dmSend') {
    const panelEl = qa(document, SEL.dmPanel).find(visible) || null;
    const inPanel = (el) => {
      if (!el) return false;
      try {
        if (panelEl && panelEl.contains(el)) return true;
      } catch {
        /* 忽略 */
      }
      let n = el;
      for (let k = 0; k < 6 && n; k++) {
        const sig = String(n.className || '') + ' ' + (n.getAttribute?.('data-e2e') || '');
        if (/message|chat|conversation|msg-|dialog/i.test(sig)) return true;
        n = n.parentElement;
      }
      return false;
    };
    const btn =
      SEL.dmSendButton
        .flatMap((sel) => qa(document, [sel]))
        .filter(visible)
        .find(inPanel) || null;
    if (!btn) return { clicked: false, reason: '未找到发送按钮' };
    // 命中的可能是内层 <svg> 图标（className 是 SVGAnimatedString）。
    // 原版用 dmSendClickableRoot 往上找可点击根，事件处理器绑在它上面。
    const root =
      btn.closest?.(
        'div[role="button"], button, [role="button"], [class*="publishBtn"], [class*="sendBtn"], [class*="SendBtn"], [class*="sendButton"]',
      ) || btn;
    const r = root.getBoundingClientRect();
    const disabled =
      btn.getAttribute('aria-disabled') === 'true' ||
      !!btn.disabled ||
      /disabled|isDisabled/i.test(String(btn.className || ''));
    // 先合成点一次（便宜），宿主随后再用可信点击兜底
    try {
      root.click?.();
    } catch {
      /* 忽略 */
    }
    return {
      clicked: true,
      disabled,
      cls: typeof root.className === 'string' ? root.className.slice(0, 80) : String(root.tagName),
      text: String(root.innerText || root.getAttribute?.('data-apm-action') || '').trim().slice(0, 20),
      rect: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) },
    };
  }

  // ── 元素定位 / 坐标（可信点击用）──

  if (op === 'rectOf') {
    const sel = String(arg.selector || '');
    let el = null;
    try {
      el = document.querySelector(sel);
    } catch {
      return { found: false, reason: '选择器不合法' };
    }
    if (!el) return { found: false, reason: '未找到元素' };
    const root = arg.climb === false ? el : el.closest?.('div[role="button"], button, [role="button"]') || el;
    const r = root.getBoundingClientRect();
    return {
      found: true,
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      w: Math.round(r.width),
      h: Math.round(r.height),
      tag: root.tagName,
      role: root.getAttribute?.('role') || '',
    };
  }

  if (op === 'elementAt') {
    const x = Math.round(Number(arg.x));
    const y = Math.round(Number(arg.y));
    const el = document.elementFromPoint(x, y);
    if (!el) return { found: false, x, y };
    const chain = [];
    let n = el;
    for (let d = 0; n && d < 4; d++) {
      const r = n.getBoundingClientRect();
      chain.push({
        d,
        tag: n.tagName,
        e2e: n.getAttribute?.('data-e2e') || '',
        cls: String(n.className || '').slice(0, 40),
        w: Math.round(r.width),
        h: Math.round(r.height),
      });
      n = n.parentElement;
    }
    return { found: true, x, y, text: String(el.innerText || '').slice(0, 40), chain };
  }

  // ── 关注 ──

  if (op === 'followState') {
    const labels = new Set((SEL.followActionTexts || []).concat(SEL.followFollowingTexts || []));
    let btn = q(document, SEL.profileFollowButton);
    if (!btn) {
      btn =
        Array.from(document.querySelectorAll('button, [role="button"], div, span')).find((el) => {
          if (!visible(el)) return false;
          const t = txt(el).replace(/\s+/g, '');
          return t.length > 0 && t.length <= 6 && labels.has(t);
        }) || null;
    }
    const bodyText = String(document.body?.innerText || '');
    const risk = SEL.riskMarkers.some((s) => {
      try {
        return !!document.querySelector(s);
      } catch {
        return false;
      }
    });
    const btnText = btn ? txt(btn).replace(/\s+/g, '') : '';
    const following = (SEL.followFollowingTexts || []).includes(btnText);
    return {
      url: location.href,
      found: !!btn,
      text: btnText,
      following,
      canFollow: !!btn && !following,
      risk,
      pageHead: bodyText.slice(0, 600),
    };
  }

  if (op === 'clickFollow') {
    const labels = new Set(SEL.followActionTexts || []);
    let btn = q(document, SEL.profileFollowButton);
    if (!btn) {
      btn =
        Array.from(document.querySelectorAll('button, [role="button"], div, span')).find((el) => {
          if (!visible(el)) return false;
          const t = txt(el).replace(/\s+/g, '');
          return t.length > 0 && t.length <= 6 && labels.has(t);
        }) || null;
    }
    if (!btn) return { clicked: false, reason: '未找到关注按钮' };
    const before = txt(btn).replace(/\s+/g, '');
    if (!labels.has(before)) return { clicked: false, reason: `按钮状态不是「关注」（当前：${before}）`, before };
    try {
      btn.click?.();
    } catch {
      return { clicked: false, reason: '点击异常' };
    }
    const r = btn.getBoundingClientRect();
    return {
      clicked: true,
      before,
      rect: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
    };
  }

  // ── 视频元信息 ──

  if (op === 'videoMeta') {
    const video = document.querySelector('video');
    const scope = qa(document, SEL.engageScope).find(visible) || document;
    return {
      url: location.href,
      title: txt(q(scope, SEL.videoDesc)) || document.title.replace(/\s*-\s*抖音$/, ''),
      author: firstText(scope, SEL.cardAuthor) || '',
      duration: Number(video?.duration) || 0,
      currentTime: Number(video?.currentTime) || 0,
      paused: video ? !!video.paused : null,
    };
  }

  // ── 评论：全量 / 回复展开 / 网络钩子 ──

  if (op === 'expandReplies') {
    const re = /展开\s*\d+\s*条回复|查看更多回复/;
    const btns = Array.from(document.querySelectorAll('div, span, button, [role="button"]')).filter(
      (el) => visible(el) && re.test(txt(el).replace(/\s+/g, '')),
    );
    let n = 0;
    for (const b of btns.slice(0, Number(arg.max) || 10)) {
      try {
        b.click?.();
        n++;
      } catch {
        /* 忽略 */
      }
    }
    return { ok: true, clicked: n };
  }

  if (op === 'commentsFull') {
    // 与 comments 相同，但先展开回复
    const re = /展开\s*\d+\s*条回复|查看更多回复/;
    for (const b of Array.from(document.querySelectorAll('div, span, button, [role="button"]'))
      .filter((el) => visible(el) && re.test(txt(el).replace(/\s+/g, '')))
      .slice(0, 5)) {
      try {
        b.click?.();
      } catch {
        /* 忽略 */
      }
    }
    const scope = q(document, SEL.commentPanelRoot) || q(document, SEL.detailContainer) || document;
    let items = qa(scope, SEL.commentItem);
    if (!items.length) items = qa(document, SEL.commentItem);
    const out = [];
    const seen = new Set();
    for (const it of items) {
      if (!visible(it)) continue;
      const author = firstText(it, SEL.commentUser).replace(/^@+/, '').trim();
      const text = firstText(it, SEL.commentContent);
      if (!author || !text) continue;
      const key = `${author}|${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ author, text });
    }
    return { count: out.length, comments: out };
  }

  if (op === 'commentStats') {
    return {
      items: qa(document, SEL.commentItem).length,
      visibleItems: qa(document, SEL.commentItem).filter(visible).length,
      hasList: !!q(document, SEL.commentList),
    };
  }

  if (op === 'installCommentHook') {
    if (window.__huokeHook) return { ok: true, already: true };
    window.__huokeComments = [];
    window.__huokeHook = true;
    const origOpen = window.XMLHttpRequest?.prototype?.open;
    if (origOpen) {
      window.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
        try {
          if (/comment/i.test(String(url))) {
            this.addEventListener('load', function () {
              try {
                const j = JSON.parse(this.responseText);
                const walk = (o) => {
                  if (!o || typeof o !== 'object') return;
                  if (Array.isArray(o)) return o.forEach(walk);
                  if (o.text && o.user) {
                    window.__huokeComments.push({
                      author: o.user?.nickname || '',
                      text: String(o.text || ''),
                    });
                  }
                  Object.values(o).forEach(walk);
                };
                walk(j);
              } catch {
                /* 忽略 */
              }
            });
          }
        } catch {
          /* 忽略 */
        }
        return origOpen.call(this, method, url, ...rest);
      };
    }
    return { ok: true, installed: true };
  }

  if (op === 'drainCommentHook') {
    const list = Array.isArray(window.__huokeComments) ? window.__huokeComments.slice() : [];
    window.__huokeComments = [];
    return { count: list.length, comments: list };
  }

  // ── 互动：点赞 / 收藏 / 状态 ──

  const engagePanel = () => qa(document, SEL.engageScope).find(visible) || document;

  const engageActive = (el, hints) => {
    if (!el) return false;
    const state = String(el.getAttribute('data-e2e-state') || '').toLowerCase();
    if (state) {
      if (state.includes('no-digged') || state.includes('no-collect')) return false;
      if (state.includes('digged') || state.includes('collect') || state.includes('active')) return true;
    }
    if (el.getAttribute('aria-pressed') === 'true') return true;
    if (el.getAttribute('aria-checked') === 'true') return true;
    const cls = String(el.className || '') + ' ' + String(el.parentElement?.className || '');
    if (/active|liked|is-digg|selected/i.test(cls)) return true;
    const label = String(el.getAttribute('aria-label') || '') + ' ' + String(el.innerText || '');
    return (hints || []).some((h) => h && label.includes(h));
  };

  if (op === 'videoEngageState') {
    const digg = q(document, SEL.engageLike) || null;
    const collect = q(document, SEL.engageCollect) || null;
    const video = document.querySelector('video');
    const scope = engagePanel();
    return {
      url: location.href,
      title: txt(q(scope, SEL.videoDesc)) || document.title.replace(/\s*-\s*抖音$/, ''),
      author: firstText(scope, SEL.cardAuthor) || '',
      duration: Number(video?.duration) || 0,
      currentTime: Number(video?.currentTime) || 0,
      paused: video ? !!video.paused : null,
      like: digg
        ? {
            found: true,
            visible: visible(digg),
            state: digg.getAttribute('data-e2e-state') || '',
            active: engageActive(digg, ['已点赞', '取消点赞']),
            counter: txt(digg),
          }
        : { found: false, visible: false, state: '', active: false, counter: '' },
      collect: collect
        ? {
            found: true,
            visible: visible(collect),
            state: collect.getAttribute('data-e2e-state') || '',
            active: engageActive(collect, ['已收藏']),
          }
        : { found: false, visible: false, state: '', active: false },
      risk: (SEL.riskMarkers || []).some((s) => {
        try {
          return !!document.querySelector(s);
        } catch {
          return false;
        }
      }),
    };
  }

  if (op === 'canEngage') {
    const digg = q(document, SEL.engageLike);
    const bodyText = String(document.body?.innerText || '').slice(0, 400);
    const isLive = /直播中|正在直播/.test(bodyText);
    return { ok: !isLive && !!digg, hasDigg: !!digg, isLive };
  }

  if (op === 'clickLike') {
    const digg = q(document, SEL.engageLike);
    if (!digg) return { clicked: false, reason: '未找到点赞按钮' };
    const state = String(digg.getAttribute('data-e2e-state') || '');
    const already = /digged/i.test(state) && !/no-digged/i.test(state);
    if (already) return { clicked: false, reason: '已经点过赞', already: true, stateBefore: state };
    digg.click?.();
    return { clicked: true, stateBefore: state };
  }

  if (op === 'engageCollect') {
    const btn = q(document, SEL.engageCollect);
    if (!btn) return { clicked: false, reason: '未找到收藏按钮' };
    const state = String(btn.getAttribute('data-e2e-state') || '');
    const already = /collect/i.test(state) && !/no-collect/i.test(state);
    if (already) return { clicked: false, already: true, stateBefore: state };
    btn.click?.();
    return { clicked: true, stateBefore: state };
  }

  if (op === 'clickShare') {
    const btn = q(document, SEL.engageShare);
    if (!btn) return { clicked: false, reason: '未找到转发按钮' };
    btn.click?.();
    return { clicked: true };
  }

  if (op === 'copyLinkCandidates') {
    const labels = (Array.isArray(arg.texts) && arg.texts.length ? arg.texts : SEL.shareCopyLinkTexts || [])
      .map((s) => String(s).replace(/\s+/g, ''))
      .filter(Boolean);
    let rejectRe = null;
    if (arg.rejectPattern) {
      try {
        rejectRe = new RegExp(arg.rejectPattern);
      } catch {
        rejectRe = null;
      }
    }
    const out = [];
    for (const el of Array.from(document.querySelectorAll('button, div, span, a, [role="button"], li'))) {
      if (!visible(el)) continue;
      const raw = (el.innerText || el.textContent || '') + ' ' + (el.getAttribute?.('aria-label') || '');
      const text = raw.replace(/\s+/g, '');
      if (!labels.some((t) => text.includes(t))) continue;
      if (rejectRe && rejectRe.test(text)) continue;
      if (text.length > 24) continue;
      const r = el.getBoundingClientRect();
      if (!r || r.width < 24 || r.height < 16) continue;
      out.push({
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        w: Math.round(r.width),
        h: Math.round(r.height),
        left: Math.round(r.left),
        top: Math.round(r.top),
        norm: text,
        text: String(el.innerText || el.textContent || '').slice(0, 40),
        exact: labels.some((t) => text === t),
      });
    }
    return { viewport: { w: window.innerWidth, h: window.innerHeight }, candidates: out };
  }

  if (op === 'dismissSharePanel') {
    let surface = null;
    let best = 0;
    for (const v of Array.from(document.querySelectorAll('video'))) {
      const b = v.getBoundingClientRect();
      if (b.width < 120 || b.height < 160) continue;
      const area = b.width * b.height;
      if (area > best) {
        best = area;
        surface = v;
      }
    }
    if (!surface) {
      try {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      } catch {
        /* 忽略 */
      }
      return { ok: false, via: 'escape', reason: '未找到视频画面' };
    }
    const r = surface.getBoundingClientRect();
    const x = Math.round(r.left + r.width * (0.28 + Math.random() * 0.34));
    const y = Math.round(r.top + r.height * (0.3 + Math.random() * 0.28));
    const target = document.elementFromPoint(x, y) || surface;
    const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, buttons: 1 };
    try {
      target.dispatchEvent(new PointerEvent('pointerdown', opts));
      target.dispatchEvent(new MouseEvent('mousedown', opts));
      target.dispatchEvent(new PointerEvent('pointerup', opts));
      target.dispatchEvent(new MouseEvent('mouseup', opts));
      target.dispatchEvent(new MouseEvent('click', opts));
      return { ok: true, via: 'video', x, y };
    } catch {
      return { ok: false, via: 'none' };
    }
  }

  if (op === 'resumeVideos') {
    let resumed = 0;
    for (const v of Array.from(document.querySelectorAll('video'))) {
      try {
        const p = v.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
        resumed++;
      } catch {
        /* 忽略 */
      }
    }
    return { ok: true, resumed };
  }

  if (op === 'startPauseGuard') {
    const scope = qa(document, SEL.engageScope).find(visible) || document;
    const pauseAll = () => {
      const vids = Array.from((scope.querySelectorAll && scope.querySelectorAll('video')) || document.querySelectorAll('video'));
      for (const v of vids) {
        try {
          if (!v.paused) v.pause();
        } catch {
          /* 忽略 */
        }
      }
      return vids.length;
    };
    const count = pauseAll();
    if (window.__huokePauseGuard) clearInterval(window.__huokePauseGuard);
    window.__huokePauseGuard = setInterval(pauseAll, Number(arg.intervalMs) || 120);
    return { ok: true, videos: count };
  }

  if (op === 'stopPauseGuard') {
    if (window.__huokePauseGuard) {
      clearInterval(window.__huokePauseGuard);
      window.__huokePauseGuard = null;
    }
    let resumed = 0;
    if (arg.resume) {
      for (const v of Array.from(document.querySelectorAll('video'))) {
        try {
          const p = v.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
          resumed++;
        } catch {
          /* 忽略 */
        }
      }
    }
    return { ok: true, resumed };
  }

  if (op === 'dismissGuide') {
    const mask = document.querySelector('[data-e2e="recommend-guide-mask"]');
    if (!mask) return { found: false, dismissed: false };
    const labels = ['我知道了', '知道了', '我知道了啦'];
    const btn = Array.from(mask.querySelectorAll('div, span, button, a, [role="button"]')).find((n) => {
      const t = String(n.innerText || n.textContent || '').replace(/\s+/g, '').trim();
      return labels.includes(t);
    });
    if (btn && !arg.force) {
      const r = btn.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2);
      const y = Math.round(r.top + r.height / 2);
      try {
        btn.click();
      } catch {
        /* 忽略 */
      }
      return {
        found: true,
        clicked: true,
        x,
        y,
        w: Math.round(r.width),
        h: Math.round(r.height),
        text: String(btn.innerText || '').trim(),
      };
    }
    try {
      mask.remove();
      return { found: true, clicked: false, removed: true };
    } catch {
      return { found: true, clicked: false };
    }
  }

  // ── 搜索框（验证 insertText 机制用）──

  if (op === 'focusSearchBox') {
    const el = q(document, SEL.searchInput);
    if (!el) return { focused: false, reason: '未找到搜索框' };
    try {
      el.focus?.();
      el.click?.();
    } catch {
      /* 忽略 */
    }
    return {
      focused: document.activeElement === el || el.contains(document.activeElement),
      tag: el.tagName,
    };
  }

  if (op === 'readSearchBox') {
    const el = q(document, SEL.searchInput);
    if (!el) return { value: '' };
    return { value: String(el.value ?? el.innerText ?? '') };
  }

  // ── 作品发布 ──

  if (op === 'publishProbe') {
    const titleEl = q(document, SEL.publishTitlePlaceholders.map((p) => `input[placeholder*="${p}"], textarea[placeholder*="${p}"]`).flat());
    const descEl = q(document, SEL.publishDescEditor);
    const bodyText = String(document.body?.innerText || '');
    return {
      url: location.href,
      titleReady: !!titleEl,
      descReady: !!descEl,
      descEditable: !!descEl && descEl.getAttribute('contenteditable') === 'true',
      hasDisclaimer: (SEL.publishDisclaimer || []).some((s) => {
        try {
          return !!document.querySelector(s);
        } catch {
          return false;
        }
      }),
      successMarkers: (SEL.publishSuccessTexts || []).filter((t) => bodyText.includes(t)),
      errorMarkers: (SEL.publishErrorTexts || []).filter((t) => bodyText.includes(t)),
      pageHead: bodyText.slice(0, 500),
    };
  }

  if (op === 'publishFillTitle') {
    const cands = SEL.publishTitlePlaceholders.flatMap((p) => [
      `input[placeholder*="${p}"]`,
      `textarea[placeholder*="${p}"]`,
    ]);
    const el = q(document, cands);
    if (!el) return { ok: false, reason: '未找到标题输入框' };
    try {
      el.focus?.();
      const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')?.set;
      if (setter) setter.call(el, String(arg.text || ''));
      else el.value = String(arg.text || '');
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: String(arg.text || ''), inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch {
      return { ok: false, reason: '写入异常' };
    }
    return { ok: true, value: String(el.value || '').slice(0, 60) };
  }

  if (op === 'publishFocusDesc') {
    const el = q(document, SEL.publishDescEditor);
    if (!el) return { ok: false, reason: '未找到正文编辑器' };
    try {
      el.focus?.();
    } catch {
      /* 忽略 */
    }
    const r = el.getBoundingClientRect();
    return {
      ok: document.activeElement === el || el.contains(document.activeElement),
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  }

  if (op === 'publishDescText') {
    const el = q(document, SEL.publishDescEditor);
    return { text: el ? String(el.innerText || '').replace(/\u200b/g, '').trim().slice(0, 200) : '' };
  }

  if (op === 'publishCommit') {
    const bodyText = String(document.body?.innerText || '');
    const blocked = (SEL.publishDisclaimer || []).some((s) => {
      try {
        return !!document.querySelector(s);
      } catch {
        return false;
      }
    });
    return {
      url: location.href,
      blocked,
      successMarkers: (SEL.publishSuccessTexts || []).filter((t) => bodyText.includes(t)),
      errorMarkers: (SEL.publishErrorTexts || []).filter((t) => bodyText.includes(t)),
    };
  }

  if (op === 'publishSubmit') {
    const labels = ['发布', '立即发布'];
    const btn = Array.from(document.querySelectorAll('button, [role="button"], div, span')).find((el) => {
      if (!visible(el)) return false;
      const t = txt(el).replace(/\s+/g, '');
      return labels.includes(t);
    });
    if (!btn) return { clicked: false, reason: '未找到发布按钮' };
    const r = btn.getBoundingClientRect();
    try {
      btn.click?.();
    } catch {
      return { clicked: false, reason: '点击异常' };
    }
    return {
      clicked: true,
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2),
    };
  }

  if (op === 'publishResult') {
    const bodyText = String(document.body?.innerText || '');
    return {
      url: location.href,
      successMarkers: (SEL.publishSuccessTexts || []).filter((t) => bodyText.includes(t)),
      errorMarkers: (SEL.publishErrorTexts || []).filter((t) => bodyText.includes(t)),
      pageHead: bodyText.slice(0, 500),
    };
  }

  return { ok: false, reason: `未知操作: ${op}` };
}
