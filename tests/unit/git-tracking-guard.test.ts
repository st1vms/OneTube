import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();
const TRACKED_SOURCE_DIRS = ['src', 'tests', 'website', 'scripts', 'public', 'assets', 'docs'];

describe('Git tracking & .gitignore guardrails', () => {
  it('anchors root-only ignore rules in .gitignore so nested source folders are never hidden', () => {
    const gitignoreLines = fs
      .readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    // Root-only directories/files must be anchored with a leading "/"
    expect(gitignoreLines).toContain('/models/');
    expect(gitignoreLines).toContain('/logs');
    expect(gitignoreLines).toContain('/CHANGELOG.md');

    // Unanchored rules like "models/" or "logs" silently hide src/ui/dashboard/models/ and src/ui/dashboard/logs/
    expect(gitignoreLines).not.toContain('models/');
    expect(gitignoreLines).not.toContain('models');
    expect(gitignoreLines).not.toContain('logs');
    expect(gitignoreLines).not.toContain('logs/');
    expect(gitignoreLines).not.toContain('temp');
    expect(gitignoreLines).not.toContain('out');
  });

  it('has zero git-ignored source, test, website, script, or asset files hidden from commits', () => {
    if (!fs.existsSync(path.join(ROOT_DIR, '.git'))) {
      return;
    }

    const rawOutput = execFileSync(
      'git',
      ['ls-files', '--others', '--ignored', '--exclude-from=.gitignore', '--', ...TRACKED_SOURCE_DIRS],
      { cwd: ROOT_DIR, encoding: 'utf8' }
    );

    const ignoredFiles = rawOutput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.endsWith('/.DS_Store') && line !== '.DS_Store');

    expect(
      ignoredFiles,
      'Files inside tracked project directories must not be silently ignored by .gitignore'
    ).toEqual([]);
  });
});
