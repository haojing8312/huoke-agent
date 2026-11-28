import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Progress,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
} from 'antd';
import { PlayCircleOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';

import api from '../api.js';
import usePoll from '../usePoll.js';

const TIME_OPTIONS = [
  { label: '1 天内', value: '1d' },
  { label: '3 天内', value: '3d' },
  { label: '7 天内', value: '7d' },
  { label: '30 天内', value: '30d' },
  { label: '半年内', value: '180d' },
  { label: '不限', value: 'all' },
];

export default function Collect({ refreshKey }) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [runId, setRunId] = useState(null);
  const [run, setRun] = useState(null);
  const [hostProgress, setHostProgress] = useState(null);
  const timer = useRef(null);

  const runsPoll = usePoll(() => api.runs(), { deps: [refreshKey] });
  const runRows = runsPoll.data?.data || runsPoll.data?.runs || [];
  const tasksPoll = usePoll(() => api.tasksList(50), { deps: [refreshKey] });
  const personas = usePoll(() => api.personas(), { deps: [refreshKey] });
  const taskRows = tasksPoll.data?.data || [];

  // 提交后轮询这一次运行
  useEffect(() => {
    if (!runId) return;
    const tick = async () => {
      try {
        const list = await api.runs();
        const rows = list?.data || list?.runs || [];
        const cur = rows.find((x) => x.runId === runId || x.id === runId);
        if (cur) setRun(cur);
        if (cur?.stage === 'collect') {
          const hp = await api.hostProgress().catch(() => null);
          setHostProgress(hp);
        }
        if (cur && cur.status && cur.status !== 'running') {
          clearInterval(timer.current);
          timer.current = null;
          setRunId(null);
          runsPoll.reload();
          const s = cur.summary || {};
          if (cur.status === 'failed') {
            message.error('采集失败：' + (cur.error || s.fatal || '未知错误'));
          } else {
            message.success(
              `采集完成：视频 ${s.videos || 0} · 采集评论 ${s.comments || 0} · 判定 ${s.judged || 0} · 新线索 ${s.leads || 0}`,
            );
          }
        }
      } catch {
        /* 忽略单次失败 */
      }
    };
    timer.current = setInterval(tick, 3000);
    tick();
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const submit = async (values) => {
    const taskConfig = {
      videoMin: values.videoMin,
      videoMax: values.videoMax,
      maxCommentsPerVideo: values.maxCommentsPerVideo,
      commentTimeFilter: values.commentTimeFilter,
      searchVideoTimeFilter: values.videoTimeFilter,
      stayMin: values.stayMin,
      stayMax: values.stayMax,
      intervalMin: values.intervalMin,
      intervalMax: values.intervalMax,
      business: (values.business || '').trim(),
      personaId: values.personaId || undefined,
      includeTitleKeywords: (values.includeTitleKeywords || '').trim(),
      excludeTitleKeywords: (values.excludeTitleKeywords || '').trim(),
    };
    try {
      const r = await api.submitTask({
        keyword: values.keyword,
        source: values.source,
        maxVideos: 0, // 0 = 用区间随机
        maxComments: values.maxComments,
        matchMode: values.matchMode,
        excludedKeywords: (values.excludedKeywords || '').trim(),
        taskConfig,
      });
      setRunId(r.runId);
      setRun(null);
      setHostProgress(null);
      message.info('任务已提交，正在采集…');
    } catch (e) {
      message.error('提交失败：' + e.message);
    }
  };

  // 重跑：只传任务 ID，由网关读取已存快照并直接启动。
  // 不在前端回传整份参数——夹具接近请求体上限时，回传会被 1MB 限制打断。
  const rerun = async (row) => {
    try {
      const r = await api.taskRerun(row.id, { start: true });
      if (!r?.runId) return message.error('这个任务没有保存参数，无法重跑');
      setRunId(r.runId);
      setRun(null);
      setHostProgress(null);
      message.info(`已按原参数重跑「${r.keyword || row.remark || ''}」`);
    } catch (e) {
      message.error('重跑失败：' + e.message);
    }
  };

  const running = !!runId;
  const p = run?.progress || {};
  const judged = p.phase === 'judging' ? p.judged || 0 : 0;
  const total = p.phase === 'judging' ? p.total || 0 : 0;
  const percent =
    p.phase === 'judging' && total
      ? Math.round((judged / total) * 100)
      : hostProgress?.videosTotal
        ? Math.round(((hostProgress.videosDone || 0) / hostProgress.videosTotal) * 100)
        : run
          ? 10
          : 0;

  const stageText = (() => {
    if (!run) return '提交中…';
    if (run.stage === 'collect') {
      if (hostProgress?.videosTotal) {
        return `正在采集 · 视频 ${hostProgress.videosDone || 0}/${hostProgress.videosTotal} · 评论 ${hostProgress.comments || 0} 条`;
      }
      return '正在采集视频与评论…';
    }
    if (run.stage === 'judging') {
      const batch = p.batch ? `（第 ${p.batch}/${p.batches} 批）` : '';
      return `AI 判定 ${judged}/${total} ${batch}${p.lastError ? ` · 最近一次批量失败：${p.lastError}` : ''}`;
    }
    if (run.stage === 'collected') return '采集完成，准备判定…';
    if (run.stage === 'finished') return '完成';
    return run.stage || '';
  })();

  const columns = [
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v) =>
        v === 'done' ? (
          <Tag color="green">完成</Tag>
        ) : v === 'failed' ? (
          <Tag color="red">失败</Tag>
        ) : (
          <Tag color="processing">运行中</Tag>
        ),
    },
    { title: '阶段', dataIndex: 'stage', width: 100, render: (v) => <span className="muted">{v}</span> },
    { title: '关键词', dataIndex: 'keyword', width: 120 },
    { title: '来源', dataIndex: 'source', width: 90 },
    {
      title: '开始',
      dataIndex: 'startedAt',
      width: 150,
      render: (v) => <span className="muted">{v ? dayjs(v).format('MM-DD HH:mm:ss') : '-'}</span>,
    },
    {
      title: '结果',
      key: 'result',
      render: (_, r) => {
        const s = r.summary;
        if (!s) return <span className="muted">—</span>;
        return (
          <span>
            视频 {s.videos || 0} · 评论 {s.comments || 0} · 判定 {s.judged || 0} · 线索{' '}
            <b style={{ color: '#22c55e' }}>{s.leads || 0}</b>
          </span>
        );
      },
    },
  ];

  return (
    <div>
      <div className="page-title">采集任务</div>

      {running && (
        <Card size="small" style={{ marginBottom: 14, borderColor: '#22c55e44' }}>
          <Space direction="vertical" style={{ width: '100%' }} size={8}>
            <Space>
              <Tag color="processing">运行中</Tag>
              <span>{stageText}</span>
              <Button
                size="small"
                danger
                style={{ marginLeft: 12 }}
                onClick={async () => {
                  try {
                    await api.runCancel(runId);
                    message.info('已请求停止，当前批次结束后退出');
                  } catch (e) {
                    message.error('停止失败：' + e.message);
                  }
                }}
              >
                停止
              </Button>
            </Space>
            <Progress percent={percent} status="active" strokeColor="#22c55e" />
          </Space>
        </Card>
      )}

      <Card size="small" title="新建采集任务" style={{ marginBottom: 14 }}>
        <Form
          form={form}
          layout="vertical"
          onFinish={submit}
          initialValues={{
            source: 'electron',
            videoMin: 50,
            videoMax: 60,
            maxComments: 200,
            maxCommentsPerVideo: 200,
            commentTimeFilter: '3d',
            videoTimeFilter: 'all',
            stayMin: 7,
            stayMax: 10,
            intervalMin: 300,
            intervalMax: 600,
            matchMode: 'ai',
            includeTitleKeywords: '',
            excludeTitleKeywords: '',
          }}
        >
          <Row gutter={12}>
            <Col span={6}>
              <Form.Item name="keyword" label="关键词" rules={[{ required: true, message: '请输入关键词' }]}>
                <Input placeholder="例：创业，项目，找合伙人" allowClear />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="source" label="数据源">
                <Select options={[{ label: '抖音真站', value: 'electron' }]} />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item label="视频数量（每个词）" required>
                <Space.Compact>
                  <Form.Item name="videoMin" noStyle>
                    <InputNumber min={1} max={5000} style={{ width: '50%' }} />
                  </Form.Item>
                  <Form.Item name="videoMax" noStyle>
                    <InputNumber min={1} max={5000} style={{ width: '50%' }} />
                  </Form.Item>
                </Space.Compact>
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="maxComments" label="评论总数上限">
                <InputNumber min={0} max={20000} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item name="matchMode" label="意向匹配">
                <Select
                  options={[
                    { label: 'AI 判定', value: 'ai' },
                    { label: '关键词命中', value: 'keyword' },
                    { label: '两者都算', value: 'all' },
                  ]}
                />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12}>
            <Col span={4}>
              <Form.Item name="maxCommentsPerVideo" label="每视频上限">
                <InputNumber min={0} max={2000} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="commentTimeFilter" label="评论时间">
                <Select options={TIME_OPTIONS} />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="videoTimeFilter" label="视频发布时间">
                <Select options={TIME_OPTIONS} />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item label="视频停留（秒）">
                <Space.Compact>
                  <Form.Item name="stayMin" noStyle>
                    <InputNumber min={1} max={600} style={{ width: '50%' }} />
                  </Form.Item>
                  <Form.Item name="stayMax" noStyle>
                    <InputNumber min={1} max={600} style={{ width: '50%' }} />
                  </Form.Item>
                </Space.Compact>
              </Form.Item>
            </Col>
            <Col span={7}>
              <Form.Item name="excludedKeywords" label="排除评论关键词（逗号分隔）">
                <Input placeholder="例：招聘，代理，刷单" allowClear />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12} align="bottom">
            <Col span={6}>
              <Form.Item name="personaId" label="智能体（可选）">
                <Select
                  allowClear
                  placeholder="不选则按通用标准"
                  options={(personas.data?.data || []).map((p) => ({ label: p.name, value: p.id }))}
                />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="business"
                label="我方业务（留空 = 不限定行业，只按购买/咨询意愿判断）"
              >
                <Input placeholder="例：抖音数字人 / AI 工具服务" allowClear />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item label="动作间隔（秒）">
                <Space.Compact>
                  <Form.Item name="intervalMin" noStyle>
                    <InputNumber min={0} max={86400} style={{ width: '50%' }} />
                  </Form.Item>
                  <Form.Item name="intervalMax" noStyle>
                    <InputNumber min={0} max={86400} style={{ width: '50%' }} />
                  </Form.Item>
                </Space.Compact>
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item>
                <Space>
                  <Button type="primary" htmlType="submit" icon={<PlayCircleOutlined />} disabled={running}>
                    {running ? '任务进行中…' : '开始采集'}
                  </Button>
                  <Button onClick={() => form.resetFields()}>重置</Button>
                </Space>
              </Form.Item>
            </Col>
          </Row>

          {/* 视频标题过滤：把不相关的视频挡在抓评论之前（如搜「减肥营 报名」会返回真人秀片段） */}
          <Row gutter={12}>
            <Col span={8}>
              <Form.Item
                name="includeTitleKeywords"
                label="标题必须包含（逗号分隔，留空 = 不限）"
                tooltip="视频标题必须命中其中任意一个才会采集"
              >
                <Input placeholder="例：报名，招生，营地" allowClear />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item
                name="excludeTitleKeywords"
                label="标题排除（逗号分隔）"
                tooltip="标题命中任意一个就丢掉这个视频"
              >
                <Input placeholder="例：真人秀，花絮，reaction" allowClear />
              </Form.Item>
            </Col>
            <Col span={8} style={{ display: 'flex', alignItems: 'center' }}>
              <span className="muted" style={{ fontSize: 12.5 }}>
                搜索词常会带出娱乐内容：用标题过滤把不卖东西的视频挡掉，判定层再准也救不了错的入口。
              </span>
            </Col>
          </Row>
        </Form>

        <Alert
          type="info"
          showIcon
          style={{ marginTop: 4 }}
          message="默认值对齐原版：视频 50~60（随机）、每视频 200 条、评论 3 天内、停留 7~10 秒。想快跑就先把视频数量和每视频上限调小。"
        />
      </Card>

      <Card
        size="small"
        title="运行记录"
        extra={
          <Button size="small" icon={<ReloadOutlined />} onClick={runsPoll.reload}>
            刷新
          </Button>
        }
      >
        <Table
          size="small"
          rowKey={(r) => r.runId || r.id}
          loading={runsPoll.loading}
          columns={columns}
          dataSource={runRows}
          pagination={{ defaultPageSize: 8, showTotal: (t) => `共 ${t} 条` }}
        />
      </Card>

      <Card
        size="small"
        title="历史任务（已落库，可重跑）"
        style={{ marginTop: 14 }}
        extra={
          <Button size="small" icon={<ReloadOutlined />} onClick={tasksPoll.reload}>
            刷新
          </Button>
        }
      >
        <Table
          size="small"
          rowKey="id"
          loading={tasksPoll.loading}
          dataSource={taskRows}
          pagination={{ defaultPageSize: 8, showTotal: (t) => `共 ${t} 条` }}
          columns={[
            {
              title: '状态',
              dataIndex: 'status',
              width: 96,
              render: (v) =>
                v === 'done' ? (
                  <Tag color="green">完成</Tag>
                ) : v === 'done-partial' ? (
                  <Tag color="gold">完成(部分失败)</Tag>
                ) : v === 'failed' ? (
                  <Tag color="red">失败</Tag>
                ) : v === 'cancelled' ? (
                  <Tag color="orange">已停止</Tag>
                ) : (
                  <Tag color="processing">运行中</Tag>
                ),
            },
            { title: '任务名', dataIndex: 'name', width: 180, ellipsis: true },
            {
              title: '关键词',
              dataIndex: 'remark',
              width: 110,
              render: (v) => (v ? <Tag>{v}</Tag> : <span className="muted">—</span>),
            },
            {
              title: '参数',
              key: 'params',
              render: (_, r) => {
                const p = r.params;
                if (!p) return <span className="muted">（无）</span>;
                const c = p.taskConfig || {};
                const warn = r.paramsCompleteness?.warnings || [];
                return (
                  <span className="muted" style={{ fontSize: 12 }}>
                    视频 {c.videoMin ?? '-'}~{c.videoMax ?? '-'} · 每视频 {c.maxCommentsPerVideo ?? '-'} · 评论{' '}
                    {c.commentTimeFilter ?? '-'} · 上限 {p.maxComments ?? '-'}
                    {warn.length ? (
                      <Tag color="gold" style={{ marginLeft: 6 }} title={warn.join('\n')}>
                        参数不完整
                      </Tag>
                    ) : null}
                  </span>
                );
              },
            },
            {
              title: '开始',
              dataIndex: 'startedAt',
              width: 140,
              render: (v) => <span className="muted">{v ? dayjs(v).format('MM-DD HH:mm') : '-'}</span>,
            },
            {
              title: '结束原因',
              dataIndex: 'endReason',
              width: 150,
              ellipsis: true,
              render: (v) => <span className="muted">{v || '—'}</span>,
            },
            {
              title: '操作',
              key: 'ops',
              width: 90,
              render: (_, r) => (
                <Button size="small" type="link" disabled={running} onClick={() => rerun(r)}>
                  重跑
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}
