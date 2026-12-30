// ФАЙЛ: core/system/chatLoader.js
const fs = require('fs/promises');
const path = require('path');

const resolveSafeChatPath = (chatsDir, chatId) => {
    if (!chatsDir || !chatId) return null;
    let cleanChatId = String(chatId);
    try { cleanChatId = decodeURIComponent(cleanChatId); } catch (_) { }

    const rootDir = path.resolve(chatsDir);
    const targetPath = path.resolve(rootDir, cleanChatId);
    if (!targetPath.startsWith(rootDir + path.sep)) return null;
    return targetPath;
};

const loadChatById = async (chatsDir, chatId, logPrefix = 'CHAT_LOADER') => {
    const filePath = resolveSafeChatPath(chatsDir, chatId);
    if (!filePath) return null;

    const chatRaw = await fs.readFile(filePath, 'utf-8');
    const lines = chatRaw.split('\n').filter(l => l.trim());
    if (lines.length === 0) return null;

    const meta = JSON.parse(lines[0]);
    const messages = [];
    for (let i = 1; i < lines.length; i++) {
        try {
            messages.push(JSON.parse(lines[i]));
        } catch (parseErr) {
            console.warn(`[${logPrefix}] Битая строка ${i} пропущена:`, parseErr.message);
        }
    }

    return {
        character_name: meta.character_name || 'System',
        user_name: meta.user_name || 'User',
        chat_metadata: meta.chat_metadata || {},
        messages
    };
};

module.exports = { resolveSafeChatPath, loadChatById };