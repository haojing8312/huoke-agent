import React, { useState } from 'react';
import {
  App as AntApp,
  Button,
  Card,
  Col,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Row,
  Space,
  Tag,
  Typography,
} from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined, RobotOutlined } from '@ant-design/icons';
import api from '../api.js';
import usePoll from '../usePoll.js';

export default function Personas({ refreshKey }) {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);

  const { data, loading, reload } = usePoll(() => api.personas(), { deps: [refreshKey] });
  const rows = data?.data || [];

  const openEdit = (row) => {
    setEditing(row || null);
    form.setFieldsValue(
      row
        ? { name: row.name, identity: row.identity, goal: row.goal, style: row.style, prompt: row.prompt }
        : { name: '', identity: '', goal: '', style: '', prompt: '' },
    );
    setOpen(true);
  };

  const save = async (v) => {
    try {
      await api.personaSave({ id: editing?.id, ...v });
      message.success(editing ? '已更新' : '已创建');
      setOpen(false);
      reload();
    } catch (e) {
      message.error('保存失败：' + e.message);
    }
  };

  const remove = async (id) => {
    try {
      await api.personaDelete(id);
      message.success('已删除');
      reload();
    } catch (e) {
      message.error('删除失败：' + e.message);
    }
  };

  return (
    <div>
      <div className="page-title">
        智能体
        <Typography.Text className="muted" style={{ fontSize: 13, fontWeight: 400, marginLeft: 12 }}>
          判定「这条评论值不值得跟」时用的业务身份；不选则按通用标准判
        </Typography.Text>
      </div>

      <Card size="small" style={{ marginBottom: 14 }}>
        <Space>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openEdit(null)}>
            新建智能体
          </Button>
          <span className="muted">内置 {rows.filter((r) => r.builtin).length} 个 · 自定义 {rows.filter((r) => !r.builtin).length} 个</span>
        </Space>
      </Card>

      {rows.length === 0 && !loading ? (
        <Card>
          <Empty description="还没有智能体" />
        </Card>
      ) : (
        <Row gutter={[12, 12]}>
          {rows.map((p) => (
            <Col span={8} key={p.id}>
              <Card
                size="small"
                title={
                  <Space>
                    <RobotOutlined />
                    <span>{p.name}</span>
                    {p.builtin && <Tag color="blue">内置</Tag>}
                  </Space>
                }
                extra={
                  <Space size={2}>
                    <Button size="small" type="link" icon={<EditOutlined />} onClick={() => openEdit(p)} />
                    <Popconfirm title="删除这个智能体？" onConfirm={() => remove(p.id)}>
                      <Button size="small" type="link" danger icon={<DeleteOutlined />} />
                    </Popconfirm>
                  </Space>
                }
                style={{ height: '100%' }}
              >
                <Space direction="vertical" size={6} style={{ width: '100%' }}>
                  <div>
                    <span className="muted">身份：</span>
                    {p.identity || '—'}
                  </div>
                  <div>
                    <span className="muted">目标：</span>
                    {p.goal || '—'}
                  </div>
                  <div>
                    <span className="muted">风格：</span>
                    {p.style || '—'}
                  </div>
                  {p.prompt && (
                    <div className="muted" style={{ fontSize: 12 }}>
                      附加提示：{p.prompt}
                    </div>
                  )}
                </Space>
              </Card>
            </Col>
          ))}
        </Row>
      )}

      <Modal
        title={editing ? '编辑智能体' : '新建智能体'}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        okText="保存"
        cancelText="取消"
        width={620}
      >
        <Form form={form} layout="vertical" onFinish={save}>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="例：抖音数字人 / 装修定制" maxLength={40} />
          </Form.Item>
          <Form.Item name="identity" label="我是谁（业务身份）" rules={[{ required: true, message: '请输入身份' }]}>
            <Input.TextArea rows={2} placeholder="例：我做抖音数字人与 AI 工具服务，主要帮商家做口播视频" maxLength={200} />
          </Form.Item>
          <Form.Item name="goal" label="我要找什么样的客户">
            <Input.TextArea rows={2} placeholder="例：想用数字人做口播、想降低短视频制作成本的商家" maxLength={200} />
          </Form.Item>
          <Form.Item name="style" label="沟通风格">
            <Input placeholder="例：直接、给案例、不夸大" maxLength={80} />
          </Form.Item>
          <Form.Item name="prompt" label="附加判定提示（可选）">
            <Input.TextArea
              rows={3}
              placeholder="例：问「能不能做我这个行业」的算高意向；只问「多少钱」要看是否说明了自己的业务"
              maxLength={500}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
