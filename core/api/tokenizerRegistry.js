// ФАЙЛ: core/api/tokenizerRegistry.js
const fs = require('fs/promises');
const path = require('path');
const { ROOT_DATA_DIR } = require('../system/init');
const { writeJsonAtomic } = require('../system/atomicWrite');

const TOKENIZERS_DATA_DIR = path.join(ROOT_DATA_DIR, 'tokenizers');
const BUNDLED_TOKENIZERS_DIR = path.join(__dirname, 'tokenizers');
const CUSTOM_MANIFEST_FILE = path.join(TOKENIZERS_DATA_DIR, 'custom_manifest.json');

const BUILTIN_TIKTOKEN = [
    {
        id: 'o200k_base',
        value: 'tiktoken:o200k_base',
        type: 'tiktoken',
        label: 'OpenAI GPT-5 / 4.1 / 4o / o1 / o3 (o200k_base)',
        source: 'Встроен в tiktoken'
    },
    {
        id: 'cl100k_base',
        value: 'tiktoken:cl100k_base',
        type: 'tiktoken',
        label: 'OpenAI GPT-3.5 / GPT-4 (cl100k_base)',
        source: 'Встроен в tiktoken'
    }
];

const PRESET_TOKENIZERS = [
    {
        id: 'gemma4',
        filename: 'gemma4.json',
        type: 'web',
        label: 'Gemma 4 / Gemini 3–4 (Web)',
        approxSize: '32.2 MB',
        source: 'google/gemma-4-31B-it (Hugging Face)',
        url: 'https://huggingface.co/google/gemma-4-31B-it/resolve/main/tokenizer.json'
    },
    {
        id: 'gemma3',
        filename: 'gemma3.model',
        type: 'spp',
        label: 'Gemma 3 (SentencePiece)',
        approxSize: '4.7 MB',
        source: 'unsloth/gemma-3-12b-it-qat-bnb-4bit (Hugging Face)',
        url: 'https://huggingface.co/unsloth/gemma-3-12b-it-qat-bnb-4bit/resolve/main/tokenizer.model'
    },
    {
        id: 'deepseek_v3',
        filename: 'deepseek.json',
        type: 'web',
        label: 'DeepSeek V3 / R1 (Web)',
        approxSize: '7.9 MB',
        source: 'deepseek-ai/DeepSeek-V3 (Hugging Face)',
        url: 'https://huggingface.co/deepseek-ai/DeepSeek-V3/resolve/main/tokenizer.json'
    },
    {
        id: 'qwen35',
        filename: 'qwen35.json',
        type: 'web',
        label: 'Qwen 3.5 (Web)',
        approxSize: '12.8 MB',
        source: 'Qwen/Qwen3.5-4B (Hugging Face)',
        url: 'https://huggingface.co/Qwen/Qwen3.5-4B/resolve/main/tokenizer.json'
    },
    {
        id: 'qwen3',
        filename: 'qwen3.json',
        type: 'web',
        label: 'Qwen 3 (Web)',
        approxSize: '11.4 MB',
        source: 'Qwen/Qwen3-4B (Hugging Face)',
        url: 'https://huggingface.co/Qwen/Qwen3-4B/resolve/main/tokenizer.json'
    },
    {
        id: 'mistral_nemo',
        filename: 'mistral_nemo.json',
        type: 'web',
        label: 'Mistral Nemo / Tekken (Web)',
        approxSize: '9.3 MB',
        source: 'unsloth/Mistral-Nemo-Instruct-2407 (Hugging Face)',
        url: 'https://huggingface.co/unsloth/Mistral-Nemo-Instruct-2407/resolve/a997a7cdc0d2f8bdf29c44548da3f19297ce6bc8/tokenizer.json'
    }
];

const BUNDLED_LABELS = {
    'llama3.json': 'Llama 3 / 3.1 / 3.3 (Web, встроен)',
    'llama.model': 'Llama 1 / 2 (SentencePiece, встроен)',
    'claude.json': 'Claude / Anthropic (Web, встроен)',
    'mistral.model': 'Mistral V1 (SentencePiece, встроен)',
    'gemma.model': 'Gemma 1 / 2 (SentencePiece, встроен)',
    'yi.model': 'Yi (SentencePiece, встроен)',
    'jamba.model': 'Jamba (SentencePiece, встроен)',
    'nerdstash.model': 'Nerdstash (SentencePiece, встроен)',
    'nerdstash_v2.model': 'Nerdstash V2 (SentencePiece, встроен)'
};

const ensureTokenizersDir = async () => {
    await fs.mkdir(TOKENIZERS_DATA_DIR, { recursive: true });
};

const validateDownloadUrl = (rawUrl) => {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch {
        throw new Error('Некорректный URL ссылки');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Разрешены только ссылки с протоколом http:// или https://');
    }
    return parsed.toString();
};

const sanitizeTokenizerFilename = (rawName, type) => {
    const extExpected = type === 'spp' ? '.model' : '.json';
    const baseRaw = path.basename(String(rawName || '').trim())
        .replace(/\.gz$/i, '')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/^\.+/, '');

    let stem = baseRaw.replace(/\.(json|model)$/i, '');
    if (!stem) stem = `custom_${Date.now()}`;
    if (stem === 'custom_manifest') stem = `custom_manifest_${Date.now()}`;
    return `${stem.slice(0, 64)}${extExpected}`;
};

const inferTypeFromFilename = (filename) => {
    return /\.model$/i.test(filename) ? 'spp' : 'web';
};

const readCustomManifest = async () => {
    await ensureTokenizersDir();
    try {
        const raw = await fs.readFile(CUSTOM_MANIFEST_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};

const writeCustomManifest = async (entries) => {
    await ensureTokenizersDir();
    await writeJsonAtomic(CUSTOM_MANIFEST_FILE, Array.isArray(entries) ? entries : []);
};

const scanTokenizerFiles = async (dirPath) => {
    const result = new Map();
    try {
        const files = await fs.readdir(dirPath);
        for (const file of files) {
            if (file === 'custom_manifest.json' || file.endsWith('.tmp')) continue;
            if (!/\.(json|model)$/i.test(file)) continue;
            try {
                const stat = await fs.stat(path.join(dirPath, file));
                if (stat.isFile()) {
                    result.set(file, { filename: file, size: stat.size, mtime: stat.mtimeMs });
                }
            } catch { }
        }
    } catch { }
    return result;
};

const buildTokenizerCatalog = async () => {
    await ensureTokenizersDir();
    const [dataFiles, bundledFiles, customEntries] = await Promise.all([
        scanTokenizerFiles(TOKENIZERS_DATA_DIR),
        scanTokenizerFiles(BUNDLED_TOKENIZERS_DIR),
        readCustomManifest()
    ]);

    const presetFilenames = new Set(PRESET_TOKENIZERS.map(p => p.filename));
    const customMap = new Map(customEntries.map(e => [e.filename, e]));

    const presets = PRESET_TOKENIZERS.map(preset => {
        const fileMeta = dataFiles.get(preset.filename);
        return {
            ...preset,
            value: `${preset.type}:${preset.filename}`,
            installed: Boolean(fileMeta),
            size: fileMeta ? fileMeta.size : null,
            storage: fileMeta ? 'data' : null
        };
    });

    const custom = [];
    for (const [filename, meta] of dataFiles.entries()) {
        if (presetFilenames.has(filename)) continue;
        const manifestItem = customMap.get(filename);
        const type = manifestItem?.type || inferTypeFromFilename(filename);
        custom.push({
            id: filename,
            filename,
            type,
            value: `${type}:${filename}`,
            label: manifestItem?.label || filename,
            url: manifestItem?.url || '',
            source: manifestItem?.url ? 'Пользовательская ссылка' : 'Локальный файл в data/tokenizers/',
            size: meta.size,
            installed: true,
            storage: 'data'
        });
    }

    const bundled = [];
    for (const [filename, meta] of bundledFiles.entries()) {
        if (dataFiles.has(filename)) continue;
        const type = inferTypeFromFilename(filename);
        bundled.push({
            id: filename,
            filename,
            type,
            value: `${type}:${filename}`,
            label: BUNDLED_LABELS[filename] || `${filename} (встроен)`,
            size: meta.size,
            installed: true,
            storage: 'bundled'
        });
    }

    const options = [
        ...BUILTIN_TIKTOKEN.map(b => ({ label: b.label, value: b.value })),
        ...presets.filter(p => p.installed).map(p => ({ label: p.label, value: p.value })),
        ...custom.map(c => ({ label: c.label, value: c.value })),
        ...bundled.map(b => ({ label: b.label, value: b.value }))
    ];

    return {
        storageDir: 'data/tokenizers/',
        builtin: BUILTIN_TIKTOKEN,
        presets,
        custom: custom.sort((a, b) => a.label.localeCompare(b.label)),
        bundled: bundled.sort((a, b) => a.label.localeCompare(b.label)),
        options
    };
};

module.exports = {
    TOKENIZERS_DATA_DIR,
    BUNDLED_TOKENIZERS_DIR,
    BUILTIN_TIKTOKEN,
    PRESET_TOKENIZERS,
    ensureTokenizersDir,
    validateDownloadUrl,
    sanitizeTokenizerFilename,
    inferTypeFromFilename,
    readCustomManifest,
    writeCustomManifest,
    buildTokenizerCatalog
};