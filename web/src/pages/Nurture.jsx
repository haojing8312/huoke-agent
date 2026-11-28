import React, { useState } from 'react';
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
  Row,
  Space,
  Switch,
  Table,
  Tag,
} from 'antd';
import { HeartOutlined, ReloadOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import api from '../api.js';
import usePoll from '../usePoll.js';

export default function Nurture({ refreshKey }) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const { data, loading, reload } = usePoll(() => api.nurture(), { deps: [refreshKey] });
  const records = data?.data || data?.records || [];

  const run = async (v) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.nurtureRun({
        keyword: v.keyword,
        videos: v.videos,
        likePercent: v.likePercent,
        collectPercent: v.collectPercent,
        sharePercent: v.sharePercent,
        confirm: true,
        force: !!v.force,
      });
      setResult(r);
      message.success('养号已执行');
      reload();
    } catch (e) {
      message.error('养号失败：' + e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title">养号</div>

      <Card size="small" title="开始养号" style={{ marginBottom: 14 }}>
        <Form
          form={form}
          layout="vertical"
          onFinish={run}
          initialValues={{
            videos: 3,
            likePercent: 10,
            collectPercent: 10,
            sharePercent: 10,
            force: false,
          }}
        >
          <Row gutter={12}>
            <Col span={6}>
              <Form.Item name="keyword" label="关键词" rules={[{ required: true, message: '请输入关键词' }]}>
                <Input placeholder="例：健身" allowClear />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="videos" label="视频数">
                <InputNumber min={1} max={20} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="likePercent" label="点赞率 %">
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="collectPercent" label="收藏率 %">
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={3}>
              <Form.Item name="sharePercent" label="转发率 %">
                <InputNumber min={0} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item label="选项">
                <Space>
                  <Form.Item name="force" valuePropName="checked" noStyle>
                    <Switch size="small" />
                  </Form.Item>
                  <span className="muted">跳过 12 分钟关键词冷却</span>
                </Space>
              </Form.Item>
            </Col>
          </Row>

          <Space>
            <Button type="primary" htmlType="submit" icon={<HeartOutlined />} loading={busy}>
              开始养号
            </Button>
            <Button icon={<ReloadOutlined />} onClick={reload}>
              刷新
            </Button>
          </Space>
        </Form>

        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 10 }}
          message="同一关键词有 12 分钟冷却；关键词必填（桌面版没有可用的推荐流，只能按关键词搜索）。"
        />
      </Card>

      {result && (
        <Card size="small" title="本次结果" style={{ marginBottom: 14 }}>
          <pre style={{ margin: 0, fontSize: 12, color: '#9fb0cc', whiteSpace: 'pre-wrap' }}>
            {JSON.stringify(result.summary || result, null, 2).slice(0, 1200)}
          </pre>
        </Card>
      )}

      <Card size="small" title="养号记录">
        <Table
          size="small"
          rowKey={(r, i) => r.id || i}
          loading={loading}
          dataSource={records}
          locale={{ emptyText: <Empty description="还没有养号记录" /> }}
          pagination={{ defaultPageSize: 10, showTotal: (t) => `共 ${t} 条` }}
          columns={[
            { title: '关键词', dataIndex: 'keyword', width: 140 },
            {
              title: '动作',
              dataIndex: 'action',
              width: 120,
              render: (v) => <Tag>{v || '-'}</Tag>,
            },
            {
              title: '结果',
              dataIndex: 'status',
              width: 110,
              render: (v) =>
                v === 'ok' || v === 'done' ? (
                  <Tag color="green">成功</Tag>
                ) : v === 'failed' ? (
                  <Tag color="red">失败</Tag>
                ) : (
                  <Tag>{v || '-'}</Tag>
                ),
            },
            {
              title: '时间',
              dataIndex: 'ts',
              width: 150,
              render: (v) => <span className="muted">{v ? dayjs(v).format('MM-DD HH:mm:ss') : '-'}</span>,
            },
          ]}
        />
      </Card>
    </div>
  );
}
