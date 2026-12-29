// ФАЙЛ: core/api/tokenizer.js
const fs = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { Worker } = require('worker_threads');
const {
    TOKENIZERS_DATA_DIR,
    BUNDLED_TOKENIZERS_DIR,
    PRESET_TOKENIZERS,
    ensureTokenizersDir,
    validateDownloadUrl,
    sanitizeTokenizerFilename,
    readCustomManifest,
    writeCustomManifest,
    buildTokenizerCatalog
} = require('./tokenizerRegistry');

const gunzipAsync = promisify(zlib.gunzip);

const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 150 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 180000;

const guesstimate = (str) => Math.ceil(Buffer.byteLength(String(str || ''), 'utf8') / 3.35);

const isGzipBuffer = (buf) => buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;

const detectTokenizerType = (buffer, rawUrl, explicitType) => {
    if (explicitType === 'web' || explicitType === 'spp') return explicitType;

    const cleanUrl = String(rawUrl || '').split('?')[0].replace(/\.gz$/i, '').toLowerCase();
    if (cleanUrl.endsWith('.model')) return 'spp';
    if (cleanUrl.endsWith('.json')) return 'web';

    const probe = buffer.subarray(0, 64).toString('utf8').trimStart();
    if (probe.startsWith('{')) return 'web';
    return 'spp';
};

const downloadUrlToBuffer = async (targetUrl) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

    try {
        const res = await fetch(targetUrl, {
            method: 'GET',
            redirect: 'follow',
            signal: controller.signal
        });
        if (!res.ok) {
            throw new Error(`Сервер вернул HTTP ${res.status} ${res.statusText}`);
        }

        const contentLen = Number(res.headers.get('content-length'));
        if (Number.isFinite(contentLen) && contentLen > MAX_DOWNLOAD_BYTES) {
            throw new Error(`Файл слишком большой (лимит ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} МБ)`);
        }

        if (!res.body) {
            const arr = Buffer.from(await res.arrayBuffer());
            if (arr.length > MAX_DOWNLOAD_BYTES) {
                throw new Error(`Файл слишком большой (лимит ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} МБ)`);
            }
            return arr;
        }

        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_DOWNLOAD_BYTES) {
                await reader.cancel().catch(() => { });
                throw new Error(`Превышен лимит скачивания (${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)} МБ)`);
            }
            chunks.push(Buffer.from(value));
        }

        return Buffer.concat(chunks, total);
    } finally {
        clearTimeout(timer);
    }
};

module.exports = async function (fastify) {
    const WORKER_PATH = path.join(__dirname, 'tokenizerWorker.js');

    let worker = null;
    let reqCounter = 0;
    const pending = new Map();

    const ensureWorker = () => {
        if (worker) return worker;

        worker = new Worker(WORKER_PATH, {
            workerData: {
                tokDir: TOKENIZERS_DATA_DIR,
                bundledDir: BUNDLED_TOKENIZERS_DIR
            }
        });

        worker.on('message', (msg) => {
            const entry = pending.get(msg.reqId);
            if (!entry) return;
            clearTimeout(entry.timer);
            pending.delete(msg.reqId);
            if (msg.warning) {
                fastify.log.warn(`[TOKENIZER] Сбой движка, переход на Guesstimate: ${msg.warning}`);
            }
            entry.resolve(msg);
        });

        worker.on('error', (err) => {
            fastify.log.error(`[TOKENIZER WORKER ERROR]: ${err.message}`);
            for (const [id, entry] of pending.entries()) {
                clearTimeout(entry.timer);
                entry.reject(err);
                pending.delete(id);
            }
            worker = null;
        });

        worker.on('exit', (code) => {
            if (code !== 0) {
                fastify.log.warn(`[TOKENIZER WORKER] Завершился с кодом ${code}`);
            }
            for (const [id, entry] of pending.entries()) {
                clearTimeout(entry.timer);
                entry.reject(new Error(`Worker exited with code ${code}`));
                pending.delete(id);
            }
            worker = null;
        });

        return worker;
    };

    const callWorker = (payload, timeoutMs = 60000) => {
        return new Promise((resolve, reject) => {
            const w = ensureWorker();
            const reqId = ++reqCounter;
            const timer = setTimeout(() => {
                pending.delete(reqId);
                reject(new Error('Tokenizer timeout'));
            }, timeoutMs);

            pending.set(reqId, { resolve, reject, timer });
            w.postMessage({ ...payload, reqId });
        });
    };

    fastify.addHook('onClose', async () => {
        if (worker) {
            await worker.terminate();
            worker = null;
        }
    });

    fastify.get('/tokenizer/catalog', async () => {
        return await buildTokenizerCatalog();
    });

    fastify.post('/tokenizer/download', async (request, reply) => {
        await ensureTokenizersDir();
        const { presetId, url, label, filename, type } = request.body || {};

        let targetUrl = '';
        let targetType = type === 'web' || type === 'spp' ? type : 'auto';
        let targetFilename = '';
        let targetLabel = String(label || '').trim();
        let isPreset = false;

        if (presetId) {
            const preset = PRESET_TOKENIZERS.find(p => p.id === presetId);
            if (!preset) {
                return reply.code(404).send({ success: false, error: 'Пресет токенайзера не найден в реестре сервера' });
            }
            targetUrl = preset.url;
            targetType = preset.type;
            targetFilename = preset.filename;
            targetLabel = preset.label;
            isPreset = true;
        } else {
            try {
                targetUrl = validateDownloadUrl(url);
            } catch (err) {
                return reply.code(400).send({ success: false, error: err.message });
            }
        }

        let tmpPath = '';
        try {
            fastify.log.info(`[TOKENIZER] Скачивание с явного URL: ${targetUrl}`);
            let buffer = await downloadUrlToBuffer(targetUrl);

            if (isGzipBuffer(buffer)) {
                buffer = await gunzipAsync(buffer, { maxOutputLength: MAX_UNZIPPED_BYTES });
            }

            if (buffer.length === 0) {
                throw new Error('Скачан пустой файл');
            }

            const finalType = detectTokenizerType(buffer, targetUrl, targetType);
            if (!targetFilename) {
                const urlBase = path.basename(new URL(targetUrl).pathname || '');
                targetFilename = sanitizeTokenizerFilename(filename || urlBase || `custom_${Date.now()}`, finalType);
            }
            if (!targetLabel) {
                targetLabel = targetFilename;
            }

            tmpPath = path.join(TOKENIZERS_DATA_DIR, `.${targetFilename}.${process.pid}.${Date.now()}.tmp`);
            await fs.writeFile(tmpPath, buffer);

            const check = await callWorker({
                action: 'validate',
                filePath: tmpPath,
                type: finalType
            }, 90000);

            if (!check?.valid) {
                throw new Error(`Токенайзер не прошёл проверку движка (${finalType}): ${check?.error || 'несовместимый формат'}`);
            }

            const finalPath = path.resolve(TOKENIZERS_DATA_DIR, targetFilename);
            if (!finalPath.startsWith(path.resolve(TOKENIZERS_DATA_DIR) + path.sep)) {
                throw new Error('Недопустимое имя файла');
            }

            await fs.rename(tmpPath, finalPath);
            tmpPath = '';

            await callWorker({ action: 'evict', modelFile: targetFilename }).catch(() => { });

            if (!isPreset) {
                const manifest = await readCustomManifest();
                const filtered = manifest.filter(item => item.filename !== targetFilename);
                filtered.push({
                    filename: targetFilename,
                    label: targetLabel,
                    type: finalType,
                    url: targetUrl,
                    downloadedAt: Date.now()
                });
                await writeCustomManifest(filtered);
            }

            const catalog = await buildTokenizerCatalog();
            return {
                success: true,
                value: `${finalType}:${targetFilename}`,
                filename: targetFilename,
                type: finalType,
                size: buffer.length,
                validation: {
                    valid: true,
                    type: check.type,
                    sampleTokens: check.sampleTokens
                },
                catalog
            };
        } catch (err) {
            if (tmpPath) {
                try { await fs.unlink(tmpPath); } catch { }
            }
            fastify.log.warn(`[TOKENIZER DOWNLOAD ERROR]: ${err.message}`);
            return reply.code(400).send({ success: false, error: err.message || 'Не удалось скачать или проверить токенайзер' });
        }
    });

    fastify.delete('/tokenizer/:filename', async (request, reply) => {
        await ensureTokenizersDir();
        const safeName = path.basename(decodeURIComponent(request.params.filename || ''));
        if (!safeName || safeName === 'custom_manifest.json' || !/\.(json|model)$/i.test(safeName)) {
            return reply.code(400).send({ success: false, error: 'Некорректное имя файла' });
        }

        const root = path.resolve(TOKENIZERS_DATA_DIR);
        const targetPath = path.resolve(root, safeName);
        if (!targetPath.startsWith(root + path.sep)) {
            return reply.code(400).send({ success: false, error: 'Недопустимый путь' });
        }

        try {
            await fs.unlink(targetPath);
        } catch (err) {
            if (err.code !== 'ENOENT') {
                return reply.code(500).send({ success: false, error: 'Не удалось удалить файл' });
            }
        }

        const manifest = await readCustomManifest();
        const nextManifest = manifest.filter(item => item.filename !== safeName);
        if (nextManifest.length !== manifest.length) {
            await writeCustomManifest(nextManifest);
        }

        await callWorker({ action: 'evict', modelFile: safeName }).catch(() => { });

        const catalog = await buildTokenizerCatalog();
        return { success: true, catalog };
    });

    fastify.post('/tokenizer/count', async (request) => {
        const { text, type = 'tiktoken', modelFile = '' } = request.body || {};
        if (!text) return { count: 0 };

        try {
            const res = await callWorker({ action: 'count', text, type, modelFile });
            return { count: res.count ?? 0 };
        } catch (err) {
            fastify.log.warn(`[TOKENIZER] Фоллбэк (${modelFile}): ${err.message}`);
            return { count: guesstimate(text) };
        }
    });

    fastify.post('/tokenizer/count_batch', async (request) => {
        const { items = [], type = 'tiktoken', modelFile = '' } = request.body || {};
        if (!Array.isArray(items) || items.length === 0) return { counts: {} };

        try {
            const res = await callWorker({ action: 'count_batch', items, type, modelFile });
            return { counts: res.counts || {} };
        } catch (err) {
            fastify.log.warn(`[TOKENIZER BATCH] Фоллбэк (${modelFile}): ${err.message}`);
            const counts = {};
            items.forEach(it => {
                if (it && it.id !== undefined) counts[it.id] = guesstimate(it.text);
            });
            return { counts };
        }
    });
};