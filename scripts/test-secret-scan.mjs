// secret-scan 历史扫描回归：以 ++ 开头的新增行、以及只在合并提交冲突解决里出现的凭证。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scanner = fileURLToPath(new URL('./scan-secrets.mjs', import.meta.url));
// 运行时拼接假凭证，避免测试文件自己命中扫描规则。
const fakeSecret = 'sk-' + 'A'.repeat(24);
const dangerousLine = '++apiKey = "' + fakeSecret + '";\n';
const flush = () => new Promise(resolve => setImmediate(resolve));

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function initRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), 'dsh-secret-scan-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'fixture');
  git(repo, 'config', 'user.email', 'fixture@example.invalid');
  return repo;
}

function commitFile(repo, path, content, message) {
  writeFileSync(join(repo, path), content);
  git(repo, 'add', '--', path);
  git(repo, 'commit', '-m', message);
}

function scan(repo, flag) {
  const args = flag ? [scanner, flag] : [scanner];
  return spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8' });
}

test('历史扫描保留以 ++ 开头的新增行，并能在文件删除后继续发现它', t => {
  const repo = initRepo(t);
  commitFile(repo, 'base.txt', 'base\n', 'base');
  commitFile(repo, 'probe.txt', dangerousLine, 'add dangerous line');
  let result = scan(repo, '--history');
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /通用凭证字段|OpenAI/);

  unlinkSync(join(repo, 'probe.txt'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'remove probe');
  result = scan(repo, '--history');
  assert.notEqual(result.status, 0, '删除文件后历史扫描仍应命中');
  assert.match(result.stdout, /probe\.txt/);
  assert.equal(scan(repo, undefined).status, 0, '工作区已经没有凭证');
});

test('历史扫描包含合并提交（--diff-merges=first-parent）', async t => {
  const repo = initRepo(t);
  commitFile(repo, 'base.txt', 'base\n', 'base');
  git(repo, 'checkout', '-b', 'feature');
  commitFile(repo, 'feature.txt', 'feature\n', 'feature');
  git(repo, 'checkout', 'main');
  commitFile(repo, 'main.txt', 'main\n', 'main');
  git(repo, 'merge', '--no-ff', 'feature', '-m', 'merge feature');

  // 修改冲突解决/合并结果本身，再 amend 进 merge commit：凭证只在合并提交里新增。
  writeFileSync(join(repo, 'merge-only.txt'), dangerousLine);
  git(repo, 'add', 'merge-only.txt');
  git(repo, 'commit', '--amend', '--no-edit');
  unlinkSync(join(repo, 'merge-only.txt'));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-m', 'remove merge-only file');
  await flush();

  const result = scan(repo, '--history');
  assert.notEqual(result.status, 0, '只在合并提交里出现的凭证也必须命中');
  assert.match(result.stdout, /merge-only\.txt/);
});
