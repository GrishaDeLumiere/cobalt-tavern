// ФАЙЛ: core/api/providers/messageUtils.js

const splitLeadingSystem = (messages = []) => {
    let splitIdx = 0;
    while (splitIdx < messages.length && (messages[splitIdx]?.role || '').toLowerCase() === 'system') {
        splitIdx++;
    }
    return {
        systemMsgs: messages.slice(0, splitIdx),
        chatMsgs: messages.slice(splitIdx)
    };
};

module.exports = { splitLeadingSystem };