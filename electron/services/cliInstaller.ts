import type { AgentTool, ToolInstallInfo } from '../../src/shared/types';
import { psQuote, shQuote } from './platform';

/**
 * The vendors' own installers for the agent CLIs. Vice only runs one after the user agreed, in a
 * visible terminal tab, and the commands are fixed here: a caller picks a tool, never a URL.
 */
interface CliSource {
  label: string;
  vendor: string;
  /** Program the installer puts on the machine. */
  command: string;
  sh: string;
  ps1: string;
  docs: string;
}

export const CLI_SOURCES: Record<AgentTool, CliSource> = {
  claude: {
    label: 'Claude Code',
    vendor: 'Anthropic',
    command: 'claude',
    sh: 'https://claude.ai/install.sh',
    ps1: 'https://claude.ai/install.ps1',
    docs: 'https://code.claude.com/docs/en/setup',
  },
  codex: {
    label: 'OpenAI Codex',
    vendor: 'OpenAI',
    command: 'codex',
    sh: 'https://chatgpt.com/codex/install.sh',
    ps1: 'https://chatgpt.com/codex/install.ps1',
    docs: 'https://developers.openai.com/codex/cli',
  },
  agy: {
    label: 'Antigravity CLI (Gemini)',
    vendor: 'Google',
    command: 'agy',
    sh: 'https://antigravity.google/cli/install.sh',
    ps1: 'https://antigravity.google/cli/install.ps1',
    docs: 'https://antigravity.google/docs/cli',
  },
};

export function isAgentTool(v: unknown): v is AgentTool {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(CLI_SOURCES, v);
}

/** What to show the user before installing. `configured`: the command set in Settings. */
export function installInfo(tool: AgentTool, found: boolean, configured: string, platform = process.platform): ToolInstallInfo {
  const src = CLI_SOURCES[tool];
  const url = platform === 'win32' ? src.ps1 : src.sh;
  return {
    tool,
    found,
    label: src.label,
    vendor: src.vendor,
    url,
    docs: src.docs,
    // A custom command in Settings would still be missing after the install
    customCommand: configured && configured !== src.command ? configured : undefined,
  };
}

/** Program and arguments that download and run the vendor's installer; exit code 0 = installed. */
export function installSpawn(
  tool: AgentTool,
  powershell: string,
  platform = process.platform
): { file: string; args: string[] } {
  const src = CLI_SOURCES[tool];
  if (platform === 'win32') {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
      `Write-Host ${psQuote(`Installing ${src.label} from ${src.ps1}`)} -ForegroundColor Cyan`,
      `Invoke-RestMethod ${psQuote(src.ps1)} | Invoke-Expression`,
    ].join('; ');
    return { file: powershell, args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script] };
  }
  // Saved to a file first: a broken download never runs half a script, and prompts can read the tab
  const url = shQuote(src.sh);
  const script = [
    'set -e',
    `echo ${shQuote(`Installing ${src.label} from ${src.sh}`)}`,
    'f=$(mktemp)',
    `trap 'rm -f "$f"' EXIT`,
    `if command -v curl >/dev/null 2>&1; then curl -fsSL ${url} -o "$f"`,
    `elif command -v wget >/dev/null 2>&1; then wget -qO "$f" ${url}`,
    `else echo 'curl or wget is needed to download it.' >&2; exit 1; fi`,
    'if command -v bash >/dev/null 2>&1; then bash "$f"; else sh "$f"; fi',
  ].join('\n');
  return { file: '/bin/sh', args: ['-c', script] };
}
