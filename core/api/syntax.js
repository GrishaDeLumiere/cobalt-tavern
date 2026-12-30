// ФАЙЛ: core/api/syntax.js
const path = require('path');
const { ROOT_DATA_DIR, DEFAULT_USER } = require('../system/init');
const { resolveTemplateVariables, getMacroCatalog } = require('../system/syntaxEngine');
const {
    loadCharacterById,
    loadPersonaById,
    applyCompiledCharacterClusters,
    applyCompiledPersonaClusters
} = require('../system/characterResolver');
const { loadChatById } = require('../system/chatLoader');

module.exports = async function (fastify) {
    const userDir = path.join(ROOT_DATA_DIR, DEFAULT_USER);
    const charsDataDir = path.join(userDir, 'characters_data');
    const personasDir = path.join(userDir, 'personas');
    const chatsDir = path.join(userDir, 'chats');

    fastify.get('/syntax/catalog', async () => {
        return {
            success: true,
            ...getMacroCatalog()
        };
    });

    fastify.post('/syntax/simulate', async (request) => {
        const {
            textNodes = {},
            charId = null,
            personaId = null,
            chatId = null,
            sysConfig = {}
        } = request.body || {};

        let character = {};
        let persona = {};
        let chat = { messages: [] };

        if (charId) {
            const loadedChar = await loadCharacterById(charsDataDir, charId);
            if (loadedChar) {
                character = applyCompiledCharacterClusters(loadedChar);
            }
        }

        if (personaId) {
            const loadedPersona = await loadPersonaById(personasDir, personaId);
            if (loadedPersona) {
                persona = applyCompiledPersonaClusters(loadedPersona);
            }
        }

        if (chatId) {
            try {
                const loadedChat = await loadChatById(chatsDir, chatId, 'SYNTAX_SIM');
                if (loadedChat) chat = loadedChat;
            } catch (e) {
                fastify.log.warn(`[SYNTAX SIMULATOR] Ошибка чтения чата ${chatId}: ${e.message}`);
            }
        }

        const charName = character.name || chat.character_name || 'System';
        const userName = persona.name || chat.user_name || 'User';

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
                chat,
                sysConfig
            });
        }

        return {
            success: true,
            resolvedMap,
            variables: {
                local: Object.fromEntries(sharedVariables.local),
                global: Object.fromEntries(sharedVariables.global)
            }
        };
    });
};