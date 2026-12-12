'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

/**
 * 极简 JSON/JSONL 存储：
 * - 原子写：tmp → fsync → rename → 目录 fsync，文件 0600，目录 0700
 * - 单进程串行写队列（INV-4：禁止并发写同一文件）
 */
class JsonStore {
  constructor(dir) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this._tail = Promise.resolve();
  }

  filePath(name) {
    return path.join(this.dir, name);
  }

  _enqueue(fn) {
    const run = this._tail.then(() => fn());
    this._tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async flush() {
    await this._tail;
  }

  async writeJson(name, value) {
    const payload = `${JSON.stringify(value, null, 2)}\n`;
    return this._enqueue(() => this._atomicWrite(this.filePath(name), payload));
  }

  async _atomicWrite(target, payload) {
    const dir = path.dirname(target);
    const tmp = path.join(dir, `.${path.basename(target)}.tmp.${crypto.randomBytes(6).toString('hex')}`);
    const fh = await fsp.open(tmp, 'w', 0o600);
    try {
      await fh.writeFile(payload, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fsp.rename(tmp, target);
    try {
      await fsp.chmod(target, 0o600);
    } catch {
      /* 某些文件系统不支持 chmod，忽略 */
    }
    await this._fsyncDir(dir);
  }

  async _fsyncDir(dir) {
    let dh;
    try {
      dh = await fsp.open(dir, 'r');
      await dh.sync();
    } catch {
      /* 目录 fsync 尽力而为 */
    } finally {
      if (dh) await dh.close().catch(() => {});
    }
  }

  async readJson(name, fallback) {
    try {
      const raw = await fsp.readFile(this.filePath(name), 'utf8');
      if (!raw.trim()) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      throw e;
    }
  }

  readJsonSync(name, fallback) {
    try {
      const raw = fs.readFileSync(this.filePath(name), 'utf8');
      if (!raw.trim()) return fallback;
      return JSON.parse(raw);
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      throw e;
    }
  }

  async appendJsonl(name, obj) {
    const line = `${JSON.stringify(obj)}\n`;
    return this._enqueue(async () => {
      const fh = await fsp.open(this.filePath(name), 'a', 0o600);
      try {
        await fh.writeFile(line, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }
    });
  }

  async readJsonl(name) {
    try {
      const raw = await fsp.readFile(this.filePath(name), 'utf8');
      const out = [];
      for (const line of raw.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try {
          out.push(JSON.parse(t));
        } catch {
          /* 跳过损坏行，避免整表不可读 */
        }
      }
      return out;
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
  }

  async remove(name) {
    try {
      await fsp.unlink(this.filePath(name));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}

module.exports = { JsonStore };
