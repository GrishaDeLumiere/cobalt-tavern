// ФАЙЛ: core/api/providers/claude.js

const detectClaudeCaps = (model = '') => {
    const m = String(model || '').toLowerCase();
    const isV5Plus = /claude-(fable|mythos|opus|sonnet|haiku)-5|mythos-preview/.test(m);
    const is47Plus = isV5Plus || /claude-(opus|sonnet|haiku)-4-(7|8|9)/.test(m);
    const is46Plus = is47Plus || /claude-(opus|sonnet|haiku)-4-6/.test(m);
    const is46 = /claude-(opus|sonnet)-4-6/.test(m);
    const is45 = /claude-(opus|haiku)-4-5/.test(m);
    const isSonnet55 = /claude-sonnet-5-5/.test(m);
    const isSonnet5 = /claude-sonnet-5(?![.-]\d)/.test(m);
    const isOpus5 = /claude-opus-5(?![.-]\d)/.test(m);
    const isHaiku55 = /claude-haiku-5-5/.test(m);
    const isLegacy45Or46 = is45 || is46;
    const allowsDisabled = isLegacy45Or46 || /claude-opus-4-(7|8)/.test(m) || isSonnet5 || isOpus5 || isHaiku55;
    const allowsAdaptive = is46Plus;
    const allowsEnabled = isLegacy45Or46 || /mythos-preview/.test(m);
    return {
        isV5Plus,
        is47Plus,
        is46Plus,
        isLegacy45Or46,
        isSonnet55,
        allowsDisabled,
        allowsAdaptive,
        allowsEnabled
    };
};

module.exports = {
    async ping(url, key) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const headers = {
            'Content-Type': 'application/json',
            'anthropic-version': '2023-06-01',
            'x-api-key': key || ''
        };

        const res = await fetch(`${baseUrl}/messages`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ model: 'claude-3-haiku-20240307', messages: [{ role: 'user', content: 'Ping' }], max_tokens: 1 })
        });

        if (res.status === 401 || res.status === 403) {
            const errText = await res.text();
            throw new Error(`ОТКАЗ АВТОРИЗАЦИИ: ${errText.slice(0, 100)}`);
        }
        return true;
    },

    async getModels(url, key) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const headers = { 'Content-Type': 'application/json', 'x-api-key': key || '' };

        try {
            const res = await fetch(`${baseUrl}/models`, { method: 'GET', headers });
            if (!res.ok) return [];

            const data = await res.json();
            if (Array.isArray(data.data)) return data.data.map(m => m.id);
            if (Array.isArray(data)) return data.map(m => m.id || m.name);
            return [];
        } catch {
            return [];
        }
    },

    async test(url, key, model) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const headers = {
            'Content-Type': 'application/json',
            'anthropic-version': '2023-06-01',
            'x-api-key': key || ''
        };

        const payload = {
            model: model || 'claude-3-haiku-20240307',
            max_tokens: 15,
            messages: [{ role: 'user', content: 'Say exactly: "System Online." and nothing else.' }]
        };

        const res = await fetch(`${baseUrl}/messages`, { method: 'POST', headers, body: JSON.stringify(payload) });
        if (!res.ok) {
            throw new Error(await res.text());
        }

        const data = await res.json();
        const text = data.content?.find(b => b.type === 'text')?.text?.trim() || 'ПУСТОЙ ОТВЕТ ОТ CLAUDE';

        return { text, rawRequest: payload, rawResponse: data };
    },

    async generateStream({ url, key, model, messages, samplers, replyRaw, prefillTag, signal, onLog }) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const targetModel = model || 'claude-3-haiku-20240307';
        const caps = detectClaudeCaps(targetModel);
        const apiVersion = samplers.claude_api_version || '2023-06-01';
        const isV2026 = apiVersion === '2026-10-21';
        const openTag = samplers.reasoning_open_tag || prefillTag || '<think>';
        const closeTag = samplers.reasoning_close_tag || '</think>';

        const betaHeaders = [];
        const headers = {
            'Content-Type': 'application/json',
            'anthropic-version': apiVersion,
            'x-api-key': key || ''
        };

        let processedMessages = [...messages];

        let systemPrompt = '';
        const systemMsgs = processedMessages.filter(m => m.role === 'system');
        let chatMsgs = processedMessages.filter(m => m.role !== 'system');

        systemPrompt = systemMsgs.map(m => {
            return Array.isArray(m.content) ? m.content.map(c => c.text || '').join('\n') : m.content;
        }).join('\n\n');

        if (samplers.native_system_prompt === false && systemPrompt.trim()) {
            const sysText = '[SYSTEM INSTRUCTIONS]\n' + systemPrompt.trim() + '\n\n';
            const firstUserIdx = chatMsgs.findIndex(m => m.role === 'user');
            if (firstUserIdx !== -1) {
                chatMsgs[firstUserIdx].content = sysText + chatMsgs[firstUserIdx].content;
            } else {
                chatMsgs.unshift({ role: 'user', content: sysText.trim() });
            }
            systemPrompt = '';
        }

        if (samplers.single_turn_mode === true) {
            let combinedText = '';
            let allImages = [];
            chatMsgs.forEach(m => {
                const safeRole = (m.role || 'user').toUpperCase();
                combinedText += `\n\n--- ${safeRole} ---\n${m.content}`;
                if (m.images && m.images.length > 0) allImages = allImages.concat(m.images);
            });
            const flattenedUserMsg = { role: 'user', content: combinedText.trim() };
            if (allImages.length > 0) flattenedUserMsg.images = allImages;
            chatMsgs = [flattenedUserMsg];
        }

        const claudeMessages = [];
        for (const msg of chatMsgs) {
            const contentArray = [];
            if (Array.isArray(msg.content)) {
                for (const part of msg.content) {
                    if (part.type === 'text' && part.text) {
                        contentArray.push({ type: 'text', text: part.text });
                    } else if (part.type === 'image_url' && samplers.send_attachments !== false) {
                        const imgUrl = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
                        const match = imgUrl?.match(/^data:(.*?);base64,(.*)$/);
                        if (match) {
                            contentArray.push({
                                type: 'image',
                                source: { type: 'base64', media_type: match[1], data: match[2] }
                            });
                        }
                    }
                }
            } else {
                if (Array.isArray(msg.images) && samplers.send_attachments !== false) {
                    msg.images.forEach(imgUrl => {
                        const match = imgUrl.match(/^data:(.*?);base64,(.*)$/);
                        if (match) {
                            contentArray.push({
                                type: 'image',
                                source: { type: 'base64', media_type: match[1], data: match[2] }
                            });
                        }
                    });
                }
                if (msg.content) {
                    contentArray.push({ type: 'text', text: msg.content });
                }
            }

            const safeRole = msg.role === 'assistant' ? 'assistant' : 'user';
            let finalContent = contentArray.length > 0 ? contentArray : (msg.content || '...');
            if (typeof finalContent === 'string' && finalContent.trim() === '') finalContent = '...';

            claudeMessages.push({ role: safeRole, content: finalContent });
        }

        // Официально Claude 4.6+ и Mythos Preview отклоняют финальный assistant prefill
        if (prefillTag && !caps.is46Plus) {
            claudeMessages.push({
                role: 'assistant',
                content: `${prefillTag}\n`
            });
        }

        const isStreaming = samplers.stream !== false;
        const maxTokens = Number(samplers.max_tokens) || 4096;

        const payload = {
            model: targetModel,
            max_tokens: maxTokens,
            messages: claudeMessages,
            stream: isStreaming
        };

        if (systemPrompt.trim()) {
            payload.system = systemPrompt;
        }

        if (Array.isArray(samplers.stop) && samplers.stop.length > 0) {
            payload.stop_sequences = samplers.stop;
        }

        // --- Конфигурация Thinking & Display ---
        let thinkingIsOn = caps.isV5Plus;
        const reqThinkType = samplers.claude_thinking_type || 'auto';
        const reqDisplay = samplers.claude_thinking_display || 'auto';

        if (reqThinkType === 'adaptive' && caps.allowsAdaptive) {
            payload.thinking = { type: 'adaptive' };
            thinkingIsOn = true;
        } else if (reqThinkType === 'disabled' && caps.allowsDisabled) {
            payload.thinking = { type: 'disabled' };
            thinkingIsOn = false;
        } else if (reqThinkType === 'between_tools' && caps.isSonnet55) {
            payload.thinking = { type: 'between_tools' };
            thinkingIsOn = false;
        } else if (reqThinkType === 'enabled' && caps.allowsEnabled) {
            const safeBudget = Math.max(1024, Math.min(maxTokens - 1, Number(samplers.claude_thinking_budget) || 8192));
            payload.thinking = { type: 'enabled', budget_tokens: safeBudget };
            thinkingIsOn = true;
        }

        if (payload.thinking && (payload.thinking.type === 'adaptive' || payload.thinking.type === 'enabled')) {
            if (reqDisplay && reqDisplay !== 'auto') {
                payload.thinking.display = reqDisplay;
                if (reqDisplay === 'updates') betaHeaders.push('thinking-display-updates-2026-08-18');
                if (reqDisplay === 'titles') betaHeaders.push('thinking-display-titles-2026-12-01');
            }
        }

        if (samplers.reasoning_effort && samplers.reasoning_effort !== 'auto' && samplers.reasoning_effort !== 'none') {
            let effort = samplers.reasoning_effort;
            if (effort === 'min' || effort === 'minimal') effort = 'low';
            payload.output_config = { effort };
        }

        // --- Строгие правила Sampling Parameters (никогда temperature + top_p вместе!) ---
        if (!isV2026) {
            const wantsTemp = samplers.send_temperature !== false && samplers.temperature !== undefined;
            const wantsTopP = samplers.send_top_p !== false && samplers.top_p !== undefined;
            const wantsTopK = samplers.send_top_k === true && Number(samplers.top_k) > 0;

            if (caps.is47Plus) {
                if (wantsTemp && Number(samplers.temperature) === 1) {
                    payload.temperature = 1;
                } else if (wantsTopP && Number(samplers.top_p) === 0.99) {
                    payload.top_p = 0.99;
                }
            } else if (caps.isLegacy45Or46 && thinkingIsOn) {
                if (wantsTemp && Number(samplers.temperature) === 1) {
                    payload.temperature = 1;
                } else if (wantsTopP && Number(samplers.top_p) >= 0.95 && Number(samplers.top_p) <= 1) {
                    payload.top_p = Number(samplers.top_p);
                }
            } else {
                if (wantsTemp) {
                    payload.temperature = Math.min(1, Math.max(0, Number(samplers.temperature)));
                } else if (wantsTopP) {
                    payload.top_p = Math.min(1, Math.max(0, Number(samplers.top_p)));
                }
                if (wantsTopK) {
                    payload.top_k = Number(samplers.top_k);
                }
            }
        }

        if (betaHeaders.length > 0) {
            headers['anthropic-beta'] = betaHeaders.join(',');
        }

        let response;
        let fullGeneratedText = '';
        let errorStatus = null;
        let rawResponseData = null;

        try {
            response = await fetch(`${baseUrl}/messages`, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
                signal
            });
        } catch (err) {
            errorStatus = '500 FETCH ERROR';
            rawResponseData = { error: err.message };
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.writableEnded) {
                replyRaw.write(`data: ${JSON.stringify({ error: 'Fetch Error: ' + err.message })}\n\n`);
                replyRaw.end();
            }
            return;
        }

        if (!response.ok) {
            const errText = await response.text();
            errorStatus = `${response.status} ERROR`;
            try {
                rawResponseData = JSON.parse(errText);
            } catch {
                rawResponseData = { error: errText.slice(0, 500) };
            }
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.writableEnded) {
                replyRaw.write(`data: ${JSON.stringify({ error: errText.slice(0, 500) })}\n\n`);
                replyRaw.end();
            }
            return;
        }

        if (!isStreaming) {
            try {
                const data = await response.json();
                rawResponseData = data;
                const blocks = Array.isArray(data.content) ? data.content : [];
                const thoughtText = blocks.filter(b => b.type === 'thinking' && b.thinking).map(b => b.thinking).join('\n');
                const outputText = blocks.filter(b => b.type === 'text' && b.text).map(b => b.text).join('');

                if (thoughtText) {
                    const prefix = (prefillTag && !caps.is46Plus) ? '' : `${openTag}\n`;
                    fullGeneratedText = `${prefix}${thoughtText}\n${closeTag}\n\n${outputText}`;
                } else {
                    fullGeneratedText = outputText;
                }

                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: ${JSON.stringify({ chunk: fullGeneratedText })}\n\n`);
                }
            } catch {
                errorStatus = '500 PARSE ERROR';
                rawResponseData = { error: 'Parse Error' };
                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: ${JSON.stringify({ error: 'Parse Error' })}\n\n`);
                }
            } finally {
                if (onLog) onLog(payload, rawResponseData, errorStatus);
                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: [DONE]\n\n`);
                    replyRaw.end();
                }
            }
            return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';
        let inThinkingBlock = false;
        let emittedThinkingText = false;

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                const lines = buffer.split('\n');
                buffer = lines.pop();

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed.startsWith('event: ')) continue;
                    if (!trimmed.startsWith('data: ')) continue;

                    try {
                        const data = JSON.parse(trimmed.slice(6));

                        if (data.type === 'content_block_start' && data.content_block?.type === 'thinking') {
                            inThinkingBlock = true;
                            emittedThinkingText = false;
                        } else if (data.type === 'content_block_delta' && data.delta?.type === 'thinking_delta' && data.delta.thinking) {
                            let outChunk = '';
                            if (!emittedThinkingText) {
                                emittedThinkingText = true;
                                outChunk += `${openTag}\n`;
                            }
                            outChunk += data.delta.thinking;
                            fullGeneratedText += outChunk;
                            if (!replyRaw.writableEnded) {
                                replyRaw.write(`data: ${JSON.stringify({ chunk: outChunk })}\n\n`);
                            }
                        } else if (data.type === 'content_block_stop' && inThinkingBlock) {
                            inThinkingBlock = false;
                            if (emittedThinkingText) {
                                emittedThinkingText = false;
                                const closeChunk = `\n${closeTag}\n\n`;
                                fullGeneratedText += closeChunk;
                                if (!replyRaw.writableEnded) {
                                    replyRaw.write(`data: ${JSON.stringify({ chunk: closeChunk })}\n\n`);
                                }
                            }
                        } else if (data.type === 'content_block_delta' && data.delta?.text) {
                            fullGeneratedText += data.delta.text;
                            if (!replyRaw.writableEnded) {
                                replyRaw.write(`data: ${JSON.stringify({ chunk: data.delta.text })}\n\n`);
                            }
                        }
                    } catch { }
                }
            }
        } catch (err) {
            if (err.name === 'AbortError' || (err.message && err.message.toLowerCase().includes('aborted'))) {
                console.log('[CLAUDE PROVIDER] Генерация прервана юзером.');
                errorStatus = '499 ABORTED';
                fullGeneratedText += '\n[ПРЕРВАНО ПОЛЬЗОВАТЕЛЕМ]';
                try { reader.cancel().catch(() => { }); } catch { }
            } else {
                errorStatus = '500 STREAM ERROR';
                rawResponseData = { error: err.message };
                if (!replyRaw.writableEnded && !replyRaw.destroyed) {
                    replyRaw.write(`data: ${JSON.stringify({ error: 'Claude Stream Error: ' + err.message })}\n\n`);
                }
            }
        } finally {
            if (!rawResponseData) {
                rawResponseData = { content: [{ text: fullGeneratedText }] };
            }
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.writableEnded && !replyRaw.destroyed) {
                replyRaw.write(`data: [DONE]\n\n`);
                replyRaw.end();
            }
        }
    }
};