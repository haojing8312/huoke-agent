import React, { useEffect, useMemo, useState } from 'react';
import {
  App as AntApp,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  Timeline,
  Select as AntSelect,
} from 'antd';
import {
  DownloadOutlined,
  ReloadOutlined,
  SendOutlined,
  UserAddOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';

import api from '../api.js';
import usePoll from '../usePoll.js';

const INTENT_META = {
  high: { color: 'green', text: '高意向' },
  medium: { color: 'orange', text: '中意向' },
  low: { color: 'default', text: '低意向' },
  none: { color: 'default', text: '无关' },
};

export default function Leads({ refreshKey }) {
  const { message, modal } = AntApp.useApp();
  const [kw, setKw] = useState('');
  const [onlyHigh, setOnlyHigh] = useState(false);
  const [keyword, setKeyword] = useState(undefined);
  const [selectedKeys, setSelectedKeys] = useState([]);
  const [detail, setDetail] = useState(null);
  const [detailInfo, setDetailInfo] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [dmOpen, setDmOpen] = useState(false);
  const [dmText, setDmText] = useState('');
  const [busy, setBusy] = useState(false);


  const { data, loading, reload } = usePoll(() => api.leads({ limit: 500 }), {
    interval: 0,
    deps: [refreshKey],
  });

  const all = data?.data || [];

  useEffect(() => {
    api.dmTemplates().then((r) => setTemplates(r?.data || [])).catch(() => {});
  }, []);

  // 打开抽屉时取详情（判定理由 + 触达历史）
  useEffect(() => {
    if (!detail?.id) {
      setDetailInfo(null);
      return;
    }
    let alive = true;
    api.leadDetail(detail.id)
      .then((r) => { if (alive) setDetailInfo(r?.data || null); })
      .catch(() => { if (alive) setDetailInfo(null); });
    return () => { alive = false; };
  }, [detail?.id]);

  const keywordOptions = useMemo(() => {
    const set = new Set(all.map((l) => l.search_keyword).filter(Boolean));
    return [...set].map((k) => ({ label: k, value: k }));
  }, [all]);

  const rows = useMemo(() => {
    let list = all;
    if (onlyHigh) list = list.filter((l) => l.is_high_intention);
    if (keyword) list = list.filter((l) => l.search_keyword === keyword);
    const q = kw.trim();
    if (q) list = list.filter((l) => (l.nickname || '').includes(q) || (l.content || '').includes(q));
    return list;
  }, [all, onlyHigh, keyword, kw]);

  const selectedLeads = useMemo(
    () => rows.filter((l) => selectedKeys.includes(l.id)),
    [rows, selectedKeys],
  );

  const runForLeads = async (leads, kind) => {
    if (!leads.length) return message.warning('先勾选线索');
    const withoutSec = leads.filter((l) => !l.sec_uid);
    if (withoutSec.length === leads.length) return message.error('这些线索没有 sec_uid，无法触达');
    setBusy(true);
    let ok = 0;
    let fail = 0;
    for (const l of leads) {
      if (!l.sec_uid) continue;
      try {
        if (kind === 'dm') {
          await api.outreachOne({
            leadId: l.id,
            textTemplate: dmText || undefined,
            confirm: true,
            limit: 1,
            stage: 'send',
          });
        } else {
          await api.follow({ leadId: l.id, stage: 'click', confirm: true, limit: 1 });
        }
        ok++;
      } catch (e) {
        fail++;
        message.error(`${l.nickname}: ${e.message}`);
      }
    }
    setBusy(false);
    message.success(
      `${kind === 'dm' ? '私信' : '关注'}完成：成功 ${ok}，失败 ${fail}`,
    );
    reload();
  };

  const exportCsv = () => {
    const list = selectedLeads.length ? selectedLeads : rows;
    const head = ['昵称', '评论内容', '关键词', '视频标题', '高意向', '采集时间', 'sec_uid'];
    const lines = list.map((l) =>
      [
        l.nickname || '',
        (l.content || '').replace(/[\r\n,]/g, ' '),
        l.search_keyword || '',
        (l.video_title || '').replace(/[\r\n,]/g, ' '),
        l.is_high_intention ? '是' : '否',
        dayjs(l.captured_at).format('YYYY-MM-DD HH:mm'),
        l.sec_uid || '',
      ].join(','),
    );
    const blob = new Blob(['\ufeff' + [head.join(','), ...lines].join('\n')], {
      type: 'text/csv;charset=utf-8',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `线索-${dayjs().format('YYYYMMDD-HHmm')}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    message.success(`已导出 ${list.length} 条`);
  };

  const columns = [
    {
      title: '意向',
      dataIndex: 'is_high_intention',
      width: 88,
      filters: [
        { text: '高意向', value: 1 },
        { text: '普通', value: 0 },
      ],
      onFilter: (v, r) => (r.is_high_intention ? 1 : 0) === v,
      render: (v) =>
        v ? <Tag color="green">高意向</Tag> : <Tag color="default">普通</Tag>,
    },
    {
      title: '昵称',
      dataIndex: 'nickname',
      width: 170,
      ellipsis: true,
      sorter: (a, b) => String(a.nickname || '').localeCompare(String(b.nickname || '')),
      render: (v) => (
        <Typography.Text strong ellipsis={{ tooltip: v }} style={{ maxWidth: 150 }}>
          {v || '-'}
        </Typography.Text>
      ),
    },
    {
      title: '评论内容',
      dataIndex: 'content',
      render: (v) => (
        <Tooltip title={v}>
          <span className="ellipsis" style={{ display: 'block', maxWidth: 420 }}>
            {v}
          </span>
        </Tooltip>
      ),
    },
    {
      title: '关键词',
      dataIndex: 'search_keyword',
      width: 120,
      render: (v) => (v ? <Tag style={{ whiteSpace: 'nowrap' }}>{v}</Tag> : '-'),
    },
    {
      title: '视频标题',
      dataIndex: 'video_title',
      width: 260,
      render: (v) => (
        <Tooltip title={v}>
          <span className="ellipsis muted" style={{ display: 'block', maxWidth: 250 }}>
            {v}
          </span>
        </Tooltip>
      ),
    },
    {
      title: '采集时间',
      dataIndex: 'captured_at',
      width: 130,
      sorter: (a, b) => a.captured_at - b.captured_at,
      defaultSortOrder: 'descend',
      render: (v) => (
        <span className="muted" style={{ whiteSpace: 'nowrap' }}>
          {dayjs(v).format('MM-DD HH:mm')}
        </span>
      ),
    },
    {
      title: '操作',
      key: 'ops',
      width: 130,
      render: (_, r) => (
        <Space size={4}>
          <Button
            size="small"
            type="link"
            icon={<SendOutlined />}
            disabled={!r.sec_uid}
            onClick={(e) => {
              e.stopPropagation();
              setDetail(r);
              setDmText(`你好，看到你在评论里说「${(r.content || '').slice(0, 20)}」，方便聊两句吗？`);
              setDmOpen(true);
            }}
          >
            私信
          </Button>
          <Button size="small" type="link" onClick={(e) => { e.stopPropagation(); setDetail(r); }}>
            详情
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <div className="page-title">线索库</div>

      <Card size="small" style={{ marginBottom: 14 }}>
        <Space wrap size={10}>
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="搜昵称或评论内容"
            style={{ width: 230 }}
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <Select
            allowClear
            placeholder="关键词"
            style={{ width: 140 }}
            options={keywordOptions}
            value={keyword}
            onChange={setKeyword}
          />
          <Space size={6}>
            <Switch checked={onlyHigh} onChange={setOnlyHigh} size="small" />
            <span className="muted">只看高意向</span>
          </Space>

          <Button icon={<ReloadOutlined />} onClick={reload}>
            刷新
          </Button>

          <Button
            icon={<SendOutlined />}
            disabled={!selectedLeads.length}
            loading={busy}
            onClick={() =>
              modal.confirm({
                title: `给 ${selectedLeads.length} 条线索发私信？`,
                content: (
                  <div>
                    <p className="muted">抖音对陌生人私信有额度限制，确认后会真实发送。</p>
                    <Input.TextArea
                      rows={3}
                      placeholder="留空使用默认模板；可用 {nickname} 占位"
                      onChange={(e) => setDmText(e.target.value)}
                    />

                  </div>
                ),
                okText: '发送',
                cancelText: '取消',
                onOk: () => runForLeads(selectedLeads, 'dm'),
              })
            }
          >
            批量私信
          </Button>

          <Button
            icon={<UserAddOutlined />}
            disabled={!selectedLeads.length}
            loading={busy}
            onClick={() =>
              modal.confirm({
                title: `关注 ${selectedLeads.length} 条线索？`,
                content: (
                  <div>
                    <p className="muted">确认后会对这些线索真实点击关注。</p>
                  </div>
                ),
                okText: '开始',
                cancelText: '取消',
                onOk: () => runForLeads(selectedLeads, 'follow'),
              })
            }
          >
            批量关注
          </Button>

          <Button icon={<DownloadOutlined />} onClick={exportCsv}>
            导出 CSV
          </Button>

          <span className="muted" style={{ marginLeft: 'auto' }}>
            共 {rows.length} 条{selectedLeads.length ? ` · 已选 ${selectedLeads.length}` : ''}
          </span>
        </Space>
      </Card>

      <Table
        size="small"
        rowKey="id"
        loading={loading}
        columns={columns}
        dataSource={rows}
        rowSelection={{ selectedRowKeys: selectedKeys, onChange: setSelectedKeys }}
        onRow={(r) => ({ onClick: () => setDetail(r) })}
        locale={{ emptyText: <Empty description="还没有线索，先去「采集任务」跑一次" /> }}
        pagination={{
          defaultPageSize: 20,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          showTotal: (t) => `共 ${t} 条`,
        }}
        scroll={{ x: 1120 }}
      />

      <Drawer
        title="线索详情"
        width={520}
        open={!!detail && !dmOpen}
        onClose={() => setDetail(null)}
      >
        {detail && (
          <>
            <Descriptions column={1} size="small" bordered>
              <Descriptions.Item label="昵称">{detail.nickname || '-'}</Descriptions.Item>
              <Descriptions.Item label="意向">
                {detail.is_high_intention ? <Tag color="green">高意向</Tag> : <Tag>普通</Tag>}
              </Descriptions.Item>
              <Descriptions.Item label="评论内容">{detail.content}</Descriptions.Item>
              <Descriptions.Item label="关键词">{detail.search_keyword || '-'}</Descriptions.Item>
              <Descriptions.Item label="视频标题">{detail.video_title || '-'}</Descriptions.Item>
              <Descriptions.Item label="采集时间">
                {dayjs(detail.captured_at).format('YYYY-MM-DD HH:mm:ss')}
              </Descriptions.Item>
              <Descriptions.Item label="sec_uid">
                <Typography.Text copyable className="muted" style={{ fontSize: 12 }}>
                  {detail.sec_uid || '（无，无法触达）'}
                </Typography.Text>
              </Descriptions.Item>
            </Descriptions>

            {/* 判定理由：来自线索 raw_data 里的 verdict */}
            {detailInfo?.verdict && (
              <Card size="small" title="AI 判定理由" style={{ marginTop: 14 }}>
                <Space direction="vertical" size={6} style={{ width: '100%' }}>
                  <Space>
                    <Tag color={INTENT_META[detailInfo.verdict.intent]?.color}>
                      {INTENT_META[detailInfo.verdict.intent]?.text || detailInfo.verdict.intent}
                    </Tag>
                    <span className="muted">
                      置信度 {Math.round((detailInfo.verdict.confidence || 0) * 100)}%
                    </span>
                    <span className="muted">来源 {detailInfo.verdict.source || 'ai'}</span>
                  </Space>
                  <div style={{ lineHeight: 1.6 }}>{detailInfo.verdict.reason || '—'}</div>
                  {detailInfo.verdict.suggestedReply && (
                    <div className="muted">建议回复：{detailInfo.verdict.suggestedReply}</div>
                  )}
                </Space>
              </Card>
            )}

            {/* 触达历史 */}
            <Card
              size="small"
              title={`触达历史（${detailInfo?.outreach?.length || 0}）`}
              style={{ marginTop: 14 }}
            >
              {detailInfo?.outreach?.length ? (
                <Timeline
                  items={detailInfo.outreach.slice(0, 8).map((o) => ({
                    color: o.status === 'failed' ? 'red' : o.status === 'sent' ? 'green' : 'blue',
                    children: (
                      <div>
                        <Space size={6}>
                          <Tag color={o.status === 'sent' ? 'green' : o.status === 'failed' ? 'red' : 'blue'}>
                            {o.status}
                          </Tag>
                          <span className="muted">{o.channel}</span>
                          <span className="muted">{dayjs(o.sent_at).format('MM-DD HH:mm')}</span>
                        </Space>
                        {o.code && <div style={{ color: '#ef4444', fontSize: 12 }}>{o.code}</div>}
                        {o.text && <div className="muted" style={{ fontSize: 12 }}>{o.text}</div>}
                      </div>
                    ),
                  }))}
                />
              ) : (
                <span className="muted">还没有触达记录</span>
              )}
            </Card>

            <Space style={{ marginTop: 16 }}>
              <Button
                type="primary"
                icon={<SendOutlined />}
                disabled={!detail.sec_uid}
                onClick={() => {
                  setDmText(`你好，看到你在评论里说「${(detail.content || '').slice(0, 20)}」，方便聊两句吗？`);
                  setDmOpen(true);
                }}
              >
                发私信
              </Button>
              <Button
                icon={<UserAddOutlined />}
                disabled={!detail.sec_uid}
                onClick={() => runForLeads([detail], 'follow')}
              >
                关注
              </Button>
            </Space>
          </>
        )}
      </Drawer>

      <Modal
        title={`私信 ${detail?.nickname || ''}`}
        open={dmOpen}
        onCancel={() => setDmOpen(false)}
        okText="发送"
        cancelText="取消"
        confirmLoading={busy}
        onOk={async () => {
          await runForLeads([detail], 'dm');
          setDmOpen(false);
        }}
      >
        <p className="muted">
          抖音限制：对方回复或关注你之前，只能发一条文字消息。
        </p>

        {templates.length > 0 && (
          <AntSelect
            allowClear
            placeholder="从模板填充"
            style={{ width: '100%', marginBottom: 8 }}
            options={templates.map((t) => ({ label: t.name, value: t.id }))}
            onChange={(id) => {
              const t = templates.find((x) => x.id === id);
              if (t) setDmText(t.text.replace(/\{nickname\}/g, detail?.nickname || '').replace(/\{keyword\}/g, detail?.search_keyword || ''));
            }}
          />
        )}
        <Input.TextArea rows={4} value={dmText} onChange={(e) => setDmText(e.target.value)} />
        <Button
          size="small"
          style={{ marginTop: 8 }}
          onClick={async () => {
            try {
              const r = await api.dmReply({
                nickname: detail?.nickname,
                comment: detail?.content,
                business: '',
              });
              const t = r?.data?.text || r?.data?.reply || r?.raw;
              if (t) setDmText(String(t).trim());
              else message.warning('AI 没返回内容');
            } catch (e) {
              message.error('生成失败：' + e.message);
            }
          }}
        >
          用 AI 生成一句
        </Button>
      </Modal>
    </div>
  );
}
