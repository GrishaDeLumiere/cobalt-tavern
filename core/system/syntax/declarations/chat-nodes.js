// ФАЙЛ: core/system/syntax/declarations/chat-nodes.js
const { CobaltRegistry, CobaltCategory, CobaltValueType } = require('../core/CobaltRegistry.js');
const { getMessageText } = require('../../chatMessageCodec.js');

function registerChatNodes() {
    const getChat = (env) => env.serverLayer?.chat?.messages || [];

    const getLastMessageId = (env, filter = null) => {
        const chat = getChat(env);
        if (!chat || chat.length === 0) return null;

        for (let i = chat.length - 1; i >= 0; i--) {
            const message = chat[i];
            if (message.isHidden) continue;
            if (getMessageText(message).trim() === '' && !message.extra?.attachments?.length) continue;
            if (!filter || filter(message)) return i;
        }
        return null;
    };

    CobaltRegistry.registerNode('lastMessage', {
        category: CobaltCategory.CHAT,
        description: 'Текст последнего видимого сообщения в чате.',
        example: '{{lastMessage}}',
        handler: ({ env }) => {
            const mid = getLastMessageId(env);
            return mid !== null ? getMessageText(getChat(env)[mid]) : '';
        },
    });

    CobaltRegistry.registerNode('lastMessageId', {
        category: CobaltCategory.CHAT,
        returnType: CobaltValueType.INTEGER,
        description: 'Индекс последнего видимого сообщения в чате.',
        example: '{{lastMessageId}}',
        handler: ({ env }) => {
            const mid = getLastMessageId(env);
            return mid !== null ? String(mid) : '';
        },
    });

    CobaltRegistry.registerNode('lastUserMessage', {
        category: CobaltCategory.CHAT,
        description: 'Текст последнего сообщения пользователя.',
        example: '{{lastUserMessage}}',
        handler: ({ env }) => {
            const mid = getLastMessageId(env, m => m.is_user && !m.is_system);
            return mid !== null ? getMessageText(getChat(env)[mid]) : '';
        },
    });

    CobaltRegistry.registerNode('lastCharMessage', {
        category: CobaltCategory.CHAT,
        description: 'Текст последнего сообщения персонажа.',
        example: '{{lastCharMessage}}',
        handler: ({ env }) => {
            const mid = getLastMessageId(env, m => !m.is_user && !m.is_system);
            return mid !== null ? getMessageText(getChat(env)[mid]) : '';
        },
    });

    CobaltRegistry.registerNode('allChatRange', {
        category: CobaltCategory.CHAT,
        description: 'Диапазон индексов всех сообщений чата (например 0-12).',
        example: '{{allChatRange}}',
        handler: ({ env }) => {
            const chat = getChat(env);
            if (!chat || chat.length === 0) return '';
            return `0-${chat.length - 1}`;
        },
    });

    CobaltRegistry.registerNode('firstIncludedMessageId', {
        category: CobaltCategory.CHAT,
        returnType: CobaltValueType.INTEGER,
        description: 'Индекс первого сообщения, попавшего в контекст.',
        example: '{{firstIncludedMessageId}}',
        handler: () => '0',
    });

    CobaltRegistry.registerNode('firstDisplayedMessageId', {
        category: CobaltCategory.CHAT,
        returnType: CobaltValueType.INTEGER,
        description: 'Индекс первого отображаемого сообщения.',
        example: '{{firstDisplayedMessageId}}',
        handler: () => '0',
    });

    CobaltRegistry.registerNode('lastSwipeId', {
        category: CobaltCategory.CHAT,
        returnType: CobaltValueType.INTEGER,
        description: 'Номер последнего свайпа.',
        example: '{{lastSwipeId}}',
        handler: () => '1',
    });

    CobaltRegistry.registerNode('currentSwipeId', {
        category: CobaltCategory.CHAT,
        returnType: CobaltValueType.INTEGER,
        description: 'Номер активного свайпа.',
        example: '{{currentSwipeId}}',
        handler: () => '1',
    });
}

module.exports = { registerChatNodes };