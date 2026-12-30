// ФАЙЛ: core/system/syntax/declarations/env-nodes.js
const { CobaltRegistry, CobaltCategory, CobaltValueType } = require('../core/CobaltRegistry.js');

function registerEnvNodes() {

    CobaltRegistry.registerNode('user', {
        category: CobaltCategory.NAMES,
        description: 'Имя активной персоны пользователя.',
        example: '{{user}}',
        handler: ({ env }) => env.names.user || '',
    });

    CobaltRegistry.registerNode('char', {
        category: CobaltCategory.NAMES,
        description: 'Имя текущего персонажа.',
        example: '{{char}}',
        handler: ({ env }) => env.names.char || '',
    });

    CobaltRegistry.registerNode('charPrompt', {
        category: CobaltCategory.CHARACTER,
        description: 'Системный промпт из карточки персонажа.',
        example: '{{charPrompt}}',
        handler: ({ env, resolve }) => resolve(env.character?.charPrompt || ''),
    });

    CobaltRegistry.registerNode('charInstruction', {
        category: CobaltCategory.CHARACTER,
        description: 'Инструкция пост-истории из карточки персонажа.',
        example: '{{charInstruction}}',
        handler: ({ env, resolve }) => resolve(env.character?.charInstruction || ''),
    });

    CobaltRegistry.registerNode('charDescription', {
        aliases: [{ alias: 'description' }],
        category: CobaltCategory.CHARACTER,
        description: 'Описание персонажа.',
        example: '{{charDescription}}',
        handler: ({ env, resolve }) => resolve(env.character?.description || ''),
    });

    CobaltRegistry.registerNode('charPersonality', {
        aliases: [{ alias: 'personality' }],
        category: CobaltCategory.CHARACTER,
        description: 'Характер персонажа.',
        example: '{{charPersonality}}',
        handler: ({ env, resolve }) => resolve(env.character?.personality || ''),
    });

    CobaltRegistry.registerNode('charScenario', {
        aliases: [{ alias: 'scenario' }],
        category: CobaltCategory.CHARACTER,
        description: 'Сценарий из карточки персонажа.',
        example: '{{charScenario}}',
        handler: ({ env, resolve }) => resolve(env.character?.scenario || ''),
    });

    CobaltRegistry.registerNode('persona', {
        category: CobaltCategory.CHARACTER,
        description: 'Полное описание активной персоны пользователя.',
        example: '{{persona}}',
        handler: ({ env, resolve }) => resolve(env.character?.persona || ''),
    });

    CobaltRegistry.registerNode('mesExamplesRaw', {
        category: CobaltCategory.CHARACTER,
        description: 'Сырые примеры диалогов из карточки персонажа.',
        example: '{{mesExamplesRaw}}',
        handler: ({ env, resolve }) => resolve(env.character?.mesExamplesRaw || ''),
    });

    CobaltRegistry.registerNode('charFirstMessage', {
        aliases: [{ alias: 'greeting' }],
        category: CobaltCategory.CHARACTER,
        description: 'Приветствие персонажа по индексу (0 — основное).',
        example: '{{charFirstMessage::0}}',
        unnamedArgs: [{ name: 'index', optional: true, defaultValue: '0', type: CobaltValueType.INTEGER }],
        handler: ({ env, unnamedArgs: [index], resolve }) => {
            const i = Number(index ?? 0);
            if (i === 0) return resolve(env.character?.firstMessage || '');
            const alt = env.character?.alternateGreetings;
            if (!Array.isArray(alt)) return '';
            return resolve(alt[i - 1] || '');
        },
    });

    CobaltRegistry.registerNode('model', {
        category: CobaltCategory.STATE,
        description: 'Имя текущей модели LLM.',
        example: '{{model}}',
        handler: ({ env }) => env.system?.model || '',
    });
}

module.exports = { registerEnvNodes };