import { spawn } from 'node:child_process';
import dns from 'node:dns';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';
import { AgentOverChromeBridge } from '@midscene/web/bridge-mode';

// 避免在 Clash TUN / Fake-IPv6 环境下 Node.js 优先连 IPv6 导致 TLS ECONNRESET
dns.setDefaultResultOrder('ipv4first');
process.env.MIDSCENE_MODEL_RETRY_COUNT ||= '3';

interface AccountConfig {
  platform: string;
  port: number;
  browserPath?: string;
  profileDirectory?: string;
  profileNote?: string;
}

interface AccountsFile {
  defaultAccount?: string;
  accounts: Record<string, AccountConfig>;
}

interface CliOptions {
  accountName?: string;
  configPath: string;
  listAccounts: boolean;
  url: string;
  comment: string;
  submit: boolean;
  currentTab: boolean;
  keepTab: boolean;
  port?: number;
  browserPath?: string;
  profileDirectory?: string;
  autoLaunchMode: 'on-demand' | 'immediate' | 'never';
  screenshot: boolean;
  screenshotDir: string;
}

const DEFAULT_URL = 'https://www.kuaishou.com/short-video/3xvudb534zwrtek';
const DEFAULT_COMMENT = '痛，太痛了';
const DEFAULT_CONFIG_PATH = path.resolve(process.cwd(), 'accounts.json');
const DEFAULT_SCREENSHOT_DIR = path.resolve(process.cwd(), 'screenshots');
const DEFAULT_BRIDGE_PORT = 3766;
const AUTO_LAUNCH_DELAY_MS = 3000;
const BRIDGE_WAIT_TIMEOUT_MS = 60_000;

function parseArgs(argv: string[]): CliOptions {
  let keepTabExplicit: boolean | undefined;
  const options: CliOptions = {
    configPath: DEFAULT_CONFIG_PATH,
    listAccounts: false,
    url: DEFAULT_URL,
    comment: DEFAULT_COMMENT,
    submit: false,
    currentTab: false,
    keepTab: false, // 默认跑完即关闭任务标签页，节省内存
    autoLaunchMode: 'on-demand',
    screenshot: true,
    screenshotDir: DEFAULT_SCREENSHOT_DIR,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--account' && argv[i + 1]) {
      options.accountName = argv[++i];
    } else if (arg === '--config' && argv[i + 1]) {
      options.configPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg === '--list-accounts') {
      options.listAccounts = true;
    } else if (arg === '--url' && argv[i + 1]) {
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
      keepTabExplicit = false;
    } else if (arg === '--keep-tab') {
      keepTabExplicit = true;
    } else if (arg === '--port' && argv[i + 1]) {
      options.port = Number(argv[++i]);
    } else if (arg === '--browser' && argv[i + 1]) {
      options.browserPath = argv[++i];
    } else if (arg === '--profile' && argv[i + 1]) {
      options.profileDirectory = argv[++i];
    } else if (arg === '--open-browser') {
      options.autoLaunchMode = 'immediate';
    } else if (arg === '--no-open-browser') {
      options.autoLaunchMode = 'never';
    } else if (arg === '--no-screenshot') {
      options.screenshot = false;
    } else if (arg === '--screenshot-dir' && argv[i + 1]) {
      options.screenshotDir = path.resolve(process.cwd(), argv[++i]);
    }
  }

  // 如果用户指定 --current-tab 且没显式传 --close-tab，默认保留用户原本正在看的页面
  if (keepTabExplicit !== undefined) {
    options.keepTab = keepTabExplicit;
  } else {
    options.keepTab = options.currentTab;
  }

  return options;
}

function loadAccountsFile(configPath: string): AccountsFile | null {
  if (!fsSync.existsSync(configPath)) return null;
  const raw = fsSync.readFileSync(configPath, 'utf8');
  return JSON.parse(raw) as AccountsFile;
}

interface ResolvedAccount {
  accountName: string;
  platform: string;
  port: number;
  browserPath?: string;
  profileDirectory?: string;
  profileNote: string;
}

function resolveAccount(opts: CliOptions, accountsFile: AccountsFile | null): ResolvedAccount {
  let pickedName = opts.accountName;
  let accountCfg: AccountConfig | undefined;

  if (accountsFile) {
    pickedName ||= accountsFile.defaultAccount;
    if (pickedName) {
      accountCfg = accountsFile.accounts[pickedName];
      if (!accountCfg) {
        const available = Object.keys(accountsFile.accounts).join(', ') || '(空)';
        console.error(`❌ 在 ${opts.configPath} 中找不到账号「${pickedName}」。`);
        console.error(`   可用账号：${available}`);
        process.exit(1);
      }
    }
  } else if (opts.accountName) {
    console.error(`❌ 指定了 --account ${opts.accountName}，但找不到配置文件：${opts.configPath}`);
    process.exit(1);
  }

  const port =
    opts.port ??
    accountCfg?.port ??
    (process.env.MIDSCENE_BRIDGE_PORT ? Number(process.env.MIDSCENE_BRIDGE_PORT) : DEFAULT_BRIDGE_PORT);

  const browserPath = opts.browserPath ?? accountCfg?.browserPath;
  const profileDirectory = opts.profileDirectory ?? accountCfg?.profileDirectory;
  const profileNote =
    accountCfg?.profileNote ??
    (profileDirectory ? `Profile (${profileDirectory})` : `端口 ${port} 对应的浏览器空间`);

  return {
    accountName: pickedName ?? 'default',
    platform: accountCfg?.platform ?? 'kuaishou',
    port,
    browserPath,
    profileDirectory,
    profileNote,
  };
}

function launchBrowserProfile(account: ResolvedAccount, initialUrl?: string): boolean {
  if (!account.browserPath || !account.profileDirectory) {
    console.warn('⚠️ 未配置 browserPath 或 profileDirectory，无法自动唤起浏览器空间。');
    return false;
  }

  if (!fsSync.existsSync(account.browserPath)) {
    console.warn(`⚠️ 找不到浏览器可执行文件：${account.browserPath}`);
    return false;
  }

  const launchArgs = [`--profile-directory=${account.profileDirectory}`];
  if (initialUrl) {
    launchArgs.push(initialUrl);
  }

  try {
    const child = spawn(account.browserPath, launchArgs, {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    console.log(
      `🚀 已以普通用户模式唤起浏览器空间：「${account.profileNote}」${initialUrl ? '（直达目标链接，不额外开空白页）' : ''}`,
    );
    console.log('   如插件未自动重连，请在新打开的窗口里点一下 Midscene 插件的 Bridge Mode 开关并点击 Allow。');
    return true;
  } catch (err) {
    console.warn('⚠️ 自动唤起浏览器失败：', err instanceof Error ? err.message : err);
    return false;
  }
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

function isBlankOrNewTabUrl(url: string): boolean {
  const normalized = url.trim().toLowerCase();
  return (
    normalized === '' ||
    normalized === 'about:blank' ||
    normalized.startsWith('chrome://newtab') ||
    normalized.startsWith('edge://newtab') ||
    normalized.startsWith('ego://newtab')
  );
}

async function waitForPageReady(agent: AgentOverChromeBridge, maxWaitMs = 12_000): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const state = await agent.interface.navigationState();
      if (!state?.isLoading) break;
    } catch {
      break;
    }
    await sleep(500);
  }
  await sleep(2000);
}

async function closeActiveTabViaCDP(agent: AgentOverChromeBridge): Promise<void> {
  try {
    const pageAny = agent.interface as unknown as {
      sendCommandToDebugger?: (command: string, params?: Record<string, unknown>) => Promise<unknown>;
    };
    if (typeof pageAny.sendCommandToDebugger === 'function') {
      await Promise.race([
        pageAny.sendCommandToDebugger('Page.close', {}),
        sleep(2000),
      ]);
      return;
    }
  } catch {
    // 关闭标签页时调试器会立即断开，属于正常现象
  }

  try {
    await Promise.race([
      agent.interface.evaluateJavaScript('window.close()'),
      sleep(1500),
    ]);
  } catch {
    // ignore
  }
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
  const accountsFile = loadAccountsFile(opts.configPath);

  if (opts.listAccounts) {
    if (!accountsFile) {
      console.log(`未找到账号配置文件：${opts.configPath}`);
      return;
    }
    console.log(`📒 已配置的账号（${opts.configPath}）：`);
    for (const [name, cfg] of Object.entries(accountsFile.accounts)) {
      const mark = name === accountsFile.defaultAccount ? ' (默认)' : '';
      console.log(
        `  - ${name}${mark} | 平台: ${cfg.platform} | 端口: ${cfg.port} | 空间: ${cfg.profileNote || cfg.profileDirectory || '-'}`,
      );
    }
    return;
  }

  validateEnv();
  const account = resolveAccount(opts, accountsFile);

  console.log('\n📋 本次任务参数：');
  console.log(`   使用账号 : ${account.accountName} (${account.platform})`);
  console.log(`   目标空间 : ${account.profileNote}`);
  console.log(`   监听端口 : ws://127.0.0.1:${account.port}`);
  console.log(
    `   自动唤起 : ${
      opts.autoLaunchMode === 'never'
        ? '已关闭 (--no-open-browser)'
        : opts.autoLaunchMode === 'immediate'
          ? '立即唤起 (--open-browser)'
          : `按需唤起（${AUTO_LAUNCH_DELAY_MS / 1000}s 未连上自动直达链接）`
    }`,
  );
  console.log(`   目标链接 : ${opts.url}`);
  console.log(`   评论内容 : ${opts.comment}`);
  console.log(`   执行模式 : ${opts.submit ? '🚀 真实发送 (--submit)' : '🧪 预演模式 (--dry-run，不点发送)'}`);
  console.log(`   任务结束 : ${opts.keepTab ? '保留标签页 (--keep-tab)' : '自动关闭标签页（默认省内存）'}`);
  console.log(`   结果截图 : ${opts.screenshot ? opts.screenshotDir : '已关闭 (--no-screenshot)'}`);

  const agent = new AgentOverChromeBridge({
    port: account.port,
    closeConflictServer: true,
    serverListeningTimeout: BRIDGE_WAIT_TIMEOUT_MS,
    closeNewTabsAfterDisconnect: !opts.keepTab,
  });

  let connected = false;
  let autoLaunched = false;
  let connectedViaCurrentTab = false;
  let capturedAfterSubmit = false;
  let autoLaunchTimer: NodeJS.Timeout | undefined;

  try {
    console.log(`\n🔌 正在等待「${account.profileNote}」中的 Midscene 插件连接端口 ${account.port}...`);

    const launchUrl = opts.currentTab ? undefined : opts.url;
    if (opts.autoLaunchMode === 'immediate') {
      autoLaunched = launchBrowserProfile(account, launchUrl);
    } else if (opts.autoLaunchMode === 'on-demand' && account.browserPath && account.profileDirectory) {
      autoLaunchTimer = setTimeout(() => {
        if (!connected) {
          console.log(`⏱️  ${AUTO_LAUNCH_DELAY_MS / 1000} 秒内未检测到插件连接，尝试自动唤起对应浏览器空间...`);
          autoLaunched = launchBrowserProfile(account, launchUrl);
        }
      }, AUTO_LAUNCH_DELAY_MS);
    }

    // 先等待插件连上握手，再决定是复用刚拉起的单标签页，还是在已有空间新开标签页
    await agent.getBrowserTabList();
    if (autoLaunchTimer) {
      clearTimeout(autoLaunchTimer);
      autoLaunchTimer = undefined;
    }

    if (opts.currentTab) {
      await agent.connectCurrentTab({ timeout: BRIDGE_WAIT_TIMEOUT_MS });
      connectedViaCurrentTab = true;
    } else if (autoLaunched) {
      // 本次是脚本自动拉起的新空间：直接接管刚打开的那个单标签页（不新开第 2 个标签页）
      await agent.connectCurrentTab({ timeout: BRIDGE_WAIT_TIMEOUT_MS });
      connectedViaCurrentTab = true;

      // 确认该标签页确实在目标链接上；如果浏览器忽略了命令行 URL 而开了空白页，直接在当前页跳转
      const postId = extractPostId(opts.url);
      let currentUrl = '';
      try {
        currentUrl = await agent.interface.url();
      } catch {
        // ignore
      }
      if (
        !currentUrl ||
        isBlankOrNewTabUrl(currentUrl) ||
        (postId !== 'post' && !currentUrl.includes(postId))
      ) {
        console.log('↪️  冷启动页面尚未指向目标链接，在当前标签页直接跳转...');
        await agent.interface.navigate(opts.url);
      } else {
        console.log('🎯 已直接接管冷启动直达标签页（仅打开 1 个页面，无额外空白页）');
      }
    } else {
      // 空间原本就已经开着：新开 1 个临时标签页，不打扰原有页面
      await agent.connectNewTabWithUrl(opts.url, { timeout: BRIDGE_WAIT_TIMEOUT_MS });
    }

    connected = true;
    console.log('✅ 已通过 Bridge Mode 成功连接浏览器！');
    await waitForPageReady(agent);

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
    if (autoLaunchTimer) {
      clearTimeout(autoLaunchTimer);
      autoLaunchTimer = undefined;
    }
    if (!connected) {
      console.error(
        `\n⚠️ 未能连接到端口 ${account.port}。请检查「${account.profileNote}」是否已打开，且 Midscene 插件的 Bridge Server URL 已设为 ws://127.0.0.1:${account.port} 并开启监听。`,
      );
    } else if (!capturedAfterSubmit) {
      await saveScreenshot(agent, opts, 'failed');
    }
    throw err;
  } finally {
    if (autoLaunchTimer) {
      clearTimeout(autoLaunchTimer);
    }
    if (agent.reportFile) {
      console.log(`📄 Midscene 回放报告: ${agent.reportFile}`);
    }
    // 如果是冷启动接管的单标签页且用户不保留标签页，显式通过 CDP 关闭它（连带收掉临时窗口，不留空白页）
    if (connected && connectedViaCurrentTab && !opts.keepTab) {
      console.log('🧹 正在关闭本次任务标签页...');
      await closeActiveTabViaCDP(agent);
    }
    console.log('🧹 正在断开 Bridge 连接...');
    await agent.destroy();
  }
}

main().catch((err) => {
  console.error('\n❌ 执行失败：', err);
  process.exitCode = 1;
});
