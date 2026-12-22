# 快手网页端评论工具原型（Midscene Bridge Mode）

通过 `@midscene/web` 的 **Bridge Mode** 直接复用你已登录的桌面浏览器（如 ego 浏览器），结合 **DeepSeek Flash** 视觉模型定位快手评论框并输入/发送评论。

## 1. 环境准备

### 1.1 配置模型 Key

复制 `.env.example` 为 `.env`，填入你的 DeepSeek API Key：

```bash
cp .env.example .env
```

`.env` 默认已按 DeepSeek Flash 填好模板：

```env
MIDSCENE_MODEL_BASE_URL="https://api.deepseek.com/v1"
MIDSCENE_MODEL_API_KEY="sk-你的真实Key"
MIDSCENE_MODEL_NAME="deepseek-flash"
MIDSCENE_MODEL_FAMILY="deepseek"
```

### 1.2 配置账号与浏览器空间映射（`accounts.json`）

在 `accounts.json` 中为每个账号绑定对应的 Bridge 端口和浏览器 Profile（默认已配好你的快手账号 `ks-main` → `Profile 3` / 端口 `3766`）：

```json
{
  "defaultAccount": "ks-main",
  "accounts": {
    "ks-main": {
      "platform": "kuaishou",
      "port": 3766,
      "browserPath": "/Applications/ego lite.app/Contents/MacOS/ego lite",
      "profileDirectory": "Profile 3",
      "profileNote": "ego 浏览器 - 您的 ego (Profile 3)"
    }
  }
}
```

- 以后新增账号/空间时，只需在 `accounts` 里加一项并分配新端口（如 `3767`），同时在对应浏览器 Profile 的 Midscene 插件里把 Bridge Server URL 改成 `ws://127.0.0.1:3767` 即可。
- 脚本默认采用**按需自动唤起 + 单标签页清理**：
  - 空间已开着：直接新开 1 个临时标签页，跑完自动关掉（不打扰已有页面）；
  - 空间未打开：等待 3 秒后自动以普通用户模式拉起对应空间并**直达目标帖子链接**（不额外生成空白页），跑完后自动关掉该标签页/临时窗口，减少内存占用。

### 1.3 在 ego 浏览器安装 Midscene 插件

1. 在对应的 ego 空间（如「您的 ego」）中安装 Chrome 应用商店的 **Midscene** 插件；
2. 点开插件图标切到 **Bridge Mode**，确认连接地址与 `accounts.json` 的端口一致（默认 `ws://127.0.0.1:3766`），首次授权时点 **Allow / Always Allow**。

## 2. 运行命令

### 查看已配置账号

```bash
pnpm run comment --list-accounts
```

### 预演模式（默认，不点发送）

```bash
pnpm run comment:dry --account ks-main --url "https://www.kuaishou.com/short-video/3xvudb534zwrtek" --comment "痛，太痛了"
```

### 真实发送模式（仅用于你自己的帖子）

```bash
pnpm run comment --account ks-main --url "https://www.kuaishou.com/short-video/你的帖子ID" --comment "你的评论内容" --submit
```

### 常用参数

| 参数 | 说明 |
| :--- | :--- |
| `--account <name>` | 指定 `accounts.json` 中的账号别名（省略则用 `defaultAccount`） |
| `--list-accounts` | 列出当前配置文件中的所有账号及端口/空间映射 |
| `--config <path>` | 自定义账号配置文件路径（默认 `./accounts.json`） |
| `--url <url>` | 目标快手视频链接 |
| `--comment <text>` | 评论文本 |
| `--dry-run` | 预演模式（默认），输入并校验但不点发送 |
| `--submit` | 真实点击发送并校验评论上屏 |
| `--open-browser` | 立即唤起对应浏览器空间（不等 3 秒超时检测） |
| `--no-open-browser` | 关闭自动唤起浏览器空间 |
| `--profile <dir>` | 临时覆盖 `profileDirectory`（如 `"Profile 3"`） |
| `--browser <path>` | 临时覆盖浏览器可执行文件路径 |
| `--port <number>` | 临时覆盖 Bridge 本地端口 |
| `--current-tab` | 直接接管浏览器当前活动标签页（默认不关闭，需关请加 `--close-tab`） |
| `--keep-tab` | 跑完后保留任务标签页（默认自动关闭以节省内存） |
| `--close-tab` | 跑完后强制关闭任务标签页（默认已开启） |
| `--screenshot-dir <dir>` | 自定义结果截图保存目录（默认 `./screenshots`） |
| `--no-screenshot` | 关闭自动保存结果截图 |

## 3. 查看结果截图与执行回放

- **结果截图（自动保存）**：默认保存在 `screenshots/` 目录，按 `时间_帖子ID_状态.jpg` 命名：
  - `*_after-submit.jpg`：点击“发送”并等待刷新后的现场截图
  - `*_dry-run.jpg`：预演模式填完评论后的截图
  - `*_failed.jpg`：中途异常或遇弹窗/验证码时的失败现场截图
- **HTML 回放报告**：每次运行也会在 `midscene_run/report/` 下生成完整交互回放报告。
