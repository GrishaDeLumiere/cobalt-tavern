// ФАЙЛ: core/system/syntax/declarations/state-nodes.js
const { CobaltRegistry, CobaltCategory, CobaltValueType } = require('../core/CobaltRegistry.js');

function registerStateNodes() {
    CobaltRegistry.registerNode('lastGenerationType', {
        category: CobaltCategory.STATE,
        description: 'Тип последней генерации (например normal).',
        example: '{{lastGenerationType}}',
        handler: ({ env }) => {
            return env.serverLayer?.sysConfig?.lastGenerationType || 'normal';
        },
    });

    CobaltRegistry.registerNode('hasExtension', {
        category: CobaltCategory.STATE,
        description: 'Проверяет, включено ли указанное расширение (true/false).',
        example: '{{hasExtension::memory}}',
        unnamedArgs: [{ name: 'extensionName', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [extensionName] }) => {
            const extensions = env.serverLayer?.sysConfig?.extensions || {};
            return extensions[extensionName] ? 'true' : 'false';
        },
    });
}

module.exports = { registerStateNodes };