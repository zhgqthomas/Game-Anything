import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCommand, renderHelp } from '../lib/command-meta.mjs';
import { loadEnv } from '../lib/env.mjs';
import { exportDouyinCard } from '../lib/export-douyin-card.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const GA = path.join(HERE, '..', 'ga.mjs');
const STANDALONE = path.join(HERE, '..', 'lib', 'export-douyin-card.mjs');
const HAS_DEPS = existsSync(path.join(REPO, 'node_modules', 'sharp'));

function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ga-export-dy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('ga export douyin-card standalone bridge matches headless ga env determinism for games/hanzi', async (t) => {
  const outDir = path.join(scratch(t), 'hanzi-stage');
  const gameDir = path.join(REPO, 'games', 'hanzi');
  const report = exportDouyinCard(gameDir, { out: outDir });
  assert.equal(report.ok, true);
  assert.equal(report.mode, 'standalone');
  assert.equal(report.meta.id, 'hanzi');
  assert.equal(report.meta.title, '拼出个字');
  assert.equal(report.preflight.compliance.riskLevel, 'low');
  assert.equal(report.preflight.hasZhCN, true);

  for (const term of [...report.douyinMetadata.searchAlias, ...report.douyinMetadata.searchTag]) {
    assert.match(term, /^[\u4e00-\u9fff]{2,10}$/, `invalid Douyin search term: ${term}`);
    assert.notEqual(term, report.douyinMetadata.appName);
  }

  const bridgePath = path.join(outDir, 'ga-game.js');
  assert.ok(existsSync(bridgePath));
  assert.ok(existsSync(path.join(outDir, 'ga-game.d.ts')));
  assert.ok(existsSync(path.join(outDir, 'douyin-card-manifest.json')));

  const bridge = await import(pathToFileURL(bridgePath).href);
  const session = bridge.createGaSession(42);
  const env = await loadEnv(gameDir);
  t.after(() => env.close());
  env.api.reset(42);

  assert.deepEqual(session.state(), env.api.state());
  assert.deepEqual(session.legalActions(), env.api.legalActions());

  for (let i = 0; i < 6; i++) {
    const actions = session.legalActions();
    if (!actions.length) break;
    const pick = actions[i % actions.length];
    assert.equal(session.step(pick.id), env.api.step(pick.id));
    assert.deepEqual(session.state(), env.api.state());
  }
});

test('ga export douyin-card flags restricted medical compliance risk on games/triage', (t) => {
  const outDir = path.join(scratch(t), 'triage-stage');
  const report = exportDouyinCard(path.join(REPO, 'games', 'triage'), { out: outDir });
  assert.equal(report.preflight.compliance.riskLevel, 'high');
  assert.ok(report.preflight.compliance.hits.some((h) => h.code === 'medical'));
});

test('ga export douyin-card --into injects opencard/src, src, and server/src without touching protected scripts', (t) => {
  const cardDir = path.join(scratch(t), 'card-repo');
  mkdirSync(path.join(cardDir, 'opencard', 'src'), { recursive: true });
  mkdirSync(path.join(cardDir, 'src'), { recursive: true });
  mkdirSync(path.join(cardDir, 'server', 'src'), { recursive: true });
  mkdirSync(path.join(cardDir, 'scripts'), { recursive: true });
  const sentinel = '// protected verify script\n';
  writeFileSync(path.join(cardDir, 'scripts', 'verify.mjs'), sentinel);

  const report = exportDouyinCard(path.join(REPO, 'games', 'hanzi'), { into: cardDir });
  assert.equal(report.mode, 'into-card-repo');
  assert.ok(existsSync(path.join(cardDir, 'opencard', 'src', 'lib', 'ga-game.js')));
  assert.ok(existsSync(path.join(cardDir, 'opencard', 'src', 'lib', 'ga-game.d.ts')));
  assert.ok(existsSync(path.join(cardDir, 'src', 'lib', 'ga-game.js')));
  assert.ok(existsSync(path.join(cardDir, 'src', 'lib', 'ga-game.d.ts')));
  assert.ok(existsSync(path.join(cardDir, 'server', 'src', 'card-data', 'ga-meta.ts')));
  assert.equal(readFileSync(path.join(cardDir, 'scripts', 'verify.mjs'), 'utf8'), sentinel);
});

test('command metadata & CLI entrypoints parse export douyin-card and reject invalid --into dir', (t) => {
  const parsed = readCommand(['export', 'douyin-card', 'games/hanzi', '--out', '/tmp/x', '--json']);
  assert.deepEqual(parsed.args._, ['export', 'douyin-card', 'games/hanzi']);
  assert.equal(parsed.args.out, '/tmp/x');
  assert.equal(parsed.args.json, true);
  assert.match(renderHelp('export'), /douyin-card/);

  const help = spawnSync(process.execPath, [STANDALONE, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /ga export douyin-card <game-dir>/);

  const emptyDir = path.join(scratch(t), 'not-a-card');
  mkdirSync(emptyDir, { recursive: true });
  const bad = spawnSync(process.execPath, [STANDALONE, path.join(REPO, 'games', 'hanzi'), '--into', emptyDir], {
    encoding: 'utf8',
  });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /interest-card-cli pull/);

  if (HAS_DEPS) {
    const cliHelp = spawnSync(process.execPath, [GA, 'export', 'douyin-card', '--help'], { encoding: 'utf8' });
    assert.equal(cliHelp.status, 0, cliHelp.stderr);
    assert.match(cliHelp.stdout, /ga export douyin-card <game-dir>/);
  }
});
