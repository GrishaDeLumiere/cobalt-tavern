// ФАЙЛ: core/api/sampler_profiles.js
const fs = require('fs/promises');
const path = require('path');
const { ROOT_DATA_DIR, DEFAULT_USER } = require('../system/init');
const { writeJsonAtomic } = require('../system/atomicWrite');

const getUserDir = () => path.join(ROOT_DATA_DIR, DEFAULT_USER);
const getProfilesPath = () => path.join(getUserDir(), 'sampler_profiles.json');
const getLegacyPresetsDir = () => path.join(getUserDir(), 'ai_presets');

const createBaseSamplerProfile = (overrides = {}) => {
    const id = overrides.id || `sp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    return {
        id,
        name: overrides.name || 'DEFAULT PROFILE',
        tag: overrides.tag || 'BASE SAMPLING PROFILE',

        // --- Контекст и лимиты ---
        context: Number(overrides.context ?? 32768),
        max_tokens: Number(overrides.max_tokens ?? 4096),

        // --- Основные сэмплеры и флаги отправки (omit-when-disabled) ---
        send_temperature: overrides.send_temperature ?? true,
        temp: Number(overrides.temp ?? 1.0),
        send_top_p: overrides.send_top_p ?? true,
        top_p: Number(overrides.top_p ?? 1.0),
        send_top_k: overrides.send_top_k ?? false,
        top_k: Number(overrides.top_k ?? 0),
        min_p: Number(overrides.min_p ?? 0.0),
        top_a: Number(overrides.top_a ?? 0.0),

        // --- Штрафы (раздельно: repeat_penalty vs frequency/presence) ---
        rep_pen: Number(overrides.rep_pen ?? 1.0),
        repeat_last_n: Number(overrides.repeat_last_n ?? 64),
        frequency_penalty: Number(overrides.frequency_penalty ?? 0.0),
        presence_penalty: Number(overrides.presence_penalty ?? 0.0),

        // --- Локальные / llama.cpp RP-сэмплеры ---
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

        // --- Воспроизводимость и стоп-последовательности ---
        seed: overrides.seed ?? -1,
        stop_sequences: overrides.stop_sequences ?? '',

        // --- Размышления (универсальные) ---
        reasoning_open_tag: overrides.reasoning_open_tag || '<think>',
        reasoning_close_tag: overrides.reasoning_close_tag || '</think>',
        reasoning_effort: overrides.reasoning_effort || 'auto',
        reasoning_prefill: Boolean(overrides.reasoning_prefill),
        local_thinking: overrides.local_thinking || 'auto',

        // --- Поток, Vision и поведение ---
        stream: overrides.stream !== false,
        native_system_prompt: overrides.native_system_prompt !== false,
        single_turn_mode: Boolean(overrides.single_turn_mode),
        send_attachments: overrides.send_attachments !== false,
        vision_depth: Number(overrides.vision_depth ?? 5),

        // --- OpenAI ---
        openai_verbosity: overrides.openai_verbosity || 'auto',

        // --- Google Gemini ---
        google_interactions_api: Boolean(overrides.google_interactions_api),
        google_send_safety: overrides.google_send_safety !== false,
        google_advanced_safety: Boolean(overrides.google_advanced_safety),
        google_thinking_summaries: overrides.google_thinking_summaries || 'auto',
        google_media_resolution: overrides.google_media_resolution || 'auto',

        // --- Anthropic Claude ---
        claude_api_version: overrides.claude_api_version || '2023-06-01',
        claude_thinking_type: overrides.claude_thinking_type || 'auto',
        claude_thinking_display: overrides.claude_thinking_display || 'auto',
        claude_thinking_budget: Number(overrides.claude_thinking_budget ?? 8192)
    };
};

const extractFromLegacyPreset = (preset) => {
    const id = `sp_mig_${String(preset.id || Date.now()).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    return createBaseSamplerProfile({
        id,
        name: preset.name || 'Imported Profile',
        tag: preset.tag || 'MIGRATED FROM PRESET',
        context: preset.context,
        max_tokens: preset.max_tokens,
        temp: preset.temp,
        send_temperature: preset.temp !== undefined,
        top_p: preset.top_p,
        send_top_p: preset.top_p !== undefined,
        top_k: preset.top_k,
        send_top_k: Number(preset.top_k) > 0,
        min_p: preset.min_p,
        rep_pen: preset.rep_pen,
        frequency_penalty: 0.0,
        presence_penalty: 0.0,
        mirostat: preset.mirostat,
        reasoning_open_tag: preset.reasoning_open_tag,
        reasoning_close_tag: preset.reasoning_close_tag,
        reasoning_effort: preset.reasoning_effort,
        reasoning_prefill: preset.reasoning_prefill,
        local_thinking: preset.local_thinking,
        stream: preset.stream,
        native_system_prompt: preset.native_system_prompt,
        single_turn_mode: preset.single_turn_mode,
        send_attachments: preset.send_attachments,
        vision_depth: preset.vision_depth,
        google_interactions_api: preset.google_interactions_api,
        google_send_safety: preset.google_send_safety,
        google_advanced_safety: preset.google_advanced_safety
    });
};

let dbCache = null;

const migrateFromLegacyPresets = async () => {
    const migrated = [];
    try {
        const files = await fs.readdir(getLegacyPresetsDir());
        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            try {
                const raw = await fs.readFile(path.join(getLegacyPresetsDir(), file), 'utf-8');
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    migrated.push(extractFromLegacyPreset(parsed));
                }
            } catch { }
        }
    } catch { }

    if (migrated.length === 0) {
        migrated.push(createBaseSamplerProfile({
            id: 'sp_default',
            name: 'Default',
            tag: 'BASE PROFILE'
        }));
    }

    return {
        defaultProfileId: migrated[0].id,
        modelBindings: {},
        modelOverrides: {},
        profiles: migrated
    };
};

const sanitizeOverridesMap = (rawOverrides) => {
    const clean = {};
    if (!rawOverrides || typeof rawOverrides !== 'object') return clean;
    for (const [key, val] of Object.entries(rawOverrides)) {
        if (!key || !val || typeof val !== 'object' || Array.isArray(val)) continue;
        if (Object.keys(val).length > 0) {
            clean[key] = { ...val };
        }
    }
    return clean;
};

const loadSamplerProfilesDb = async () => {
    if (dbCache) return dbCache;

    const filePath = getProfilesPath();
    try {
        const raw = await fs.readFile(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.profiles) && parsed.profiles.length > 0) {
            dbCache = {
                defaultProfileId: parsed.defaultProfileId || parsed.profiles[0].id,
                modelBindings: (parsed.modelBindings && typeof parsed.modelBindings === 'object') ? parsed.modelBindings : {},
                modelOverrides: sanitizeOverridesMap(parsed.modelOverrides),
                profiles: parsed.profiles.map(p => createBaseSamplerProfile(p))
            };
            return dbCache;
        }
    } catch { }

    dbCache = await migrateFromLegacyPresets();
    await writeJsonAtomic(filePath, dbCache);
    return dbCache;
};

const saveSamplerProfilesDb = async (nextDb) => {
    const safeProfiles = Array.isArray(nextDb?.profiles)
        ? nextDb.profiles.map(p => createBaseSamplerProfile(p))
        : [];

    if (safeProfiles.length === 0) {
        safeProfiles.push(createBaseSamplerProfile({ id: 'sp_default', name: 'Default' }));
    }

    const validIds = new Set(safeProfiles.map(p => p.id));
    const defaultProfileId = validIds.has(nextDb?.defaultProfileId)
        ? nextDb.defaultProfileId
        : safeProfiles[0].id;

    const cleanBindings = {};
    if (nextDb?.modelBindings && typeof nextDb.modelBindings === 'object') {
        for (const [k, v] of Object.entries(nextDb.modelBindings)) {
            if (k && validIds.has(v)) {
                cleanBindings[k] = v;
            }
        }
    }

    const cleanOverrides = sanitizeOverridesMap(nextDb?.modelOverrides);

    dbCache = {
        defaultProfileId,
        modelBindings: cleanBindings,
        modelOverrides: cleanOverrides,
        profiles: safeProfiles
    };
    await writeJsonAtomic(getProfilesPath(), dbCache);
    return dbCache;
};

const resolveSamplerProfileForRequest = async ({ connectionId, model, explicitProfileId }) => {
    const db = await loadSamplerProfilesDb();
    let base = null;
    const bindingKey = (connectionId && model) ? `${connectionId}::${model}` : '';

    if (bindingKey) {
        const boundId = db.modelBindings?.[bindingKey];
        if (boundId) base = db.profiles.find(p => p.id === boundId) || null;
    }
    if (!base && explicitProfileId) {
        base = db.profiles.find(p => p.id === explicitProfileId) || null;
    }
    if (!base) {
        base = db.profiles.find(p => p.id === db.defaultProfileId) || db.profiles[0] || null;
    }
    if (!base) return null;

    const override = bindingKey ? (db.modelOverrides?.[bindingKey] || null) : null;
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
            fastify.log.error(`[SAMPLER_PROFILES] Ошибка записи: ${err.message}`);
            return reply.code(500).send({ success: false, error: 'Failed to save sampler profiles' });
        }
    });

    fastify.post('/sampler_profiles/bind', async (request, reply) => {
        const { connectionId, model, profileId } = request.body || {};
        if (!connectionId || !model) {
            return reply.code(400).send({ success: false, error: 'Missing connectionId or model' });
        }

        const db = await loadSamplerProfilesDb();
        const key = `${connectionId}::${model}`;
        const nextBindings = { ...(db.modelBindings || {}) };

        if (!profileId) {
            delete nextBindings[key];
        } else {
            if (!db.profiles.some(p => p.id === profileId)) {
                return reply.code(404).send({ success: false, error: 'Sampler profile not found' });
            }
            nextBindings[key] = profileId;
        }

        const saved = await saveSamplerProfilesDb({ ...db, modelBindings: nextBindings });
        return { success: true, data: saved };
    });

    fastify.delete('/sampler_profiles/:id', async (request, reply) => {
        const targetId = String(request.params.id || '').trim();
        const db = await loadSamplerProfilesDb();
        if (db.profiles.length <= 1) {
            return reply.code(400).send({ success: false, error: 'Cannot delete the last sampler profile' });
        }
        const remaining = db.profiles.filter(p => p.id !== targetId);
        if (remaining.length === db.profiles.length) {
            return { success: true, data: db };
        }
        const saved = await saveSamplerProfilesDb({
            ...db,
            profiles: remaining
        });
        return { success: true, data: saved };
    });
};

module.exports = samplerProfilesPlugin;
module.exports.loadSamplerProfilesDb = loadSamplerProfilesDb;
module.exports.resolveSamplerProfileForRequest = resolveSamplerProfileForRequest;
module.exports.createBaseSamplerProfile = createBaseSamplerProfile;