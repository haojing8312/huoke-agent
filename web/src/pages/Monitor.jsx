import React, { useState } from 'react';
import {
  App as AntApp,
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  InputNumber,
  Row,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import { PlayCircleOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '../api.js';
import usePoll from '../usePoll.js';

export default function Monitor({ refreshKey }) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [running, setRunning] = useState(false);
  const { data, loading, reload } = usePoll(() => api.monitors(), { deps: [refreshKey] });
  const rows = data?.data || [];

  const create = async (v) => {
    try {
      await api.monitorSave({
        keyword: v.keyword,
        name: v.name,
        filterKeywords: v.filterKeywords,
        intervalMs: v.intervalMinutes ? v.intervalMinutes * 60000 : undefined,
        maxRounds: v.maxRounds,
        maxVideos: v.maxVideos,
        maxComments: v.maxComments,
        automation: {
          autoFollow: !!v.autoFollow,
          followLimit: Number(v.followLimit) || 10,
          autoDm: !!v.autoDm,
          dmLimit: Number(v.dmLimit) || 10,
          dmTemplate: (v.dmTemplate || "").trim(),
          delayMinMs: (Number(v.delayMin) || 15) * 1000,
          delayMaxMs: (Number(v.delayMax) || 30) * 1000,
        },
      });
      message.success('监控任务已创建');
      form.resetFields();
      reload();
    } catch (e) {
      message.error('创建失败：' + e.message);
    }
  };

  const runOnce = async (row) => {
    setRunning(true);
    try {
      const r = await api.monitorRun({ id: row.id, confirm: true });
      message.success(`已执行一轮：${r?.summary ? JSON.stringify(r.summary).slice(0, 120) : '完成'}`);
      reload();
    } catch (e) {
      message.error('执行失败：' + e.message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div>
      <div className="page-title">监控任务</div>

      <Card size="small" title="新建监控" style={{ marginBottom: 14 }}>
        <Form form={form} layout="vertical" onFinish={create} initialValues={{ maxVideos: 5, maxComments: 50, maxRounds: 1, autoFollow: false, followLimit: 10, autoDm: false, dmLimit: 10, delayMin: 15, delayMax: 30 }}>
          <Row gutter={12}>
            <Col span={5}>
              <Form.Item name="keyword" label="关键词" rules={[{ required: true, message: '必填' }]}>
                <Input placeholder="例：健身" allowClear />
              </Form.Item>
            </Col>
            <Col span={5}>
              <Form.Item name="name" label="任务名（可选）">
                <Input placeholder="留空自动生成" allowClear />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="maxVideos" label="每轮视频数">
                <InputNumber min={1} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item name="maxComments" label="每轮评论数">
                <InputNumber min={1} max={2000} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="maxRounds" label="轮数">
                <InputNumber min={1} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="intervalMinutes" label="间隔（分）">
                <InputNumber min={0} max={1440} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          {/* 自动动作：命中意向评论后自动执行 */}
          <Row gutter={12} align="bottom" style={{ marginBottom: 4 }}>
            <Col span={4}>
              <Form.Item label="自动关注">
                <Space>
                  <Form.Item name="autoFollow" valuePropName="checked" noStyle>
                    <Switch size="small" />
                  </Form.Item>
                  <Form.Item name="followLimit" noStyle>
                    <InputNumber min={1} max={200} style={{ width: 78 }} addonAfter="条" />
                  </Form.Item>
                </Space>
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item label="自动私信">
                <Space>
                  <Form.Item name="autoDm" valuePropName="checked" noStyle>
                    <Switch size="small" />
                  </Form.Item>
                  <Form.Item name="dmLimit" noStyle>
                    <InputNumber min={1} max={200} style={{ width: 78 }} addonAfter="条" />
                  </Form.Item>
                </Space>
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item label="动作间隔（秒）">
                <Space.Compact>
                  <Form.Item name="delayMin" noStyle>
                    <InputNumber min={1} max={600} style={{ width: "50%" }} />
                  </Form.Item>
                  <Form.Item name="delayMax" noStyle>
                    <InputNumber min={1} max={600} style={{ width: "50%" }} />
                  </Form.Item>
                </Space.Compact>
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="dmTemplate" label="私信模板（{nickname} / {keyword} 会替换）">
                <Input placeholder="你好{nickname}，看到你在评论里问到{keyword}，方便聊两句吗？" allowClear />
              </Form.Item>
            </Col>
          </Row>

          <Space>
            <Button type="primary" htmlType="submit" icon={<PlusOutlined />}>
              创建
            </Button>
            <Button icon={<ReloadOutlined />} onClick={reload}>
              刷新
            </Button>
          </Space>
        </Form>
      </Card>

      <Card size="small" title="监控列表">
        <Table
          size="small"
          rowKey="id"
          loading={loading}
          dataSource={rows}
          locale={{ emptyText: <Empty description="还没有监控任务" /> }}
          pagination={false}
          columns={[
            { title: '关键词', dataIndex: 'keyword', width: 140 },
            { title: '任务名', dataIndex: 'name', render: (v) => v || <span className="muted">—</span> },
            {
              title: '状态',
              dataIndex: 'status',
              width: 100,
              render: (v) => <Tag color={v === 'running' ? 'processing' : 'default'}>{v || 'idle'}</Tag>,
            },
            {
              title: '轮次',
              key: 'rounds',
              width: 100,
              render: (_, r) => `${r.rounds_done ?? 0}/${r.max_rounds ?? '-'}`,
            },
            {
              title: '创建时间',
              dataIndex: 'created_at',
              width: 150,
              render: (v) => <span className="muted">{v ? dayjs(v).format('MM-DD HH:mm') : '-'}</span>,
            },
            {
              title: '操作',
              key: 'ops',
              width: 120,
              render: (_, r) => (
                <Button size="small" type="link" loading={running} onClick={() => runOnce(r)}>
                  跑一轮
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}
