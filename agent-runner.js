const os = require('os');
const { Agent, CursorAgentError } = require('@cursor/sdk');

const chatAgents = new Map();

function agentOptions() {
  const apiKey = process.env.CURSOR_API_KEY;
  if (!apiKey) {
    throw new Error('Missing CURSOR_API_KEY in .env (Cursor Dashboard → Integrations)');
  }

  return {
    apiKey,
    model: { id: process.env.CURSOR_MODEL || 'composer-2.5' },
    local: {
      cwd: process.env.CURSOR_AGENT_CWD || os.homedir(),
      settingSources: [],
      sandboxOptions: { enabled: true },
    },
  };
}

function wrapPrompt(prompt) {
  const cwd = process.env.CURSOR_AGENT_CWD || os.homedir();
  return (
    '[Telegram bot — headless task]\n' +
    `- Work only under: ${cwd}\n` +
    '- Create or edit files with shell/file tools only.\n' +
    '- Do NOT use osascript, AppleScript, or "open" GUI apps.\n' +
    '- Do NOT control other applications.\n\n' +
    `Task: ${prompt}`
  );
}

async function getOrCreateAgent(chatId) {
  if (chatAgents.has(chatId)) {
    return chatAgents.get(chatId);
  }

  const agent = await Agent.create(agentOptions());
  chatAgents.set(chatId, agent);
  return agent;
}

function collectAssistantText(event, chunks) {
  if (event.type !== 'assistant' || !event.message?.content) return '';

  let part = '';
  for (const block of event.message.content) {
    if (block.type === 'text' && block.text) {
      part += block.text;
      chunks.push(block.text);
    }
  }
  return part;
}

async function runAgentPrompt(chatId, prompt) {
  const agent = await getOrCreateAgent(chatId);

  try {
    const run = await agent.send(wrapPrompt(prompt));
    const chunks = [];
    let fullText = '';

    for await (const event of run.stream()) {
      fullText += collectAssistantText(event, chunks);
    }

    const result = await run.wait();

    if (result.status === 'error') {
      throw new Error(`Agent run failed (${result.id || 'unknown'})`);
    }

    if (!fullText.trim() && result.result) {
      fullText = String(result.result);
    }

    return fullText.trim() || '(no response)';
  } catch (err) {
    if (err instanceof CursorAgentError) {
      throw new Error(err.message);
    }
    throw err;
  }
}

async function resetAgentSession(chatId) {
  const agent = chatAgents.get(chatId);
  chatAgents.delete(chatId);
  if (agent && typeof agent[Symbol.asyncDispose] === 'function') {
    await agent[Symbol.asyncDispose]();
  }
}

module.exports = { runAgentPrompt, resetAgentSession };
