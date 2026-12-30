# Changelog

## 1.0.1 — 2026-12-31

### 构建与发布

- 发布流程只由 GitHub 网页发布正式 Release 触发；npm 发布后会等待官方源确认新版本可查，避免重复运行和 `E409`。
- 文档同步更新：DSH 0.3.0-rc.5 / 1.0.0 的验证范围、启动模式优先级、登录恢复的环境提示和 CI 说明。

### 修复

- 修复深色主题下主按钮使用近白色背景配白色文字、导致文字看不见的问题；「重试」按钮改用主题强调色底，「确认带入（不发送）」改成和「取消」一致的普通按钮样式。

## 1.0.0 — 2026-12-27

### 构建与发布

- 发布工作流除推送 `v*` tag 外，也接受在 GitHub 网页发布正式 Release 触发；发布前会确认 tag 指向的提交在 `main` 历史中。
- 当前只发布 `x.y.z` 正式版本，统一更新 npm `latest`；不再发布带 `-` 的预发布版本。

### 修复

- 修复获取 webview 租约期间释放/重建/卸载后，旧的 acquire 仍会创建孤儿 webview 并泄漏租约的问题；旧页面的事件也不会再改写新页面的状态。
- 修复聊天页加载失败后的“重试创建”无效、加载失败遮罩不撤、子框架失败被误判为整页失败，以及页面后续加载成功或渲染进程退出后状态无法恢复的问题。
- 修复「带入工作」确认后马上取消仍会把旧草稿写入输入框的问题；关闭对话框、切换模式或卸载时会清空内存正文，并丢弃迟到的剪贴板读取结果，不覆盖新输入。
- 修复登录恢复写入/检查尚未完成时关闭或清除登录，旧操作仍会重新加载页面并把状态改回已恢复的问题；登录页上的手动保存也不再保存残留的 `userToken`。
- `startSession` 的异步失败现在会被接住并恢复「填入当前会话」按钮，不再留下未处理的 Promise rejection。
- secret 历史扫描不再漏掉以 `++` 开头的新增行，并会把合并提交中新增的凭证纳入扫描。

### 维护

- 修正 npm 分发包顶部 README 中已经失效的迁移说明，并补充新增回归测试的命令。

## 0.1.0-beta.2 — 2026-12-26

### 构建与发布

- `.github/workflows/release.yml` 在推送 `v*` tag 后通过 npm Trusted Publishing（OIDC）自动发布 npm 包，随后创建 GitHub Release；不再需要手动运行 `npm publish` 或输入 2FA，也不读取 `NPM_TOKEN`。
- 自动发布前仍会运行 secret 扫描并校验 tag 与版本一致；重复运行工作流时，如果同版本已发布且内容一致则跳过 npm 发布，内容不一致则报错，不会覆盖已有版本。

## 0.1.0-beta.1 — 2026-12-26

### 修复

- 修复聊天模式内嵌的 DeepSeek 网页里，点击 `target="_blank"` 或 `window.open` 的链接无反应的问题：给 webview 加上与 DSH 自身侧栏浏览器一致的 `allowpopups` 属性，让新窗口请求进入主进程的 `setWindowOpenHandler`（主进程仍会拒绝真正弹窗）；再在取得租约后订阅 `dshDesktop.browser.onOpenRequested(lease, listener)`，把主进程放行的 http(s) 地址用 `window.open` 交给 DSH 主窗口，由系统默认浏览器打开。释放或重建 webview、插件卸载时取消订阅；只打开 http/https 且不带凭据的地址；缺少该桥的旧版 DSH 会在诊断面板显示「DSH 未提供外链桥 onOpenRequested」，不再静默失败。
- 修复插件没有保存 `dshDesktop.browser` 桥引用的问题：此前释放 webview 时从未调用 `bridge.release(lease)`；现在释放、重建和卸载时会正确释放租约并取消外链订阅。
- 新增 `scripts/test-link-open.mjs`：覆盖租约订阅与释放清理、重建 webview、地址校验、缺少外链桥与调用失败等回归。

### 变更

- 仓库链接改为个人维护仓库 [kakbga/dsh-chat-mode](https://github.com/kakbga/dsh-chat-mode)；npm 包名、bundle 引用、客户端模块 id 与打包元数据统一为 `@kakbga/dsh-chat-mode`，与上游曾发布的 `@starplume/dsh-chat-mode` 分开。插件设置与登录副本的存储键未变。
- 安装方式改为 `dsh plugin --profile desktop add @kakbga/dsh-chat-mode`（或用本仓库源码目录 / Junction 安装）；迁移前先移除上游旧包 `@starplume/dsh-chat-mode` 或更早的 `@local/dsh-chat-mode`，不要混装。
- `LICENSE` 保留上游 Starp1ume 的 MIT 版权声明，并加入维护者 kakbga 的版权声明。
- 隐私与诊断说明同步：只有聊天网页请求在新窗口打开 http(s) 链接时，才通过 `window.open` 交给 DSH 桌面端并由系统默认浏览器打开；插件自身不请求该地址。
