// ФАЙЛ: core/api/tokenizer.js
const path = require('path');
const { Worker } = require('worker_threads');

const guesstimate = (str) => Math.ceil(Buffer.byteLength(String(str || ''), 'utf8') / 3.35);

module.exports = async function (fastify, opts) {
    const TOK_DIR = path.join(__dirname, 'tokenizers');
    const WORKER_PATH = path.join(__dirname, 'tokenizerWorker.js');

    let worker = null;
    let reqCounter = 0;
    const pending = new Map();

    const ensureWorker = () => {
        if (worker) return worker;

        worker = new Worker(WORKER_PATH, {
            workerData: { tokDir: TOK_DIR }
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

    fastify.post('/tokenizer/count', async (request, reply) => {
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

    fastify.post('/tokenizer/count_batch', async (request, reply) => {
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