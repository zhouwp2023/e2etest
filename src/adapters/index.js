'use strict';

const { AppError } = require('../domain/errors');
const { MockAdapter } = require('./mock');
const { RealAdapter } = require('./real');

const ADAPTER_METHODS = [
  'probe',
  'listKbs',
  'createKb',
  'getKb',
  'listDocuments',
  'getDocument',
  'uploadFile',
  'importUrl',
  'createMarkdown',
  'listChunks',
  'reparse',
  'getPreview',
  'listMoveTargets',
  'moveDocuments',
  'getMoveProgress',
  'scenarios',
  'advance',
  'reset',
];

/** real 模式但尚未配置连接：所有调用都返回 E_NOT_CONFIGURED（不静默降级到 mock）。 */
function createUnconfiguredAdapter() {
  const adapter = {
    source: 'real',
    configured: false,
    mirrorDocs: false,
    capabilities: { move: null, moveTargets: null, spans: null, chunksUpdate: null, preview: null, reparse: null },
  };

  for (const method of ADAPTER_METHODS) {
    adapter[method] = async () => {
      throw new AppError('E_NOT_CONFIGURED', { detail: { method } });
    };
  }
  adapter.close = () => {};
  return adapter;
}

async function createAdapter(options) {
  const { mode, endpoint, authMode, credential, tenantId, store, stageMs, scenario, logger, timeouts } = options;
  if (mode === 'mock') {
    const adapter = new MockAdapter({ store, stageMs, scenario, logger });
    await adapter.init();
    return adapter;
  }
  if (!endpoint || !credential) {
    return createUnconfiguredAdapter();
  }
  const adapter = new RealAdapter({ endpoint, authMode, credential, tenantId, timeouts, logger });
  adapter.close = () => {};
  return adapter;
}

module.exports = { createAdapter, createUnconfiguredAdapter, ADAPTER_METHODS };
