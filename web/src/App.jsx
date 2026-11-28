import React, { useEffect, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Badge, Button, Layout, Menu, Space, Tooltip, App as AntApp } from 'antd';
import {
  AreaChartOutlined,
  ContactsOutlined,
  SearchOutlined,
  AuditOutlined,
  SendOutlined,
  MonitorOutlined,
  HeartOutlined,
  CloudUploadOutlined,
  SettingOutlined,
  ReloadOutlined,
  LoginOutlined,
  MessageOutlined,
  RobotOutlined,
} from '@ant-design/icons';

import api from './api.js';
import Dashboard from './pages/Dashboard.jsx';
import Leads from './pages/Leads.jsx';
import Collect from './pages/Collect.jsx';
import Judge from './pages/Judge.jsx';
import Outreach from './pages/Outreach.jsx';
import Monitor from './pages/Monitor.jsx';
import Messages from './pages/Messages.jsx';
import Personas from './pages/Personas.jsx';
import Nurture from './pages/Nurture.jsx';
import Publish from './pages/Publish.jsx';
import Settings from './pages/Settings.jsx';

const { Header, Sider, Content } = Layout;

const NAV = [
  { key: '/dashboard', icon: <AreaChartOutlined />, label: '数据看板' },
  { key: '/leads', icon: <ContactsOutlined />, label: '线索库' },
  { key: '/collect', icon: <SearchOutlined />, label: '采集任务' },
  { key: '/judge', icon: <AuditOutlined />, label: '评论判定' },
  { key: '/personas', icon: <RobotOutlined />, label: '智能体' },
  { key: '/messages', icon: <MessageOutlined />, label: '消息中心' },
  { key: '/outreach', icon: <SendOutlined />, label: '触达记录' },
  { key: '/monitor', icon: <MonitorOutlined />, label: '监控任务' },
  { key: '/nurture', icon: <HeartOutlined />, label: '养号' },
  { key: '/publish', icon: <CloudUploadOutlined />, label: '作品发布' },
  { key: '/settings', icon: <SettingOutlined />, label: '设置' },
];

export default function App() {
  const location = useLocation();
  const { message } = AntApp.useApp();
  const [host, setHost] = useState({ ok: false, loggedIn: false });
  const [refreshKey, setRefreshKey] = useState(0);

  const pollHost = async () => {
    try {
      const [st, hs] = await Promise.all([
        api.health().catch(() => null),
        api.hostStatus().catch(() => null),
      ]);
      // /api/host/status 把宿主状态放在 host 里，这里两种形状都兼容
      const h = hs?.host || hs || {};
      setHost({
        ok: !!st?.ok,
        backend: st?.defaultBackend || st?.backend,
        loggedIn: !!(h.loggedIn ?? h.login?.cookie?.loggedIn),
        hostUp: !!(h.ok ?? hs?.ok),
      });
    } catch {
      setHost({ ok: false, loggedIn: false });
    }
  };

  useEffect(() => {
    pollHost();
    const t = setInterval(pollHost, 15000);
    return () => clearInterval(t);
  }, []);

  const openHostLogin = async () => {
    try {
      await api.hostLogin();
      message.success('已打开抖音窗口，请在其中扫码登录');
      pollHost();
    } catch (e) {
      message.error('打开抖音窗口失败：' + e.message);
    }
  };

  const selected = NAV.find((n) => location.pathname.startsWith(n.key))?.key || '/dashboard';

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider width={208} style={{ borderRight: '1px solid #14203a', position: 'sticky', top: 0, height: '100vh' }}>
        <div style={{ padding: '18px 18px 12px' }}>
          <div className="brand-title">获客智能体</div>
          <div className="brand-sub">线索采集 · AI 判定 · 私信触达</div>
        </div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[selected]}
          items={NAV.map((n) => ({
            key: n.key,
            icon: n.icon,
            label: <Link to={n.key}>{n.label}</Link>,
          }))}
          style={{ background: 'transparent', borderInlineEnd: 'none' }}
        />
      </Sider>

      <Layout>
        <Header
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '0 20px',
            borderBottom: '1px solid #14203a',
            position: 'sticky',
            top: 0,
            zIndex: 10,
          }}
        >
          <Space size={10}>
            <Tooltip title="本地 AI 网关状态">
              <Badge
                status={host.ok ? 'success' : 'error'}
                text={<span className="muted">网关 {host.backend || (host.ok ? '就绪' : '离线')}</span>}
              />
            </Tooltip>
            <Tooltip title="抖音自动化宿主（Electron）">
              <Badge
                status={host.loggedIn ? 'success' : host.hostUp ? 'warning' : 'error'}
                text={<span className="muted">{host.loggedIn ? '抖音已登录' : host.hostUp ? '抖音未登录' : '宿主离线'}</span>}
              />
            </Tooltip>
          </Space>

          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
            <Button icon={<LoginOutlined />} onClick={openHostLogin}>
              抖音宿主
            </Button>
            <Button icon={<ReloadOutlined />} onClick={() => setRefreshKey((k) => k + 1)}>
              刷新
            </Button>
          </div>
        </Header>

        <Content style={{ padding: 20 }}>
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/dashboard" element={<Dashboard refreshKey={refreshKey} />} />
            <Route path="/leads" element={<Leads refreshKey={refreshKey} />} />
            <Route path="/collect" element={<Collect refreshKey={refreshKey} />} />
            <Route path="/judge" element={<Judge refreshKey={refreshKey} />} />
            <Route path="/personas" element={<Personas refreshKey={refreshKey} />} />
            <Route path="/messages" element={<Messages refreshKey={refreshKey} />} />
            <Route path="/outreach" element={<Outreach refreshKey={refreshKey} />} />
            <Route path="/monitor" element={<Monitor refreshKey={refreshKey} />} />
            <Route path="/nurture" element={<Nurture refreshKey={refreshKey} />} />
            <Route path="/publish" element={<Publish refreshKey={refreshKey} />} />
            <Route path="/settings" element={<Settings refreshKey={refreshKey} />} />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </Content>
      </Layout>
    </Layout>
  );
}
