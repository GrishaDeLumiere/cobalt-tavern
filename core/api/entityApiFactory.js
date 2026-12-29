// ФАЙЛ: core/api/entityApiFactory.js
const fs = require('fs/promises');
const path = require('path');
const { ROOT_DATA_DIR, DEFAULT_USER } = require('../system/init');
const { writeJsonAtomic } = require('../system/atomicWrite');

const sanitizeFilename = (name) => {
    if (!name) return '';
    return path.basename(String(name).trim()).replace(/[<>:"/\\|?*]/g, '_');
};

const createEntityApi = async (fastify, config) => {
    const userDir = path.join(ROOT_DATA_DIR, DEFAULT_USER);
    const avatarsDir = path.join(userDir, config.avatarDirName);
    const dataDir = path.join(userDir, config.dataDirName);
    const orderFile = path.join(userDir, config.orderFileName);
    const groupsFile = path.join(userDir, config.groupsFileName);
    const legacyDbFile = path.join(userDir, config.legacyDbFileName);
    const legacyDbBackupFile = path.join(userDir, config.legacyDbBackupName);
    const mediaRootDir = config.mediaRootDirName ? path.join(userDir, config.mediaRootDirName) : null;

    const memberField = config.groupMemberField;
    const coverField = config.groupCoverField;

    let entitiesCache = null;
    let groupsCache = null;

    const getEntityMediaDir = (entityId) => {
        const safeId = sanitizeFilename(entityId);
        if (config.mediaLayout === 'nested') {
            return path.join(avatarsDir, safeId, 'media');
        }
        return path.join(mediaRootDir, safeId);
    };

    const getEntityMediaUrl = (ownerId, filename, withVersion = false) => {
        const safeOwner = encodeURIComponent(sanitizeFilename(ownerId));
        const safeFile = encodeURIComponent(filename);
        const suffix = withVersion ? `?v=${Date.now()}` : '';
        if (config.mediaLayout === 'nested') {
            return `/data/${DEFAULT_USER}/${config.avatarDirName}/${safeOwner}/media/${safeFile}${suffix}`;
        }
        return `/data/${DEFAULT_USER}/${config.mediaRootDirName}/${safeOwner}/${safeFile}${suffix}`;
    };

    const getAvatarUrl = (filename, withVersion = false) => {
        const suffix = withVersion ? `?v=${Date.now()}` : '';
        return `/data/${DEFAULT_USER}/${config.avatarDirName}/${encodeURIComponent(filename)}${suffix}`;
    };

    const createMediaExistenceChecker = () => {
        const cache = new Map();
        return async (ownerId, fname) => {
            if (!ownerId || !fname) return false;
            const safeOwner = sanitizeFilename(ownerId);
            if (!cache.has(safeOwner)) {
                try {
                    const files = await fs.readdir(getEntityMediaDir(safeOwner));
                    cache.set(safeOwner, new Set(files));
                } catch {
                    cache.set(safeOwner, new Set());
                }
            }
            return cache.get(safeOwner).has(fname);
        };
    };

    const getGroupsData = async () => {
        if (groupsCache) return groupsCache;
        try {
            const raw = await fs.readFile(groupsFile, 'utf8');
            const parsed = JSON.parse(raw);
            groupsCache = Array.isArray(parsed) ? parsed : [];
        } catch {
            groupsCache = [];
        }
        return groupsCache;
    };

    const saveGroupsData = async (groups) => {
        groupsCache = Array.isArray(groups) ? groups : [];
        await writeJsonAtomic(groupsFile, groupsCache);
        return groupsCache;
    };

    const ensureFoldersAndMigrate = async () => {
        try { await fs.access(avatarsDir); } catch { await fs.mkdir(avatarsDir, { recursive: true }); }
        try { await fs.access(dataDir); } catch { await fs.mkdir(dataDir, { recursive: true }); }
        if (mediaRootDir) {
            try { await fs.access(mediaRootDir); } catch { await fs.mkdir(mediaRootDir, { recursive: true }); }
        }

        try {
            await fs.access(legacyDbFile);
            const raw = await fs.readFile(legacyDbFile, 'utf8');
            const parsed = JSON.parse(raw)[config.legacyDbKey] || [];

            if (parsed.length > 0) {
                console.log(`[${config.logTag}] Найдена старая база ${config.legacyDbFileName} (${parsed.length}). Разрезаем на файлы...`);
                const order = [];
                for (const item of parsed) {
                    const cleanId = item.id || `${config.idPrefix}${Date.now()}_${Math.floor(Math.random() * 10000)}`;
                    item.id = cleanId;
                    if (config.defaultModulesArray) item.modules = item.modules || [];
                    await writeJsonAtomic(path.join(dataDir, `${sanitizeFilename(cleanId)}.json`), item);
                    order.push(cleanId);
                }
                await writeJsonAtomic(orderFile, order);
            }

            await fs.rename(legacyDbFile, legacyDbBackupFile);
        } catch {
            // Старого монолита нет — штатный режим
        }
    };

    const getEntitiesData = async () => {
        if (entitiesCache) return entitiesCache;
        await ensureFoldersAndMigrate();

        let order = [];
        try {
            order = JSON.parse(await fs.readFile(orderFile, 'utf8'));
        } catch {
            order = [];
        }

        let files = [];
        try {
            files = await fs.readdir(dataDir);
        } catch {
            files = [];
        }

        const loaded = [];
        let needsOrderSave = false;

        for (const file of files) {
            if (!file.endsWith('.json')) continue;
            try {
                const raw = await fs.readFile(path.join(dataDir, file), 'utf8');
                const entity = JSON.parse(raw);
                if (entity && entity.id) {
                    if (config.defaultModulesArray) entity.modules = entity.modules || [];
                    loaded.push(entity);
                    if (!order.includes(entity.id)) {
                        order.push(entity.id);
                        needsOrderSave = true;
                    }
                }
            } catch (err) {
                console.error(`[${config.logTag}] Ошибка парсинга файла ${file}:`, err.message);
            }
        }

        const orderMap = new Map(order.map((id, idx) => [id, idx]));
        loaded.sort((a, b) => {
            const posA = orderMap.has(a.id) ? orderMap.get(a.id) : 99999;
            const posB = orderMap.has(b.id) ? orderMap.get(b.id) : 99999;
            return posA - posB;
        });

        if (needsOrderSave) {
            await writeJsonAtomic(orderFile, loaded.map(item => item.id));
        }

        entitiesCache = loaded;
        return entitiesCache;
    };

    const prefix = config.entityPrefix;

    fastify.get(prefix, async () => {
        const entities = await getEntitiesData();

        let diskFiles = [];
        try {
            diskFiles = await fs.readdir(avatarsDir);
        } catch {
            diskFiles = [];
        }
        const diskFilesSet = new Set(diskFiles);
        const hasMediaFile = createMediaExistenceChecker();

        return await Promise.all(entities.map(async (entity) => {
            const hasAvatar = entity.filename && entity.filename.trim() !== '' && diskFilesSet.has(entity.filename);
            const avatarUrl = hasAvatar ? getAvatarUrl(entity.filename) : '';

            const fullOwnerId = sanitizeFilename(entity.fullOwnerId || entity.id);
            const fullAvatarUrl = (entity.fullFilename && await hasMediaFile(fullOwnerId, entity.fullFilename))
                ? getEntityMediaUrl(fullOwnerId, entity.fullFilename)
                : '';

            const gallery = [];
            if (Array.isArray(entity.gallery)) {
                for (const item of entity.gallery) {
                    if (!item || !item.filename) continue;
                    const itemOwnerId = sanitizeFilename(item.ownerId || entity.id);
                    if (await hasMediaFile(itemOwnerId, item.filename)) {
                        gallery.push({
                            ...item,
                            ownerId: itemOwnerId,
                            url: getEntityMediaUrl(itemOwnerId, item.filename)
                        });
                    }
                }
            }

            return { ...entity, avatarUrl, fullAvatarUrl, gallery };
        }));
    });

    fastify.post(`${prefix}/sync`, async (request) => {
        const entityData = request.body;
        if (!entityData || !entityData.id) return { success: false, error: 'No ID' };

        await ensureFoldersAndMigrate();
        const entities = await getEntitiesData();
        const existingIdx = entities.findIndex(e => e.id === entityData.id);

        let finalObj = {};
        if (existingIdx > -1) {
            finalObj = { ...entities[existingIdx], ...entityData };
            entities[existingIdx] = finalObj;
        } else {
            finalObj = entityData;
            entities.unshift(finalObj);
            await writeJsonAtomic(orderFile, entities.map(e => e.id));
        }

        const safeId = sanitizeFilename(finalObj.id);
        await writeJsonAtomic(path.join(dataDir, `${safeId}.json`), finalObj);

        entitiesCache = entities;
        return { success: true };
    });

    fastify.post(`${prefix}/reorder`, async (request) => {
        const { order } = request.body || {};
        if (!Array.isArray(order)) return { success: false };

        const entities = await getEntitiesData();
        const orderMap = new Map(order.map((id, idx) => [id, idx]));
        entities.sort((a, b) => {
            const posA = orderMap.has(a.id) ? orderMap.get(a.id) : 99999;
            const posB = orderMap.has(b.id) ? orderMap.get(b.id) : 99999;
            return posA - posB;
        });

        await writeJsonAtomic(orderFile, order);
        entitiesCache = entities;
        return { success: true };
    });

    fastify.post(`${prefix}/import_mass`, async (request) => {
        const { importedData } = request.body || {};
        if (!Array.isArray(importedData)) return { success: false };

        await ensureFoldersAndMigrate();
        const current = await getEntitiesData();
        const idMap = new Map();
        const filenameMap = new Map();

        for (let i = 0; i < current.length; i++) {
            const item = current[i];
            if (item.id) idMap.set(item.id, i);
            if (config.matchByFilenameOnImport && item.filename) filenameMap.set(item.filename, i);
        }

        let isOrderChanged = false;

        for (const newItem of importedData) {
            if (!newItem) continue;
            if (!config.matchByFilenameOnImport && !newItem.id) continue;

            let targetObj = newItem;
            let matchedIdx = -1;

            if (newItem.id && idMap.has(newItem.id)) {
                matchedIdx = idMap.get(newItem.id);
            } else if (config.matchByFilenameOnImport && newItem.filename && filenameMap.has(newItem.filename)) {
                matchedIdx = filenameMap.get(newItem.filename);
            }

            if (matchedIdx > -1) {
                targetObj = { ...current[matchedIdx], ...newItem };
                current[matchedIdx] = targetObj;
            } else {
                if (!targetObj.id) {
                    targetObj.id = `${config.idPrefix}${Date.now()}_${Math.floor(Math.random() * 10000)}`;
                }
                current.push(targetObj);
                const newIdx = current.length - 1;
                idMap.set(targetObj.id, newIdx);
                if (config.matchByFilenameOnImport && targetObj.filename) {
                    filenameMap.set(targetObj.filename, newIdx);
                }
                isOrderChanged = true;
            }

            const safeId = sanitizeFilename(targetObj.id);
            await writeJsonAtomic(path.join(dataDir, `${safeId}.json`), targetObj);
        }

        if (isOrderChanged) {
            await writeJsonAtomic(orderFile, current.map(item => item.id));
        }

        entitiesCache = current;
        return { success: true };
    });

    fastify.post(`${prefix}/avatar`, async (request, reply) => {
        await ensureFoldersAndMigrate();
        const data = await request.file();
        if (!data) {
            return reply.code(400).send({ success: false, error: 'Файл не передан' });
        }

        let requestFilename = sanitizeFilename(data.fields?.filename?.value || data.filename || '');
        if (!requestFilename || requestFilename.includes('-.png') || requestFilename === '.png') {
            requestFilename = `${config.defaultAvatarPrefix}${Date.now()}.png`;
        }

        const imageBuffer = await data.toBuffer();
        await fs.writeFile(path.join(avatarsDir, requestFilename), imageBuffer);

        return {
            success: true,
            filename: requestFilename,
            avatarUrl: getAvatarUrl(requestFilename, true)
        };
    });

    fastify.delete(`${prefix}/:id`, async (request) => {
        const targetId = request.params.id;
        const safeTargetId = sanitizeFilename(targetId);
        const entities = await getEntitiesData();
        const target = entities.find(e => e.id === targetId);
        const filtered = entities.filter(e => e.id !== targetId);
        const groups = await getGroupsData();

        if (target) {
            if (target.filename) {
                const isAvatarShared = filtered.some(e => e.filename === target.filename);
                if (!isAvatarShared) {
                    try { await fs.unlink(path.join(avatarsDir, sanitizeFilename(target.filename))); } catch { }
                }
            }
            try { await fs.unlink(path.join(dataDir, `${safeTargetId}.json`)); } catch { }

            const protectedFiles = new Set();
            filtered.forEach(e => {
                if (e.fullFilename && sanitizeFilename(e.fullOwnerId || e.id) === safeTargetId) {
                    protectedFiles.add(e.fullFilename);
                }
                (e.gallery || []).forEach(item => {
                    if (item?.filename && sanitizeFilename(item.ownerId || e.id) === safeTargetId) {
                        protectedFiles.add(item.filename);
                    }
                });
            });
            groups.forEach(g => {
                (g.gallery || []).forEach(item => {
                    if (item?.filename && sanitizeFilename(item.ownerId) === safeTargetId) {
                        protectedFiles.add(item.filename);
                    }
                });
            });

            const mediaDir = getEntityMediaDir(safeTargetId);
            if (protectedFiles.size === 0) {
                try { await fs.rm(mediaDir, { recursive: true, force: true }); } catch { }
            } else {
                try {
                    const files = await fs.readdir(mediaDir);
                    for (const f of files) {
                        if (!protectedFiles.has(f)) {
                            try { await fs.unlink(path.join(mediaDir, f)); } catch { }
                        }
                    }
                } catch { }
            }

            if (config.onAfterDelete) {
                await config.onAfterDelete({ safeTargetId, avatarsDir });
            }
        }

        await writeJsonAtomic(orderFile, filtered.map(e => e.id));
        entitiesCache = filtered;

        let groupsChanged = false;
        const nextGroups = groups.map(g => {
            if (!Array.isArray(g[memberField]) || !g[memberField].includes(targetId)) return g;
            groupsChanged = true;
            const nextIds = g[memberField].filter(id => id !== targetId);
            return {
                ...g,
                [memberField]: nextIds,
                [coverField]: g[coverField] === targetId ? (nextIds[0] || '') : g[coverField]
            };
        });
        if (groupsChanged) {
            await saveGroupsData(nextGroups);
        }

        return { success: true };
    });

    fastify.post(`${prefix}/copy_avatar`, async (request) => {
        const source = sanitizeFilename(request.body?.source);
        const destination = sanitizeFilename(request.body?.destination);
        if (!source || !destination) return { success: false, error: 'Некорректные имена файлов' };

        try {
            await fs.access(path.join(avatarsDir, source));
            await fs.copyFile(path.join(avatarsDir, source), path.join(avatarsDir, destination));
            return { success: true, avatarUrl: getAvatarUrl(destination, true) };
        } catch (err) {
            return { success: false, error: err.message };
        }
    });

    fastify.post(`${prefix}/media/:id`, async (request, reply) => {
        const safeId = sanitizeFilename(request.params.id);
        if (!safeId) return reply.code(400).send({ success: false, error: 'Invalid ID' });

        const mediaDir = getEntityMediaDir(safeId);
        try { await fs.access(mediaDir); } catch { await fs.mkdir(mediaDir, { recursive: true }); }

        const data = await request.file();
        if (!data) return reply.code(400).send({ success: false, error: 'Файл не передан' });

        let ext = path.extname(data.filename || '').toLowerCase();
        if (!ext || ext.length > 6) ext = '.png';

        const savedFilename = `media_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`;
        const buffer = await data.toBuffer();
        await fs.writeFile(path.join(mediaDir, savedFilename), buffer);

        return {
            success: true,
            filename: savedFilename,
            url: getEntityMediaUrl(safeId, savedFilename, true)
        };
    });

    fastify.delete(`${prefix}/media/:id/:filename`, async (request) => {
        const safeId = sanitizeFilename(request.params.id);
        const safeFile = sanitizeFilename(request.params.filename);
        if (!safeId || !safeFile) return { success: false };

        try {
            await fs.unlink(path.join(getEntityMediaDir(safeId), safeFile));
            return { success: true };
        } catch (e) {
            return { success: e.code === 'ENOENT' };
        }
    });

    fastify.post(`${prefix}/copy_media`, async (request) => {
        const safeSrc = sanitizeFilename(request.body?.sourceId);
        const safeDst = sanitizeFilename(request.body?.destId);
        if (!safeSrc || !safeDst) return { success: false };

        try {
            await fs.access(getEntityMediaDir(safeSrc));
            await fs.cp(getEntityMediaDir(safeSrc), getEntityMediaDir(safeDst), { recursive: true });
            return { success: true };
        } catch {
            return { success: false };
        }
    });

    fastify.get(config.groupsRoute, async () => {
        const groups = await getGroupsData();
        const entities = await getEntitiesData();
        const entityMap = new Map(entities.map(e => [e.id, e]));
        const hasMediaFile = createMediaExistenceChecker();
        let needsSave = false;

        const hydrated = await Promise.all(groups.map(async (g) => {
            let rawGallery = g.gallery;
            if (!Array.isArray(rawGallery)) {
                rawGallery = [];
                const seen = new Set();
                (g[memberField] || []).forEach(memberId => {
                    const entity = entityMap.get(memberId);
                    if (!entity || !Array.isArray(entity.gallery)) return;
                    entity.gallery.forEach(item => {
                        if (!item?.filename) return;
                        const oId = item.ownerId || entity.id;
                        const key = `${oId}::${item.filename}`;
                        if (!seen.has(key)) {
                            seen.add(key);
                            rawGallery.push({ ...item, ownerId: oId });
                        }
                    });
                });
                needsSave = true;
            }

            const validGallery = [];
            for (const item of rawGallery) {
                if (!item?.filename) continue;
                const ownerId = sanitizeFilename(item.ownerId || g[coverField] || g[memberField]?.[0] || '');
                if (await hasMediaFile(ownerId, item.filename)) {
                    validGallery.push({
                        ...item,
                        ownerId,
                        url: getEntityMediaUrl(ownerId, item.filename)
                    });
                }
            }

            return { ...g, gallery: validGallery };
        }));

        if (needsSave) {
            await saveGroupsData(hydrated);
        }

        return hydrated;
    });

    fastify.post(config.groupsRoute, async (request) => {
        const incoming = request.body;
        if (!Array.isArray(incoming)) return { success: false };
        await saveGroupsData(incoming);
        return { success: true };
    });

    return { avatarsDir };
};

module.exports = { createEntityApi, sanitizeFilename };