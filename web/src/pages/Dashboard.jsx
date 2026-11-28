import React from 'react';
import { Card, Col, Empty, Progress, Row, Space, Statistic, Table, Tag } from 'antd';
import dayjs from 'dayjs';
import api from '../api.js';
import usePoll from '../usePoll.js';

const INTENT_COLOR = { high: '#22c55e', medium: '#f59e0b', low: '#64748b', none: '#3b4a63' };
const INTENT_TEXT = { high: '高意向', medium: '中意向', low: '低意向', none: '无关' };

export default function Dashboard({ refreshKey }) {
  const dash = usePoll(() => api.dashboard(), { deps: [refreshKey] });
  const runs = usePoll(() => api.runs(), { interval: 15000, deps: [refreshKey] });

  const d = dash.data?.data || {};
  const byIntent = d.byIntent || [];
  const total = byIntent.reduce((a, b) => a + (b.n || 0), 0) || 1;

  return (
    <div>
      <div className="page-title">数据看板</div>

      <Row gutter={12} style={{ marginBottom: 14 }}>
        {[
          { title: '线索总数', value: d.leadTotal, hint: '去重后的线索' },
          { title: '高意向', value: d.highIntention, hint: 'intent = high', color: '#22c55e' },
          { title: '评论判定', value: d.comments, hint: 'AI 已判定' },
          { title: '采集任务', value: d.tasks, hint: '累计任务' },
          { title: '已处理视频', value: d.videos, hint: '去重视频' },
        ].map((c) => (
          <Col span={24 / 5} key={c.title} style={{ flex: '1 0 18%' }}>
            <Card size="small">
              <Statistic
                title={<span className="muted">{c.title}</span>}
                value={c.value ?? 0}
                valueStyle={c.color ? { color: c.color } : undefined}
              />
              <div className="muted" style={{ fontSize: 11.5 }}>{c.hint}</div>
            </Card>
          </Col>
        ))}
      </Row>

      <Row gutter={12}>
        <Col span={10}>
          <Card size="small" title="意向分布" extra={<span className="muted">{total} 条判定</span>}>
            {byIntent.length ? (
              <Space direction="vertical" style={{ width: '100%' }} size={10}>
                {byIntent.map((b) => (
                  <div key={b.intent}>
                    <Space style={{ width: '100%', justifyContent: 'space-between' }}>
                      <span>{INTENT_TEXT[b.intent] || b.intent}</span>
                      <span className="muted">{b.n}</span>
                    </Space>
                    <Progress
                      percent={Math.round((b.n / total) * 100)}
                      showInfo={false}
                      strokeColor={INTENT_COLOR[b.intent] || '#64748b'}
                      size="small"
                    />
                  </div>
                ))}
              </Space>
            ) : (
              <Empty description="还没有判定数据" />
            )}
          </Card>
        </Col>

        <Col span={14}>
          <Card size="small" title="最近运行">
            <Table
              size="small"
              rowKey={(r) => r.runId || r.id}
              loading={runs.loading}
              dataSource={runs.data?.data || runs.data?.runs || []}
              pagination={false}
              columns={[
                {
                  title: '状态',
                  dataIndex: 'status',
                  width: 88,
                  render: (v) =>
                    v === 'done' ? (
                      <Tag color="green">完成</Tag>
                    ) : v === 'failed' ? (
                      <Tag color="red">失败</Tag>
                    ) : (
                      <Tag color="processing">运行中</Tag>
                    ),
                },
                { title: '关键词', dataIndex: 'keyword', width: 110 },
                { title: '阶段', dataIndex: 'stage', width: 96, render: (v) => <span className="muted">{v}</span> },
                {
                  title: '开始',
                  dataIndex: 'startedAt',
                  render: (v) => <span className="muted">{v ? dayjs(v).format('MM-DD HH:mm') : '-'}</span>,
                },
                {
                  title: '线索',
                  key: 'leads',
                  width: 70,
                  render: (_, r) => <b style={{ color: '#22c55e' }}>{r.summary?.leads ?? '-'}</b>,
                },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </div>
  );
}
