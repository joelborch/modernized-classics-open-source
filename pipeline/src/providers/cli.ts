import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCommand, type Command } from './process.js';
import { type Request, type Result, RefusalError } from './types.js';

const providers = ['claude', 'codex', 'agy', 'custom'] as const;
type Provider = typeof providers[number];
export type ProviderConfig = Pick<Command, 'executable' | 'args' | 'timeoutMs'> & { provider: Provider; model: string };
export function providerConfig(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  const requested = env.MODERNIZE_PROVIDER ?? 'claude';
  const provider = requested === 'gemini' ? 'agy' : providers.find(name => name === requested);
  if (!provider) throw new Error('Unknown MODERNIZE_PROVIDER');
  const model = env.MODERNIZE_MODEL ?? (provider === 'claude' ? 'opus' : '');
  if (!model.trim()) throw new Error('Set MODERNIZE_MODEL explicitly for this provider');
  const executable = env.MODERNIZE_CLI ?? (provider === 'custom' ? '' : provider);
  if (!executable) throw new Error('Set MODERNIZE_CLI for the custom provider');
  let args: unknown;
  try { args = JSON.parse(env.MODERNIZE_CLI_ARGS ?? '[]'); } catch { throw new Error('MODERNIZE_CLI_ARGS must be a JSON array'); }
  if (!Array.isArray(args) || !args.every(x => typeof x === 'string')) throw new Error('MODERNIZE_CLI_ARGS must contain only strings');
  if (provider !== 'custom' && args.length) throw new Error('Extra CLI arguments are supported only by the custom adapter');
  const timeoutMs = Number(env.MODERNIZE_TIMEOUT_MS ?? 300_000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('MODERNIZE_TIMEOUT_MS must be a positive integer');
  return { provider, model, args, timeoutMs, executable: /[\\/]/.test(executable) ? path.resolve(executable) : executable };
}
const metric = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
function object(text: string) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Never include model output in diagnostics. */ }
  throw new Error('Model CLI returned an invalid JSON envelope');
}

function usage(input: unknown, output: unknown, cacheRead: unknown, usd?: unknown) {
  return { input: metric(input), output: metric(output), cacheRead: metric(cacheRead), usd: metric(usd) };
}

export function parseResult(provider: Provider, output: string): Result {
  if (provider === 'codex' || provider === 'agy') {
    const events = output.trim().split('\n').filter(Boolean).map(object).reverse();
    if (provider === 'codex') {
      if (events.some(e => e.type === 'turn.failed' || e.type === 'error')) throw new Error('Codex reported a failed turn');
      const completed = events.find(e => e.type === 'turn.completed');
      if (!completed) throw new Error('Codex output has no completed turn');
      const message = events.find(e => e.type === 'item.completed' && e.item?.type === 'agent_message');
      const u = completed.usage;
      return { text: message?.item.text ?? '', usage: usage(u?.input_tokens, u?.output_tokens, u?.cached_input_tokens) };
    }
    const result = events.find(e => e.event === 'result')?.result;
    if (!result) throw new Error('AGY output has no completed result');
    if (result.status !== 'SUCCESS' || result.error) throw new Error('AGY reported a failed model call');
    const u = result.usage;
    return { text: result.response ?? '', data: result.structured_output,
      usage: usage(u?.input_tokens, u?.output_tokens, u?.cache_read_tokens) };
  }
  const result = object(output);
  if (result.refusal || result.stop_reason === 'refusal') throw new RefusalError('Model declined the request');
  if (result.error || result.is_error) throw new Error(`${provider} reported a failed model call`);
  const u = result.usage;
  if (provider === 'claude') return { text: result.result ?? '', data: result.structured_output,
    usage: usage(u?.input_tokens, u?.output_tokens, u?.cache_read_input_tokens, result.total_cost_usd) };
  if (result.protocol !== 1) throw new Error('Custom CLI response must declare protocol: 1');
  return { text: result.text ?? '', data: result.data, usage: usage(u?.input, u?.output, u?.cacheRead, u?.usd) };
}

export async function complete({ system, user, effort, jsonSchema, signal }: Request, config = providerConfig()): Promise<Result> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'modernize-model-'));
  try {
    const { provider, model, executable, timeoutMs } = config;
    const env = { ...process.env };
    let args = config.args, input = user;
    const schema = JSON.stringify(jsonSchema);
    const schemaArgs = schema ? ['--json-schema', schema] : [];
    const instruction = schema ? `Return JSON conforming to this schema: ${schema}\n` : '';
    const combined = `${system}\n\nRespond only with the requested output; do not use tools.\n${instruction}\n${user}`;
    if (provider === 'claude') {
      args = ['-p', '--output-format', 'json', '--model', model, '--effort', effort,
        '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--system-prompt', system, ...schemaArgs];
    } else if (provider === 'codex') {
      args = ['exec', '--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
        '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-c', 'features.shell_tool=false',
        '--model', model, '-c', `model_reasoning_effort=${JSON.stringify(effort)}`];
      if (schema) {
        const file = path.join(cwd, 'schema.json');
        await fs.writeFile(file, schema);
        args.push('--output-schema', file);
      }
      args.push('-'); input = combined;
    } else if (provider === 'agy') {
      if (!['low', 'medium', 'high'].includes(effort)) throw new Error('AGY effort must be low, medium, or high');
      args = ['--input-format', 'stream-json', '--output-format', 'stream-json',
        '--model', model, '--effort', effort, '--sandbox', '--disable-slash-commands', ...schemaArgs];
      input = JSON.stringify({ event: 'user', message: { role: 'user', content: combined } }) + '\n';
    } else {
      input = JSON.stringify({ protocol: 1, model, system, prompt: user, effort, schema: jsonSchema ?? null }) + '\n';
    }
    const output = await runCommand({ executable, args, input, cwd, env, timeoutMs, signal });
    const result = parseResult(provider, output);
    if (typeof result.text !== 'string') throw new Error('Model text response must be a string');
    return result;
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
}
