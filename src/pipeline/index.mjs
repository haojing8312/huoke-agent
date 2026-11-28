// 垂直切片主流程：搜索 → 采集评论 → 前置判定 → AI 判定 → 入库 →（看板读取统计）
//
// 判定是分层的（对齐原版）：
//   地区/作者过滤 → 排除评论关键词 → 意向匹配模式 → 本地判定层 → 云端 AI
// 只有最后一步会消耗 AI 调用，前面能判掉的都不调。
import { Gate } from '../core.mjs';
import * as repo from '../store/repo.mjs';
import { decideComment, normalizeRules } from '../judge/classify.mjs';
import {
  normalizeTaskConfig,
  commentMaxAgeDays,
  videoMaxAgeDays,
  pickStaySeconds,
  pickVideoCount,
} from './defaults.mjs';
import { filterCommentsByTime, capPerVideo } from './comment-filter.mjs';
import { filterVideosByTitle, dropCommentsOfVideos } from './video-filter.mjs';

const HIGH = 'high';
// 只有「明确购买 / 对外求助选型」的 high 才进线索库；
// medium 仍写进判定表，供「评论判定」页人工筛，但不污染触达名单。
const LEAD_INTENTS = new Set(['high']);

/**
 * 执行一次获客任务。
 *
 * @param {object} opts
 * @param {import('node:sqlite').DatabaseSync} opts.db
 * @param {string} opts.keyword          搜索关键词
 * @param {{collect:Function}} opts.collector 采集器（FixtureCollector / ElectronCollector）
 * @param {Function} opts.judge          评论判定函数 ({comment, videoTitle, keyword}) => verdict
 * @param {number} [opts.concurrency=2]  评论判定的并发上限
 * @param {number} [opts.maxVideos]
 * @param {number} [opts.maxComments]
 * @param {object} [opts.intentRules]    前置判定规则（排除词/匹配模式/地区/排除作者）
 * @param {object} [opts.paramsSnapshot] 入口解析好的带版本配置快照（重跑唯一依据）
 * @param {string} [opts.business]       我方业务描述（仅用于摘要留痕）
 * @param {Function} [opts.onProgress]
 * @param {string} [opts.accountId]
 * @param {string} [opts.taskName]
 */
export async function runLeadgenTask({
  db,
  keyword,
  collector,
  judge,
  shouldStop = () => false,
  source = 'electron',
  judgeBatch,
  concurrency = 2,
  maxVideos = 20,
  maxComments = 200,
  maxAgeDays = 0, // 作品发布时间上限（天），0=不限
  taskConfig, // 采集配置（对齐原版默认值，见 defaults.mjs）
  intentRules,
  paramsSnapshot = null,
  business = '',
  onProgress = () => {},
  accountId = null,
  taskName,
}) {
  if (!keyword) throw new Error('keyword 必填');
  if (!collector) throw new Error('collector 必填');
  if (typeof judge !== 'function') throw new Error('judge 必填');

  const rules = normalizeRules(intentRules || {});
  const cfg = normalizeTaskConfig(taskConfig || {});
  // 视频发布时间：显式传的 maxAgeDays 优先，否则用配置
  const videoAgeDays = Number(maxAgeDays) || videoMaxAgeDays(cfg);
  const commentAgeDays = commentMaxAgeDays(cfg);

  const taskId = repo.createTask(db, {
    name: taskName || `采集:${keyword}`,
    remark: keyword,
    // 参数入库：入口已经把「数据源 / 地区 / 人设 / 业务描述 / 过滤条件」解析好，
    // 这里原样保存带版本快照，重跑只读这一份，不再回头猜请求体或环境变量。
    params:
      paramsSnapshot || {
        keyword,
        source,
        maxVideos,
        maxComments,
        maxAgeDays,
        excludedKeywords: rules.excludedKeywords,
        intentionKeywords: rules.intentionKeywords,
        matchMode: rules.matchMode,
        excludeAuthor: rules.excludeAuthor,
        allowedRegions: rules.allowedRegions,
        taskConfig: cfg,
        business,
        taskName,
      },
  });
  const gate = new Gate(concurrency);

  const summary = {
    taskId,
    keyword,
    source,
    business,
    videos: 0,
    comments: 0,
    judged: 0,
    localJudged: 0,
    aiJudged: 0,
    filtered: 0,
    leads: 0,
    highIntention: 0,
    batchCalls: 0,
    batchMissingJudged: 0,
    batchRetries: 0,
    batchInvalidIndex: 0,
    byIntent: {},
    bySource: {},
    matchMode: rules.matchMode,
    maxAgeDays: videoAgeDays,
    commentMaxAgeDays: commentAgeDays,
    maxCommentsPerVideo: cfg.maxCommentsPerVideo,
    errors: [],
  };

  const leadPerVideo = new Map();

  try {
    onProgress({ stage: 'collect', keyword });
    const wantedVideos = maxVideos > 0 ? maxVideos : pickVideoCount(cfg);
    const staySeconds = pickStaySeconds(cfg);
    // 区间随机的取值属于「本次执行」的事实，记进摘要，事后能回答这次到底跑了什么
    summary.videosWanted = wantedVideos;
    summary.staySeconds = staySeconds;
    const collected = await collector.collect({
      keyword,
      maxVideos: wantedVideos,
      maxComments,
      maxAgeDays: videoAgeDays,
      maxCommentsPerVideo: cfg.maxCommentsPerVideo,
      staySeconds,
      includeTitleKeywords: cfg.includeTitleKeywords,
      excludeTitleKeywords: cfg.excludeTitleKeywords,
      onProgress,
    });
    let { videos = [], comments = [] } = collected;

    // 视频标题过滤：把不相关的视频（以及它们的评论）挡在判定之前。
    // 宿主侧也会先过滤一次以省时间；这里再做一次，保证夹具/其它采集器也遵守。
    const vf = filterVideosByTitle(videos, {
      includeKeywords: cfg.includeTitleKeywords,
      excludeKeywords: cfg.excludeTitleKeywords,
    });
    if (vf.dropped.length) {
      const keptIds = vf.kept.map((v) => v.id);
      videos = vf.kept;
      const dc = dropCommentsOfVideos(comments, keptIds);
      comments = dc.kept;
      summary.videosTitleDropped = vf.dropped.length;
      summary.commentsOfDroppedVideos = dc.dropped;
      onProgress({
        stage: 'filtered-videos',
        dropped: vf.dropped.length,
        kept: vf.kept.length,
        reason: vf.dropped[0]?.reason || '',
      });
    }

    // 一条视频都没采到 = 采集端没工作（宿主未就绪/未登录/选择器失效），
    // 必须显式失败，不能当成「跑完了但没线索」。
    if (!videos.length) {
      const err = new Error(
        vf.dropped.length
          ? `视频标题过滤把 ${vf.dropped.length} 个视频全部挡掉了：请放宽「标题必须包含」，或检查「标题排除」`
          : '未采集到任何视频：请检查抖音宿主是否在运行且已登录',
      );
      err.code = vf.dropped.length ? 'ALL_VIDEOS_FILTERED' : 'NO_VIDEOS';
      throw err;
    }

    // 评论时间范围（原版默认 3 天）：超出窗的不进入判定
    const byTime = filterCommentsByTime(comments, commentAgeDays);
    // 每视频最多 N 条（原版 maxCommentsPerVideo 默认 200）
    const capped = capPerVideo(byTime.kept, cfg.maxCommentsPerVideo);

    summary.videos = videos.length;
    summary.comments = comments.length;
    summary.commentsKept = capped.kept.length;
    summary.commentsTimeDropped = byTime.dropped;
    summary.commentsCapDropped = capped.dropped;
    summary.commentsUnknownTime = byTime.unknown;
    onProgress({ stage: 'collected', videos: videos.length, comments: comments.length });

    // 后续判定只用过滤后的评论
    comments = capped.kept;

    // 视频作者表：用于「排除作者本人评论」
    const authorByVideo = new Map();
    for (const v of videos) if (v?.id) authorByVideo.set(v.id, v.author || '');

    // ── 判定：本地先筛，剩下的每 10 条一批提交 AI ──
    // 对齐原版 commentAutomationController 的做法：
    //   本地判定（高意向/灌水等）先筛掉 → 剩下的按 10 条一批调 ai-intelligent-analyze-batch
    //   → 后端返回数组，与批次按序一一对应；整批失败退回逐条，不影响其它批次。
    // 原版用 10 条，是因为它的后端是云端接口；本地 CLI 实测 5 条约 60~95 秒，10 条经常超时，
    // 所以这里默认 5 条一批（可用 HUOKE_BATCH_SIZE 覆盖）。
    const BATCH_SIZE = Math.max(1, Number(process.env.HUOKE_BATCH_SIZE) || 5);
    const localResults = []; // { c, verdict }
    const pending = []; // 需要 AI 判定的评论

    for (const c of comments) {
      const decided = decideComment(
        {
          text: c.text,
          author: c.author,
          ipLocation: c.ipLocation ?? c.location ?? '',
          videoAuthor: authorByVideo.get(c.videoId) || c.videoAuthor || '',
        },
        rules,
      );
      if (decided.action === 'skip') {
        summary.filtered++;
        continue;
      }
      if (decided.action === 'local') {
        summary.localJudged++;
        localResults.push({ c, verdict: decided.verdict });
      } else {
        pending.push(c);
      }
    }

    // 单条判定结果统一落库 + 出线索（每批完成立刻写，重启不丢）
    const recordOne = ({ c, verdict }) => {
      repo.addCommentJudgement(db, {
        taskId,
        accountId,
        comment: { author: c.author, text: c.text },
        videoId: c.videoId,
        verdict,
      });
      summary.judged++;
      summary.byIntent[verdict.intent] = (summary.byIntent[verdict.intent] || 0) + 1;
      const src = verdict.source || 'ai';
      summary.bySource[src] = (summary.bySource[src] || 0) + 1;

      if (verdict.isLead && LEAD_INTENTS.has(verdict.intent)) {
        const added = repo.addLead(db, {
          lead_user_id: c.userId ?? null,
          sec_uid: c.secUid ?? null,
          nickname: c.author,
          video_id: c.videoId,
          video_title: c.videoTitle,
          account_id: accountId,
          content: c.text,
          search_keyword: keyword,
          entry_source: 'comment',
          location: c.ipLocation ?? c.location ?? '',
          is_high_intention: verdict.intent === HIGH,
          lead_kind: 'comment_intent',
          raw_data: { verdict, comment: c },
        });
        if (added.created) {
          summary.leads++;
          if (verdict.intent === HIGH) summary.highIntention++;
          leadPerVideo.set(c.videoId, (leadPerVideo.get(c.videoId) || 0) + 1);
        }
      }
    };

    const reportProgress = () =>
      onProgress({
        stage: 'judging',
        judged: summary.judged,
        total: comments.length,
        leads: summary.leads,
      });

    // 本地判定结果先落库
    for (const r of localResults) recordOne(r);
    reportProgress();

    const aiVerdicts = new Map(); // comment -> verdict
    const canBatch = typeof judgeBatch === 'function';

    // 逐条兜底（单个评论）
    const judgeOne = async (c) => {
      try {
        const v = await judge({ comment: c.text, videoTitle: c.videoTitle || '', keyword });
        aiVerdicts.set(c, v);
        summary.aiJudged++;
        recordOne({ c, verdict: v });
      } catch (err) {
        summary.errors.push({
          comment: c.text?.slice(0, 60),
          videoId: c.videoId,
          message: err.message,
          code: err.code ?? null,
        });
        // 失败也落一行，避免「判了几条、失败几条」看不见
        try {
          repo.addCommentJudgement(db, {
            taskId,
            accountId,
            comment: { author: c.author, text: c.text },
            videoId: c.videoId,
            verdict: { isLead: false, intent: 'error', confidence: 0, reason: '判定失败：' + err.message },
          });
        } catch {
          /* 记录失败不拖垮任务 */
        }
      }
    };

    /**
     * 判一批：成功就落库；失败则对半拆开重试（10→5→2→1），最后才逐条。
     * 原版后端是云端接口、一次 10 条很稳；本地 CLI 慢，所以需要这个自适应拆分。
     */
    const judgeChunk = async (chunk, depth = 0) => {
      if (!chunk.length) return;
      // 用户点了「停止」：不再开新批次
      if (shouldStop()) {
        summary.stoppedEarly = true;
        return;
      }

      if (!canBatch || chunk.length === 1) {
        for (const c of chunk) await judgeOne(c);
        reportProgress();
        return;
      }

      try {
        summary.batchCalls++;
        const got = await judgeBatch({
          items: chunk.map((c) => ({ text: c.text, videoTitle: c.videoTitle || '' })),
          keyword,
        });
        const list = Array.isArray(got) ? got : [];
        if (!list.length) throw new Error('批量判定返回为空');

        // 批量返回按 index 对齐。**只认严格有效的 index**：
        //   - 越界 / 非整数 / 缺 index：直接丢弃，绝不按数组位置兜底（错位会把 high 安到别人头上）
        //   - 同一 index 出现多条且内容不同：视为冲突，整组丢弃
        // 被丢弃或缺失的评论统一走单条补判，保证每条评论只拿到自己的判定。
        const groups = new Map();
        const seen = new Set();
        for (const v of list) {
          const raw = Number(v?.index);
          const valid =
            v &&
            typeof v === 'object' &&
            Number.isInteger(raw) &&
            raw >= 0 &&
            raw < chunk.length &&
            typeof v.intent === 'string' &&
            v.intent;
          if (!valid) {
            summary.batchInvalidIndex++;
            continue;
          }
          if (!groups.has(raw)) groups.set(raw, []);
          groups.get(raw).push(v);
        }

        const conflicted = new Set();
        const signature = (v) =>
          JSON.stringify([v.intent, v.isLead, v.confidence, v.reason, v.suggestedReply, v.keywords]);
        for (const [idx, arr] of groups) {
          if (arr.length > 1 && !arr.every((v) => signature(v) === signature(arr[0]))) {
            conflicted.add(idx);
            summary.batchInvalidIndex += arr.length;
          }
        }

        let hit = 0;
        for (const [idx, arr] of groups) {
          if (conflicted.has(idx)) continue;
          const target = chunk[idx];
          if (!target || seen.has(target)) continue;
          seen.add(target);
          const verdict = { ...arr[0], source: 'ai' };
          aiVerdicts.set(target, verdict);
          recordOne({ c: target, verdict });
          hit++;
        }
        summary.aiJudged += hit;
        reportProgress();

        // 批量里漏掉的单条补判（只补缺项，不重复已判的）
        for (const c of chunk) {
          if (!aiVerdicts.has(c)) {
            summary.batchMissingJudged++;
            await judgeOne(c);
          }
        }
        reportProgress();
        return;
      } catch (err) {
        // 批量失败只是「这一层策略失败」：后面会拆成更小的批重试。
        // 不能立刻记进 errors，否则全部拆批成功也会被误标成 done-partial。
        summary.batchRetries++;
        summary.lastBatchError = {
          size: chunk.length,
          depth,
          message: err.message,
        };
        // 把最近一次批量失败原因暴露到进度里，便于在线排查
        onProgress({
          stage: 'judging',
          judged: summary.judged,
          total: comments.length,
          leads: summary.leads,
          lastError: `batch(${chunk.length}) ${String(err.message).slice(0, 140)}`,
        });
      }

      // 失败 → 对半拆（最小拆到 1 条）
      const mid = Math.ceil(chunk.length / 2);
      await judgeChunk(chunk.slice(0, mid), depth + 1);
      await judgeChunk(chunk.slice(mid), depth + 1);
    };

    for (let bi = 0; bi < pending.length; bi += BATCH_SIZE) {
      await judgeChunk(pending.slice(bi, bi + BATCH_SIZE), 0);
    }

    for (const v of videos) {
      repo.markVideoProcessed(db, {
        videoId: v.id,
        title: v.title,
        author: v.author,
        leadCount: leadPerVideo.get(v.id) || 0,
      });
    }

    let status = summary.errors.length ? 'done-partial' : 'done';
    if (summary.stoppedEarly || shouldStop()) {
      status = 'cancelled';
      summary.cancelled = true;
    }
    repo.finishTask(db, taskId, status, summary.cancelled ? '用户停止' : summary.errors.length ? `${summary.errors.length} 条判定失败` : '完成');
    summary.status = status;
  } catch (err) {
    repo.finishTask(db, taskId, 'failed', err.message);
    summary.status = 'failed';
    summary.fatal = err.message;
  }

  try {
    repo.saveTaskSummary(db, taskId, summary);
  } catch {
    /* 摘要存失败不影响主流程 */
  }
  onProgress({ stage: 'finished', summary });
  return summary;
}
