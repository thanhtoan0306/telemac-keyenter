const SysTray = require('systray2').default;
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const projectRoot = process.env.TELEGRAM_BOT_PROJECT
  || path.join(__dirname, '..');
const controlScript = path.join(projectRoot, 'scripts', 'bot-control.sh');
const logsDir = path.join(projectRoot, 'logs');
const iconPath = path.join(__dirname, 'icon-template.png');

// 16×16 template PNG (black square — macOS tints for light/dark menu bar)
if (!fs.existsSync(iconPath)) {
  fs.writeFileSync(
    iconPath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAfFcSJAAAADUlEQVR42mNkYGD4DwABBAEAW9JJIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
}

function botStatus() {
  try {
    return execFileSync('/bin/bash', [controlScript, 'status'], { encoding: 'utf8' }).trim();
  } catch {
    return 'stopped';
  }
}

function runAction(action) {
  execFileSync('/bin/bash', [controlScript, action], { stdio: 'pipe' });
}

function isRunning(status) {
  return status === 'running';
}

function buildMenu(status) {
  const running = isRunning(status);
  const loaded = status === 'loaded';
  const statusLabel = running
    ? 'Status: Running'
    : loaded
      ? 'Status: Loaded (idle)'
      : 'Status: Stopped';

  return {
    icon: iconPath,
    isTemplateIcon: os.platform() === 'darwin',
    title: running ? '\u{1F916}' : '\u{1F4A4}',
    tooltip: running ? 'Telegram bot is ON — click to manage' : 'Telegram bot is OFF — click to turn on',
    items: [
      {
        title: statusLabel,
        tooltip: '',
        enabled: false,
      },
      SysTray.separator,
      {
        title: running || loaded ? 'Turn Bot Off' : 'Turn Bot On',
        tooltip: running ? 'Stop the Telegram bot' : 'Start the Telegram bot',
        enabled: true,
      },
      {
        title: 'Restart Bot',
        tooltip: 'Stop and start the bot',
        enabled: true,
      },
      SysTray.separator,
      {
        title: 'Open Logs',
        tooltip: logsDir,
        enabled: true,
      },
      SysTray.separator,
      {
        title: 'Quit Menu Bar',
        tooltip: 'Remove tray icon (bot keeps current state)',
        enabled: true,
      },
    ],
  };
}

let systray;

async function refreshMenu() {
  if (!systray || systray.killed) return;
  const status = botStatus();
  await systray.sendAction({
    type: 'update-menu',
    menu: buildMenu(status),
  });
}

async function main() {
  systray = new SysTray({
    menu: buildMenu(botStatus()),
    copyDir: true,
    debug: Boolean(process.env.TRAY_DEBUG),
  });

  await systray.ready();

  systray.onClick((event) => {
    const { title } = event.item;
    if (title === 'Turn Bot On') runAction('start');
    else if (title === 'Turn Bot Off') runAction('stop');
    else if (title === 'Restart Bot') runAction('restart');
    else if (title === 'Open Logs') {
      execFileSync('open', [logsDir]);
    } else if (title === 'Quit Menu Bar') {
      systray.kill(true);
      return;
    }
    setTimeout(refreshMenu, 700);
  });

  setInterval(refreshMenu, 3000);
}

main().catch((err) => {
  console.error('Tray failed:', err);
  process.exit(1);
});
