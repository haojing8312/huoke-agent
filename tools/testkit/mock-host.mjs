// 模拟 Electron 宿主控制接口（只实现采集入口需要的部分）。
//
// 用途：HTTP 级验收测试不去碰真站，让网关照真实路径调用 HttpCollector，
// 由这里记录每次 /collect 的请求参数，便于断言「首次与重跑用的是同一类采集器」。
import http from 'node:http';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error(`mock host JSON 解析失败: ${e.message}`));
      }
    });
    req.on('error', reject);
  });
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/**
 * @param {object} o
 * @param {Array} o.videos
 * @param {Array} o.comments
 * @param {(callIndex:number)=>Array} [o.commentsForCall] 按第几次采集生成评论（用于让重跑拿到不同文本）
 */
export function createMockHost({ videos = [], comments = [], commentsForCall } = {}) {
  const calls = [];
  let collectCount = 0;

  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/status') {
      return send(res, 200, { ok: true, loggedIn: true, mock: true });
    }
    if (req.method === 'GET' && req.url === '/progress') {
      return send(res, 200, {
        ok: true,
        videosTotal: videos.length,
        videosDone: collectCount ? videos.length : 0,
        comments: collectCount ? comments.length : 0,
      });
    }
    if (req.method === 'POST' && req.url === '/collect') {
      const body = await readBody(req);
      collectCount++;
      calls.push({ index: collectCount, body, at: Date.now() });
      const list = commentsForCall ? commentsForCall(collectCount) : comments;
      return send(res, 200, { ok: true, videos, comments: list, source: 'mock-host' });
    }
    return send(res, 404, { ok: false, message: 'not found: ' + req.url });
  });

  return {
    calls,
    async start() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      return { url: `http://127.0.0.1:${port}`, port };
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** 三条在地区内、两条地区外；都在同一个视频下。 */
export function buildFixture({ runIndex = 0 } = {}) {
  const suffix = runIndex > 1 ? `·R${runIndex}` : '';
  return {
    videos: [
      { id: 'v9001', title: '全屋定制柜体安装实录', author: '木作老周', url: 'https://www.douyin.com/video/v9001' },
    ],
    comments: [
      { videoId: 'v9001', videoTitle: '全屋定制柜体安装实录', author: '银川业主A', text: `我想找人做一套这样的柜子，预算大概多少${suffix}`, secUid: 'SEC_9001', ipLocation: '宁夏银川' },
      { videoId: 'v9001', videoTitle: '全屋定制柜体安装实录', author: '吴忠业主B', text: `这个承重怎么样，家里有老人能用吗${suffix}`, secUid: 'SEC_9002', ipLocation: '宁夏吴忠' },
      { videoId: 'v9001', videoTitle: '全屋定制柜体安装实录', author: '中卫业主C', text: `看了半天还是不知道选哪种，能给我个建议吗${suffix}`, secUid: 'SEC_9003', ipLocation: '宁夏中卫' },
      { videoId: 'v9001', videoTitle: '全屋定制柜体安装实录', author: '杭州路人D', text: `我在杭州，想问下这个柜子怎么卖${suffix}`, secUid: 'SEC_9004', ipLocation: '浙江杭州' },
      { videoId: 'v9001', videoTitle: '全屋定制柜体安装实录', author: '广州路人E', text: `广州这边有门店吗${suffix}`, secUid: 'SEC_9005', ipLocation: '广东广州' },
    ],
  };
}
