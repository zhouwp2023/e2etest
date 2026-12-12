'use strict';

const path = require('node:path');
const { AppError } = require('../domain/errors');

function getBoundary(contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
  if (!m) return null;
  return (m[1] || m[2] || '').trim() || null;
}

/**
 * 零依赖 multipart/form-data 解析：只按 boundary 切片，不按行解析，二进制安全。
 */
function parseMultipart(buffer, boundary) {
  const delim = Buffer.from(`--${boundary}`, 'latin1');
  const rawParts = [];
  let idx = buffer.indexOf(delim);
  while (idx !== -1) {
    const start = idx + delim.length;
    const marker = buffer.slice(start, start + 2).toString('latin1');
    if (marker === '--') break;
    const nextIdx = buffer.indexOf(delim, start);
    if (nextIdx === -1) break;
    let part = buffer.slice(start, nextIdx);
    if (part.slice(0, 2).toString('latin1') === '\r\n') part = part.slice(2);
    if (part.slice(-2).toString('latin1') === '\r\n') part = part.slice(0, -2);
    rawParts.push(part);
    idx = nextIdx;
  }

  const fields = {};
  const files = [];
  for (const part of rawParts) {
    const sep = part.indexOf('\r\n\r\n');
    if (sep === -1) continue;
    const headerText = part.slice(0, sep).toString('utf8');
    const body = part.slice(sep + 4);
    const headers = {};
    for (const line of headerText.split('\r\n')) {
      const i = line.indexOf(':');
      if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const disposition = headers['content-disposition'] || '';
    const nameMatch = /name="([^"]*)"/i.exec(disposition);
    const fieldName = nameMatch ? nameMatch[1] : null;

    let filename = null;
    const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition) || /filename\*=([^;]+)/i.exec(disposition);
    if (star) {
      try {
        filename = decodeURIComponent(star[1].trim());
      } catch {
        filename = star[1].trim();
      }
    }
    if (filename === null) {
      const plain = /filename="([^"]*)"/i.exec(disposition) || /filename=([^;]+)/i.exec(disposition);
      if (plain) {
        let candidate = plain[1].trim();
        // 兼容以 latin1 呈现的 UTF-8 文件名（可能乱码），仅在能无损还原时替换
        if (/[\u0080-\u00ff]/.test(candidate)) {
          const decoded = Buffer.from(candidate, 'latin1').toString('utf8');
          if (!decoded.includes('\uFFFD')) candidate = decoded;
        }
        filename = candidate;
      }
    }

    if (filename !== null) {
      files.push({
        field: fieldName,
        fileName: path.basename(filename.replace(/\\/g, '/')),
        contentType: headers['content-type'] || 'application/octet-stream',
        bytes: body,
      });
    } else if (fieldName) {
      fields[fieldName] = body.toString('utf8');
    }
  }
  return { fields, files };
}

/** 读取请求体（带字节上限），超限抛 413。 */
function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limitBytes) {
      reject(
        new AppError('E_PAYLOAD_TOO_LARGE', {
          message: `请求体过大：${declared} 字节 > ${limitBytes} 字节`,
          hint: '请压缩或拆分后重试',
          detail: { limit: limitBytes },
        }),
      );
      req.resume();
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limitBytes) {
        done = true;
        reject(
          new AppError('E_PAYLOAD_TOO_LARGE', {
            message: `请求体超过上限 ${limitBytes} 字节`,
            hint: '请压缩或拆分后重试',
            detail: { limit: limitBytes },
          }),
        );
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (e) => {
      if (done) return;
      done = true;
      reject(e);
    });
  });
}

async function readJsonBody(req, limitBytes = 1024 * 1024) {
  const buf = await readBody(req, limitBytes);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new AppError('E_VALIDATION', { message: '请求体不是合法的 JSON' });
  }
}

async function readMultipart(req, { maxUploadBytes, maxBytes }) {
  const contentType = req.headers['content-type'] || '';
  if (!/^multipart\/form-data/i.test(contentType)) {
    throw new AppError('E_VALIDATION', { message: '上传接口必须使用 multipart/form-data' });
  }
  const boundary = getBoundary(contentType);
  if (!boundary) {
    throw new AppError('E_VALIDATION', { message: '上传请求缺少 boundary' });
  }
  const limit = maxBytes || maxUploadBytes + 64 * 1024;
  const buf = await readBody(req, limit);
  const parsed = parseMultipart(buf, boundary);
  const file = parsed.files.find((f) => f.field === 'file') || parsed.files[0];
  if (!file) {
    throw new AppError('E_VALIDATION', { message: '上传请求缺少 file 字段', detail: { field: 'file' } });
  }
  if (file.bytes.length > maxUploadBytes) {
    throw new AppError('E_PAYLOAD_TOO_LARGE', {
      message: `文件超过上限：${file.bytes.length} 字节 > ${maxUploadBytes} 字节`,
      hint: `上限由配置 MAX_UPLOAD_BYTES 决定（当前 ${Math.round(maxUploadBytes / 1024 / 1024)} MB）`,
      detail: { limit: maxUploadBytes, size: file.bytes.length },
    });
  }
  return { fields: parsed.fields, file };
}

module.exports = { getBoundary, parseMultipart, readBody, readJsonBody, readMultipart };
