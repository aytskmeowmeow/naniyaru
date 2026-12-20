import { detectOutputFormat, needsStdin } from './args';
import { formatError } from './format';
import { runCli } from './run';
import { CliError } from './types';

function readAllStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer | string): void => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    process.stdin.on('end', (): void => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', (err: Error): void => {
      reject(err);
    });
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  try {
    const stdin = needsStdin(argv, process.env) ? await readAllStdin() : undefined;
    const result = await runCli({
      argv,
      env: process.env,
      cwd: process.cwd(),
      stdin,
    });
    if (result.stdout !== '') process.stdout.write(result.stdout);
    if (result.stderr !== '') process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
  } catch (err) {
    const format = detectOutputFormat(argv, process.env);
    const cliErr =
      err instanceof CliError
        ? err
        : new CliError('DB_ERROR', err instanceof Error ? err.message : String(err));
    process.stderr.write(formatError(format, cliErr));
    process.exitCode = cliErr.exitCode;
  }
}

void main();
