// ФАЙЛ: core/api/tokenizerWorker.js
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parentPort, workerData } = require('worker_threads');
const tiktoken = require('tiktoken');
const { Tokenizer } = require('@agnai/web-tokenizers');
const { SentencePieceProcessor } = require('@agnai/sentencepiece-js');

const TOK_DIR = workerData?.tokDir || path.join(__dirname, 'tokenizers');
const BUNDLED_DIR = workerData?.bundledDir || path.join(__dirname, 'tokenizers');

const cache = { spp: {}, web: {}, tik: {} };
const loadingPromises = { spp: {}, web: {} };

const MAX_RESULT_CACHE = 3000;
const resultCache = new Map();

const DIRECT_TIKTOKEN_ENCODINGS = new Set([
    'o200k_base',
    'o200k_harmony',
    'cl100k_base',
    'p50k_base',
    'p50k_edit',
    'r50k_base',
    'gpt2'
]);

const VALIDATION_SAMPLE = 'Привет, мир! Hello world 123.';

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

const resolveTokenizerPath = (filename) => {
    const safeName = path.basename(String(filename || ''));
    if (!safeName) throw new Error('Empty tokenizer filename');

    const dataPath = path.join(TOK_DIR, safeName);
    if (fs.existsSync(dataPath)) return dataPath;

    const bundledPath = path.join(BUNDLED_DIR, safeName);
    if (fs.existsSync(bundledPath)) return bundledPath;

    throw new Error(`File unlinked: ${safeName}`);
};

const evictTokenizer = (filename) => {
    const safeName = path.basename(String(filename || ''));
    if (!safeName) return;

    delete cache.spp[safeName];
    delete cache.web[safeName];

    const marker = `|${safeName}|`;
    for (const key of resultCache.keys()) {
        if (key.includes(marker)) {
            resultCache.delete(key);
        }
    }
};

const loadSPP = async (filename) => {
    const safeName = path.basename(String(filename || ''));
    if (cache.spp[safeName]) return cache.spp[safeName];
    if (loadingPromises.spp[safeName]) return loadingPromises.spp[safeName];

    loadingPromises.spp[safeName] = (async () => {
        const filepath = resolveTokenizerPath(safeName);
        const spp = new SentencePieceProcessor();
        await spp.load(filepath);
        cache.spp[safeName] = spp;
        return spp;
    })();

    try {
        return await loadingPromises.spp[safeName];
    } finally {
        delete loadingPromises.spp[safeName];
    }
};

const loadWeb = async (filename) => {
    const safeName = path.basename(String(filename || ''));
    if (cache.web[safeName]) return cache.web[safeName];
    if (loadingPromises.web[safeName]) return loadingPromises.web[safeName];

    loadingPromises.web[safeName] = (async () => {
        const filepath = resolveTokenizerPath(safeName);
        const buffer = await fs.promises.readFile(filepath);
        const tok = await Tokenizer.fromJSON(buffer);
        cache.web[safeName] = tok;
        return tok;
    })();

    try {
        return await loadingPromises.web[safeName];
    } finally {
        delete loadingPromises.web[safeName];
    }
};

const resolveTiktokenKey = (rawModel = 'o200k_base') => {
    const model = String(rawModel || 'o200k_base').trim().toLowerCase();
    if (DIRECT_TIKTOKEN_ENCODINGS.has(model)) return { kind: 'encoding', name: model };
    if (/^(gpt-5|gpt-4\.5|gpt-4\.1|gpt-4o|chatgpt-4o|o1|o3|o4)/.test(model)) {
        return { kind: 'encoding', name: 'o200k_base' };
    }
    if (/^(gpt-4|gpt-3\.5)/.test(model)) {
        return { kind: 'encoding', name: 'cl100k_base' };
    }
    return { kind: 'model', name: model };
};

const loadTiktoken = (model = 'o200k_base') => {
    const resolved = resolveTiktokenKey(model);
    if (cache.tik[resolved.name]) return cache.tik[resolved.name];

    const enc = resolved.kind === 'encoding'
        ? tiktoken.get_encoding(resolved.name)
        : tiktoken.encoding_for_model(resolved.name);

    cache.tik[resolved.name] = enc;
    return enc;
};

const splitTextSafely = (text, maxChunkSize = 50000) => {
    if (text.length <= maxChunkSize) return [text];

    const chunks = [];
    let start = 0;

    while (start < text.length) {
        if (start + maxChunkSize >= text.length) {
            chunks.push(text.slice(start));
            break;
        }

        let end = start + maxChunkSize;
        const minBreak = start + Math.floor(maxChunkSize * 0.7);
        const newlineIdx = text.lastIndexOf('\n', end);

        if (newlineIdx >= minBreak) {
            end = newlineIdx + 1;
        } else {
            const spaceIdx = text.lastIndexOf(' ', end);
            if (spaceIdx >= minBreak) {
                end = spaceIdx + 1;
            } else {
                const code = text.charCodeAt(end - 1);
                if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
            }
        }

        chunks.push(text.slice(start, end));
        start = end;
    }

    return chunks;
};

const validateTokenizerFile = async (filePath, type) => {
    if (type === 'spp') {
        const spp = new SentencePieceProcessor();
        await spp.load(filePath);
        const ids = spp.encodeIds(VALIDATION_SAMPLE);
        if (!Array.isArray(ids) || ids.length === 0) {
            throw new Error('SentencePiece не смог токенизировать тестовую строку');
        }
        return { valid: true, type: 'spp', sampleTokens: ids.length };
    }

    const buffer = await fs.promises.readFile(filePath);
    const tok = await Tokenizer.fromJSON(buffer);
    const ids = tok.encode(VALIDATION_SAMPLE);
    if (!ids || ids.length === 0) {
        throw new Error('Web-токенайзер не смог токенизировать тестовую строку');
    }
    return { valid: true, type: 'web', sampleTokens: ids.length };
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
    const chunks = splitTextSafely(text);

    if (type === 'spp') {
        const instance = await loadSPP(modelFile);
        for (let i = 0; i < chunks.length; i++) {
            count += instance.encodeIds(chunks[i]).length;
        }
    } else if (type === 'web') {
        const instance = await loadWeb(modelFile);
        for (let i = 0; i < chunks.length; i++) {
            count += instance.encode(chunks[i]).length;
        }
    } else {
        const enc = loadTiktoken(modelFile || 'o200k_base');
        for (let i = 0; i < chunks.length; i++) {
            count += enc.encode(chunks[i]).length;
        }
    }

    setCachedResult(key, count);
    return count;
};

parentPort.on('message', async (msg) => {
    const { reqId, action, text, items, type = 'tiktoken', modelFile = '', filePath = '' } = msg || {};
    try {
        if (action === 'evict') {
            evictTokenizer(modelFile);
            parentPort.postMessage({ reqId, evicted: true });
            return;
        }

        if (action === 'validate') {
            try {
                const res = await validateTokenizerFile(filePath, type);
                parentPort.postMessage({ reqId, ...res });
            } catch (err) {
                parentPort.postMessage({ reqId, valid: false, error: err?.message || String(err) });
            }
            return;
        }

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