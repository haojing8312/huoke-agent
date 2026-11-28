import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Radio,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, SendOutlined } from '@ant-design/icons';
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

export default function Messages({ refreshKey }) {
  const { message } = AntApp.useApp();
  const [tplForm] = Form.useForm();
  const [sendForm] = Form.useForm();
  const [tplOpen, setTplOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [runId, setRunId] = useState(null);
  const [run, setRun] = useState(null);
  const timer = useRef(null);

  const tpls = usePoll(() => api.dmTemplates(), { deps: [refreshKey] });
  const out = usePoll(() => api.outreach(), { interval: 20000, deps: [refreshKey] });
  const templateRows = tpls.data?.data || [];
  const stats = out.data?.stats || {};
  const recent = out.data?.recent || [];

  // 批量发送进度轮询
  useEffect(() => {
    if (!runId) return;
    const tick = async () => {
      try {
        const list = await api.runs();
        const cur = (list?.data || []).find((x) => x.runId === runId);
        if (cur) setRun(cur);
        if (cur && cur.status !== 'running') {
          clearInterval(timer.current);
          timer.current = null;
          setRunId(null);
          out.reload();
          if (cur.status === 'failed') message.error('批量私信失败：' + (cur.error || '未知'));
          else {
            const p = cur.progress || {};
            message.success(`批量私信完成：成功 ${p.ok ?? 0}，失败 ${p.fail ?? 0}`);
          }
        }
      } catch {
        /* 忽略 */
      }
    };
    timer.current = setInterval(tick, 3000);
    tick();
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const openTpl = (row) => {
    setEditing(row || null);
    tplForm.setFieldsValue(row ? { name: row.name, text: row.text } : { name: '', text: '' });
    setTplOpen(true);
  };

  const saveTpl = async (v) => {
    try {
      await api.dmTemplateSave({ id: editing?.id, name: v.name, text: v.text });
      message.success(editing ? '模板已更新' : '模板已创建');
      setTplOpen(false);
      tpls.reload();
    } catch (e) {
      message.error('保存失败：' + e.message);
    }
  };

  const removeTpl = async (id) => {
    try {
      await api.dmTemplateDelete(id);
      message.success('已删除');
      tpls.reload();
    } catch (e) {
      message.error('删除失败：' + e.message);
    }
  };

  const startSend = async (v) => {
    try {
      const r = await api.outreachQueue({
        templateId: v.templateId,
        text: v.text,
        keyword: v.keyword,
        limit: v.limit,
        maxCount: v.maxCount,
        confirm: true,
        minDelayMs: (v.delayMin || 8) * 1000,
        maxDelayMs: (v.delayMax || 15) * 1000,
      });
      setRunId(r.runId);
      setRun(null);
      message.info(`已开始发送，共 ${r.total} 条`);
    } catch (e) {
      message.error('发起失败：' + e.message);
    }
  };

  const p = run?.progress || {};
  const percent = p.total ? Math.round(((p.done || 0) / p.total) * 100) : 0;

  return (
    <div>
      <div className="page-title">消息中心</div>

      {runId && (
        <Card size="small" style={{ marginBottom: 14, borderColor: '#22c55e44' }}>
          <Space direction="vertical" style={{ width: '100%' }} size={6}>
            <Space>
              <Tag color="processing">发送中</Tag>
              <span>
                {p.done || 0}/{p.total || 0} · 成功 {p.ok || 0} · 失败 {p.fail || 0}
              </span>
            </Space>
            <Progress percent={percent} status="active" strokeColor="#22c55e" />
          </Space>
        </Card>
      )}

      <Row gutter={12}>
        <Col span={13}>
          <Card
            size="small"
            title="批量私信"
            style={{ marginBottom: 14 }}
          >
            <Form
              form={sendForm}
              layout="vertical"
              onFinish={startSend}
              initialValues={{ limit: 20, maxCount: 5, delayMin: 8, delayMax: 15 }}
            >
              <Row gutter={10}>
                <Col span={12}>
                  <Form.Item name="templateId" label="话术模板">
                    <Select
                      allowClear
                      placeholder="选择模板（也可直接写）"
                      options={templateRows.map((t) => ({ label: t.name, value: t.id }))}
                      onChange={(id) => {
                        const t = templateRows.find((x) => x.id === id);
                        if (t) sendForm.setFieldValue('text', t.text);
                      }}
                    />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item name="keyword" label="关键词（占位替换）">
                    <Input placeholder="可空" allowClear />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item name="limit" label="候选池">
                    <InputNumber min={1} max={500} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
              </Row>

              <Form.Item name="text" label="私信内容（{nickname} / {keyword} 会替换）">
                <Input.TextArea rows={3} placeholder="不选模板时直接用这段文本" />
              </Form.Item>

              <Row gutter={10}>
                <Col span={5}>
                  <Form.Item name="maxCount" label="发送条数">
                    <InputNumber min={1} max={100} style={{ width: '100%' }} />
                  </Form.Item>
                </Col>
                <Col span={6}>
                  <Form.Item label="间隔（秒）">
                    <Space.Compact>
                      <Form.Item name="delayMin" noStyle>
                        <InputNumber min={1} max={600} style={{ width: '50%' }} />
                      </Form.Item>
                      <Form.Item name="delayMax" noStyle>
                        <InputNumber min={1} max={600} style={{ width: '50%' }} />
                      </Form.Item>
                    </Space.Compact>
                  </Form.Item>
                </Col>
                <Col span={8} offset={5}>
                  <Form.Item label=" ">
                    <Button type="primary" htmlType="submit" icon={<SendOutlined />} disabled={!!runId}>
                      {runId ? '发送中…' : '开始发送'}
                    </Button>
                  </Form.Item>
                </Col>
              </Row>
            </Form>

            <Alert
              type="warning"
              showIcon
              message="抖音限制：对方回复或关注你之前，只能发送一条文字消息。"
            />
          </Card>
        </Col>

        <Col span={11}>
          <Card
            size="small"
            title={`话术模板（${templateRows.length}）`}
            extra={
              <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => openTpl(null)}>
                新建
              </Button>
            }
          >
            <Table
              size="small"
              rowKey="id"
              loading={tpls.loading}
              dataSource={templateRows}
              pagination={false}
              locale={{ emptyText: <Empty description="还没有模板" /> }}
              columns={[
                { title: '名称', dataIndex: 'name', width: 120, ellipsis: true },
                {
                  title: '内容',
                  dataIndex: 'text',
                  render: (v) => <span className="ellipsis muted" style={{ display: 'block', maxWidth: 260 }}>{v}</span>,
                },
                {
                  title: '操作',
                  key: 'ops',
                  width: 96,
                  render: (_, r) => (
                    <Space size={2}>
                      <Button size="small" type="link" icon={<EditOutlined />} onClick={() => openTpl(r)} />
                      <Popconfirm title="删除这个模板？" onConfirm={() => removeTpl(r.id)}>
                        <Button size="small" type="link" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    </Space>
                  ),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>

      <Card size="small" title="触达记录" style={{ marginTop: 14 }}
        extra={<span className="muted">累计 {stats.total ?? 0} 条</span>}
      >
        <Table
          size="small"
          rowKey="id"
          loading={out.loading}
          dataSource={recent}
          locale={{ emptyText: <Empty description="还没有触达记录" /> }}
          pagination={{ defaultPageSize: 10, showTotal: (t) => `共 ${t} 条` }}
          columns={[
            {
              title: '状态',
              dataIndex: 'status',
              width: 92,
              render: (v) => <Tag color={STATUS_TAG[v]?.color}>{STATUS_TAG[v]?.text || v}</Tag>,
            },
            { title: '昵称', dataIndex: 'nickname', width: 140 },
            {
              title: '内容',
              dataIndex: 'text',
              render: (v) => <span className="ellipsis" style={{ display: 'block', maxWidth: 380 }}>{v}</span>,
            },
            {
              title: '失败原因',
              dataIndex: 'code',
              width: 140,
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

      <Modal
        title={editing ? '编辑模板' : '新建模板'}
        open={tplOpen}
        onCancel={() => setTplOpen(false)}
        onOk={() => tplForm.submit()}
        okText="保存"
        cancelText="取消"
      >
        <Form form={tplForm} layout="vertical" onFinish={saveTpl}>
          <Form.Item name="name" label="模板名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="例：默认问候" maxLength={40} />
          </Form.Item>
          <Form.Item name="text" label="内容" rules={[{ required: true, message: '请输入内容' }]}>
            <Input.TextArea
              rows={4}
              placeholder="你好{nickname}，看到你在评论里问到{keyword}，这边有现成的方案，方便聊两句吗？"
              maxLength={500}
              showCount
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
