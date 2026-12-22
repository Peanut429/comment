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

### 1.2 在 ego 浏览器安装 Midscene 插件

1. 在 ego 浏览器（你的「您的 ego」空间）中打开 Chrome 应用商店，搜索并安装 **Midscene** 插件（或离线加载 Midscene Chrome Extension）。
2. 点开插件图标，切换到 **Bridge Mode** 标签页，保持监听状态（脚本启动时插件会提示授权，点 **Allow / Always Allow**）。

## 2. 运行测试

### 预演模式（默认，推荐先跑）

打开帖子链接 → 检查登录态 → 定位评论框并输入内容 → 确认“发送”按钮可用，**但不点发送**：

```bash
pnpm run comment:dry -- --url "https://www.kuaishou.com/short-video/3xvudb534zwrtek" --comment "痛，太痛了"
```

### 真实发送模式（仅用于你自己的帖子）

加上 `--submit` 参数才会真正点击“发送”并校验评论上屏：

```bash
pnpm run comment -- --url "https://www.kuaishou.com/short-video/你的帖子ID" --comment "你的评论内容" --submit
```

### 常用参数

| 参数 | 说明 |
| :--- | :--- |
| `--url <url>` | 目标快手视频链接 |
| `--comment <text>` | 评论文本 |
| `--dry-run` | 预演模式（默认），输入并校验但不点发送 |
| `--submit` | 真实点击发送并校验评论上屏 |
| `--current-tab` | 直接接管浏览器当前活动标签页（不新开 tab） |
| `--close-tab` | 跑完后自动关闭脚本新开的标签页（默认保留以便查看） |
| `--screenshot-dir <dir>` | 自定义结果截图保存目录（默认 `./screenshots`） |
| `--no-screenshot` | 关闭自动保存结果截图 |
| `--port <number>` | 自定义 Bridge 本地端口（默认 `3766`） |

## 3. 查看结果截图与执行回放

- **结果截图（自动保存）**：默认保存在 `screenshots/` 目录，按 `时间_帖子ID_状态.jpg` 命名：
  - `*_after-submit.jpg`：点击“发送”并等待刷新后的现场截图（不盯浏览器也能一眼确认是否发上去了）
  - `*_dry-run.jpg`：预演模式填完评论后的截图
  - `*_failed.jpg`：中途异常或遇弹窗/验证码时的失败现场截图
- **HTML 回放报告**：每次运行也会在 `midscene_run/report/` 下生成完整交互回放报告。
