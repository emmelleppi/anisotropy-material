#!/usr/bin/env node
/**
 * Thin wrapper invoking Forge's headless WebGPU CLI (`forge-cli.mjs`).
 * Resolves `FORGE_CLI_PATH`, sibling `../forge/scripts/forge-cli.mjs`, or default local path.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SIBLING_FORGE_CLI = resolve(__dirname, '../../forge/scripts/forge-cli.mjs');
const DEFAULT_FORGE_CLI =
  '/Users/marcoludovicoperego/Documents/personal projects/forge/scripts/forge-cli.mjs';

const cliPath = process.env.FORGE_CLI_PATH
  ? resolve(process.env.FORGE_CLI_PATH)
  : existsSync(SIBLING_FORGE_CLI)
    ? SIBLING_FORGE_CLI
    : DEFAULT_FORGE_CLI;

if (!existsSync(cliPath)) {
  console.error(
    `[forge-bake] Forge CLI not found at "${cliPath}".\n` +
      'Set FORGE_CLI_PATH=/path/to/forge/scripts/forge-cli.mjs and retry.'
  );
  process.exit(1);
}

const rawArgs = process.argv.slice(2);
const args = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

const child = spawn(process.execPath, [cliPath, ...args], {
  stdio: 'inherit',
  cwd: process.cwd(),
  env: process.env,
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
