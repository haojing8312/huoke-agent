import React, { useMemo, useState } from 'react';
import { Card, Empty, Input, Segmented, Space, Table, Tag, Tooltip } from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '../api.js';
import usePoll from '../usePoll.js';

const STATUS = {
  high: { color: 'green', text: '高意向' },
  medium: { color: 'orange', text: '待观察' },
  low: { color: 'default', text: '低意向' },
  none: { color: 'default', text: '无关' },
};

export default function Judge({ refreshKey }) {
  const [status, setStatus] = useState('all');
  const [kw, setKw] = useState('');
  const { data, loading, reload } = usePoll(() => api.comments({ limit: 500 }), { deps: [refreshKey] });

  const rows = (data?.data || []).map((r) => {
    let raw = {};
    try {
      raw = JSON.parse(r.raw_data || '{}');
    } catch {
      raw = {};
    }
    return {
      ...r,
      author: raw?.comment?.author || '',
      text: raw?.comment?.text || '',
      verdict: raw?.verdict || {},
    };
  });

  const filtered = useMemo(() => {
    let list = rows;
    if (status !== 'all') list = list.filter((r) => r.status === status);
    const q = kw.trim();
    if (q) list = list.filter((r) => r.text.includes(q) || r.author.includes(q));
    return list;
  }, [rows, status, kw]);

  const counts = useMemo(() => {
    const c = { all: rows.length, high: 0, medium: 0, low: 0, none: 0 };
    for (const r of rows) c[r.status] = (c[r.status] || 0) + 1;
    return c;
  }, [rows]);

  return (
    <div>
      <div className="page-title">评论判定</div>

      <Card size="small" style={{ marginBottom: 14 }}>
        <Space wrap>
          <Segmented
            value={status}
            onChange={setStatus}
            options={[
              { label: `全部 ${counts.all}`, value: 'all' },
              { label: `高意向 ${counts.high}`, value: 'high' },
              { label: `待观察 ${counts.medium}`, value: 'medium' },
              { label: `低意向 ${counts.low}`, value: 'low' },
              { label: `无关 ${counts.none}`, value: 'none' },
            ]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜评论或昵称"
            style={{ width: 220 }}
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <a onClick={reload}>
            <ReloadOutlined /> 刷新
          </a>
        </Space>
      </Card>

      <Table
        size="small"
        rowKey="id"
        loading={loading}
        dataSource={filtered}
        locale={{ emptyText: <Empty description="还没有判定记录" /> }}
        pagination={{ defaultPageSize: 20, showSizeChanger: true, showTotal: (t) => `共 ${t} 条` }}
        columns={[
          {
            title: '判定',
            dataIndex: 'status',
            width: 92,
            render: (v) => <Tag color={STATUS[v]?.color}>{STATUS[v]?.text || v}</Tag>,
          },
          { title: '昵称', dataIndex: 'author', width: 140 },
          {
            title: '评论内容',
            dataIndex: 'text',
            render: (v) => (
              <Tooltip title={v}>
                <span className="ellipsis" style={{ display: 'block', maxWidth: 360 }}>{v}</span>
              </Tooltip>
            ),
          },
          {
            title: '判定依据',
            dataIndex: 'reason',
            render: (v) => <span className="muted">{v}</span>,
          },
          {
            title: '时间',
            dataIndex: 'ts',
            width: 130,
            sorter: (a, b) => a.ts - b.ts,
            defaultSortOrder: 'descend',
            render: (v) => <span className="muted">{dayjs(v).format('MM-DD HH:mm')}</span>,
          },
        ]}
        scroll={{ x: 1000 }}
      />
    </div>
  );
}
