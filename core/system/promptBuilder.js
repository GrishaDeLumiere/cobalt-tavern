// ФАЙЛ: server/system/promptBuilder.js
const fs = require('fs/promises');
const path = require('path');
const { ROOT_DATA_DIR, DEFAULT_USER } = require('./init');
const { resolveTemplateVariables } = require('./syntaxEngine');
const { scanLorebooks } = require('./loreEngine');
const { stripThoughts } = require('./thoughtEngine');
const { applyCompiledCharacterClusters, applyCompiledPersonaClusters } = require('./characterResolver');
const { getMessageText } = require('./chatMessageCodec');

// --- ФУНКЦИЯ ПОСТОБРАБОТКИ ФИНАЛЬНОГО МАССИВА (STRICT / MERGE) ---
const applyPostProcessing = (messages, mode) => {
    if (!messages || messages.length === 0) return [];

    // ШАГ 0: Вычищаем призрачные (пустые) сообщения и служебную глубину перед отправкой в API
    const validMessages = messages
        .filter(msg =>
            (msg.content && String(msg.content).trim() !== '') ||
            (msg.images && msg.images.length > 0)
        )
        .map(({ depth, ...rest }) => rest);

    if (mode === 'none' || !mode) return validMessages;

    let processed = [];

    // Шаг 1: В semi_strict / strict сохраняем стартовый блок system,
    // а system-инъекции внутри диалога переводим в user
    let pastLeadingSystem = false;
    validMessages.forEach(msg => {
        let role = (msg.role || 'system').toLowerCase();
        if (mode === 'semi_strict' || mode === 'strict') {
            if (role === 'system' && !pastLeadingSystem) {
                role = 'system';
            } else {
                pastLeadingSystem = true;
                if (role === 'system') {
                    role = 'user';
                }
            }
        }
        processed.push({ ...msg, role, images: msg.images || [] });
    });

    // Шаг 2: Слияние соседних одинаковых ролей (Merge)
    let merged = [];
    let currentGroup = null;

    processed.forEach(msg => {
        if (!currentGroup) {
            currentGroup = { ...msg, images: [...(msg.images || [])] };
        } else {
            if (currentGroup.role === msg.role) {
                currentGroup.content += `\n\n${msg.content}`;
                if (msg.images && msg.images.length > 0) {
                    currentGroup.images.push(...msg.images);
                }
            } else {
                merged.push(currentGroup);
                currentGroup = { ...msg, images: [...(msg.images || [])] };
            }
        }
    });
    if (currentGroup) merged.push(currentGroup);

    // Шаг 3: Strict Padding (если после стартового system первым идёт assistant)
    if (mode === 'strict' && merged.length > 0) {
        const firstNonSystemIdx = merged.findIndex(m => m.role !== 'system');
        if (firstNonSystemIdx !== -1 && merged[firstNonSystemIdx].role === 'assistant') {
            merged.splice(firstNonSystemIdx, 0, {
                role: 'user',
                content: '...',
                images: []
            });
        }
    }

    return merged;
};

// --- ИНЖЕКТОР АВТОРСКИХ ЗАМЕТОК (A/N) ---
const injectAuthorNote = (globalNodes, depthNodes, chatMetadata, cleanMessages) => {
    const authorNote = chatMetadata?.author_note;
    if (!authorNote || !authorNote.text) return { globalNodes, depthNodes };

    const notePayload = {
        text: authorNote.text,
        role: authorNote.role || 'system',
        isAuthorNote: true
    };

    if (authorNote.position === 'before') {
        globalNodes.unshift({ ...notePayload, injection_position: 0 });
    } else if (authorNote.position === 'after') {
        globalNodes.push({ ...notePayload, injection_position: 0 });
    } else { // Режим 'depth'
        if (authorNote.interval > 0) {
            const userMsgsCount = cleanMessages.filter(m => m.is_user && !m.is_system && !m.isHidden).length;
            let shouldInject = (authorNote.interval === 1) || (userMsgsCount > 0 && (userMsgsCount % authorNote.interval) === 0);

            if (shouldInject) {
                depthNodes.push({
                    ...notePayload,
                    injection_position: 1,
                    injection_depth: authorNote.depth || 1,
                    injection_order: 9999
                });
            }
        }
    }

    return { globalNodes, depthNodes };
};

// --- ГЛАВНАЯ ФУНКЦИЯ СБОРКИ ---
const parseStopSequences = (raw) => {
    if (Array.isArray(raw)) return raw.map(s => String(s).trim()).filter(Boolean);
    if (typeof raw !== 'string' || !raw.trim()) return [];
    return raw.split('\n').map(s => s.replace(/\\n/g, '\n')).filter(s => s.length > 0);
};

const parseSequenceBreakers = (raw) => {
    if (Array.isArray(raw)) return raw.filter(Boolean);
    if (typeof raw !== 'string' || !raw.trim()) return [];
    return raw.split(',').map(s => s.trim().replace(/\\n/g, '\n')).filter(Boolean);
};

const buildPrompt = async (payload) => {
    const {
        chatId,
        presetId,
        charId,
        personaId,
        sysConfig,
        postProcessing = 'none',
        activePreset = null,
        samplerProfile = null,
        chatData = null
    } = payload;

    const chatsDir = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'chats');
    const presetsDir = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'ai_presets');
    const charsDataDir = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'characters_data');
    const personasDbPath = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'personas_db.json');

    // 1. Приоритет данных чата из памяти клиента (защита от гонки записи на диск)
    let chat = { messages: [], character_name: 'System', user_name: 'User', chat_metadata: {} };
    if (chatData && Array.isArray(chatData.messages) && chatData.messages.length > 0) {
        chat = {
            character_name: chatData.character_name || 'System',
            user_name: chatData.user_name || 'User',
            chat_metadata: chatData.chat_metadata || {},
            messages: [...chatData.messages]
        };
    } else if (chatId) {
        try {
            let cleanChatId = String(chatId);
            try { cleanChatId = decodeURIComponent(cleanChatId); } catch (_) { }
            const chatRaw = await fs.readFile(path.join(chatsDir, cleanChatId), 'utf-8');
            const lines = chatRaw.split('\n').filter(l => l.trim());
            if (lines.length > 0) {
                const meta = JSON.parse(lines[0]);
                chat.character_name = meta.character_name;
                chat.user_name = meta.user_name || 'User';
                chat.chat_metadata = meta.chat_metadata || {};
                const parsedMsgs = [];
                for (let i = 1; i < lines.length; i++) {
                    try {
                        parsedMsgs.push(JSON.parse(lines[i]));
                    } catch (parseErr) {
                        console.warn(`[BUILDER] Битая строка ${i} пропущена:`, parseErr.message);
                    }
                }
                chat.messages = parsedMsgs;
            }
        } catch (e) { console.error('[BUILDER] Ошибка чтения чата:', e.message); }
    }

    // 2. Пресет из памяти или чтение с диска
    let preset = activePreset;
    if (!preset && presetId) {
        try {
            preset = JSON.parse(await fs.readFile(path.join(presetsDir, `${presetId}.json`), 'utf-8'));
        } catch (e) { throw new Error('Не удалось загрузить AI Preset'); }
    }
    if (!preset) throw new Error('AI Preset не передан и не найден на диске');

    let character = null;
    try {
        const finalCharId = charId || chat.chat_metadata?.character_id;

        if (finalCharId) {
            try {
                const charRaw = await fs.readFile(path.join(charsDataDir, `${finalCharId}.json`), 'utf-8');
                character = JSON.parse(charRaw);
            } catch (err) { }
        }

        if (!character && chat.character_name) {
            try {
                const files = await fs.readdir(charsDataDir);
                for (const f of files) {
                    if (!f.endsWith('.json')) continue;
                    try {
                        const raw = await fs.readFile(path.join(charsDataDir, f), 'utf-8');
                        const c = JSON.parse(raw);
                        if (c.name && c.name.toLowerCase() === chat.character_name.toLowerCase()) {
                            character = c;
                            break;
                        }
                    } catch (e) { }
                }
            } catch (e) { }
        }
    } catch (e) { console.error('[BUILDER] Сбой чтения базы персонажей'); }

    applyCompiledCharacterClusters(character);

    let persona = null;
    const finalPersonaId = personaId || sysConfig?.activePersonaId;
    if (finalPersonaId) {
        const personaFilePath = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'personas', `${finalPersonaId}.json`);
        try {
            persona = JSON.parse(await fs.readFile(personaFilePath, 'utf-8'));
        } catch (e) {
            try {
                const personasDb = JSON.parse(await fs.readFile(personasDbPath, 'utf-8'));
                persona = (personasDb.personas || []).find(p => p.id === finalPersonaId);
            } catch (err) { }
        }

        applyCompiledPersonaClusters(persona);
    }

    const charName = character?.name || chat.character_name || 'System';
    const userName = persona?.name || chat.user_name || 'User';
    const sharedVariables = { local: new Map(), global: new Map() };

    const runtimeSampler = samplerProfile ? { ...preset, ...samplerProfile } : preset;

    const cleanMessages = chat.messages.map(m => {
        let text = getMessageText(m);
        if (!m.is_user && text) {
            text = stripThoughts(text, runtimeSampler);
        }
        const { swipes, swipe_id, ...rest } = m;
        return { ...rest, mes: text };
    });

    // 2. Сканируем ЛОР через Lore Engine (ИСПОЛЬЗУЕМ ОЧИЩЕННЫЙ ЧАТ)
    const lore = await scanLorebooks(
        cleanMessages,
        character?.lorebooks || [],
        sysConfig?.activeLorebooks || [],
        sysConfig?.loreConfig || {},
        character,
        persona
    );

    // 3. Вытаскиваем все активные ноды из пресета
    let allNodes = [];
    preset.categories?.forEach(cat => {
        cat.nodes?.forEach(node => {
            if (node.active) allNodes.push(node);
        });
    });

    let globalNodes = allNodes.filter(n => Number(n.injection_position || 0) === 0);
    let depthNodes = allNodes.filter(n => Number(n.injection_position || 0) === 1);

    if (lore.injections && lore.injections.length > 0) {
        depthNodes = depthNodes.concat(lore.injections);
    }

    // ИНЖЕКЦИЯ АВТОРСКИХ ЗАМЕТОК
    const injectedData = injectAuthorNote(globalNodes, depthNodes, chat.chat_metadata, cleanMessages);
    globalNodes = injectedData.globalNodes;
    depthNodes = injectedData.depthNodes.sort((a, b) => (a.injection_order || 100) - (b.injection_order || 100));

    const rawPayload = [];

    // 4. Проходим по Глобальным Узлам и собираем массив
    for (const node of globalNodes) {
        let content = '';

        if (node.isMarker) {
            switch (node.identifier) {
                case 'main': content = node.text || ''; break;
                case 'worldInfoBefore': content = lore.before; break;
                case 'charDescription': content = character?.description || ''; break;
                case 'charPersonality': content = character?.personality || ''; break;
                case 'scenario': content = character?.scenario || ''; break;
                case 'personaDescription': content = persona?.text || ''; break;
                case 'worldInfoAfter': content = lore.after; break;
                case 'dialogueExamples': content = character?.mes_example || ''; break;

                case 'chatHistory':
                    let historyMsgs = [];
                    let historicalUserName = userName;

                    const VISION_DEPTH_LIMIT = runtimeSampler?.vision_depth !== undefined ? parseInt(runtimeSampler.vision_depth, 10) : 5;

                    // 1. Сворачиваем сгруппированные пересказы и отбираем валидные ноды
                    let validMessages = [];
                    const processedGroupIds = new Set();

                    for (let index = 0; index < cleanMessages.length; index++) {
                        const m = cleanMessages[index];
                        if (m.is_system || m.isHidden) continue;

                        // Если сообщение входит в группу пересказа
                        if (m.summary_group?.id) {
                            const groupId = m.summary_group.id;

                            // Если эту группу мы еще не вставляли — ищем её итоговый текст и пушим ОДНУ ноду вместо всей пачки
                            if (!processedGroupIds.has(groupId)) {
                                processedGroupIds.add(groupId);

                                // Находим текст пересказа (он хранится в последнем элементе группы)
                                const groupLeader = cleanMessages.find(item => item.summary_group?.id === groupId && item.summary_group?.isLast);
                                const summaryText = groupLeader?.summary_group?.text || m.summary_group?.text || '';

                                if (summaryText.trim()) {
                                    const summaryRole = groupLeader?.summary_group?.role || m.summary_group?.role || 'assistant';

                                    validMessages.push({
                                        originalIndex: index,
                                        isSummaryNode: true,
                                        message: {
                                            is_user: summaryRole === 'user',
                                            is_system: summaryRole === 'system',
                                            role: summaryRole,
                                            mes: summaryText.trim(),
                                            name: summaryRole === 'user' ? userName : (summaryRole === 'assistant' ? charName : 'System')
                                        }
                                    });
                                }
                            }
                            // Все остальные сообщения этой группы просто пропускаются
                            continue;
                        }

                        validMessages.push({ originalIndex: index, isSummaryNode: false, message: m });
                    }

                    const totalValid = validMessages.length;

                    // 2. Считаем смещение глубины (если последнее сообщение от AI, у юзера depth 0, у бота -1)
                    const lastMsgIsAi = totalValid > 0 && !validMessages[totalValid - 1].message.is_user;
                    const depthOffset = lastMsgIsAi ? 1 : 0;

                    // 3. Формируем историю чата с жестко привязанной глубиной (depth)
                    for (let i = 0; i < totalValid; i++) {
                        const item = validMessages[i];
                        const m = item.message;
                        const msgDepth = totalValid - 1 - i - depthOffset;

                        if (m.is_user && m.name) {
                            historicalUserName = m.name;
                        }

                        const resolvedContent = resolveTemplateVariables(m.mes || '', {
                            charName, userName: historicalUserName, chat, character, persona, sysConfig, variables: sharedVariables
                        });

                        let attachmentsBase64 = [];
                        // Вложения подтягиваем только для обычных сообщений (не для пересказов)
                        const isRecentNode = (totalValid - i) <= VISION_DEPTH_LIMIT;
                        if (!item.isSummaryNode && isRecentNode && runtimeSampler?.send_attachments !== false && m.extra?.attachments) {
                            const attachDir = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'characters', character?.id || 'unknown', 'attachments');
                            for (const filename of m.extra.attachments) {
                                try {
                                    const buffer = await fs.readFile(path.join(attachDir, filename));
                                    const ext = path.extname(filename).toLowerCase();
                                    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';
                                    attachmentsBase64.push(`data:${mime};base64,${buffer.toString('base64')}`);
                                } catch (err) { }
                            }
                        }

                        if (resolvedContent.trim() !== '' || attachmentsBase64.length > 0) {
                            historyMsgs.push({
                                depth: msgDepth,
                                role: item.isSummaryNode ? (m.role || 'assistant') : (m.is_user ? 'user' : 'assistant'),
                                content: resolvedContent,
                                name: m.name || (m.is_user ? historicalUserName : charName),
                                images: attachmentsBase64.length > 0 ? attachmentsBase64 : undefined
                            });
                        }
                    }

                    // 4. ВРЕЗАЕМ УЗЛЫ ГЛУБИНЫ (INJECTIONS)
                    let finalHistoryMsgs = [];
                    const minHistoryDepth = historyMsgs.length > 0 ? historyMsgs[historyMsgs.length - 1].depth : 0;
                    const endLoopDepth = Math.min(minHistoryDepth, 0);

                    const maxInjectDepth = depthNodes.length > 0
                        ? Math.max(...depthNodes.map(n => n.injection_depth !== undefined ? n.injection_depth : 0))
                        : 0;

                    const startLoopDepth = Math.max(historyMsgs.length > 0 ? historyMsgs[0].depth : 0, maxInjectDepth);

                    for (let currentDepth = startLoopDepth; currentDepth >= endLoopDepth; currentDepth--) {

                        // А) СНАЧАЛА пушим сообщение чата этой глубины (если есть)
                        const chatMsg = historyMsgs.find(m => m.depth === currentDepth);
                        if (chatMsg) {
                            finalHistoryMsgs.push({ 
                                depth: chatMsg.depth, 
                                role: chatMsg.role, 
                                content: chatMsg.content, 
                                name: chatMsg.name, 
                                images: chatMsg.images 
                            });
                        }

                        // Б) ПОТОМ пушим инжекты (сортируя их между собой по ордеру и роли)
                        let currentNodes = depthNodes.filter(n => (n.injection_depth !== undefined ? n.injection_depth : 0) === currentDepth);
                        if (currentNodes.length > 0) {
                            currentNodes.sort((a, b) => {
                                const ordA = a.injection_order !== undefined ? a.injection_order : 100;
                                const ordB = b.injection_order !== undefined ? b.injection_order : 100;
                                if (ordA !== ordB) return ordA - ordB;

                                const roleWeight = (r) => {
                                    const role = (r || 'system').toLowerCase();
                                    if (role === 'system') return 0;
                                    if (role === 'user') return 1;
                                    return 2;
                                };
                                return roleWeight(a.role) - roleWeight(b.role);
                            });

                            for (const dNode of currentNodes) {
                                let dContent = dNode.text || '';
                                if (dContent) {
                                    const resolvedDContent = resolveTemplateVariables(dContent, {
                                        charName, userName, chat, character, persona, sysConfig, variables: sharedVariables
                                    });
                                    if (resolvedDContent.trim() !== '') {
                                        finalHistoryMsgs.push({ 
                                            depth: currentDepth, 
                                            role: (dNode.role || 'System').toLowerCase(), 
                                            content: resolvedDContent 
                                        });
                                    }
                                }
                            }
                        }
                    }

                    rawPayload.push(...finalHistoryMsgs);
                    continue;
            }
        } else {
            content = node.text || '';
        }

        content = resolveTemplateVariables(content.trim(), {
            charName,
            userName,
            chat,
            character,
            persona,
            sysConfig,
            variables: sharedVariables
        });


        if (content) {
            rawPayload.push({
                role: (node.role || 'System').toLowerCase(),
                content: content
            });
        }
    }

    // Читаем изолированный файл regex_rules.json для зоны outgoing
    let regexRules = sysConfig?.regexRules;
    if (!regexRules || regexRules.length === 0) {
        try {
            const regexFile = path.join(ROOT_DATA_DIR, DEFAULT_USER, 'regex_rules.json');
            regexRules = JSON.parse(await fs.readFile(regexFile, 'utf-8'));
        } catch (e) {
            regexRules = [];
        }
    }

    const outgoingRules = (regexRules || []).filter(r => {
        const pArr = Array.isArray(r.placement) ? r.placement : [r.placement];
        return r.active && pArr.includes('outgoing') && r.pattern;
    });

    if (outgoingRules.length > 0) {
        rawPayload.forEach(m => {
            if (!m.content) return;
            outgoingRules.forEach(r => {
                const hasDepthLimit = (r.minDepth !== null && r.minDepth !== undefined && r.minDepth !== '') ||
                    (r.maxDepth !== null && r.maxDepth !== undefined && r.maxDepth !== '');

                if (hasDepthLimit) {
                    if (m.depth === undefined || m.depth === null) return;
                    const min = (r.minDepth !== null && r.minDepth !== undefined && r.minDepth !== '') ? Number(r.minDepth) : null;
                    const max = (r.maxDepth !== null && r.maxDepth !== undefined && r.maxDepth !== '') ? Number(r.maxDepth) : null;
                    if (min !== null && !isNaN(min) && m.depth < min) return;
                    if (max !== null && !isNaN(max) && m.depth > max) return;
                }

                try {
                    let pattern = r.pattern;
                    let flags = r.flags || 'g';
                    const slashMatch = pattern.match(/^\/(.+)\/([a-z]*)$/i);
                    if (slashMatch) {
                        pattern = slashMatch[1];
                        flags = slashMatch[2] || flags;
                    }
                    const reg = new RegExp(pattern, flags);
                    m.content = m.content.replace(reg, (r.replacement || '').replace(/\\n/g, '\n'));
                } catch (e) { }
            });
        });
    }

    // 5. ПОСТОБРАБОТКА (Слияние ролей, Strict mode, Padding)
    const processedPayload = applyPostProcessing(rawPayload, postProcessing);

    return {
        messages: processedPayload,
        samplerSettings: {
            context: Number(runtimeSampler.context) || 32768,
            max_tokens: Number(runtimeSampler.max_tokens) || 4096,
            send_temperature: runtimeSampler.send_temperature !== false,
            temperature: runtimeSampler.temp !== undefined ? Number(runtimeSampler.temp) : undefined,
            send_top_p: runtimeSampler.send_top_p !== false,
            top_p: runtimeSampler.top_p !== undefined ? Number(runtimeSampler.top_p) : undefined,
            send_top_k: runtimeSampler.send_top_k === true,
            top_k: runtimeSampler.top_k !== undefined ? Number(runtimeSampler.top_k) : undefined,
            min_p: Number(runtimeSampler.min_p ?? 0),
            top_a: Number(runtimeSampler.top_a ?? 0),
            repeat_penalty: Number(runtimeSampler.rep_pen ?? 1.0),
            repeat_last_n: Number(runtimeSampler.repeat_last_n ?? 64),
            frequency_penalty: Number(runtimeSampler.frequency_penalty ?? 0.0),
            presence_penalty: Number(runtimeSampler.presence_penalty ?? 0.0),
            typical_p: Number(runtimeSampler.typical_p ?? 1.0),
            top_n_sigma: Number(runtimeSampler.top_n_sigma ?? -1.0),
            dynatemp_range: Number(runtimeSampler.dynatemp_range ?? 0.0),
            dynatemp_exponent: Number(runtimeSampler.dynatemp_exponent ?? 1.0),
            dry_multiplier: Number(runtimeSampler.dry_multiplier ?? 0.0),
            dry_base: Number(runtimeSampler.dry_base ?? 1.75),
            dry_allowed_length: Number(runtimeSampler.dry_allowed_length ?? 2),
            dry_penalty_last_n: Number(runtimeSampler.dry_penalty_last_n ?? -1),
            dry_sequence_breakers: parseSequenceBreakers(runtimeSampler.dry_sequence_breakers),
            xtc_probability: Number(runtimeSampler.xtc_probability ?? 0.0),
            xtc_threshold: Number(runtimeSampler.xtc_threshold ?? 0.1),
            mirostat: Number(runtimeSampler.mirostat ?? 0),
            mirostat_tau: Number(runtimeSampler.mirostat_tau ?? 5.0),
            mirostat_eta: Number(runtimeSampler.mirostat_eta ?? 0.1),
            samplers: typeof runtimeSampler.samplers === 'string' && runtimeSampler.samplers.trim()
                ? runtimeSampler.samplers.split(';').map(s => s.trim()).filter(Boolean)
                : [],
            seed: Number.isInteger(Number(runtimeSampler.seed)) ? Number(runtimeSampler.seed) : -1,
            stop: parseStopSequences(runtimeSampler.stop_sequences),
            openai_verbosity: runtimeSampler.openai_verbosity || 'auto',
            google_thinking_summaries: runtimeSampler.google_thinking_summaries || 'auto',
            google_media_resolution: runtimeSampler.google_media_resolution || 'auto',
            claude_api_version: runtimeSampler.claude_api_version || '2023-06-01',
            claude_thinking_type: runtimeSampler.claude_thinking_type || 'auto',
            claude_thinking_display: runtimeSampler.claude_thinking_display || 'auto',
            claude_thinking_budget: Number(runtimeSampler.claude_thinking_budget ?? 8192),
            stream: runtimeSampler.stream !== false
        }
    };
};

module.exports = { buildPrompt };