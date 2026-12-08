// Dev-only model backend: runs one agent step through a local coding-agent CLI
// (Codex or Claude Code) on the developer's own account instead of OpenRouter.
// Set FAB_BACKEND=codex|claude (and optionally FAB_CLI_MODEL, FAB_CLI_EFFORT).
// Every step is also appended to FAB_STEP_LOG (JSONL) when set, for evaluation.
import { execFile } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CODEX =
  process.env.FAB_CODEX_BIN ?? '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';

type Content = { type: string; [k: string]: unknown };
type Msg = { role: string; content: string | Content[] };
type ToolDefs = Record<string, { description?: unknown; inputSchema: unknown }>;

export const cliBackend = process.env.FAB_BACKEND as 'codex' | 'claude' | undefined;

const outSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', description: 'Short note to the chef (may be empty).' },
    tool_calls: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          input_json: { type: 'string', description: 'The tool input as a JSON object string.' }
        },
        required: ['name', 'input_json']
      }
    }
  },
  required: ['text', 'tool_calls']
};

function schemaOf(def: { inputSchema: unknown }) {
  const s = def.inputSchema as { jsonSchema?: unknown };
  return s?.jsonSchema ?? s;
}

/** Flatten the conversation into one prompt; images become numbered files. */
function transcript(system: string, tools: ToolDefs, messages: Msg[], dir: string) {
  const images: { path: string; data: string }[] = [];
  const lines: string[] = [
    '# Role and instructions',
    system,
    '',
    '# Tools',
    'You act by calling tools. Each reply is one JSON object: `text` (short, may be empty) and `tool_calls`, each with `name` and `input_json` (the input as a JSON string matching the schema). Call one tool per reply unless told otherwise. Do not run shell commands or read files other than the images given; answer directly.',
    ...Object.entries(tools).map(
      ([name, def]) =>
        `\n## ${name}\n${typeof def.description === 'string' ? def.description : ''}\nInput schema: ${JSON.stringify(schemaOf(def))}`
    ),
    '',
    '# Conversation so far'
  ];
  const img = (url: string) => {
    const m = url.match(/^data:image\/([a-z+]+);base64,(.*)$/);
    if (!m) return '[image]';
    const path = join(dir, `img-${images.length + 1}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`);
    images.push({ path, data: m[2] });
    return `[image ${images.length}: ${path}]`;
  };
  for (const msg of messages) {
    const parts =
      typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : msg.content;
    const who =
      msg.role === 'assistant' ? 'YOU (assistant)' : msg.role === 'tool' ? 'TOOL RESULTS' : 'USER';
    lines.push(`\n## ${who}`);
    for (const c of parts) {
      if (c.type === 'text') lines.push(String(c.text));
      else if (c.type === 'image') lines.push(img(String(c.image)));
      else if (c.type === 'tool-call')
        lines.push(`→ called ${c.toolName} with ${JSON.stringify(c.input)}`);
      else if (c.type === 'tool-result') {
        const out = c.output as { type: string; value: unknown };
        lines.push(
          `← ${c.toolName} result: ${typeof out.value === 'string' ? out.value : JSON.stringify(out.value)}`
        );
      }
    }
  }
  lines.push('\n# Your turn\nReply with the JSON object for your next step.');
  return { prompt: lines.join('\n'), images };
}

function run(cmd: string, args: string[], cwd: string) {
  return new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    const child = execFile(
      cmd,
      args,
      { cwd, maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 },
      (err, stdout, stderr) =>
        err
          ? reject(new Error(`${err.message}\n${stderr.slice(-2000)}`))
          : resolve({ stdout, stderr })
    );
    child.stdin?.end();
  });
}

export async function cliStep(
  stage: string,
  mode: string,
  system: string,
  tools: ToolDefs,
  messages: Msg[]
) {
  const started = Date.now();
  const dir = await mkdtemp(join(tmpdir(), 'fab-step-'));
  try {
    const { prompt, images } = transcript(system, tools, messages, dir);
    await Promise.all(images.map((i) => writeFile(i.path, Buffer.from(i.data, 'base64'))));
    await writeFile(join(dir, 'schema.json'), JSON.stringify(outSchema));
    const model = process.env.FAB_CLI_MODEL;
    let raw: string;
    let tokens: number | null = null;
    let label: string;
    if (cliBackend === 'codex') {
      const args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only'];
      if (model) args.push('-m', model);
      if (process.env.FAB_CLI_EFFORT)
        args.push('-c', `model_reasoning_effort="${process.env.FAB_CLI_EFFORT}"`);
      for (const i of images) args.push('-i', i.path);
      args.push('--output-schema', join(dir, 'schema.json'), '-o', join(dir, 'out.json'), prompt);
      const { stdout } = await run(CODEX, args, dir);
      for (const line of stdout.split('\n')) {
        if (!line.includes('"turn.completed"')) continue;
        const u = JSON.parse(line).usage ?? {};
        tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0);
      }
      raw = await readFile(join(dir, 'out.json'), 'utf8');
      label = `codex:${model ?? 'default'}`;
    } else {
      const bin = process.env.FAB_CLAUDE_BIN ?? 'claude';
      const args = [
        '-p',
        prompt + '\n\nThe images are files: read each listed image path before replying.',
        '--output-format',
        'json',
        '--json-schema',
        JSON.stringify(outSchema),
        '--allowedTools',
        'Read'
      ];
      if (model) args.push('--model', model);
      const { stdout } = await run(bin, args, dir);
      const res = JSON.parse(stdout);
      if (res.is_error) throw new Error(String(res.result));
      raw = JSON.stringify(res.structured_output);
      tokens = (res.usage?.input_tokens ?? 0) + (res.usage?.output_tokens ?? 0) || null;
      label = `claude:${model ?? 'default'}`;
    }
    const out = JSON.parse(raw) as {
      text: string;
      tool_calls: { name: string; input_json: string }[];
    };
    const toolCalls = out.tool_calls.map((c, i) => ({
      toolCallId: `call_${Date.now()}_${i}`,
      toolName: c.name,
      input: JSON.parse(c.input_json) as Record<string, unknown>
    }));
    const seconds = (Date.now() - started) / 1000;
    console.log(`[${label}] ${stage} step: ${tokens ?? '?'} tokens, ${seconds.toFixed(1)} s`);
    if (process.env.FAB_STEP_LOG) {
      await appendFile(
        process.env.FAB_STEP_LOG,
        JSON.stringify({
          t: new Date().toISOString(),
          backend: label,
          stage,
          mode,
          tokens,
          seconds,
          calls: toolCalls.map((c) => c.toolName)
        }) + '\n'
      );
    }
    const content: Content[] = [];
    if (out.text) content.push({ type: 'text', text: out.text });
    for (const c of toolCalls) content.push({ type: 'tool-call', ...c });
    return {
      responseMessages: [{ role: 'assistant', content }],
      text: out.text,
      reasoning: '',
      toolCalls,
      finishReason: toolCalls.length ? 'tool-calls' : 'stop',
      cost: null
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
