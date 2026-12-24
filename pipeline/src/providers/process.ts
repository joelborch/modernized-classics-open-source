import { spawn, type ChildProcess } from 'node:child_process';

export interface Command {
  executable: string;
  args: string[];
  input: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

/** Terminate the whole detached group. The caller still waits for close before cleanup. */
export function watchCancellation(child: ChildProcess, signal: AbortSignal | undefined,
  onAbort: () => void, onFailure: (error: Error) => void) {
  let escalation: NodeJS.Timeout | undefined;
  function kill(name: NodeJS.Signals) {
    if (!child.pid) return;
    try {
      if (process.platform === 'win32') child.kill(name);
      else process.kill(-child.pid, name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') onFailure(error as Error);
    }
  }
  function terminate() {
    if (escalation) return;
    kill('SIGTERM');
    escalation = setTimeout(() => kill('SIGKILL'), 1000);
  }
  function abort() {
    onAbort();
    terminate();
  }
  function cleanup() {
    clearTimeout(escalation);
    signal?.removeEventListener('abort', abort);
  }
  child.once('error', cleanup).once('close', cleanup);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort(); // Also catch cancellation during spawn.
  return terminate;
}

/** No shell interpolation. Bound stdout and stderr together, never log provider diagnostics. */
export function runCommand({ executable, args, cwd, env, input, timeoutMs, signal, maxBytes = 8_000_000 }: Command): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Model call cancelled'));
    const child = spawn(executable, args, { cwd, env, detached: process.platform !== 'win32' });
    let output = '';
    let bytes = 0;
    let failure: Error | undefined;
    const fail = (error: Error) => { failure ??= error; };
    const terminate = watchCancellation(child, signal, () => fail(new Error('Model call cancelled')), fail);
    function stop(message: string) {
      if (failure) return;
      fail(new Error(message));
      terminate();
    }
    const timer = setTimeout(() => stop(`Model call timed out after ${timeoutMs}ms`), timeoutMs);
    function count(data: string | Buffer) {
      bytes += Buffer.byteLength(data);
      if (bytes > maxBytes) stop('Model output exceeded byte limit');
    }
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      count(data);
      if (!failure) output += data;
    });
    child.stderr.on('data', count);
    child.stdin.on('error', () => stop('Model CLI closed its input stream'));
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(`Could not start model CLI (${error.code ?? 'unknown error'}). Check the executable and local login.`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`Model CLI exited with status ${code}; check its local installation and authentication.`));
      else resolve(output);
    });
    child.stdin.end(input);
  });
}
