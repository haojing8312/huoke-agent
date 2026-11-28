import React from 'react';
import { Alert, Badge, Card, Descriptions, Space, Tag, Typography } from 'antd';
import api from '../api.js';
import usePoll from '../usePoll.js';

export default function Settings({ refreshKey }) {
  const health = usePoll(() => api.health(), { deps: [refreshKey] });
  const host = usePoll(() => api.hostStatus().catch(() => null), { interval: 15000, deps: [refreshKey] });

  const h = health.data || {};
  const hs = host.data || {};

  return (
    <div>
      <div className="page-title">设置</div>

      <Card size="small" title="运行状态" style={{ marginBottom: 14 }}>
        <Descriptions column={2} size="small" bordered>
          <Descriptions.Item label="AI 网关">
            <Badge status={h.ok ? 'success' : 'error'} text={h.ok ? '就绪' : '离线'} />
          </Descriptions.Item>
          <Descriptions.Item label="AI 后端">{h.backend || '-'}</Descriptions.Item>
          <Descriptions.Item label="抖音宿主">
            <Badge
              status={hs.loggedIn ? 'success' : hs.ok ? 'warning' : 'error'}
              text={hs.loggedIn ? '已登录' : hs.ok ? '未登录' : '离线'}
            />
          </Descriptions.Item>
          <Descriptions.Item label="宿主版本">{hs.version || '-'}</Descriptions.Item>
        </Descriptions>
      </Card>

      <Card size="small" title="AI 判定参数（环境变量控制，改完需重启）" style={{ marginBottom: 14 }}>
        <Descriptions column={1} size="small" bordered>
          <Descriptions.Item label="HUOKE_MODEL">
            <Space>
              <Tag color="green">deepseek-v4.1-flash</Tag>
              <span className="muted">默认模型；换更重的模型会更慢</span>
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="HUOKE_EFFORT">
            <Space>
              <Tag color="green">low</Tag>
              <span className="muted">思考强度：minimal / low / medium / high / xhigh / max，off = 用 CLI 默认</span>
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="HUOKE_BATCH_SIZE">
            <Space>
              <Tag color="green">5</Tag>
              <span className="muted">每批判定条数；1 = 退回逐条</span>
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label="HUOKE_BUSINESS">
            <span className="muted">我方业务描述；也可以在「采集任务」里按任务填</span>
          </Descriptions.Item>
        </Descriptions>
        <Alert
          style={{ marginTop: 10 }}
          type="info"
          showIcon
          message="这类「判一条评论有没有购买意向」属于分类工作，用 flash 模型 + 低思考足够；实测同一批次从 107 秒降到 14 秒。"
        />
      </Card>

      <Card size="small" title="采集默认值（对齐原版）">
        <Descriptions column={2} size="small" bordered>
          <Descriptions.Item label="视频数量（每个词）">50 ~ 60（随机）</Descriptions.Item>
          <Descriptions.Item label="每视频抓取上限">200 条</Descriptions.Item>
          <Descriptions.Item label="评论时间范围">3 天内</Descriptions.Item>
          <Descriptions.Item label="视频发布时间">不限</Descriptions.Item>
          <Descriptions.Item label="视频停留">7 ~ 10 秒</Descriptions.Item>
          <Descriptions.Item label="动作间隔">300 ~ 600 秒</Descriptions.Item>
          <Descriptions.Item label="意向分阈值">60</Descriptions.Item>
          <Descriptions.Item label="每个视频回复数量">3 ~ 6</Descriptions.Item>
        </Descriptions>
        <Typography.Paragraph className="muted" style={{ marginTop: 10, marginBottom: 0, fontSize: 12.5 }}>
          这些默认值集中在 <code>src/pipeline/defaults.mjs</code>，界面和管道共用同一份。
        </Typography.Paragraph>
      </Card>
    </div>
  );
}
