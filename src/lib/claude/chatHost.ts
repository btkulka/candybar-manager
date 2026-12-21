// ============================================================
// Ask Claude: the chat drawer, on @btkulka/claude-kit. Each chat is a
// standing Claude Code session (the Agent SDK) with asks before
// changes, modes, models, images, several chats and past chats.
//
// It runs the person's own Claude Code install (the same binary the
// Claude jobs use, found by findClaudeBinary), never the SDK's bundled
// one: electron-builder.yml leaves those out of the .dmg. A token saved
// in Settings → Claude and the login shell's PATH reach it the way they
// reach the jobs (buildClaudeEnv).
//
// Chats work in the profile's claude-scratch folder, so no repo's
// CLAUDE.md loads into them, with the library and intake folders added
// and Track Lab's own MCP server and skills plugin. The read-only tools
// are allowed up front; anything else asks.
// ============================================================

import fs from 'fs';
import path from 'path';
import type { BrowserWindow as BrowserWindowType, Dialog, App, IpcMain, nativeImage as NativeImageStatic } from 'electron';
import { codexAgent } from '@btkulka/chatgpt-kit';
import { selectedBenhausAi } from '@btkulka/benhaus-client';
import { ChatHost } from '@btkulka/claude-kit/host';
import { attachIpc, nativeImageTools } from '@btkulka/claude-kit/electron/main';
import type { IpcHandler } from '../ipcOps';
import type { ClaudeProfile } from '../../types';
import { buildClaudeEnv, findClaudeBinary, loginShellPath } from './claudeCode';
import { CHAT_SYSTEM_PROMPT } from './prompts';
import { profilePrompt } from './userProfile';
import { appMcpServer, READ_TOOLS, trackLabSkills } from '../jobQueue/jobs/claude';
import { createScopedLogger } from '../logger';

const log = createScopedLogger('ClaudeChat');

/** What Settings → Claude says, read at startup and after every config write. */
export type ChatSettings = {
  oauthToken: string;
  model: string;
  profile: ClaudeProfile | null;
  libraryRoot: string;
  organizeSourceDir: string;
};

export type ChatHostDeps = {
  appRoot: string;
  /** The profile's data folder: the chats and their images live under it. */
  dataDir: string;
  version: string;
  storeBridgePath?: string;
  runtimeDir?: string;
  scratchDir: string;
  readSettings: () => Promise<ChatSettings>;
  /** ipcOps.handle: recorded, and reachable from the web app's pages. */
  handle: (channel: string, fn: IpcHandler) => void;
  /** What every window and web page is told. */
  send: (channel: string, payload: unknown) => void;
  electron: { BrowserWindow: typeof BrowserWindowType; dialog: Dialog; app: App; nativeImage: typeof NativeImageStatic };
};

/** Built-in tools a chat may use without asking. */
const ALLOWED_BUILT_INS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Skill'];

let host: ChatHost | null = null;
let settings: ChatSettings | null = null;
let binary: string | null = null;
let shellPath: string[] = [];

/** Read Settings → Claude and look for Claude Code again (a sign-in, a new install, a token). */
export async function refreshChatSettings(deps: Pick<ChatHostDeps, 'readSettings'>): Promise<void> {
  try {
    settings = await deps.readSettings();
  } catch (err) {
    log.warn('Could not read Claude settings:', err);
  }
  [binary, shellPath] = await Promise.all([findClaudeBinary().catch(() => null), loginShellPath().catch(() => [])]);
}

export function startChatHost(deps: ChatHostDeps): ChatHost {
  if (host) return host;
  void refreshChatSettings(deps);
  const skills = trackLabSkills(deps);
  const mcp = appMcpServer(deps);
  const existing = (...dirs: string[]) => dirs.filter((d) => d && fs.existsSync(d));

  host = new ChatHost({
    agents: [codexAgent({ instructions: CHAT_SYSTEM_PROMPT })],
    preferredAgent: selectedBenhausAi,
    sdk: () => import('@anthropic-ai/claude-agent-sdk'),
    dataDir: path.join(deps.dataDir, 'claude-chat'),
    app: `track-lab/${deps.version}`,
    folder: deps.scratchDir,
    lockFolder: true,
    terminal: false,
    modes: ['default', 'acceptEdits', 'plan'],
    // Settings' Model is every chat's default; left on Default, Sonnet (as the jobs).
    model: () => settings?.model || 'sonnet',
    systemPrompt: () => [CHAT_SYSTEM_PROMPT, profilePrompt(settings?.profile)].filter(Boolean).join('\n\n'),
    intro: 'Claude checks what you already have in Rekordbox, looks tracks up on Beatport and Qobuz, and reads a file\'s track info. Anything that changes things asks you first.',
    mcpServers: mcp ? { 'candybar-audio-tools': mcp } : undefined,
    imageTools: nativeImageTools(deps.electron.nativeImage),
    queryOptions: () => ({
      // A Windows npm install's claude.cmd can't be spawned directly; there (a dev checkout) the SDK's own binary runs.
      ...(binary && !binary.endsWith('.cmd') ? { pathToClaudeCodeExecutable: binary } : {}),
      allowedTools: [...ALLOWED_BUILT_INS, ...READ_TOOLS],
      additionalDirectories: existing(settings?.libraryRoot ?? '', settings?.organizeSourceDir ?? ''),
      ...(skills ? { plugins: skills.pluginDirs.map((p) => ({ type: 'local', path: p })) } : {}),
    }),
    env: (base) => buildClaudeEnv(base, {
      oauthToken: settings?.oauthToken || undefined,
      // The binary's own folder first: an npm or nvm install runs on the node beside it.
      pathDirs: [...(binary ? [path.dirname(binary)] : []), ...shellPath],
      fallbackPathDirs: skills?.fallbackPathDirs,
      extra: skills?.env,
    }),
  });

  attachIpc(host, {
    // Through ipcOps, so the web app's pages reach the chat too. ipcOps has no removeHandler; the chat lives as long as the app.
    ipcMain: { handle: (channel: string, fn: IpcHandler) => deps.handle(channel, fn), removeHandler: () => {} } as unknown as IpcMain,
    send: deps.send,
    BrowserWindow: deps.electron.BrowserWindow,
    dialog: deps.electron.dialog,
    app: deps.electron.app,
  });
  return host;
}

export function endChatHost(): void {
  host?.end();
}
