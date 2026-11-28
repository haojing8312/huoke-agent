// 抖音页面选择器。来源：从原版 shared/ 控制器中提取的 data-e2e 体系。
// 全部做成「候选列表 + 顺序尝试」，抖音改版时只需在这里增删候选，不动逻辑。

export const SEL = {
  // ── 登录态 ──
  loginButton: ['[data-e2e="header-login-container"]'],
  userAvatar: ['[data-e2e="header-user-avatar"]', '[data-e2e="user-avatar"]', '[data-e2e="user-info"]'],
  loggedInMarkers: [
    '[data-e2e="notification-entry"]',
    '[data-e2e="im-entry"]',
    '[data-e2e="user-avatar"]',
    '[data-e2e="header-user-avatar"]',
  ],

  // ── 搜索结果卡片 ──
  resultCard: [
    '.search-result-card',
    '[id^="waterfall_item_"]',
    '[data-e2e="search-result-card"]',
    '[data-e2e*="search-result"]',
    '[class*="search-result"]',
    '[class*="SearchResult"]',
    '[class*="search-card"]',
    '[class*="video-card"]',
    '[class*="WaterFall"] li',
  ],
  // 滚动容器
  scrollList: ['[data-e2e="scroll-list"]', '[class*="scroll-list"]', '[class*="waterfall"]'],
  // 卡片内链接
  cardVideoLink: ['a[href*="/video/"]', 'a[href*="/note/"]', 'a[href*="modal_id="]'],
  cardTitle: [
    '[data-e2e="video-desc"]',
    '[data-e2e*="search-card-desc"]',
    '[class*="video-title"]',
    '[class*="title"]',
  ],
  cardAuthor: [
    '[data-e2e="feed-video-nickname"]',
    '[data-e2e*="author"]',
    '[class*="author-name"]',
    '[class*="nickname"]',
    'a[href*="/user/"]',
  ],

  // ── 视频详情 & 评论 ──
  // 原版用 resolveCommentPanelRoot 动态定位，这里按实测优先级排列
  detailContainer: [
    '[data-e2e="video-detail"]',
    '[data-e2e="video-detail-container"]',
    '.modal-video-container',
    '[class*="SearchDetail"]',
    '[class*="VideoDetail"]',
    '[role="dialog"]',
  ],
  commentPanelRoot: [
    '[data-e2e="comment-list"]',
    '.comment-mainContent',
    '[class*="comment-main"]',
    '[class*="CommentPanel"]',
  ],
  openCommentIcon: [
    '[data-e2e="feed-comment-icon"]',
    '[data-e2e="video-comment-icon"]',
    '[data-e2e="video-player-comment"]',
    '[class*="comment-icon"]',
  ],
  commentList: ['[data-e2e="comment-list"]', '[class*="comment-list"]', '[class*="CommentList"]'],
  commentItem: [
    '[data-e2e="comment-item"]',
    '[class*="comment-item"]',
    '[class*="CommentItem"]',
  ],
  commentContent: [
    '[data-e2e="comment-content"]',
    '[data-e2e="comment-text"]',
    '[class*="comment-content"]',
    '[class*="commentContent"]',
    '[class*="CommentText"]',
  ],
  commentUser: [
    '[data-e2e="comment-username"]',
    '[data-e2e="comment-at-user"]',
    '[class*="nickname"]',
    'a[href*="/user/"]',
  ],
  videoDesc: ['[data-e2e="video-desc"]', '[data-e2e="note-desc"]'],

  // ── 作品发布（P10）──
  // 来源：workPublishDom.js（明文模块，选择器与判定逻辑均可读）
  publishUrl: 'https://creator.douyin.com/creator-micro/content/upload?enter_from=dou_web',
  // 标题输入框用 placeholder 精确定位
  publishTitlePlaceholders: ['添加作品标题', '填写作品标题，为作品获得更多流量'],
  // 正文是 Slate 编辑器
  publishDescEditor: ['[contenteditable="true"][data-slate-editor="true"]'],
  // Slate 文本叶子节点（用于定位光标）
  publishSlateLeaves: ['[data-string="true"]', '[data-slate-string]', '[data-slate-zero-width]'],
  // 发布成功 / 失败的明确回执文案（只有这些算数）
  publishSuccessTexts: ['发布成功', '作品发布成功', '作品已发布', '提交成功', '定时发布设置成功', '定时发布成功'],
  publishErrorTexts: ['发布失败', '上传失败'],
  // 常驻说明文字，必须先剥掉再判进度
  publishDisclaimer: '点击发布后，如作品还在上传中，请勿关闭页面，等待上传发布完成。',

  // ── 养号互动（P11）──
  // 来源：nurtureVideoEngageTasks.js（点赞率默认 10%）+ douyinVideoSideActions.js
  //       + 真站实测（点赞按钮靠 data-e2e-state 标记状态）
  engageLike: ['[data-e2e="video-player-digg"]', '[data-e2e="video-player-digg-v2"]'],
  engageCollect: ['[data-e2e="video-player-collect"]'],
  engageShare: ['[data-e2e="video-player-share"]', '[data-e2e="video-player-share-icon"]'],
  // 分享面板里的「复制链接」文案（原版 findSharePanelCopyLinkButton 也是按文案找）
  shareCopyLinkTexts: ['复制链接', '复制分享链接', '复制口令'],
  engageScope: ['[data-e2e="feed-active-video"]', '[data-e2e="video-detail"]', '[data-e2e="video-detail-container"]'],
  // 推荐流切换下一个视频（原版 commentFeedNavigationController 里用的同一批选择器）
  engageNext: [
    '[data-e2e="video-switch-next-btn"]',
    '[data-e2e="video-switch-next-arrow"]',
    '.xgplayer-playswitch-next',
    '.video-switch-next',
  ],
  // 点赞率：原版常量 NURTURE_ENGAGE_LIKE_PERCENT = 10
  nurtureLikePercent: 10,

  // ── 关注（P9）──
  // 来源：douyinProfileDmOpen.js / entityLeadgenController.js / entityMutualFollowScraper.js
  profileFollowButton: ['[data-e2e="user-info-follow-btn"]', '[data-e2e="follow-btn"]'],
  // 「已处于关注态」的文案
  followFollowingTexts: ['已关注', '相互关注', '互相关注', '回关'],
  // 「可点击关注」的文案
  followActionTexts: ['关注', '+关注', '+ 关注'],
  // 统计区文案（必须排除，否则会把「关注 12」当成按钮）
  followStatTexts: ['关注', '粉丝', '获赞', '私信'],

  // ── 搜索入口 ──
  searchInput: [
    'input[data-e2e="searchbar-input"]',
    '[data-e2e="searchbar"] input',
    'input[type="search"]',
    'input[placeholder*="搜索"]',
  ],

  // ── 私信（P6 触达）──
  // 来源：原版 douyinProfileDmOpen.js 的 isLikelyProfileMessageControl / resolveEditorFromHint
  profileChatButton: ['[data-e2e="user-info-chat-btn"]', '[data-e2e="chat-button"]'],
  // 按文本兜底：私信 / 发私信 / 聊一聊 / 发送消息 / 发消息
  chatButtonTexts: ['私信', '发私信', '聊一聊', '发送消息', '发消息'],
  // 聊天面板容器（原版 dmDialog）：编辑器必须在这个容器里才算面板真的打开了
  dmPanel: [
    '[data-e2e="msg-panel"]',
    '[data-e2e="message-panel"]',
    '[data-e2e="msg-dialog"]',
    '[class*="messagePanel"]',
    '[class*="MessagePanel"]',
    '[class*="chatPanel"]',
    '[class*="conversationPanel"]',
    '[role="dialog"]',
  ],
  dmEditor: [
    // 实测结构：真正的编辑器是 Slate
    //   <div data-slate-editor="true" contenteditable="true" data-placeholder="发送消息"
    //        class="zone-container editor-kit-container messageEditorinputArea ...">
    // 注意 [data-e2e="msg-input"] 是**外层容器 div**，不可编辑；
    // 把它当编辑器会把文字打到输入框外面（真实踩过）。
    '[data-slate-editor="true"][contenteditable="true"]',
    '.editor-kit-container[contenteditable="true"]',
    '[contenteditable="true"][data-placeholder]',
    '[class*="messageEditor"] [contenteditable="true"]',
    '[contenteditable="plaintext-only"]',
    'textarea',
    '[role="textbox"]',
    // 容器只作为最后兜底（宿主要求 isContentEditable 才会用）
    '[data-e2e="msg-input"]',
  ],
  dmSendButton: [
    // 真实结构（实测）：class="messageMsgInputpublishBtn e2e-send-msg-btn"
    '[class*="messageMsgInputpublishBtn"]',
    '.e2e-send-msg-btn',
    '[class*="publishBtn"]',
    '[class*="e2e-send-msg-btn"]',
    '[class*="send"]',
    '[data-e2e="msg-send"]',
    '[data-e2e="message-send"]',
    '[class*="send-btn"]',
    '[class*="SendBtn"]',
    '[class*="sendButton"]',
    'button[class*="send"]',
  ],
  // 风控/验证页标志：命中即中止本账号后续发送
  riskMarkers: [
    '[class*="captcha"]',
    '[class*="verify"]',
    '[data-e2e="error-page"]',
    '[class*="verify-center"]',
  ],
  // 私信加载中提示（原版 PROFILE_DM_OPEN_WAIT_MS=60s 等的是这个）
  dmLoadingTexts: ['私信加载中', '正在加载私信'],
};

/** 搜索页 URL（抖音搜索结果页） */
export const SEARCH_URL = (keyword, type = 'video') =>
  `https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=${type}`;

export const HOME_URL = 'https://www.douyin.com/';
export const LOGIN_URL = 'https://www.douyin.com/';
