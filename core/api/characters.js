// ФАЙЛ: core/api/characters.js
const fs = require('fs/promises');
const path = require('path');
const { createEntityApi, sanitizeFilename } = require('./entityApiFactory');

module.exports = async function (fastify) {
    const { avatarsDir } = await createEntityApi(fastify, {
        entityPrefix: '/characters',
        groupsRoute: '/character_groups',
        avatarDirName: 'characters',
        dataDirName: 'characters_data',
        orderFileName: 'characters_order.json',
        groupsFileName: 'character_groups.json',
        legacyDbFileName: 'characters_db.json',
        legacyDbBackupName: 'characters_db.backup.json',
        legacyDbKey: 'characters',
        idPrefix: 'char_',
        defaultAvatarPrefix: 'char_avatar_',
        groupMemberField: 'charIds',
        groupCoverField: 'coverCharId',
        mediaLayout: 'nested',
        matchByFilenameOnImport: false,
        defaultModulesArray: false,
        logTag: 'CHARACTERS',
        onAfterDelete: async ({ safeTargetId, avatarsDir: dir }) => {
            if (!safeTargetId) return;
            const entityRoot = path.join(dir, safeTargetId);
            const attachDir = path.join(entityRoot, 'attachments');
            try { await fs.rm(attachDir, { recursive: true, force: true }); } catch { }
            try {
                const remaining = await fs.readdir(entityRoot);
                if (remaining.length === 0) await fs.rmdir(entityRoot);
            } catch { }
        }
    });

    fastify.get('/characters/attachments/:id', async (request) => {
        const charId = sanitizeFilename(request.params.id);
        const attachDir = path.join(avatarsDir, charId, 'attachments');
        try {
            const files = await fs.readdir(attachDir);
            return { success: true, files };
        } catch {
            return { success: true, files: [] };
        }
    });

    fastify.delete('/characters/attachments/:id/:filename', async (request) => {
        const charId = sanitizeFilename(request.params.id);
        const filename = sanitizeFilename(request.params.filename);
        if (!charId || !filename) return { success: false };

        const attachDir = path.join(avatarsDir, charId, 'attachments');
        try {
            await fs.unlink(path.join(attachDir, filename));
            return { success: true };
        } catch {
            return { success: false };
        }
    });
};