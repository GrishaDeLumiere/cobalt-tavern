// ФАЙЛ: core/system/syntax/declarations/instruct-nodes.js
const { CobaltRegistry, CobaltCategory } = require('../core/CobaltRegistry.js');

function registerInstructNodes() {
    const getInst = (env) => env.serverLayer?.sysConfig?.instruct || {};
    const getSys = (env) => env.serverLayer?.sysConfig?.sysprompt || {};

    function registerSimple(names, getValueFn, description, category = CobaltCategory.PROMPTS) {
        const [primary, ...aliasNames] = names;
        const aliases = aliasNames.map(alias => ({ alias }));
        CobaltRegistry.registerNode(primary, {
            category,
            description,
            example: `{{${primary}}}`,
            aliases: aliases.length > 0 ? aliases : undefined,
            handler: ({ env }) => getValueFn(env) || '',
        });
    }

    registerSimple(['instructStoryStringPrefix'], env => getInst(env).story_string_prefix, 'Префикс строки истории из настроек instruct.');
    registerSimple(['instructStoryStringSuffix'], env => getInst(env).story_string_suffix, 'Суффикс строки истории из настроек instruct.');

    registerSimple(['instructUserPrefix', 'instructInput'], env => getInst(env).input_sequence, 'Префикс реплики пользователя.');
    registerSimple(['instructUserSuffix'], env => getInst(env).input_suffix, 'Суффикс реплики пользователя.');

    registerSimple(['instructAssistantPrefix', 'instructOutput'], env => getInst(env).output_sequence, 'Префикс ответа ассистента.');
    registerSimple(['instructAssistantSuffix', 'instructSeparator'], env => getInst(env).output_suffix, 'Суффикс ответа ассистента.');

    registerSimple(['instructSystemPrefix'], env => getInst(env).system_sequence, 'Префикс системного блока.');
    registerSimple(['instructSystemSuffix'], env => getInst(env).system_suffix, 'Суффикс системного блока.');

    registerSimple(['instructFirstAssistantPrefix', 'instructFirstOutputPrefix'], env => getInst(env).first_output_sequence || getInst(env).output_sequence, 'Префикс первого ответа ассистента.');
    registerSimple(['instructLastAssistantPrefix', 'instructLastOutputPrefix'], env => getInst(env).last_output_sequence || getInst(env).output_sequence, 'Префикс последнего ответа ассистента.');

    registerSimple(['instructStop'], env => getInst(env).stop_sequence, 'Стоп-последовательность режима instruct.');
    registerSimple(['instructUserFiller'], env => getInst(env).user_alignment_message, 'Служебное сообщение выравнивания роли пользователя.');
    registerSimple(['instructSystemInstructionPrefix'], env => getInst(env).last_system_sequence, 'Префикс завершающей системной инструкции.');

    registerSimple(['instructFirstUserPrefix', 'instructFirstInput'], env => getInst(env).first_input_sequence || getInst(env).input_sequence, 'Префикс первого сообщения пользователя.');
    registerSimple(['instructLastUserPrefix', 'instructLastInput'], env => getInst(env).last_input_sequence || getInst(env).input_sequence, 'Префикс последнего сообщения пользователя.');

    registerSimple(['defaultSystemPrompt', 'instructSystem', 'instructSystemPrompt'], env => getSys(env).content, 'Системный промпт по умолчанию.');

    CobaltRegistry.registerNode('systemPrompt', {
        category: CobaltCategory.PROMPTS,
        description: 'Активный системный промпт с учётом приоритета карточки персонажа.',
        example: '{{systemPrompt}}',
        handler: ({ env }) => {
            const preferCharPrompt = env.serverLayer?.sysConfig?.prefer_character_prompt;
            if (preferCharPrompt && env.character?.charPrompt) {
                return env.character.charPrompt;
            }
            return getSys(env).content || '';
        },
    });

    const getCtx = (env) => env.serverLayer?.sysConfig?.context || {};
    registerSimple(['exampleSeparator', 'chatSeparator'], env => getCtx(env).example_separator, 'Разделитель между примерами диалогов.');
    registerSimple(['chatStart'], env => getCtx(env).chat_start, 'Маркер начала истории чата.');
}

module.exports = { registerInstructNodes };