// ФАЙЛ: core/system/chatMessageCodec.js

const getMessageText = (msg) => {
    if (!msg || typeof msg !== 'object') return '';
    if (Array.isArray(msg.swipes) && msg.swipes.length > 0) {
        const idx = Number.isInteger(msg.swipe_id) && msg.swipe_id >= 0 && msg.swipe_id < msg.swipes.length
            ? msg.swipe_id
            : 0;
        const val = msg.swipes[idx];
        return typeof val === 'string' ? val : String(val ?? '');
    }
    return typeof msg.mes === 'string' ? msg.mes : String(msg.mes ?? '');
};

const normalizeMessage = (msg) => {
    if (!msg || typeof msg !== 'object') return msg;

    const hasSwipesArray = Array.isArray(msg.swipes) && msg.swipes.length > 0;
    const swipes = hasSwipesArray
        ? msg.swipes.map(item => (typeof item === 'string' ? item : String(item ?? '')))
        : [typeof msg.mes === 'string' ? msg.mes : String(msg.mes ?? '')];

    const rawId = Number.isInteger(msg.swipe_id) ? msg.swipe_id : 0;
    const safeId = rawId >= 0 && rawId < swipes.length ? rawId : 0;

    if (hasSwipesArray && typeof msg.mes === 'string' && swipes[safeId] === '' && msg.mes !== '') {
        swipes[safeId] = msg.mes;
    }

    const { mes, swipe_id, swipes: _oldSwipes, ...rest } = msg;
    const normalized = { ...rest, swipes };
    if (swipes.length > 1) {
        normalized.swipe_id = safeId;
    }
    return normalized;
};

const hasLegacyMessageShape = (msg) => {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.mes !== undefined) return true;
    if (!Array.isArray(msg.swipes) || msg.swipes.length === 0) return true;
    if (msg.swipes.length <= 1 && msg.swipe_id !== undefined) return true;
    return false;
};

module.exports = { getMessageText, normalizeMessage, hasLegacyMessageShape };