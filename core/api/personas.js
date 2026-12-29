// ФАЙЛ: core/api/personas.js
const { createEntityApi } = require('./entityApiFactory');

module.exports = async function (fastify) {
    await createEntityApi(fastify, {
        entityPrefix: '/personas',
        groupsRoute: '/persona_groups',
        avatarDirName: 'avatars',
        dataDirName: 'personas',
        orderFileName: 'personas_order.json',
        groupsFileName: 'persona_groups.json',
        legacyDbFileName: 'personas_db.json',
        legacyDbBackupName: 'personas_db.backup.json',
        legacyDbKey: 'personas',
        idPrefix: 'user_',
        defaultAvatarPrefix: 'avatar_upload_',
        groupMemberField: 'personaIds',
        groupCoverField: 'coverPersonaId',
        mediaLayout: 'flat',
        mediaRootDirName: 'personas_media',
        matchByFilenameOnImport: true,
        defaultModulesArray: true,
        logTag: 'PERSONAS'
    });
};