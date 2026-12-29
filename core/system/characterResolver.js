// ФАЙЛ: core/system/characterResolver.js
const fs = require('fs/promises');
const path = require('path');

const SLOT_ORDER = ['charDescription', 'charPersonality', 'scenario', 'dialogueExamples'];
const AUTO_INCLUDE_SLOTS = new Set(['charDescription', 'charPersonality']);
const PERSONA_AUTO_INCLUDE_SLOTS = new Set(['personaDescription']);

const estimateTokens = (text) => {
    const str = String(text || '');
    if (!str.trim()) return 0;
    return Math.ceil(Buffer.byteLength(str, 'utf8') / 3.35);
};

const sanitizeCharId = (entityId) => {
    if (!entityId) return '';
    return path.basename(String(entityId).trim()).replace(/[<>:"/\\|?*]/g, '_');
};

const loadJsonEntityById = async (dirPath, entityId) => {
    const safeId = sanitizeCharId(entityId);
    if (!safeId) return null;
    try {
        const raw = await fs.readFile(path.join(dirPath, `${safeId}.json`), 'utf-8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
};

const loadCharacterById = (charsDataDir, charId) => loadJsonEntityById(charsDataDir, charId);
const loadPersonaById = (personasDir, personaId) => loadJsonEntityById(personasDir, personaId);

const replaceCardCharMacro = (text, charName) => {
    const str = String(text || '');
    const safeName = String(charName || '').trim();
    if (!str || !safeName) return str;
    return str
        .replace(/\{\{\s*char\s*\}\}/gi, () => safeName)
        .replace(/<char>/gi, () => safeName);
};

const replacePersonaUserMacro = (text, personaName) => {
    const str = String(text || '');
    const safeName = String(personaName || '').trim();
    if (!str || !safeName) return str;
    return str
        .replace(/\{\{\s*user\s*\}\}/gi, () => safeName)
        .replace(/<user>/gi, () => safeName);
};

const flattenClusterBlocks = (clusters, resolveSlot) => {
    const blocks = [];
    for (const cat of (clusters || [])) {
        const categoryName = cat?.name || '';
        for (const item of (cat?.items || [])) {
            if (!item || !item.id) continue;
            const text = String(item.text || '');
            const storedTokens = Number(item.tokens) || 0;
            blocks.push({
                id: item.id,
                name: item.name || resolveSlot(item),
                slot: resolveSlot(item),
                categoryName,
                active: item.active !== false,
                isAnchor: Boolean(item.isAnchor),
                text,
                tokens: storedTokens > 0 ? storedTokens : estimateTokens(text)
            });
        }
    }
    return blocks;
};

const getCharacterSelectableBlocks = (character) => {
    if (!character || typeof character !== 'object') return [];

    if (Array.isArray(character.clusters) && character.clusters.length > 0) {
        return flattenClusterBlocks(character.clusters, (item) => {
            const rawSlot = item.anchorId || item.targetSlot || 'charDescription';
            return SLOT_ORDER.includes(rawSlot) ? rawSlot : 'charDescription';
        });
    }

    const uid = character.id || 'legacy';
    const legacyDefs = [
        { id: `anchor_char_desc_${uid}`, name: 'Char Description (Описание)', slot: 'charDescription', text: character.description, tokens: character.tokens_desc },
        { id: `anchor_char_scenario_${uid}`, name: 'Scenario (Сценарий)', slot: 'scenario', text: character.scenario, tokens: character.tokens_scenario },
        { id: `anchor_char_personality_${uid}`, name: 'Char Personality (Характер)', slot: 'charPersonality', text: character.personality, tokens: character.tokens_personality },
        { id: `anchor_char_examples_${uid}`, name: 'Dialogue Examples (Примеры)', slot: 'dialogueExamples', text: character.mes_example, tokens: character.tokens_examples }
    ];

    return legacyDefs
        .filter(def => String(def.text || '').trim() !== '')
        .map(def => {
            const text = String(def.text || '');
            const storedTokens = Number(def.tokens) || 0;
            return {
                id: def.id,
                name: def.name,
                slot: def.slot,
                categoryName: 'ОСНОВНОЕ',
                active: true,
                isAnchor: true,
                text,
                tokens: storedTokens > 0 ? storedTokens : estimateTokens(text)
            };
        });
};

const getPersonaSelectableBlocks = (persona) => {
    if (!persona || typeof persona !== 'object') return [];

    if (Array.isArray(persona.clusters) && persona.clusters.length > 0) {
        return flattenClusterBlocks(persona.clusters, () => 'personaDescription');
    }

    const blocks = [];
    const uid = persona.id || 'legacy';
    const baseText = String(persona.text || '');
    if (baseText.trim() !== '') {
        const storedTokens = Number(persona.tokens) || 0;
        blocks.push({
            id: `anchor_persona_desc_${uid}`,
            name: 'Persona Description (Досье)',
            slot: 'personaDescription',
            categoryName: 'ОСНОВНОЕ',
            active: true,
            isAnchor: true,
            text: baseText,
            tokens: storedTokens > 0 ? storedTokens : estimateTokens(baseText)
        });
    }

    if (Array.isArray(persona.modules)) {
        let currentCat = 'ОСНОВНОЕ';
        for (const m of persona.modules) {
            if (m.type === 'category') {
                currentCat = (m.title || 'РАЗДЕЛ').toUpperCase();
                continue;
            }
            const modText = String(m.content || '');
            if (modText.trim() === '') continue;
            const storedTokens = Number(m.tokens) || 0;
            blocks.push({
                id: m.id,
                name: m.title || 'МОДУЛЬ',
                slot: 'personaDescription',
                categoryName: currentCat,
                active: m.isEnabled !== false,
                isAnchor: false,
                text: modText,
                tokens: storedTokens > 0 ? storedTokens : estimateTokens(modText)
            });
        }
    }

    return blocks;
};

const compileCharacterClusters = (clusters = []) => {
    const buckets = {
        charDescription: [],
        scenario: [],
        charPersonality: [],
        dialogueExamples: []
    };

    for (const cat of (clusters || [])) {
        for (const item of (cat?.items || [])) {
            if (item.active === false) continue;
            const txt = String(item.text || '').trim();
            if (!txt) continue;
            const slot = item.anchorId || item.targetSlot || 'charDescription';
            if (buckets[slot]) buckets[slot].push(txt);
            else buckets.charDescription.push(txt);
        }
    }

    return {
        description: buckets.charDescription.join('\n\n'),
        scenario: buckets.scenario.join('\n\n'),
        personality: buckets.charPersonality.join('\n\n'),
        mes_example: buckets.dialogueExamples.join('\n\n')
    };
};

const compilePersonaClusters = (clusters = []) => {
    const parts = [];
    for (const cat of (clusters || [])) {
        for (const item of (cat?.items || [])) {
            if (item.active === false) continue;
            const txt = String(item.text || '').trim();
            if (txt) parts.push(txt);
        }
    }
    return parts.join('\n\n');
};

const applyCompiledCharacterClusters = (character) => {
    if (!character || !Array.isArray(character.clusters) || character.clusters.length === 0) {
        return character;
    }
    const compiled = compileCharacterClusters(character.clusters);
    character.description = compiled.description;
    character.scenario = compiled.scenario;
    character.personality = compiled.personality;
    character.mes_example = compiled.mes_example;
    return character;
};

const applyCompiledPersonaClusters = (persona) => {
    if (!persona || typeof persona !== 'object') return persona;

    if (Array.isArray(persona.clusters) && persona.clusters.length > 0) {
        const compiledText = compilePersonaClusters(persona.clusters);
        persona.text = compiledText;
        persona.description = compiledText;
        return persona;
    }

    if (Array.isArray(persona.modules)) {
        const activeModules = persona.modules.filter(m =>
            m.type !== 'category' &&
            m.isEnabled !== false &&
            m.content &&
            m.content.trim() !== ''
        );
        if (activeModules.length > 0) {
            const modulesText = activeModules.map(m => m.content.trim()).join('\n\n');
            persona.text = persona.text ? `${persona.text}\n\n${modulesText}` : modulesText;
            persona.description = persona.text;
        }
    }

    return persona;
};

const resolveEntityRef = (entity, rawRef, config) => {
    const ref = rawRef && typeof rawRef === 'object' ? rawRef : {};
    const targetId = String(ref[config.idField] || '').trim();

    const makeEmpty = (status, skippedReason, name = '', tag = '') => ({
        status,
        skippedReason,
        text: '',
        tokens: 0,
        entityId: targetId,
        entityName: name,
        entityTag: tag,
        blockCount: 0
    });

    if (!targetId) return makeEmpty('unselected', 'unselected');

    if (ref[config.skipFlagField] !== false && config.activeEntity?.id && config.activeEntity.id === targetId) {
        return makeEmpty(
            config.skippedStatus,
            config.skippedReasonMain,
            entity?.name || config.activeEntity.name || '',
            entity?.tag || config.activeEntity.tag || ''
        );
    }

    if (!entity) return makeEmpty('missing', config.missingReason);

    const blocks = config.getBlocks(entity);
    let selectedBlocks;

    if (ref.includeMode === 'custom') {
        const pickedSet = new Set(Array.isArray(ref.itemIds) ? ref.itemIds : []);
        selectedBlocks = blocks.filter(b => pickedSet.has(b.id) && b.text.trim() !== '');
    } else {
        selectedBlocks = blocks.filter(b => b.active && config.autoIncludeSlots.has(b.slot) && b.text.trim() !== '');
    }

    if (selectedBlocks.length === 0) {
        return makeEmpty('empty', 'no_content', entity.name || '', entity.tag || '');
    }

    const rawJoined = selectedBlocks.map(b => b.text.trim()).join('\n\n');
    const resolvedText = config.replaceMacro(rawJoined, entity.name);
    const totalTokens = selectedBlocks.reduce((acc, b) => acc + (Number(b.tokens) || 0), 0);

    return {
        status: 'ok',
        skippedReason: null,
        text: resolvedText,
        tokens: totalTokens > 0 ? totalTokens : estimateTokens(resolvedText),
        entityId: entity.id,
        entityName: entity.name || '',
        entityTag: entity.tag || '',
        blockCount: selectedBlocks.length
    };
};

const resolveCharacterRef = (character, charRef, { mainCharacter = null } = {}) => {
    const res = resolveEntityRef(character, charRef, {
        idField: 'characterId',
        skipFlagField: 'skipIfMainChar',
        skippedStatus: 'skipped_main',
        skippedReasonMain: 'main_character',
        missingReason: 'character_not_found',
        autoIncludeSlots: AUTO_INCLUDE_SLOTS,
        activeEntity: mainCharacter,
        getBlocks: getCharacterSelectableBlocks,
        replaceMacro: replaceCardCharMacro
    });
    return {
        ...res,
        characterId: res.entityId,
        characterName: res.entityName,
        characterTag: res.entityTag
    };
};

const resolvePersonaRef = (persona, personaRef, { activePersona = null } = {}) => {
    const res = resolveEntityRef(persona, personaRef, {
        idField: 'personaId',
        skipFlagField: 'skipIfActive',
        skippedStatus: 'skipped_active',
        skippedReasonMain: 'active_persona',
        missingReason: 'persona_not_found',
        autoIncludeSlots: PERSONA_AUTO_INCLUDE_SLOTS,
        activeEntity: activePersona,
        getBlocks: getPersonaSelectableBlocks,
        replaceMacro: replacePersonaUserMacro
    });
    return {
        ...res,
        personaId: res.entityId,
        personaName: res.entityName,
        personaTag: res.entityTag
    };
};

module.exports = {
    SLOT_ORDER,
    AUTO_INCLUDE_SLOTS,
    PERSONA_AUTO_INCLUDE_SLOTS,
    estimateTokens,
    sanitizeCharId,
    loadCharacterById,
    loadPersonaById,
    replaceCardCharMacro,
    replacePersonaUserMacro,
    getCharacterSelectableBlocks,
    getPersonaSelectableBlocks,
    compileCharacterClusters,
    compilePersonaClusters,
    applyCompiledCharacterClusters,
    applyCompiledPersonaClusters,
    resolveCharacterRef,
    resolvePersonaRef
};