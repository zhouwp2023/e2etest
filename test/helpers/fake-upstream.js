'use strict';

const http = require('node:http');

/**
 * 本地 fake WeKnora 上游（非真实实例）：
 * - 记录全部请求（方法/路径/头/原始 body），供断言“路径/方法/Header/multipart 字段”
 * - 通过 setHandler 编程响应，支持延迟（测超时）
 */
async function startFakeUpstream() {
  const requests = [];
  let handler = (req, res) => {
    json(res, 404, { code: 1003, message: 'not found' });
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const record = {
        method: req.method,
        url: req.url,
        path: req.url.split('?')[0],
        query: Object.fromEntries(new URL(req.url, 'http://x').searchParams),
        headers: req.headers,
        body,
        bodyText: body.toString('utf8'),
      };
      requests.push(record);
      try {
        handler(req, res, record);
      } catch (e) {
        json(res, 500, { code: 9999, message: String(e && e.message) });
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    setHandler(fn) {
      handler = fn;
    },
    reset() {
      requests.length = 0;
    },
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function json(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...extraHeaders });
  res.end(body);
}

/** 判定是否是 multipart 请求且含指定文件名（二进制安全，仅做包含判断） */
function multipartHasFile(record, fileName) {
  const contentType = record.headers['content-type'] || '';
  return /multipart\/form-data/i.test(contentType) && record.bodyText.includes(fileName);
}

module.exports = { startFakeUpstream, json, multipartHasFile };
