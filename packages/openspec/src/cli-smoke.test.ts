import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

describe('aidevos CLI', () => {
  it('prints help for all supported subcommands', async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const script = path.resolve(here, '../../../scripts/aidevos-cli.mjs');
    const { stdout, stderr } = await execFileAsync(process.execPath, [script, '--help']);

    expect(stderr).toBe('');
    expect(stdout).toContain('aidevos lint');
    expect(stdout).toContain('aidevos sync');
    expect(stdout).toContain('aidevos intakes <projectId>');
    expect(stdout).toContain('aidevos dispatch');
    expect(stdout).toContain('aidevos watch');
    expect(stdout).toContain('aidevos status');
    expect(stdout).toContain('aidevos logs');
    expect(stdout).toContain('aidevos compile-issue');
  });

  it('rejects intakes without a project identifier', async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const script = path.resolve(here, '../../../scripts/aidevos-cli.mjs');

    await expect(execFileAsync(process.execPath, [script, 'intakes'])).rejects.toMatchObject({
      code: 2,
      stdout: '',
      stderr: 'Usage: aidevos intakes <projectId>\n',
    });
  });
});
