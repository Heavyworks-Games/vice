/**
 * Vice Agent, headless: one task on the Claude Agent SDK, for modules (Crew helpers) to run.
 *
 * Modules get the command line from vice.agents.claudeSdk(): the user's node.exe, this script and
 * an env with the Agent SDK profile's API key, so the usage bills as Agent SDK usage.
 *
 * The prompt is read from stdin. Every SDK message is written to stdout as one JSON line (the
 * Agent SDK's own message shapes; the last is { type: 'result', ... }). A failure before the SDK
 * runs is { type: 'vice_error', message }. Exit code 0 when the result is not an error.
 *
 * Arguments:
 *   --model <name>            model id or alias (opus, sonnet, haiku)
 *   --effort <level>          low | medium | high | xhigh | max
 *   --json-schema <file>      final answer must follow this JSON schema (result.structured_output)
 *   --max-turns <n>
 *   --permission-mode <mode>  default acceptEdits: file edits inside the working folder and every
 *                             tool run without asking; edits outside it are refused
 *   --dangerously-skip-permissions   no checks at all
 *   --persist                 keep the session file (default: not saved, not resumable)
 */
import fs from 'node:fs';
import { query, type CanUseTool, type EffortLevel, type Options, type PermissionMode } from '@anthropic-ai/claude-agent-sdk';

const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODES: PermissionMode[] = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'];

const emit = (obj: unknown) => process.stdout.write(`${JSON.stringify(obj)}\n`);

function fail(message: string): never {
  emit({ type: 'vice_error', message });
  process.exit(1);
}

function parseArgs(argv: string[]) {
  const a: { model?: string; effort?: EffortLevel; schema?: string; maxTurns?: number; mode: PermissionMode; persist: boolean } = {
    mode: 'acceptEdits',
    persist: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const next = () => argv[++i] ?? '';
    if (v === '--model') a.model = next();
    else if (v === '--effort') {
      const e = next() as EffortLevel;
      if (EFFORTS.includes(e)) a.effort = e;
    } else if (v === '--json-schema') a.schema = next();
    else if (v === '--max-turns') {
      const n = Number(next());
      if (Number.isFinite(n) && n > 0) a.maxTurns = Math.floor(n);
    } else if (v === '--permission-mode') {
      const m = next() as PermissionMode;
      if (MODES.includes(m)) a.mode = m;
    } else if (v === '--dangerously-skip-permissions') a.mode = 'bypassPermissions';
    else if (v === '--persist') a.persist = true;
  }
  return a;
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (data += d));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

// Nobody is there to answer: everything runs, except file access the SDK flags as outside the
// working folder.
const canUseTool: CanUseTool = async (toolName, input, opts) => {
  if (opts.blockedPath) {
    return { behavior: 'deny', message: `${toolName} on ${opts.blockedPath} is outside the working folder; stay inside it.` };
  }
  return { behavior: 'allow', updatedInput: input };
};

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const exe = process.env.VICE_CLAUDE_EXE;
  delete process.env.ELECTRON_RUN_AS_NODE;
  delete process.env.VICE_CLAUDE_EXE;

  const prompt = (await readStdin()).trim();
  if (!prompt) fail('No prompt: write the task to stdin.');

  const options: Options = {
    cwd: process.cwd(),
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    // The project's CLAUDE.md and settings; not the user's own hooks and MCP servers (a helper
    // starts faster and does not fire the user's session hooks)
    settingSources: ['project', 'local'],
    persistSession: args.persist,
    permissionMode: args.mode,
    canUseTool,
    // a question to the user would wait forever
    disallowedTools: ['AskUserQuestion'],
    env: { ...process.env },
  };
  if (args.mode === 'bypassPermissions') options.allowDangerouslySkipPermissions = true;
  if (args.model) options.model = args.model;
  if (args.effort) options.effort = args.effort;
  if (args.maxTurns) options.maxTurns = args.maxTurns;
  if (args.schema) {
    let schema: unknown;
    try {
      schema = JSON.parse(fs.readFileSync(args.schema, 'utf8'));
    } catch (err) {
      fail(`Could not read the JSON schema ${args.schema}: ${(err as Error).message}`);
    }
    options.outputFormat = { type: 'json_schema', schema: schema as Record<string, unknown> };
  }
  if (exe && fs.existsSync(exe)) {
    options.pathToClaudeCodeExecutable = exe;
    if (/\.(c|m)?js$/i.test(exe)) options.executable = 'node';
  }

  let isError = true;
  for await (const msg of query({ prompt, options })) {
    if (msg.type === 'stream_event') continue;
    emit(msg);
    if (msg.type === 'result') isError = msg.is_error;
  }
  process.exit(isError ? 1 : 0);
}

main().catch((err) => fail((err as Error).message || String(err)));
