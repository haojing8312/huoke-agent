import React from 'react';
import { Card, Col, Descriptions, Empty, Row, Space, Statistic, Table, Tag } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '../api.js';
import usePoll from '../usePoll.js';

const STATUS_TAG = {
  sent: { color: 'green', text: '已发送' },
  opened: { color: 'blue', text: '已打开' },
  typed: { color: 'cyan', text: '已输入' },
  clicked: { color: 'geekblue', text: '已点击' },
  failed: { color: 'red', text: '失败' },
  skipped: { color: 'default', text: '跳过' },
};

export default function Outreach({ refreshKey }) {
  const { data, loading, reload } = usePoll(() => api.outreach(), { interval: 20000, deps: [refreshKey] });
  const stats = data?.stats || {};
  const recent = data?.recent || [];

  return (
    <div>
      <div className="page-title">触达记录</div>

      <Row gutter={12} style={{ marginBottom: 14 }}>
        <Col span={6}>
          <Card size="small">
            <Statistic title={<span className="muted">累计动作</span>} value={stats.total ?? 0} />
          </Card>
        </Col>
        <Col span={18}>
          <Card size="small" title={<span className="muted">按状态分布</span>} extra={<a onClick={reload}><ReloadOutlined /> 刷新</a>}>
            <Space wrap size={16}>
              {(stats.byStatus || []).map((s) => (
                <span key={s.status}>
                  <Tag color={STATUS_TAG[s.status]?.color}>{STATUS_TAG[s.status]?.text || s.status}</Tag>
                  <b>{s.n}</b>
                </span>
              ))}
              {!stats.byStatus?.length && <span className="muted">还没有触达记录</span>}
            </Space>
          </Card>
        </Col>
      </Row>

      <Card size="small" title="最近动作">
        <Table
          size="small"
          rowKey="id"
          loading={loading}
          dataSource={recent}
          locale={{ emptyText: <Empty description="还没有触达记录" /> }}
          pagination={{ defaultPageSize: 20, showTotal: (t) => `共 ${t} 条` }}
          columns={[
            {
              title: '状态',
              dataIndex: 'status',
              width: 96,
              render: (v) => <Tag color={STATUS_TAG[v]?.color}>{STATUS_TAG[v]?.text || v}</Tag>,
            },
            { title: '渠道', dataIndex: 'channel', width: 80, render: (v) => <Tag>{v || 'dm'}</Tag> },
            { title: '昵称', dataIndex: 'nickname', width: 150 },
            {
              title: '内容',
              dataIndex: 'text',
              render: (v) => (
                <span className="ellipsis" style={{ display: 'block', maxWidth: 420 }}>
                  {v || <span className="muted">（未记录）</span>}
                </span>
              ),
            },
            {
              title: '失败原因',
              dataIndex: 'code',
              width: 150,
              render: (v) => (v ? <span style={{ color: '#ef4444' }}>{v}</span> : <span className="muted">—</span>),
            },
            {
              title: '时间',
              dataIndex: 'sent_at',
              width: 150,
              render: (v) => <span className="muted">{v ? dayjs(v).format('MM-DD HH:mm:ss') : '-'}</span>,
            },
          ]}
        />
      </Card>

      <Card size="small" title="说明" style={{ marginTop: 14 }}>
        <Descriptions column={1} size="small">
          <Descriptions.Item label="私信额度">
            抖音限制：对方回复或关注你之前，只能发送一条文字消息。
          </Descriptions.Item>
          <Descriptions.Item label="发私信">
            在「线索库」勾选线索后点「批量私信」，或点单条线索的「私信」。
          </Descriptions.Item>
          <Descriptions.Item label="关注">
            在「线索库」勾选后点「批量关注」。
          </Descriptions.Item>
        </Descriptions>
      </Card>
    </div>
  );
}
