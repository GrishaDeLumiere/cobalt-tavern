// ФАЙЛ: core/api/tokenizerWorker.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parentPort, workerData } = require('worker_threads');
const tiktoken = require('tiktoken');
const { Tokenizer } = require('@agnai/web-tokenizers');
const { SentencePieceProcessor } = require('@agnai/sentencepiece-js');

const TOK_DIR = workerData?.tokDir || path.join(__dirname, 'tokenizers');
const cache = { spp: {}, web: {}, tik: {} };
const loadingPromises = { spp: {}, web: {} };

const MAX_RESULT_CACHE = 3000;
const resultCache = new Map();

const guesstimate = (str) => Math.ceil(Buffer.byteLength(str, 'utf8') / 3.35);

const getCacheKey = (type, modelFile, text) => {
    if (text.length <= 256) return `${type}|${modelFile}|${text}`;
    const hash = crypto.createHash('sha1').update(text).digest('hex');
    return `${type}|${modelFile}|${text.length}|${hash}`;
};

const setCachedResult = (key, count) => {
    if (resultCache.size >= MAX_RESULT_CACHE) {
        const oldestKey = resultCache.keys().next().value;
        if (oldestKey !== undefined) resultCache.delete(oldestKey);
    }
    resultCache.set(key, count);
};

const loadSPP = async (filename) => {
    if (cache.spp[filename]) return cache.spp[filename];
    if (loadingPromises.spp[filename]) return loadingPromises.spp[filename];

    loadingPromises.spp[filename] = (async () => {
        const filepath = path.join(TOK_DIR, filename);
        if (!fs.existsSync(filepath)) throw new Error(`File unlinked: ${filename}`);
        const spp = new SentencePieceProcessor();
        await spp.load(filepath);
        cache.spp[filename] = spp;
        return spp;
    })();

    try {
        return await loadingPromises.spp[filename];
    } finally {
        delete loadingPromises.spp[filename];
    }
};

const loadWeb = async (filename) => {
    if (cache.web[filename]) return cache.web[filename];
    if (loadingPromises.web[filename]) return loadingPromises.web[filename];

    loadingPromises.web[filename] = (async () => {
        const filepath = path.join(TOK_DIR, filename);
        if (!fs.existsSync(filepath)) throw new Error(`File unlinked: ${filename}`);
        const buffer = await fs.promises.readFile(filepath);
        const tok = await Tokenizer.fromJSON(buffer);
        cache.web[filename] = tok;
        return tok;
    })();

    try {
        return await loadingPromises.web[filename];
    } finally {
        delete loadingPromises.web[filename];
    }
};

const loadTiktoken = (model = 'gpt-3.5-turbo') => {
    if (cache.tik[model]) return cache.tik[model];
    const enc = tiktoken.encoding_for_model(model);
    cache.tik[model] = enc;
    return enc;
};

const countSingleText = async (text, type = 'tiktoken', modelFile = '') => {
    if (!text || typeof text !== 'string') return 0;

    const key = getCacheKey(type, modelFile, text);
    if (resultCache.has(key)) {
        const cached = resultCache.get(key);
        resultCache.delete(key);
        resultCache.set(key, cached);
        return cached;
    }

    let count = 0;
    const chunkSize = 25000;

    if (type === 'spp') {
        const instance = await loadSPP(modelFile);
        for (let i = 0; i < text.length; i += chunkSize) {
            count += instance.encodeIds(text.slice(i, i + chunkSize)).length;
        }
    } else if (type === 'web') {
        const instance = await loadWeb(modelFile);
        for (let i = 0; i < text.length; i += chunkSize) {
            count += instance.encode(text.slice(i, i + chunkSize)).length;
        }
    } else {
        const enc = loadTiktoken(modelFile || 'gpt-3.5-turbo');
        for (let i = 0; i < text.length; i += chunkSize) {
            count += enc.encode(text.slice(i, i + chunkSize)).length;
        }
    }

    setCachedResult(key, count);
    return count;
};

parentPort.on('message', async (msg) => {
    const { reqId, action, text, items, type = 'tiktoken', modelFile = '' } = msg || {};
    try {
        if (action === 'count_batch') {
            const counts = {};
            const list = Array.isArray(items) ? items : [];
            for (let i = 0; i < list.length; i++) {
                const item = list[i];
                if (!item || item.id === undefined) continue;
                counts[item.id] = await countSingleText(item.text || '', type, modelFile);
            }
            parentPort.postMessage({ reqId, counts });
        } else {
            const count = await countSingleText(text || '', type, modelFile);
            parentPort.postMessage({ reqId, count });
        }
    } catch (err) {
        if (action === 'count_batch') {
            const counts = {};
            (items || []).forEach(it => {
                if (it && it.id !== undefined) counts[it.id] = guesstimate(String(it.text || ''));
            });
            parentPort.postMessage({ reqId, counts, warning: err.message });
        } else {
            parentPort.postMessage({ reqId, count: guesstimate(String(text || '')), warning: err.message });
        }
    }
});