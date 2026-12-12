'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { JsonStore } = require('../src/storage/json-store');
const { ConfigRepo, maskCredential, normalizeEndpoint } = require('../src/storage/repos');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'weknora-store-'));
}

test('原子写：文件权限 0600、目录 0700、读回内容一致', async () => {
  const dir = tmpDir();
  const store = new JsonStore(dir);
  await store.writeJson('config.json', { schemaVersion: 1, hello: '世界' });

  const file = path.join(dir, 'config.json');
  const stat = fs.statSync(file);
  assert.strictEqual(stat.mode & 0o777, 0o600, '数据文件必须是 0600');
  const dirStat = fs.statSync(dir);
  assert.strictEqual(dirStat.mode & 0o777, 0o700, '数据目录必须是 0700');
  assert.strictEqual((await store.readJson('config.json', null)).hello, '世界');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('并发写同一文件：串行队列保证 JSON 始终可解析', async () => {
  const dir = tmpDir();
  const store = new JsonStore(dir);
  const writes = [];
  for (let i = 0; i < 20; i += 1) {
    writes.push(store.writeJson('documents.json', Array.from({ length: i + 1 }, (_, idx) => ({ id: `doc_${idx}` }))));
  }
  await Promise.all(writes);
  const raw = fs.readFileSync(path.join(dir, 'documents.json'), 'utf8');
  const parsed = JSON.parse(raw);
  assert.strictEqual(parsed.length, 20);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('JSONL 追加：只追加、行数递增、可逐行解析', async () => {
  const dir = tmpDir();
  const store = new JsonStore(dir);
  await store.appendJsonl('audit.jsonl', { id: 'a1', action: 'x' });
  await store.appendJsonl('audit.jsonl', { id: 'a2', action: 'y' });
  const rows = await store.readJsonl('audit.jsonl');
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[1].id, 'a2');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('凭据只回掩码：读取视图不含明文 key', async () => {
  const dir = tmpDir();
  const store = new JsonStore(dir);
  const repo = new ConfigRepo(store, {});
  await repo.load();
  await repo.save({ credential: 'sk-super-secret-abcd1234', endpoint: 'http://10.0.0.5:8080', mode: 'real' });

  const view = repo.view();
  const serialized = JSON.stringify(view);
  assert.ok(!serialized.includes('sk-super-secret-abcd1234'), '读接口不得返回明文凭据');
  assert.strictEqual(view.credentialMasked, maskCredential('sk-super-secret-abcd1234'));
  assert.ok(view.credentialMasked.startsWith('••••'));
  assert.ok(view.credentialMasked.endsWith('1234'));
  assert.strictEqual(view.credentialSource, 'file');
  assert.strictEqual(view.configured, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('环境变量优先于配置文件，且 mock 为默认可演示模式', async () => {
  const dir = tmpDir();
  const store = new JsonStore(dir);
  const repo = new ConfigRepo(store, {});
  await repo.load();
  await repo.save({ endpoint: 'http://file-endpoint:8080', mode: 'real' });

  const envRepo = new ConfigRepo(store, {
    WEKNORA_ENDPOINT: 'http://env-endpoint:9090',
    WEKNORA_API_KEY: 'env-key-0001',
    WEKNORA_MODE: 'mock',
  });
  const cfg = await envRepo.load();
  assert.strictEqual(cfg.endpoint, 'http://env-endpoint:9090');
  assert.strictEqual(cfg.mode, 'mock');
  assert.strictEqual(envRepo.view().credentialSource, 'env');
  assert.ok(!JSON.stringify(envRepo.view()).includes('env-key-0001'));

  const fresh = new ConfigRepo(new JsonStore(tmpDir()), {});
  const defaults = await fresh.load();
  assert.strictEqual(defaults.mode, 'mock', '默认应为 mock（任务书/ C-01）');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('数据目录隔离：两个 store 互不影响', async () => {
  const a = new JsonStore(tmpDir());
  const b = new JsonStore(tmpDir());
  await a.writeJson('kbs.json', { one: true });
  await b.writeJson('kbs.json', { two: true });
  assert.deepStrictEqual(await a.readJson('kbs.json', null), { one: true });
  assert.deepStrictEqual(await b.readJson('kbs.json', null), { two: true });
});

test('地址规范化：拒绝无协议/含空格，去重 /api/v1', () => {
  assert.strictEqual(normalizeEndpoint('localhost:8080').ok, false);
  assert.strictEqual(normalizeEndpoint('http://a b:8080').ok, false);
  assert.strictEqual(normalizeEndpoint('').ok, false);
  const ok = normalizeEndpoint('http://192.168.1.10:8080/api/v1/');
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(ok.endpoint, 'http://192.168.1.10:8080');
  assert.strictEqual(ok.strippedApiPrefix, true);
});

test('schemaVersion 不兼容时启动报错（不静默降级）', async () => {
  const dir = tmpDir();
  const store = new JsonStore(dir);
  await store.writeJson('config.json', { schemaVersion: 99 });
  const repo = new ConfigRepo(store, {});
  await assert.rejects(() => repo.load(), (err) => {
    assert.strictEqual(err.code, 'E_INTERNAL');
    assert.match(err.message, /不兼容/);
    return true;
  });
  fs.rmSync(dir, { recursive: true, force: true });
});
