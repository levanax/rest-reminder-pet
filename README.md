# Rest Reminder Pet

Win11 桌面休息提醒：工作时长到点后，在**所有屏幕**展示提醒景致（下雪 / 玻璃起雾 / 玻璃下雨 / 百叶窗，设置里可选，默认随机）。须**连续无键鼠**达到观察秒数才算休息成功并结束景致；有操作会重新计时，景致不停。主窗口默认「今日」统计（完成率、08:00–22:00 时刻条 + 记录），第二 Tab 为设置。窗口按需创建，关闭或结束后销毁 WebView，空闲时只留托盘进程。同一时间只允许运行一个实例；再次打开会唤醒已在运行的进程并显示主窗口。

## 环境要求

- Windows 11
- [Node.js](https://nodejs.org/) 18+
- [Rust](https://rustup.rs/)（含 MSVC 工具链）
- WebView2（Win11 一般已自带）

## 开发运行

```bash
cd rest-reminder-pet
npm install
npm run tauri dev
```

### 一键预览真实效果

启动后约 1 秒**自动触发休息提醒**（全屏景致）：

```bash
npm run demo
```

或直接双击 / 运行：

```bat
scripts\preview-demo.cmd
```

预览时：须连续静止约 30 秒才停景致；乱动会重新计时、景致不停。托盘点「知道了」可立刻结束。`Ctrl+C` 退出进程。

换图标后若资源管理器或托盘仍显示旧图：先从托盘完全退出进程，再启动新 exe。Windows 会缓存图标，必要时注销或重启资源管理器。

启动后看系统托盘图标：

- 左键：打开主窗口「今日」Tab（当日 KPI、时间轴、记录）
- 悬停托盘图标：可看到「计时中 / 已暂停 / 休息观察」和剩余时间
- 「打开设置」：同一主窗口切到设置（工作时长、观察秒数、提醒景致、自启）
- 「立即提醒」：立刻测试景致（无需等满时长）
- 「暂停计时」/「继续计时」：暂停后托盘图标改为琥珀色播放键，今日页也会显示「已暂停」；满 2 小时会自动继续计时
- 「知道了」：结束当前提醒并重置计时（记为当日未完成，不出休息总结）
- 休息成功后：主屏右下角短暂显示当日休息总结（成功/提醒次数、本次与累计拖延）
- 「退出」

关闭主窗口或总结、提醒结束后，对应 WebView 会销毁；再次打开会重新创建。

## 配置位置

`%APPDATA%\rest-reminder-pet\config.json`

## 领域文档

- [CONTEXT.md](./CONTEXT.md)
- [ADR](./docs/adr/)

## 脚本

- `npm run gen-icon-source`：生成应用图标源图 `icon.png`（需 Pillow）
- `npm run gen-icons`：用 `src-tauri/icons/icon.png` 生成全套平台图标（Tauri CLI）
- `npm run test:e2e`：Playwright 视觉用例（截图 + video → `test-results/`）
- `npm run tauri build`：打 Windows 安装包
