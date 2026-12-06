/**
 * failure.test.mjs — 失败路径：上游全挂时必须保留旧产物且退出码非 0。
 *
 * 用 127.0.0.1 上必然拒绝连接的端口当「死源」，不依赖外网。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { run } from '../src/index.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = resolve(ROOT, 'src/index.mjs');
const FIXTURE = resolve(ROOT, 'test/fixtures/ipv6.m3u');
const DEAD_SOURCES = 'http://127.0.0.1:1/x.m3u,http://127.0.0.1:2/y.m3u';

test('上游全挂：退出码非 0，且已有 dist 不被覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ppp-fan-fail-'));
  try {
    const dist = join(dir, 'dist/tv.json');
    mkdirSync(dirname(dist), { recursive: true });
    const sentinel = '{"ppp":"0.2","sentinel":true}\n';
    writeFileSync(dist, sentinel, 'utf8');

    const res = spawnSync(
      process.execPath,
      [INDEX, '--out', dist, '--sources', DEAD_SOURCES, '--timeout', '3000'],
      { cwd: ROOT, encoding: 'utf8', timeout: 60000 },
    );

    assert.notEqual(res.status, 0, `期望非 0 退出码，实际 ${res.status}\nstdout:${res.stdout}\nstderr:${res.stderr}`);
    assert.ok(existsSync(dist), '产物文件被删除了');
    assert.equal(readFileSync(dist, 'utf8'), sentinel, '上游全挂时产物被覆盖了');
    assert.match(`${res.stderr}${res.stdout}`, /失败|保留/, '应打印失败与保留说明');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('上游全挂时 run() 抛错且不写盘', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ppp-fan-fail2-'));
  try {
    const dist = join(dir, 'tv.json');
    writeFileSync(dist, 'OLD', 'utf8');
    await assert.rejects(
      () => run(['--out', dist, '--sources', DEAD_SOURCES, '--timeout', '3000']),
      /所有上游源均失败/,
    );
    assert.equal(readFileSync(dist, 'utf8'), 'OLD');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('解析结果为空时拒绝写盘（不用空列表覆盖产物）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ppp-fan-empty-'));
  try {
    const dist = join(dir, 'tv.json');
    writeFileSync(dist, 'OLD', 'utf8');
    const empty = join(dir, 'empty.m3u');
    writeFileSync(empty, '#EXTM3U\n', 'utf8');
    await assert.rejects(() => run(['--input', empty, '--out', dist]), /解析结果为空/);
    assert.equal(readFileSync(dist, 'utf8'), 'OLD');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('离线从 fixture 构建成功并写盘', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ppp-fan-ok-'));
  try {
    const dist = join(dir, 'tv.json');
    const { doc } = await run(['--input', FIXTURE, '--out', dist]);
    assert.equal(doc.items.length, 82);
    const onDisk = JSON.parse(readFileSync(dist, 'utf8'));
    assert.equal(onDisk.items.length, 82);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
