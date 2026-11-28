import React, { useState } from 'react';
import { Alert, App as AntApp, Button, Card, Form, Input, Radio, Space } from 'antd';
import { CloudUploadOutlined } from '@ant-design/icons';
import api from '../api.js';

export default function Publish() {
  const { message } = AntApp.useApp();
  const [form] = Form.useForm();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const submit = async (v) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.publish({
        stage: v.stage,
        title: v.title,
        description: v.description,
        confirm: true,
      });
      setResult(r);
      message.success('已执行：' + v.stage);
    } catch (e) {
      message.error('执行失败：' + e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="page-title">作品发布</div>

      <Card size="small" title="发布到抖音创作服务平台">
        <Form
          form={form}
          layout="vertical"
          onFinish={submit}
          initialValues={{ stage: 'open' }}
        >
          <Form.Item name="stage" label="执行阶段">
            <Radio.Group>
              <Radio.Button value="open">打开上传页</Radio.Button>
              <Radio.Button value="fill">填写标题/正文</Radio.Button>
              <Radio.Button value="commit">提交并读结果</Radio.Button>
              <Radio.Button value="submit">发布</Radio.Button>
            </Radio.Group>
          </Form.Item>

          <Form.Item name="title" label="标题">
            <Input placeholder="作品标题" allowClear maxLength={60} showCount />
          </Form.Item>

          <Form.Item name="description" label="正文 / 话题">
            <Input.TextArea rows={5} placeholder="正文内容，可带 #话题" maxLength={1000} showCount />
          </Form.Item>

          <Space>
            <Button type="primary" htmlType="submit" icon={<CloudUploadOutlined />} loading={busy}>
              执行
            </Button>
          </Space>
        </Form>

        <Alert
          type="warning"
          showIcon
          style={{ marginTop: 10 }}
          message="需要先在「抖音宿主」里打开创作服务平台并登录；视频文件需要提前选好，「发布」不可撤销。"
        />
      </Card>

      {result && (
        <Card size="small" title="结果" style={{ marginTop: 14 }}>
          <pre style={{ margin: 0, fontSize: 12, color: '#9fb0cc', whiteSpace: 'pre-wrap' }}>
            {JSON.stringify(result, null, 2).slice(0, 1500)}
          </pre>
        </Card>
      )}
    </div>
  );
}
