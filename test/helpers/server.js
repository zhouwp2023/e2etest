'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../src/server');

/** 启动真实 server（随机端口）+ fetch 客户端；每个用例独立数据目录。 */
async function startServer(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weknora-test-'));
  const env = {
    LOG_LEVEL: 'silent',
    MOCK_STAGE_MS: '60000',
    ...overrides,
    WEKNORA_DATA_DIR: dir,
  };
  const app = await createApp({ env });
  const port = await app.listen(0);
  const base = `http://127.0.0.1:${port}`;

  function headers(actor = { name: '集成测试员', role: 'admin' }, extra = {}) {
    return {
      'x-operator-name': encodeURIComponent(actor.name),
      'x-operator-role': actor.role,
      ...extra,
    };
  }

  async function api(method, p, options = {}) {
    const init = { method, headers: headers(options.actor, options.headers) };
    if (options.form) init.body = options.form;
    else if (options.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    const res = await fetch(base + p, init);
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return {
      status: res.status,
      json,
      data: json && json.data,
      error: json && json.error,
    };
  }

  async function close() {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { app, base, dir, api, headers, close };
}

function fileForm(fields, fileName, content, contentType = 'text/plain') {
  const fd = new FormData();
  fd.append('file', new Blob([Buffer.from(content, 'utf8')], { type: contentType }), fileName);
  Object.entries(fields || {}).forEach(([k, v]) => fd.append(k, String(v)));
  return fd;
}

const ADMIN = { name: '张管理', role: 'admin' };
const REVIEWER = { name: '李审核', role: 'reviewer' };
const OPERATOR = { name: '王运营', role: 'operator' };

module.exports = { startServer, fileForm, ADMIN, REVIEWER, OPERATOR };
