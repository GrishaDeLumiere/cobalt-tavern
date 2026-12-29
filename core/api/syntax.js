// ФАЙЛ: server/api/syntax.js
const fs = require('fs/promises');
const path = require('path');
const { ROOT_DATA_DIR, DEFAULT_USER } = require('../system/init');
const { resolveTemplateVariables } = require('../system/syntaxEngine');
const { applyCompiledCharacterClusters, applyCompiledPersonaClusters } = require('../system/characterResolver');

module.exports = async function (fastify, opts) {
    fastify.post('/syntax/simulate', async (request, reply) => {
        const { textNodes, charId, personaId } = request.body;

        const charsDataDir = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'characters_data');
        const personasDir = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'personas');

        let character = {};
        let persona = {};

        if (charId) {
            try {
                const charPath = path.join(charsDataDir, `${charId}.json`);
                character = JSON.parse(await fs.readFile(charPath, 'utf-8'));
                applyCompiledCharacterClusters(character);
            } catch (e) {
                console.error('[SYNTAX SIMULATOR] Ошибка чтения персонажа:', e.message);
            }
        }

        if (personaId) {
            try {
                const personaFilePath = path.join(personasDir, `${personaId}.json`);
                persona = JSON.parse(await fs.readFile(personaFilePath, 'utf-8'));
            } catch {
                persona = {};
            }

            applyCompiledPersonaClusters(persona);
        }

        const charName = character.name || 'System';
        const userName = persona.name || 'User';

        const sharedVariables = { local: new Map(), global: new Map() };
        const resolvedMap = {};

        for (const [nodeId, nodeData] of Object.entries(textNodes || {})) {
            if (!nodeData || !nodeData.text) {
                resolvedMap[nodeId] = '';
                continue;
            }

            const localUser = nodeData.localUserName || userName;
            resolvedMap[nodeId] = resolveTemplateVariables(nodeData.text, {
                charName,
                userName: localUser,
                character,
                persona,
                variables: sharedVariables,
                chat: { messages: [] },
                sysConfig: {}
            });
        }

        return { success: true, resolvedMap };
    });
};