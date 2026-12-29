// ФАЙЛ: core/api/providers/openai.js

async function extractError(res) {
    const text = await res.text();
    try {
        const json = JSON.parse(text);
        return json.error?.message || json.message || text;
    } catch {
        return text.slice(0, 150);
    }
}

const isOpenAIReasoningModel = (model = '') => /^(o1|o3|o4|gpt-5|gpt-6)/i.test(String(model || '').trim());

module.exports = {
    async ping(url, key) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const headers = { 'Content-Type': 'application/json' };
        if (key) headers['Authorization'] = `Bearer ${key}`;

        const res = await fetch(`${baseUrl}/models`, { method: 'GET', headers });
        if (!res.ok) {
            throw new Error(await extractError(res));
        }
        return true;
    },

    async getModels(url, key) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const headers = { 'Content-Type': 'application/json' };
        if (key) headers['Authorization'] = `Bearer ${key}`;

        const res = await fetch(`${baseUrl}/models`, { method: 'GET', headers });
        if (!res.ok) {
            throw new Error(await extractError(res));
        }

        const data = await res.json();
        if (Array.isArray(data.data)) return data.data.map(m => m.id);
        if (Array.isArray(data)) return data.map(m => m.id || m.name);
        return [];
    },

    async test(url, key, model, apiType) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const headers = { 'Content-Type': 'application/json' };
        if (key) headers['Authorization'] = `Bearer ${key}`;

        if (apiType === 'openrouter') {
            headers['HTTP-Referer'] = 'http://localhost:8000';
            headers['X-Title'] = 'Cobalt Tavern';
        }

        const payload = {
            model,
            messages: [{ role: 'user', content: 'Say exactly: "System Online." and nothing else.' }]
        };
        if (isOpenAIReasoningModel(model) && apiType === 'openai') {
            payload.max_completion_tokens = 15;
        } else {
            payload.max_tokens = 15;
        }

        const res = await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(payload) });
        if (!res.ok) {
            throw new Error(await extractError(res));
        }

        const data = await res.json();
        const text = data.choices?.[0]?.message?.content?.trim() || 'ПУСТОЙ ОТВЕТ';

        return { text, rawRequest: payload, rawResponse: data };
    },

    async generateStream({ url, key, model, apiType, messages, samplers, replyRaw, prefillTag, signal, onLog }) {
        const baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;
        const resolvedApiType = apiType || samplers.apiType || (baseUrl.includes('openrouter') ? 'openrouter' : (baseUrl.includes('api.openai.com') ? 'openai' : 'custom'));
        const isOpenRouter = resolvedApiType === 'openrouter' || baseUrl.includes('openrouter');
        const isOfficialOpenAI = resolvedApiType === 'openai' || baseUrl.includes('api.openai.com');
        const isCustomLocal = resolvedApiType === 'custom' && !isOpenRouter && !isOfficialOpenAI;
        const isReasoningOpenAI = isOfficialOpenAI && isOpenAIReasoningModel(model);

        const headers = { 'Content-Type': 'application/json' };
        if (key) headers['Authorization'] = `Bearer ${key}`;

        if (isOpenRouter) {
            headers['HTTP-Referer'] = 'http://localhost:8000';
            headers['X-Title'] = 'Cobalt Tavern';
        }

        const isStreaming = samplers.stream !== false;
        const openTag = samplers.reasoning_open_tag || prefillTag || '<think>';
        const closeTag = samplers.reasoning_close_tag || '</think>';

        let processedMessages = [...messages];

        if (samplers.native_system_prompt === false) {
            const systemMsgs = processedMessages.filter(m => m.role === 'system');
            const chatMsgs = processedMessages.filter(m => m.role !== 'system');

            if (systemMsgs.length > 0) {
                const sysText = "[SYSTEM INSTRUCTIONS]\n" + systemMsgs.map(m => m.content).join('\n\n') + "\n\n";
                const firstUserIdx = chatMsgs.findIndex(m => m.role === 'user');

                if (firstUserIdx !== -1) {
                    chatMsgs[firstUserIdx].content = sysText + chatMsgs[firstUserIdx].content;
                } else {
                    chatMsgs.unshift({ role: 'user', content: sysText.trim() });
                }
            }
            processedMessages = chatMsgs;
        }

        if (samplers.single_turn_mode === true) {
            const systemMsgs = processedMessages.filter(m => m.role === 'system');
            const chatMsgs = processedMessages.filter(m => m.role !== 'system');

            let combinedText = '';
            let allImages = [];

            chatMsgs.forEach(m => {
                const safeRole = (m.role || 'user').toUpperCase();
                combinedText += `\n\n--- ${safeRole} ---\n${m.content}`;
                if (m.images && m.images.length > 0) {
                    allImages = allImages.concat(m.images);
                }
            });

            const flattenedUserMsg = { role: 'user', content: combinedText.trim() };
            if (allImages.length > 0) flattenedUserMsg.images = allImages;

            processedMessages = [...systemMsgs, flattenedUserMsg];
        }

        if (prefillTag) {
            processedMessages.push({
                role: 'assistant',
                content: `${prefillTag}\n`
            });
        }

        const finalMessages = processedMessages.map(msg => {
            if (msg.images && msg.images.length > 0 && samplers.send_attachments !== false) {
                const contentParts = [{ type: 'text', text: msg.content }];
                msg.images.forEach(imgBase64 => {
                    contentParts.push({
                        type: 'image_url',
                        image_url: { url: imgBase64 }
                    });
                });
                return { role: msg.role, content: contentParts };
            }
            return { role: msg.role, content: msg.content };
        });

        const payload = {
            model,
            messages: finalMessages,
            stream: isStreaming
        };

        if (isReasoningOpenAI) {
            payload.max_completion_tokens = samplers.max_tokens;
        } else {
            payload.max_tokens = samplers.max_tokens;
        }

        const allowSamplingOnModel = !isReasoningOpenAI || samplers.reasoning_effort === 'none';

        if (allowSamplingOnModel) {
            if (samplers.send_temperature !== false && samplers.temperature !== undefined && Number.isFinite(Number(samplers.temperature))) {
                payload.temperature = Number(samplers.temperature);
            }
            if (samplers.send_top_p !== false && samplers.top_p !== undefined && Number.isFinite(Number(samplers.top_p))) {
                payload.top_p = Number(samplers.top_p);
            }
            if (Number(samplers.frequency_penalty) !== 0) {
                payload.frequency_penalty = Number(samplers.frequency_penalty);
            }
            if (Number(samplers.presence_penalty) !== 0) {
                payload.presence_penalty = Number(samplers.presence_penalty);
            }
        }

        if (Array.isArray(samplers.stop) && samplers.stop.length > 0) {
            payload.stop = samplers.stop;
        }
        if (Number.isInteger(Number(samplers.seed)) && Number(samplers.seed) >= 0) {
            payload.seed = Number(samplers.seed);
        }

        // OpenRouter и локальные серверы поддерживают расширенные сэмплеры
        if (isOpenRouter || isCustomLocal) {
            if (samplers.send_top_k === true && Number(samplers.top_k) > 0) {
                payload.top_k = Number(samplers.top_k);
            }
            if (Number(samplers.min_p) > 0) {
                payload.min_p = Number(samplers.min_p);
            }
            if (isOpenRouter && Number(samplers.top_a) > 0) {
                payload.top_a = Number(samplers.top_a);
            }
            if (Number(samplers.repeat_penalty) > 1.0) {
                if (isOpenRouter) payload.repetition_penalty = Number(samplers.repeat_penalty);
                else payload.repeat_penalty = Number(samplers.repeat_penalty);
            }
        }

        // Специфичные RP-сэмплеры для llama.cpp / KoboldCpp / vLLM
        if (isCustomLocal) {
            if (Number(samplers.repeat_penalty) > 1.0 && Number.isFinite(Number(samplers.repeat_last_n))) {
                payload.repeat_last_n = Number(samplers.repeat_last_n);
            }
            if (Number(samplers.typical_p) > 0 && Number(samplers.typical_p) < 1) {
                payload.typical_p = Number(samplers.typical_p);
            }
            if (Number(samplers.top_n_sigma) >= 0) {
                payload.top_n_sigma = Number(samplers.top_n_sigma);
            }
            if (Number(samplers.dynatemp_range) > 0) {
                payload.dynatemp_range = Number(samplers.dynatemp_range);
                payload.dynatemp_exponent = Number(samplers.dynatemp_exponent ?? 1.0);
            }
            if (Number(samplers.dry_multiplier) > 0) {
                payload.dry_multiplier = Number(samplers.dry_multiplier);
                payload.dry_base = Number(samplers.dry_base ?? 1.75);
                payload.dry_allowed_length = Number(samplers.dry_allowed_length ?? 2);
                payload.dry_penalty_last_n = Number(samplers.dry_penalty_last_n ?? -1);
                if (Array.isArray(samplers.dry_sequence_breakers) && samplers.dry_sequence_breakers.length > 0) {
                    payload.dry_sequence_breakers = samplers.dry_sequence_breakers;
                }
            }
            if (Number(samplers.xtc_probability) > 0) {
                payload.xtc_probability = Number(samplers.xtc_probability);
                payload.xtc_threshold = Number(samplers.xtc_threshold ?? 0.1);
            }
            if (Number(samplers.mirostat) > 0) {
                payload.mirostat = Number(samplers.mirostat);
                payload.mirostat_tau = Number(samplers.mirostat_tau ?? 5.0);
                payload.mirostat_eta = Number(samplers.mirostat_eta ?? 0.1);
            }
            if (Array.isArray(samplers.samplers) && samplers.samplers.length > 0) {
                payload.samplers = samplers.samplers;
            }
        }

        if ((isOfficialOpenAI || isOpenRouter) && samplers.openai_verbosity && samplers.openai_verbosity !== 'auto') {
            payload.verbosity = samplers.openai_verbosity;
        }

        if (samplers.reasoning_effort && samplers.reasoning_effort !== 'auto') {
            let effort = samplers.reasoning_effort;
            if (effort === 'min') effort = 'minimal';
            if (effort === 'max') effort = 'high';
            if (isCustomLocal && effort === 'minimal') effort = 'low';
            payload.reasoning_effort = effort;
            if (isCustomLocal) {
                payload.include_reasoning = true;
                payload.chat_template_kwargs = { enable_thinking: true };
            }
        }

        if (isCustomLocal && samplers.local_thinking === 'on') {
            payload.include_reasoning = true;
            payload.chat_template_kwargs = { ...(payload.chat_template_kwargs || {}), enable_thinking: true };
        } else if (isCustomLocal && samplers.local_thinking === 'off') {
            delete payload.reasoning_effort;
            payload.include_reasoning = false;
            payload.chat_template_kwargs = { ...(payload.chat_template_kwargs || {}), enable_thinking: false };
        }

        let response;
        let fullGeneratedText = '';
        let errorStatus = null;
        let rawResponseData = null;

        try {
            response = await fetch(`${baseUrl}/chat/completions`, {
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
            const errText = await extractError(response);
            errorStatus = `${response.status} ERROR`;
            rawResponseData = { error: errText };
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.writableEnded) {
                replyRaw.write(`data: ${JSON.stringify({ error: errText })}\n\n`);
                replyRaw.end();
            }
            return;
        }

        if (!isStreaming) {
            try {
                const data = await response.json();
                rawResponseData = data;
                const msg = data.choices?.[0]?.message;
                const thoughtText = msg?.reasoning_content || msg?.reasoning || '';
                const outputText = msg?.content || '';

                if (thoughtText) {
                    const prefix = prefillTag ? '' : `${openTag}\n`;
                    fullGeneratedText = `${prefix}${thoughtText}\n${closeTag}\n\n${outputText}`;
                } else {
                    fullGeneratedText = outputText;
                }

                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: ${JSON.stringify({ chunk: fullGeneratedText })}\n\n`);
                }
            } catch (err) {
                errorStatus = '500 PARSE ERROR';
                rawResponseData = { error: err.message };
                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: ${JSON.stringify({ error: 'Ошибка парсинга ответа: ' + err.message })}\n\n`);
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
        let inThoughtStep = false;

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                const lines = buffer.split('\n');
                buffer = lines.pop();

                for (const line of lines) {
                    const trimmed = line.trim();
                    if (trimmed.startsWith('data: ') && trimmed !== 'data: [DONE]') {
                        try {
                            const data = JSON.parse(trimmed.slice(6));
                            const delta = data.choices?.[0]?.delta;
                            if (!delta) continue;

                            const reasoningChunk = delta.reasoning_content ?? delta.reasoning;
                            const contentChunk = delta.content;

                            if (reasoningChunk !== undefined && reasoningChunk !== null && reasoningChunk !== '') {
                                let outChunk = '';
                                if (!inThoughtStep) {
                                    inThoughtStep = true;
                                    if (!prefillTag) outChunk += `${openTag}\n`;
                                }
                                outChunk += reasoningChunk;
                                fullGeneratedText += outChunk;
                                if (!replyRaw.writableEnded) {
                                    replyRaw.write(`data: ${JSON.stringify({ chunk: outChunk })}\n\n`);
                                }
                            }

                            if (contentChunk !== undefined && contentChunk !== null && contentChunk !== '') {
                                let outChunk = '';
                                if (inThoughtStep) {
                                    inThoughtStep = false;
                                    outChunk += `\n${closeTag}\n\n`;
                                }
                                outChunk += contentChunk;
                                fullGeneratedText += outChunk;
                                if (!replyRaw.writableEnded) {
                                    replyRaw.write(`data: ${JSON.stringify({ chunk: outChunk })}\n\n`);
                                }
                            }
                        } catch { }
                    }
                }
            }

            if (inThoughtStep) {
                inThoughtStep = false;
                const closeChunk = `\n${closeTag}\n\n`;
                fullGeneratedText += closeChunk;
                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: ${JSON.stringify({ chunk: closeChunk })}\n\n`);
                }
            }
        } catch (err) {
            if (err.name === 'AbortError' || (err.message && err.message.toLowerCase().includes('aborted'))) {
                console.log('[AI PROVIDER] Генерация успешно прервана юзером.');
                errorStatus = '499 ABORTED';
                fullGeneratedText += '\n[ПРЕРВАНО ПОЛЬЗОВАТЕЛЕМ]';
                try { reader.cancel().catch(() => { }); } catch { }
            } else {
                errorStatus = '500 STREAM ERROR';
                rawResponseData = { error: err.message };
                if (!replyRaw.writableEnded && !replyRaw.destroyed) {
                    replyRaw.write(`data: ${JSON.stringify({ error: 'Stream Error: ' + err.message })}\n\n`);
                }
            }
        } finally {
            if (!rawResponseData) {
                rawResponseData = { choices: [{ message: { content: fullGeneratedText } }] };
            }
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.writableEnded && !replyRaw.destroyed) {
                replyRaw.write(`data: [DONE]\n\n`);
                replyRaw.end();
            }
        }
    }
};