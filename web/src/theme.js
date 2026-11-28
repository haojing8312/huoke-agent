// 主题：深色 + 绿色主色（沿用获客智能体现有品牌色），
// 圆角和间距按 Ant Design 默认收紧一点，贴近原版后台的密度。
import { theme } from 'antd';

export const BRAND = '#22c55e';

export const themeConfig = {
  algorithm: theme.darkAlgorithm,
  token: {
    colorPrimary: BRAND,
    colorInfo: BRAND,
    colorSuccess: '#22c55e',
    colorWarning: '#f59e0b',
    colorError: '#ef4444',
    colorBgBase: '#0b1220',
    colorBgContainer: '#111a2c',
    colorBgElevated: '#16203a',
    colorBgLayout: '#080e19',
    colorBorder: '#1f2b45',
    colorBorderSecondary: '#182238',
    borderRadius: 8,
    fontSize: 13.5,
    controlHeight: 32,
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif',
  },
  components: {
    Layout: {
      siderBg: '#0b1220',
      headerBg: '#0b1220',
      bodyBg: '#080e19',
    },
    Menu: {
      darkItemBg: 'transparent',
      darkItemSelectedBg: 'rgba(34,197,94,0.16)',
      darkItemSelectedColor: BRAND,
      itemMarginInline: 8,
      itemHeight: 38,
    },
    Table: {
      headerBg: '#0f1729',
      headerColor: '#93a4c3',
      rowHoverBg: '#141f36',
      borderColor: '#1b2740',
      cellPaddingBlock: 10,
    },
    Card: { headerBg: 'transparent' },
    Statistic: { contentFontSize: 26 },
  },
};

export default themeConfig;
