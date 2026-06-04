require('dotenv').config();
const { Telegraf } = require('telegraf');
const { exec, execFile, spawn } = require('child_process');
const { promisify } = require('util');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

const OUTPUT_POLL_MS = Number(process.env.OUTPUT_POLL_MS) || 400;
const WRITE_IDLE_MS = Number(process.env.WRITE_IDLE_MS) || 5000;
const RUN_IDLE_MS = Number(process.env.RUN_IDLE_MS) || 10000;
const SHELL_TIMEOUT_MS = Number(process.env.SHELL_TIMEOUT_MS) || 8000;
const HANDLER_TIMEOUT_MS = Number(process.env.HANDLER_TIMEOUT_MS) || 12000;

const INTERACTIVE_COMMANDS = new Set([
  'agent', 'vim', 'vi', 'nano', 'top', 'htop', 'less', 'more', 'man', 'ssh',
  'mysql', 'psql', 'claude', 'cursor', 'telnet', 'ftp',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runOsascript(script, { returnOutput = false } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('osascript', ['-e', script]);
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(returnOutput ? stdout : undefined);
      } else {
        reject(new Error(stderr.trim() || `osascript exited with code ${code}`));
      }
    });
  });
}

const botToken = process.env.TELEGRAM_BOT_TOKEN;
const allowedChatId = Number(process.env.ALLOWED_USER_ID);
const terminalApp = process.env.TERMINAL_APP || 'Terminal';

if (!botToken || !allowedChatId) {
  console.error('Missing TELEGRAM_BOT_TOKEN or ALLOWED_USER_ID in .env');
  process.exit(1);
}

const bot = new Telegraf(botToken, {
  handlerTimeout: Number(process.env.BOT_HANDLER_TIMEOUT_MS) || 600000,
});
const { runAgentPrompt, resetAgentSession } = require('./agent-runner');

const agentBusyChats = new Set();
const AGENT_TIMEOUT_MS = Number(process.env.AGENT_TIMEOUT_MS) || 300000;

function escapeAppleScript(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function captureTerminalBuffer() {
  const app = terminalApp === 'iTerm' ? 'iTerm' : 'Terminal';

  if (app === 'iTerm') {
    const text = await runOsascript(
      `tell application "iTerm"
  if (count of windows) is 0 then return ""
  tell current session of current window
    return contents
  end tell
end tell`,
      { returnOutput: true }
    );
    return text || '';
  }

  // Terminal.app does not expose scrollback without System Events (extra popups).
  return '';
}

function extractNewOutput(before, after, command) {
  if (!after) return '(no terminal output captured)';

  let delta = '';
  if (after.startsWith(before)) {
    delta = after.slice(before.length);
  } else {
    const beforeLineCount = before.split('\n').length;
    delta = after.split('\n').slice(beforeLineCount).join('\n');
  }

  delta = delta.replace(/\r/g, '').trim();
  const cmdLine = command.trim();
  if (delta.startsWith(cmdLine)) {
    delta = delta.slice(cmdLine.length).trim();
  }

  return delta || '';
}

function isWeakCapture(text) {
  const t = (text || '').trim();
  return !t || t === '(command finished, no visible output)' || t === '(no terminal output captured)';
}

function isLikelyInteractive(command) {
  const first = command.trim().split(/\s+/)[0].toLowerCase();
  return INTERACTIVE_COMMANDS.has(first);
}

async function waitForTerminalIdle(maxMs) {
  const app = terminalApp === 'iTerm' ? 'iTerm' : 'Terminal';
  const deadline = Date.now() + maxMs;

  while (Date.now() < deadline) {
    let busy = false;
    if (app === 'iTerm') {
      const result = await runOsascript(
        `tell application "iTerm"
  if (count of windows) is 0 then return "false"
  return is processing of current session of current window
end tell`,
        { returnOutput: true }
      );
      busy = result.trim() === 'true';
    } else {
      const result = await runOsascript(
        `tell application "Terminal"
  if (count of windows) is 0 then
    return "false"
  else
    set t to selected tab of front window
    return busy of t
  end if
end tell`,
        { returnOutput: true }
      );
      busy = result.trim() === 'true';
    }

    if (!busy) {
      await sleep(300);
      return;
    }
    await sleep(OUTPUT_POLL_MS);
  }
}

async function captureShellOutput(command, timeoutMs = SHELL_TIMEOUT_MS) {
  try {
    const { stdout, stderr } = await execAsync(command, {
      encoding: 'utf8',
      shell: process.env.SHELL || '/bin/zsh',
      cwd: process.env.HOME || os.homedir(),
      maxBuffer: 1024 * 1024,
      timeout: timeoutMs,
      killSignal: 'SIGTERM',
      env: { ...process.env, TERM: 'dumb' },
    });
    return (stdout || stderr || '').trim() || '(no output)';
  } catch (err) {
    if (err.killed || err.signal === 'SIGTERM') {
      return `(timed out after ${timeoutMs / 1000}s — command may still be running in Terminal)`;
    }
    const out = [err.stdout, err.stderr].filter(Boolean).join('\n').trim();
    return out ? `${err.message}\n${out}`.trim() : err.message;
  }
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error(label || `Timed out after ${ms / 1000}s`);
    }),
  ]);
}

async function replyInChunks(ctx, text, prefix = '') {
  const body = `${prefix}${text}`.trim();
  if (!body) {
    await ctx.reply('(empty output)');
    return;
  }

  const maxLen = 4000;
  for (let i = 0; i < body.length; i += maxLen) {
    await ctx.reply(body.slice(i, i + maxLen));
  }
}

async function runAndForward(ctx, command, mode) {
  const interactive = isLikelyInteractive(command);
  const idleMs =
    mode === 'write'
      ? interactive
        ? 2000
        : WRITE_IDLE_MS
      : interactive
        ? 3000
        : RUN_IDLE_MS;

  await ctx.reply(
    interactive
      ? '⏳ Sending to Terminal (interactive — output not captured)...'
      : '⏳ Waiting for terminal output...'
  );

  let before = '';
  try {
    before = await captureTerminalBuffer();
  } catch (err) {
    console.warn('Could not read terminal before command:', err.message);
  }

  let status;
  if (mode === 'run') {
    status = await openTerminal(command);
  } else {
    status = await writeToTerminal(command);
  }

  await ctx.reply(`✅ ${status}`);

  if (interactive && mode === 'write') {
    await ctx.reply(
      '📤 Interactive command sent.\nCheck Terminal for output. Use /exec for one-shot commands with Telegram reply.'
    );
    return;
  }

  let output = '';
  try {
    await waitForTerminalIdle(idleMs);

    if (terminalApp === 'iTerm') {
      const after = await captureTerminalBuffer();
      output = extractNewOutput(before, after, command);
    }

    if (isWeakCapture(output) && mode === 'run' && !interactive) {
      output = await captureShellOutput(command);
    }
  } catch (err) {
    await ctx.reply(`📤 ${err.message}`);
    return;
  }

  if (isWeakCapture(output)) {
    await ctx.reply(
      interactive
        ? '📤 Command started in Terminal (interactive — no capture).'
        : '📤 No output captured. Command may still be running — check Terminal.'
    );
    return;
  }

  await replyInChunks(ctx, output, '📤 Terminal output:\n\n');
}

async function runAndForwardSafe(ctx, command, mode) {
  try {
    await withTimeout(
      runAndForward(ctx, command, mode),
      HANDLER_TIMEOUT_MS,
      `Handler timed out after ${HANDLER_TIMEOUT_MS / 1000}s`
    );
  } catch (err) {
    await ctx.reply(`❌ ${err.message}`);
  }
}

async function openTerminal(command) {
  const app = terminalApp === 'iTerm' ? 'iTerm' : 'Terminal';

  if (command && command.trim()) {
    const escaped = escapeAppleScript(command.trim());
    if (app === 'iTerm') {
      await runOsascript(`tell application "iTerm"
  activate
  create window with default profile
  tell current session of current window
    write text "${escaped}"
  end tell
end tell`);
    } else {
      await runOsascript(`tell application "Terminal"
  activate
  do script "${escaped}"
end tell`);
    }
    return `Opened ${app} and ran command.`;
  }

  if (app === 'iTerm') {
    await execAsync('open -a iTerm');
  } else {
    await execAsync('open -a Terminal');
  }
  return `Opened ${app}.`;
}

async function writeToTerminal(command) {
  const app = terminalApp === 'iTerm' ? 'iTerm' : 'Terminal';
  const escaped = escapeAppleScript(command.trim());

  if (app === 'iTerm') {
    await runOsascript(`tell application "iTerm"
  activate
  if (count of windows) is 0 then
    create window with default profile
  end if
  tell current session of current window
    write text "${escaped}"
  end tell
end tell`);
    return `Sent command to current iTerm session.`;
  }

  await runOsascript(`tell application "Terminal"
  activate
  if (count of windows) is 0 then
    do script ""
    delay 0.2
  end if
  do script "${escaped}" in front window
end tell`);
  return `Sent command to front Terminal window.`;
}

const KEY_SPECIAL = {
  enter: 'return',
  return: 'return',
  tab: 'tab',
  space: 'space',
  escape: null,
  esc: null,
  delete: null,
  backspace: null,
  up: null,
  down: null,
  left: null,
  right: null,
};

const KEY_CODE = {
  escape: 53,
  esc: 53,
  delete: 51,
  backspace: 51,
  up: 126,
  down: 125,
  left: 123,
  right: 124,
};

const KEY_MODIFIERS = {
  cmd: 'command down',
  command: 'command down',
  shift: 'shift down',
  alt: 'option down',
  option: 'option down',
  ctrl: 'control down',
  control: 'control down',
};

function buildKeyScript(keyArg) {
  const parts = keyArg.split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new Error('No key specified');

  const mods = [];
  let key = parts[parts.length - 1];

  for (let i = 0; i < parts.length - 1; i++) {
    const mod = KEY_MODIFIERS[parts[i].toLowerCase()];
    if (!mod) throw new Error(`Unknown modifier: ${parts[i]}`);
    mods.push(mod);
  }

  const modClause = mods.length ? ` using {${mods.join(', ')}}` : '';
  const lower = key.toLowerCase();

  if (KEY_CODE[lower] !== undefined) {
    return `tell application "System Events" to key code ${KEY_CODE[lower]}${modClause}`;
  }

  const special = KEY_SPECIAL[lower];
  if (special) {
    return `tell application "System Events" to keystroke ${special}${modClause}`;
  }

  const escaped = escapeAppleScript(key);
  return `tell application "System Events" to keystroke "${escaped}"${modClause}`;
}

async function sendKey(keyArg) {
  const script = buildKeyScript(keyArg);
  await runOsascript(script);
}

async function captureSnapshot(mode = 'all') {
  const file = path.join(os.tmpdir(), `tg-snapshot-${process.pid}-${Date.now()}.png`);
  const args = ['-x', '-t', 'png'];
  if (mode === 'main') args.push('-m');
  args.push(file);
  await execFileAsync('/usr/sbin/screencapture', args);
  return file;
}

bot.use((ctx, next) => {
  if (ctx.chat && ctx.chat.id === allowedChatId) {
    return next();
  }
  console.warn(`Blocked unauthorized chat: ${ctx.chat?.id}`);
  return ctx.reply('You are not allowed to control this PC.');
});

bot.start((ctx) => {
  ctx.reply(
    'PC terminal bot is ready.\n\n' +
      '/terminal — open Terminal\n' +
      '/run <command> — open new Terminal window and run command\n' +
      '/write <command> — type into current Terminal (quick cmds capture output)\n' +
      '/agent <prompt> — Cursor agent reply in Telegram\n' +
      '/agent_reset — clear agent conversation\n' +
      '/snapshot — screenshot all displays\n' +
      '/snapshot main — screenshot main display only\n' +
      '/key <key> — press key on focused app (enter, tab, cmd+c, text)\n' +
      '/pwd — show working directory on this Mac'
  );
});

bot.command('terminal', async (ctx) => {
  try {
    const msg = await openTerminal();
    await ctx.reply(`✅ ${msg}`);
  } catch (err) {
    await ctx.reply(`❌ Failed: ${err.message}`);
  }
});

bot.command('open', async (ctx) => {
  try {
    const msg = await openTerminal();
    await ctx.reply(`✅ ${msg}`);
  } catch (err) {
    await ctx.reply(`❌ Failed: ${err.message}`);
  }
});

bot.command('run', async (ctx) => {
  const command = ctx.message.text.split(' ').slice(1).join(' ').trim();
  if (!command) {
    return ctx.reply('Usage: /run <shell command>\nExample: /run ls -la');
  }

  try {
    await runAndForwardSafe(ctx, command, 'run');
  } catch (err) {
    await ctx.reply(`❌ Failed: ${err.message}`);
  }
});

bot.command('write', async (ctx) => {
  const command = ctx.message.text.split(' ').slice(1).join(' ').trim();
  if (!command) {
    return ctx.reply('Usage: /write <shell command>\nExample: /write ss bb');
  }

  try {
    await runAndForwardSafe(ctx, command, 'write');
  } catch (err) {
    await ctx.reply(`❌ Failed: ${err.message}`);
  }
});

bot.command('agent', async (ctx) => {
  const prompt = ctx.message.text.split(' ').slice(1).join(' ').trim();
  if (!prompt) {
    return ctx.reply('Usage: /agent <prompt>\nExample: /agent list files in my home folder');
  }

  if (!process.env.CURSOR_API_KEY) {
    return ctx.reply('❌ Add CURSOR_API_KEY to .env (Cursor Dashboard → Integrations)');
  }

  if (agentBusyChats.has(ctx.chat.id)) {
    return ctx.reply('⏳ Agent is still running. Wait or use /agent_reset.');
  }

  agentBusyChats.add(ctx.chat.id);
  await ctx.reply(
    '🤖 Agent working...\n' +
      'If macOS asks "node would like to access data from other apps" → click Allow.\n' +
      'One-time fix: run `npm run setup:macos` on the Mac.'
  );

  try {
    const text = await withTimeout(
      runAgentPrompt(ctx.chat.id, prompt),
      AGENT_TIMEOUT_MS,
      `Agent timed out after ${AGENT_TIMEOUT_MS / 1000}s`
    );
    await replyInChunks(ctx, text, '🤖 Agent:\n\n');
  } catch (err) {
    await ctx.reply(`❌ Agent failed: ${err.message}`);
  } finally {
    agentBusyChats.delete(ctx.chat.id);
  }
});

bot.command('agent_reset', async (ctx) => {
  await resetAgentSession(ctx.chat.id);
  await ctx.reply('✅ Agent session cleared. Next /agent starts fresh.');
});

bot.command('key', async (ctx) => {
  const keyArg = ctx.message.text.split(' ').slice(1).join(' ').trim();
  if (!keyArg) {
    return ctx.reply(
      'Usage: /key <key>\n' +
        'Examples:\n' +
        '/key enter\n' +
        '/key tab\n' +
        '/key cmd+c\n' +
        '/key hello'
    );
  }

  try {
    await sendKey(keyArg);
    await ctx.reply(`✅ Sent key: ${keyArg}`);
  } catch (err) {
    await ctx.reply(
      `❌ Key failed: ${err.message}\n` +
        'Allow node → System Events in Privacy & Security → Automation.'
    );
  }
});

bot.command('snapshot', async (ctx) => {
  const arg = ctx.message.text.split(' ').slice(1).join(' ').trim().toLowerCase();
  const mode = arg === 'main' ? 'main' : 'all';

  await ctx.reply('📸 Capturing screen...');

  let file;
  try {
    file = await captureSnapshot(mode);
    await ctx.replyWithPhoto({ source: file });
  } catch (err) {
    await ctx.reply(
      `❌ Screenshot failed: ${err.message}\n` +
        'Grant Screen Recording to node in System Settings → Privacy & Security.'
    );
    return;
  } finally {
    if (file) await fs.unlink(file).catch(() => {});
  }
});

bot.command('pwd', async (ctx) => {
  await ctx.reply(`\`${process.cwd()}\``, { parse_mode: 'Markdown' });
});

bot.command('exec', async (ctx) => {
  const command = ctx.message.text.split(' ').slice(1).join(' ').trim();
  if (!command) {
    return ctx.reply('Usage: /exec <shell command>\nRuns in background, returns output here.');
  }

  await ctx.reply('⏳ Running...');

  exec(
    command,
    {
      encoding: 'utf-8',
      cwd: process.cwd(),
      maxBuffer: 1024 * 1024,
      timeout: SHELL_TIMEOUT_MS,
      killSignal: 'SIGTERM',
    },
    async (error, stdout, stderr) => {
    let output = (stdout || stderr || '').trim();
    if (error) {
      output = `${error.message}\n${output}`.trim();
    }
    if (!output) output = '(no output)';
    await replyInChunks(ctx, output, '📤 Output:\n\n');
  });
});

bot.launch().then(() => {
  console.log(`Bot running. Terminal app: ${terminalApp}. Allowed user: ${allowedChatId}`);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
