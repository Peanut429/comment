import dns from 'node:dns';
import fs from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';
import { AgentOverChromeBridge } from '@midscene/web/bridge-mode';

// 避免在 Clash TUN / Fake-IPv6 环境下 Node.js 优先连 IPv6 导致 TLS ECONNRESET
dns.setDefaultResultOrder('ipv4first');
process.env.MIDSCENE_MODEL_RETRY_COUNT ||= '3';

interface CliOptions {
  url: string;
  comment: string;
  submit: boolean;
  currentTab: boolean;
  keepTab: boolean;
  port?: number;
  screenshot: boolean;
  screenshotDir: string;
}

const DEFAULT_URL = 'https://www.kuaishou.com/short-video/3xvudb534zwrtek';
const DEFAULT_COMMENT = '痛，太痛了';
const DEFAULT_SCREENSHOT_DIR = path.resolve(process.cwd(), 'screenshots');

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    url: DEFAULT_URL,
    comment: DEFAULT_COMMENT,
    submit: false,
    currentTab: false,
    keepTab: true,
    screenshot: true,
    screenshotDir: DEFAULT_SCREENSHOT_DIR,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--url' && argv[i + 1]) {
      options.url = argv[++i];
    } else if (arg === '--comment' && argv[i + 1]) {
      options.comment = argv[++i];
    } else if (arg === '--submit') {
      options.submit = true;
    } else if (arg === '--dry-run') {
      options.submit = false;
    } else if (arg === '--current-tab') {
      options.currentTab = true;
    } else if (arg === '--close-tab') {
      options.keepTab = false;
    } else if (arg === '--keep-tab') {
      options.keepTab = true;
    } else if (arg === '--port' && argv[i + 1]) {
      options.port = Number(argv[++i]);
    } else if (arg === '--no-screenshot') {
      options.screenshot = false;
    } else if (arg === '--screenshot-dir' && argv[i + 1]) {
      options.screenshotDir = path.resolve(process.cwd(), argv[++i]);
    }
  }

  if (!options.port && process.env.MIDSCENE_BRIDGE_PORT) {
    options.port = Number(process.env.MIDSCENE_BRIDGE_PORT);
  }

  return options;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`,
  ].join('_');
}

function extractPostId(url: string): string {
  const match = url.match(/short-video\/([A-Za-z0-9_-]+)/);
  if (match?.[1]) return match[1];
  return 'post';
}

async function saveScreenshot(
  agent: AgentOverChromeBridge,
  opts: CliOptions,
  stage: 'dry-run' | 'after-submit' | 'failed',
): Promise<string | null> {
  if (!opts.screenshot) return null;

  try {
    const raw = await agent.interface.screenshotBase64();
    if (!raw) return null;

    let ext = 'png';
    let base64Data = raw;
    const dataUrlMatch = raw.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
    if (dataUrlMatch) {
      const mimeSub = dataUrlMatch[1].toLowerCase();
      ext = mimeSub === 'jpeg' ? 'jpg' : mimeSub;
      base64Data = dataUrlMatch[2];
    }

    await fs.mkdir(opts.screenshotDir, { recursive: true });
    const filename = `${formatTimestamp()}_${extractPostId(opts.url)}_${stage}.${ext}`;
    const filePath = path.join(opts.screenshotDir, filename);
    await fs.writeFile(filePath, Buffer.from(base64Data, 'base64'));
    console.log(`📸 已保存截图（${stage}）: ${filePath}`);
    return filePath;
  } catch (err) {
    console.warn(`⚠️ 保存截图（${stage}）失败:`, err instanceof Error ? err.message : err);
    return null;
  }
}

function validateEnv(): void {
  const apiKey = process.env.MIDSCENE_MODEL_API_KEY?.trim();
  if (!apiKey || apiKey === 'sk-your-deepseek-api-key') {
    console.error('❌ 未检测到有效的 MIDSCENE_MODEL_API_KEY。');
    console.error('请先复制 .env.example 为 .env，并填入你的 DeepSeek API Key：');
    console.error('  cp .env.example .env');
    process.exit(1);
  }
  if (apiKey.includes('"') || apiKey.includes("'")) {
    console.error('❌ MIDSCENE_MODEL_API_KEY 中包含多余引号，请检查 .env 中该行引号是否成对闭合。');
    process.exit(1);
  }

  console.log('🤖 模型配置：');
  console.log(`   BASE_URL : ${process.env.MIDSCENE_MODEL_BASE_URL || '(default)'}`);
  console.log(`   MODEL    : ${process.env.MIDSCENE_MODEL_NAME || '(default)'}`);
  console.log(`   FAMILY   : ${process.env.MIDSCENE_MODEL_FAMILY || '(default)'}`);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  validateEnv();

  console.log('\n📋 本次任务参数：');
  console.log(`   目标链接 : ${opts.url}`);
  console.log(`   评论内容 : ${opts.comment}`);
  console.log(`   执行模式 : ${opts.submit ? '🚀 真实发送 (--submit)' : '🧪 预演模式 (--dry-run，不点发送)'}`);
  console.log(`   连接方式 : ${opts.currentTab ? '接管当前标签页' : '打开新标签页'}`);
  console.log(`   结果截图 : ${opts.screenshot ? opts.screenshotDir : '已关闭 (--no-screenshot)'}`);

  const agent = new AgentOverChromeBridge({
    closeNewTabsAfterDisconnect: !opts.keepTab,
    ...(opts.port ? { port: opts.port } : {}),
  });

  let connected = false;
  let capturedAfterSubmit = false;

  try {
    console.log('\n🔌 正在等待浏览器中的 Midscene 插件（Bridge Mode）连接...');
    console.log('   提示：请确保已在 ego 浏览器中安装并开启 Midscene 插件的 Bridge Mode，如有授权弹窗请点击 Allow。');

    if (opts.currentTab) {
      await agent.connectCurrentTab();
    } else {
      await agent.connectNewTabWithUrl(opts.url);
    }
    connected = true;

    console.log('✅ 已通过 Bridge Mode 成功连接浏览器！');
    await sleep(2500);

    // 1. 确认已进入视频页且处于已登录状态（能看到评论框）
    console.log('👀 步骤 1/3：检查视频页面与评论输入框是否加载完成...');
    await agent.aiAssert('页面右侧评论区可以看到提示文字为“说点什么...”的评论输入框，且没有被登录弹窗遮挡');

    // 2. 在评论输入框中输入评论内容
    console.log(`⌨️  步骤 2/3：向评论框输入内容「${opts.comment}」...`);
    await agent.aiInput(
      '页面右侧评论区提示文字为“说点什么...”的评论输入框',
      { value: opts.comment },
    );
    await sleep(800);

    // 3. 校验输入结果与发送按钮状态
    console.log('🔎 步骤 3/3：校验评论内容与发送按钮状态...');
    await agent.aiAssert(
      `评论输入框中已经包含文字“${opts.comment}”，且输入框旁边的“发送”按钮已高亮或处于可点击状态`,
    );

    if (!opts.submit) {
      await saveScreenshot(agent, opts, 'dry-run');
      console.log('\n🎉 预演模式（--dry-run）测试通过！');
      console.log('   已成功验证：Bridge 连接 -> 打开快手视频 -> 识别评论框 -> 输入评论 -> 确认“发送”按钮可用。');
      console.log('   为避免打扰他人帖子，本次未点击发送。如需对你自己的帖子真实发送，请加上 --submit 参数。');
      return;
    }

    // 真实发送（仅建议用于你自己的帖子）
    console.log('🚀 正在点击“发送”按钮提交评论...');
    await agent.aiTap('评论输入框旁边的“发送”按钮');
    await sleep(2500);

    // 点击发送后先落盘截图，确保无论后续校验结果如何都有现场留证
    await saveScreenshot(agent, opts, 'after-submit');
    capturedAfterSubmit = true;

    console.log('✅ 校验评论是否已出现在评论区...');
    await agent.aiAssert(`评论区列表中已经出现了刚发送的评论内容“${opts.comment}”`);
    console.log('\n🎉 评论发送并校验成功！');
  } catch (err) {
    if (connected && !capturedAfterSubmit) {
      await saveScreenshot(agent, opts, 'failed');
    }
    throw err;
  } finally {
    if (agent.reportFile) {
      console.log(`📄 Midscene 回放报告: ${agent.reportFile}`);
    }
    console.log('\n🧹 正在断开 Bridge 连接...');
    await agent.destroy();
  }
}

main().catch((err) => {
  console.error('\n❌ 执行失败：', err);
  process.exitCode = 1;
});
