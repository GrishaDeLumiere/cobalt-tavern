// ФАЙЛ: core/api/sampler_profiles.js
const fs = require('fs/promises');
const path = require('path');
const { ROOT_DATA_DIR, DEFAULT_USER } = require('../system/init');
const { writeJsonAtomic } = require('../system/atomicWrite');

const getUserDir = () => path.join(ROOT_DATA_DIR, DEFAULT_USER);
const getSettingsPath = () => path.join(getUserDir(), 'sampler_profiles.json');
const getBackupPath = () => path.join(getUserDir(), 'sampler_profiles.backup.json');
const getPresetsDir = () => path.join(getUserDir(), 'ai_presets');

const META_KEYS = new Set(['id', 'name', 'tag']);

const createBaseSamplerProfile = (overrides = {}) => ({
    context: Number(overrides.context ?? 32768),
    max_tokens: Number(overrides.max_tokens ?? 4096),

    send_temperature: overrides.send_temperature ?? true,
    temp: Number(overrides.temp ?? 1.0),
    send_top_p: overrides.send_top_p ?? true,
    top_p: Number(overrides.top_p ?? 1.0),
    send_top_k: overrides.send_top_k ?? false,
    top_k: Number(overrides.top_k ?? 0),
    min_p: Number(overrides.min_p ?? 0.0),
    top_a: Number(overrides.top_a ?? 0.0),

    rep_pen: Number(overrides.rep_pen ?? 1.0),
    repeat_last_n: Number(overrides.repeat_last_n ?? 64),
    frequency_penalty: Number(overrides.frequency_penalty ?? 0.0),
    presence_penalty: Number(overrides.presence_penalty ?? 0.0),

    typical_p: Number(overrides.typical_p ?? 1.0),
    top_n_sigma: Number(overrides.top_n_sigma ?? -1.0),
    dynatemp_range: Number(overrides.dynatemp_range ?? 0.0),
    dynatemp_exponent: Number(overrides.dynatemp_exponent ?? 1.0),
    dry_multiplier: Number(overrides.dry_multiplier ?? 0.0),
    dry_base: Number(overrides.dry_base ?? 1.75),
    dry_allowed_length: Number(overrides.dry_allowed_length ?? 2),
    dry_penalty_last_n: Number(overrides.dry_penalty_last_n ?? -1),
    dry_sequence_breakers: overrides.dry_sequence_breakers ?? '\\n, :, ", *',
    xtc_probability: Number(overrides.xtc_probability ?? 0.0),
    xtc_threshold: Number(overrides.xtc_threshold ?? 0.1),
    mirostat: Number(overrides.mirostat ?? 0),
    mirostat_tau: Number(overrides.mirostat_tau ?? 5.0),
    mirostat_eta: Number(overrides.mirostat_eta ?? 0.1),
    samplers: overrides.samplers ?? '',

    seed: overrides.seed ?? -1,
    stop_sequences: overrides.stop_sequences ?? '',

    reasoning_open_tag: overrides.reasoning_open_tag || '<think>',
    reasoning_close_tag: overrides.reasoning_close_tag || '</think>',
    reasoning_effort: overrides.reasoning_effort || 'auto',
    reasoning_prefill: Boolean(overrides.reasoning_prefill),
    local_thinking: overrides.local_thinking || 'auto',

    stream: overrides.stream !== false,
    native_system_prompt: overrides.native_system_prompt !== false,
    single_turn_mode: Boolean(overrides.single_turn_mode),
    send_attachments: overrides.send_attachments !== false,
    vision_depth: Number(overrides.vision_depth ?? 5),

    openai_verbosity: overrides.openai_verbosity || 'auto',

    google_interactions_api: Boolean(overrides.google_interactions_api),
    google_send_safety: overrides.google_send_safety !== false,
    google_advanced_safety: Boolean(overrides.google_advanced_safety),
    google_thinking_summaries: overrides.google_thinking_summaries || 'auto',
    google_media_resolution: overrides.google_media_resolution || 'auto',

    claude_api_version: overrides.claude_api_version || '2023-06-01',
    claude_thinking_type: overrides.claude_thinking_type || 'auto',
    claude_thinking_display: overrides.claude_thinking_display || 'auto',
    claude_thinking_budget: Number(overrides.claude_thinking_budget ?? 8192)
});

const sanitizeModelSettingsMap = (rawMap) => {
    const clean = {};
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return clean;
    for (const [key, val] of Object.entries(rawMap)) {
        if (!key || !val || typeof val !== 'object' || Array.isArray(val)) continue;
        const entry = {};
        for (const [field, fieldVal] of Object.entries(val)) {
            if (!META_KEYS.has(field)) entry[field] = fieldVal;
        }
        if (Object.keys(entry).length > 0) clean[key] = entry;
    }
    return clean;
};

const diffSamplerParams = (target = {}, base = {}) => {
    const diff = {};
    for (const [k, v] of Object.entries(target)) {
        if (!META_KEYS.has(k) && base[k] !== v) {
            diff[k] = v;
        }
    }
    return diff;
};

const applyDefaultsToExistingPresets = async (defaultParams) => {
    const presetsDir = getPresetsDir();
    try {
        const files = await fs.readdir(presetsDir);
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            const fullPath = path.join(presetsDir, file);
            try {
                const raw = await fs.readFile(fullPath, 'utf-8');
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    await writeJsonAtomic(fullPath, { ...parsed, ...defaultParams });
                }
            } catch { }
        }
    } catch { }
};

let dbCache = null;

const migrateLegacyProfilesDb = async (parsed) => {
    try {
        await fs.access(getBackupPath());
    } catch {
        await writeJsonAtomic(getBackupPath(), parsed);
    }

    const profiles = Array.isArray(parsed.profiles) ? parsed.profiles : [];
    const defaultProfile = profiles.find(p => p.id === parsed.defaultProfileId) || profiles[0] || null;
    const defaultParams = createBaseSamplerProfile(defaultProfile || {});

    if (defaultProfile) {
        await applyDefaultsToExistingPresets(defaultParams);
    }

    const modelSettings = {};

    if (parsed.modelBindings && typeof parsed.modelBindings === 'object') {
        for (const [key, profileId] of Object.entries(parsed.modelBindings)) {
            if (!key || !profileId) continue;
            const bound = profiles.find(p => p.id === profileId);
            if (!bound || (defaultProfile && bound.id === defaultProfile.id)) continue;
            const diff = diffSamplerParams(createBaseSamplerProfile(bound), defaultParams);
            if (Object.keys(diff).length > 0) {
                modelSettings[key] = diff;
            }
        }
    }

    if (parsed.modelOverrides && typeof parsed.modelOverrides === 'object') {
        for (const [key, ov] of Object.entries(parsed.modelOverrides)) {
            if (!key || !ov || typeof ov !== 'object') continue;
            const cleaned = sanitizeModelSettingsMap({ [key]: ov })[key];
            if (!cleaned) continue;
            modelSettings[key] = { ...(modelSettings[key] || {}), ...cleaned };
        }
    }

    const migrated = { modelSettings: sanitizeModelSettingsMap(modelSettings) };
    await writeJsonAtomic(getSettingsPath(), migrated);
    return migrated;
};

const loadSamplerProfilesDb = async () => {
    if (dbCache) return dbCache;

    const filePath = getSettingsPath();
    try {
        const raw = await fs.readFile(filePath, 'utf-8');
        const parsed = JSON.parse(raw);

        if (parsed && Array.isArray(parsed.profiles)) {
            dbCache = await migrateLegacyProfilesDb(parsed);
            return dbCache;
        }

        if (parsed && typeof parsed === 'object') {
            dbCache = {
                modelSettings: sanitizeModelSettingsMap(parsed.modelSettings || parsed.modelOverrides)
            };
            return dbCache;
        }
    } catch { }

    dbCache = { modelSettings: {} };
    await writeJsonAtomic(filePath, dbCache);
    return dbCache;
};

const saveSamplerProfilesDb = async (nextDb) => {
    const clean = {
        modelSettings: sanitizeModelSettingsMap(nextDb?.modelSettings || nextDb?.modelOverrides)
    };
    dbCache = clean;
    await writeJsonAtomic(getSettingsPath(), clean);
    return dbCache;
};

const resolveSamplerProfileForRequest = async ({ connectionId, model, basePreset = null }) => {
    const db = await loadSamplerProfilesDb();
    const base = createBaseSamplerProfile(basePreset || {});
    const bindingKey = (connectionId && model) ? `${connectionId}::${model}` : '';
    const override = bindingKey ? (db.modelSettings?.[bindingKey] || null) : null;
    return override ? { ...base, ...override } : base;
};

const samplerProfilesPlugin = async function (fastify) {
    fastify.get('/sampler_profiles', async () => {
        return await loadSamplerProfilesDb();
    });

    fastify.post('/sampler_profiles', async (request, reply) => {
        try {
            const saved = await saveSamplerProfilesDb(request.body || {});
            return { success: true, data: saved };
        } catch (err) {
            fastify.log.error(`[MODEL_SETTINGS] Ошибка записи: ${err.message}`);
            return reply.code(500).send({ success: false, error: 'Failed to save model settings' });
        }
    });
};

module.exports = samplerProfilesPlugin;
module.exports.loadSamplerProfilesDb = loadSamplerProfilesDb;
module.exports.resolveSamplerProfileForRequest = resolveSamplerProfileForRequest;
module.exports.createBaseSamplerProfile = createBaseSamplerProfile;