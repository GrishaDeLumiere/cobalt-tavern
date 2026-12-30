// ФАЙЛ: server/api/providers/google.js
const { getReasoningTags } = require('../../system/thoughtEngine');
const { splitLeadingSystem } = require('./messageUtils');

module.exports = {
    _normalize(url, key) {
        let baseUrl = url.endsWith('/') ? url.slice(0, -1) : url;

        if (!baseUrl.includes('googleapis.com') && !baseUrl.match(/\/v1(beta)?$/)) {
            baseUrl += '/v1beta';
        }

        const headers = {
            'Content-Type': 'application/json',
            'x-goog-api-key': key
        };

        return { baseUrl, headers };
    },

    async ping(url, key) {
        const { baseUrl, headers } = this._normalize(url, key);
        const res = await fetch(`${baseUrl}/models`, { method: 'GET', headers });
        if (!res.ok) throw new Error(await res.text());
        return true;
    },

    async getModels(url, key) {
        const { baseUrl, headers } = this._normalize(url, key);

        const res = await fetch(`${baseUrl}/models`, { method: 'GET', headers });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const data = await res.json();
        if (data.models && Array.isArray(data.models)) {
            return data.models.map(m => m.name.replace('models/', '').replace('publishers/google/models/', ''));
        }
        return [];
    },

    async test(url, key, model) {
        const { baseUrl, headers } = this._normalize(url, key);
        const modelPath = model.includes('/') ? model : `models/${model}`;

        const isInteractionsAPI = model.includes('deep-research') ||
            model.includes('antigravity') ||
            model.includes('omni') ||
            model.match(/gemma-4/);

        const endpoint = isInteractionsAPI
            ? `${baseUrl}/interactions`
            : `${baseUrl}/${modelPath}:generateContent`;

        const payload = {};

        if (isInteractionsAPI) {
            payload.model = modelPath.replace('models/', '');
            payload.generation_config = { max_output_tokens: 15 };
            payload.input = [{
                type: 'user_input',
                content: [{ type: 'text', text: 'Say exactly: "System Online." and nothing else.' }]
            }];
        } else {
            payload.generationConfig = { maxOutputTokens: 15 };
            payload.contents = [{
                role: 'user',
                parts: [{ text: 'Say exactly: "System Online." and nothing else.' }]
            }];
        }

        const res = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload) });
        if (!res.ok) throw new Error(await res.text());

        const data = await res.json();

        let text = 'ПУСТОЙ ОТВЕТ';

        if (isInteractionsAPI) {
            const outStep = data.steps?.find(s => s.type === 'model_output');
            text = outStep?.content?.map(c => c.text || '').join('') || data.output_text || 'ПУСТОЙ ОТВЕТ (INTERACTIONS)';
        } else {
            text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || 'ПУСТОЙ ОТВЕТ';
        }

        return { text, rawRequest: payload, rawResponse: data };
    },

    async generateStream({ url, key, model, messages, samplers, replyRaw, prefillTag, signal, onLog }) {
        const { baseUrl, headers } = this._normalize(url, key);
        const isStreaming = samplers.stream !== false;
        const modelPath = model.includes('/') ? model : `models/${model}`;

        const isInteractionsAPI = samplers.google_interactions_api === true ||
            model.includes('deep-research') ||
            model.includes('antigravity') ||
            model.includes('omni') ||
            model.match(/gemma-4/);

        // АВТО-ДЕТЕКТ АГЕНТОВ: Форсируем Flatten, чтобы избежать ошибки 400 Multiturn
        const isAgentModel = model.includes('antigravity') || model.includes('deep-research');
        if (isAgentModel) {
            samplers.single_turn_mode = true;
        }

        let endpoint;
        if (isInteractionsAPI) {
            endpoint = `${baseUrl}/interactions`;
        } else {
            endpoint = isStreaming
                ? `${baseUrl}/${modelPath}:streamGenerateContent?alt=sse`
                : `${baseUrl}/${modelPath}:generateContent`;
        }

        const { systemMsgs, chatMsgs } = splitLeadingSystem(messages);
        const systemLines = systemMsgs
            .map(m => m.content)
            .join('\n\n');

        const geminiContents = [];

        const buildImagePart = (imgDataUrl) => {
            const match = imgDataUrl.match(/^data:(.*?);base64,(.*)$/);
            if (!match) return null;
            return isInteractionsAPI
                ? { type: 'image', mime_type: match[1], data: match[2] }
                : { inlineData: { mimeType: match[1], data: match[2] } };
        };

        const buildTextPart = (textStr) => {
            return isInteractionsAPI
                ? { type: 'text', text: textStr }
                : { text: textStr };
        };

        // 1. СБОРКА ИСТОРИИ (СЛИЯНИЕ ИЛИ МУЛЬТИТУРН)
        if (samplers.single_turn_mode) {
            const combinedParts = [];
            let combinedText = "";

            chatMsgs.forEach((m) => {
                const safeRole = (m.role || '').toUpperCase();
                combinedText += `\n\n--- ${safeRole} ---\n${m.content}`;

                if (m.images && m.images.length > 0) {
                    m.images.forEach(imgUrl => {
                        const imgPart = buildImagePart(imgUrl);
                        if (imgPart) combinedParts.push(imgPart);
                    });
                }
            });

            combinedParts.unshift(buildTextPart(combinedText.trim()));

            geminiContents.push(isInteractionsAPI
                ? { type: 'user_input', content: combinedParts }
                : { role: 'user', parts: combinedParts }
            );
        } else {
            chatMsgs.forEach(m => {
                const safeRole = (m.role || '').toLowerCase();

                const mappedRole = isInteractionsAPI
                    ? (safeRole === 'assistant' ? 'model_output' : 'user_input')
                    : (safeRole === 'assistant' ? 'model' : 'user');

                const newParts = [buildTextPart(m.content)];
                if (m.images && m.images.length > 0) {
                    m.images.forEach(imgUrl => {
                        const imgPart = buildImagePart(imgUrl);
                        if (imgPart) newParts.push(imgPart);
                    });
                }

                const prevMsg = geminiContents.length > 0 ? geminiContents[geminiContents.length - 1] : null;
                const prevRole = prevMsg ? (isInteractionsAPI ? prevMsg.type : prevMsg.role) : null;

                if (prevRole === mappedRole) {
                    const targetParts = isInteractionsAPI ? prevMsg.content : prevMsg.parts;

                    if (targetParts[0].text !== undefined) {
                        targetParts[0].text += '\n\n' + m.content;
                    } else {
                        targetParts.push(buildTextPart('\n\n' + m.content));
                    }
                    if (newParts.length > 1) {
                        targetParts.push(...newParts.slice(1));
                    }
                } else {
                    geminiContents.push(isInteractionsAPI
                        ? { type: mappedRole, content: newParts }
                        : { role: mappedRole, parts: newParts }
                    );
                }
            });
        }

        // 2. БЕЗОПАСНЫЙ PREFILL (ЗАЩИТА ОТ КРАША АГЕНТОВ)
        if (prefillTag) {
            if (samplers.single_turn_mode) {
                const lastMsg = geminiContents[geminiContents.length - 1];
                const targetParts = isInteractionsAPI ? lastMsg.content : lastMsg.parts;
                const hintText = `\n\n${prefillTag}\n`;

                if (targetParts[0].text !== undefined) {
                    targetParts[0].text += hintText;
                } else {
                    targetParts.push(buildTextPart(hintText));
                }
            } else {
                // Обычный Multiturn Prefill
                const prevMsg = geminiContents.length > 0 ? geminiContents[geminiContents.length - 1] : null;
                const isModelMsg = prevMsg ? (isInteractionsAPI ? prevMsg.type === 'model_output' : prevMsg.role === 'model') : false;

                if (isModelMsg) {
                    const targetParts = isInteractionsAPI ? prevMsg.content : prevMsg.parts;
                    targetParts[0].text += `\n\n${prefillTag}\n`;
                } else {
                    geminiContents.push(isInteractionsAPI
                        ? { type: 'model_output', content: [buildTextPart(`${prefillTag}\n`)] }
                        : { role: 'model', parts: [{ text: `${prefillTag}\n` }] }
                    );
                }
            }
        }

        // 3. НАТИВНАЯ СИСТЕМА (ЕСЛИ ВЫКЛЮЧЕНА, ПРЯЧЕМ В ЮЗЕРА)
        if (systemLines.trim() && !samplers.native_system_prompt) {
            const sysText = isAgentModel
                ? `<system_directive>\n${systemLines.trim()}\n</system_directive>\n\n`
                : `[SYSTEM INSTRUCTIONS]\n${systemLines.trim()}\n\n`;
            const firstUserIndex = geminiContents.findIndex(m => isInteractionsAPI ? m.type === 'user_input' : m.role === 'user');

            if (firstUserIndex !== -1) {
                const targetParts = isInteractionsAPI ? geminiContents[firstUserIndex].content : geminiContents[firstUserIndex].parts;
                if (targetParts[0].text !== undefined) {
                    targetParts[0].text = sysText + targetParts[0].text;
                } else {
                    targetParts.unshift(buildTextPart(sysText));
                }
            } else {
                geminiContents.unshift(isInteractionsAPI
                    ? { type: 'user_input', content: [buildTextPart(sysText.trim())] }
                    : { role: 'user', parts: [{ text: sysText.trim() }] }
                );
            }
        }

        const interactionsSafetyArr = [
            { type: "harassment", threshold: "off" },
            { type: "hate_speech", threshold: "off" },
            { type: "sexually_explicit", threshold: "off" },
            { type: "dangerous_content", threshold: "off" }
        ];

        if (samplers.google_advanced_safety) {
            interactionsSafetyArr.push(
                { type: "jailbreak", threshold: "off" }
            );
        }

        const isVertexEndpoint = baseUrl.includes('aiplatform.googleapis.com');
        const legacySafetyArr = [
            { category: "HARM_CATEGORY_HARASSMENT", threshold: "OFF" },
            { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "OFF" },
            { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "OFF" },
            { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "OFF" }
        ];

        if (samplers.google_advanced_safety) {
            legacySafetyArr.push(
                { category: "HARM_CATEGORY_JAILBREAK", threshold: "OFF" }
            );
        }
        if (isVertexEndpoint && samplers.send_attachments) {
            legacySafetyArr.push(
                { category: "HARM_CATEGORY_IMAGE_HATE", threshold: "OFF" },
                { category: "HARM_CATEGORY_IMAGE_DANGEROUS_CONTENT", threshold: "OFF" },
                { category: "HARM_CATEGORY_IMAGE_HARASSMENT", threshold: "OFF" },
                { category: "HARM_CATEGORY_IMAGE_SEXUALLY_EXPLICIT", threshold: "OFF" }
            );
        }

        const payload = {};

        // ==========================================
        // СБОРКА PAYLOAD 
        // ==========================================
        if (isInteractionsAPI) {
            if (isStreaming) payload.stream = true;
            if (!isAgentModel) {
                payload.store = false;
            } else {
                payload.store = true;
            }
            payload.input = geminiContents;

            if (isAgentModel) {
                // 1. ИДЕНТИФИКАТОР АГЕНТА
                payload.agent = modelPath.replace('models/', '');

                // 2. КОНФИГ АГЕНТА (Строго type: antigravity, без temperature/top_p)
                payload.agent_config = {
                    type: "antigravity"
                };
                if (samplers.max_tokens) {
                    payload.agent_config.max_total_tokens = samplers.max_tokens;
                }

                // 3. ОКРУЖЕНИЕ (ОБЯЗАТЕЛЬНЫЙ ПАРАМЕТР)
                if (systemLines.trim()) {
                    payload.environment = {
                        type: "remote",
                        sources: [{
                            type: "inline",
                            target: ".agents/AGENTS.md",
                            content: systemLines.trim()
                        }]
                    };
                } else {
                    payload.environment = "remote";
                }

            } else {
                const isDeprecatedSamplingModel = /gemini-(3\.[5-9]|4|helium|neon|carbon|hydrogen)/i.test(model);
                const usesThinkingLevel = /gemini-(3|4|helium|neon|carbon|hydrogen|2\.5-flash-lite|nano-banana|robotics-er-2)/i.test(model);

                payload.model = modelPath.replace('models/', '');
                payload.generation_config = {
                    max_output_tokens: samplers.max_tokens,
                    thinking_summaries: samplers.google_thinking_summaries === 'none' ? 'none' : 'auto'
                };

                if (!isDeprecatedSamplingModel) {
                    if (samplers.send_temperature !== false && samplers.temperature !== undefined) {
                        payload.generation_config.temperature = samplers.temperature;
                    }
                    if (samplers.send_top_p !== false && samplers.top_p !== undefined) {
                        payload.generation_config.top_p = samplers.top_p;
                    }
                }

                if (Array.isArray(samplers.stop) && samplers.stop.length > 0) {
                    payload.generation_config.stop_sequences = samplers.stop;
                }

                if (samplers.google_media_resolution && samplers.google_media_resolution !== 'auto') {
                    payload.generation_config.media_resolution = samplers.google_media_resolution.toLowerCase();
                }

                if (systemLines.trim() && samplers.native_system_prompt) {
                    payload.system_instruction = systemLines.trim();
                }

                if (samplers.reasoning_effort && samplers.reasoning_effort !== 'auto' && samplers.reasoning_effort !== 'none') {
                    let effort = samplers.reasoning_effort;
                    if (usesThinkingLevel) {
                        if (effort === 'min') effort = 'minimal';
                        if (effort === 'max') effort = 'high';
                        payload.generation_config.thinking_level = effort.toLowerCase();
                    } else {
                        let budget = -1;
                        if (effort === 'min' || effort === 'minimal' || effort === 'low') budget = 1024;
                        else if (effort === 'medium') budget = 8192;
                        else if (effort === 'high' || effort === 'xhigh' || effort === 'max') budget = 24576;

                        if (budget !== -1) {
                            payload.generation_config.thinking_budget = budget;
                        }
                    }
                }
            }

            if (samplers.google_send_safety) {
                payload.safety_settings = interactionsSafetyArr;
            }
        } else {
            const isDeprecatedSamplingModel = /gemini-(3\.[5-9]|4|helium|neon|carbon|hydrogen)/i.test(model);
            const usesThinkingLevel = /gemini-(3|4|helium|neon|carbon|hydrogen|2\.5-flash-lite|nano-banana|robotics-er-2)/i.test(model);

            payload.contents = geminiContents;
            payload.generationConfig = {
                maxOutputTokens: samplers.max_tokens
            };

            if (!isDeprecatedSamplingModel) {
                if (samplers.send_temperature !== false && samplers.temperature !== undefined) {
                    payload.generationConfig.temperature = samplers.temperature;
                }
                if (samplers.send_top_p !== false && samplers.top_p !== undefined) {
                    payload.generationConfig.topP = samplers.top_p;
                }
                if (samplers.send_top_k === true && Number(samplers.top_k) > 0) {
                    payload.generationConfig.topK = Number(samplers.top_k);
                }
            }

            if (Array.isArray(samplers.stop) && samplers.stop.length > 0) {
                payload.generationConfig.stopSequences = samplers.stop;
            }

            if (Number.isInteger(Number(samplers.seed)) && Number(samplers.seed) >= 0) {
                payload.generationConfig.seed = Number(samplers.seed);
            }

            if (samplers.google_media_resolution && samplers.google_media_resolution !== 'auto') {
                payload.generationConfig.mediaResolution = `MEDIA_RESOLUTION_${samplers.google_media_resolution.toUpperCase()}`;
            }

            if (samplers.google_send_safety) {
                payload.safetySettings = legacySafetyArr;
            }

            if (systemLines.trim() && samplers.native_system_prompt) {
                payload.systemInstruction = { parts: [{ text: systemLines.trim() }] };
            }

            if (samplers.reasoning_effort && samplers.reasoning_effort !== 'auto' && samplers.reasoning_effort !== 'none') {
                let effort = samplers.reasoning_effort;
                if (usesThinkingLevel) {
                    if (effort === 'min') effort = 'minimal';
                    if (effort === 'max') effort = 'high';
                    payload.generationConfig.thinkingConfig = { thinkingLevel: effort.toUpperCase() };
                } else {
                    let budget = -1;
                    if (effort === 'min' || effort === 'minimal' || effort === 'low') budget = 1024;
                    else if (effort === 'medium') budget = 8192;
                    else if (effort === 'high' || effort === 'xhigh' || effort === 'max') budget = 24576;

                    if (budget !== -1) {
                        payload.generationConfig.thinkingConfig = { thinkingBudget: budget };
                    }
                }
            }
        }

        let response;
        let fullGeneratedText = "";
        let errorStatus = null;
        let rawResponseData = null;

        const { openTag, closeTag } = getReasoningTags({
            reasoning_open_tag: samplers.reasoning_open_tag || prefillTag,
            reasoning_close_tag: samplers.reasoning_close_tag
        });

        try {
            response = await fetch(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
                signal: signal
            });
        } catch (err) {
            errorStatus = '500 FETCH ERROR';
            rawResponseData = { error: { message: "Google Fetch Error: " + err.message } };
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.headersSent) {
                replyRaw.statusCode = 500;
                replyRaw.setHeader('Content-Type', 'application/json');
                replyRaw.end(JSON.stringify({ error: { message: "Google Fetch Error: " + err.message } }));
            } else if (!replyRaw.writableEnded) {
                replyRaw.write(`data: ${JSON.stringify({ error: "Google Fetch Error: " + err.message })}\n\n`);
                replyRaw.end();
            }
            return;
        }

        if (!response.ok) {
            const errText = await response.text();
            let errMsg = errText.slice(0, 500);
            try {
                const errJson = JSON.parse(errText);
                if (errJson.error && errJson.error.message) errMsg = errJson.error.message;
            } catch (e) { }

            console.error(`[GEMINI HTTP ERROR] ${response.status}: ${errMsg}`);

            errorStatus = `${response.status} ERROR`;
            rawResponseData = { error: { message: errMsg, raw: errText } };
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.headersSent) {
                replyRaw.statusCode = response.status;
                replyRaw.setHeader('Content-Type', 'application/json');
                replyRaw.end(JSON.stringify({ error: { message: `Gemini API Error (${response.status}): ${errMsg}` } }));
            } else if (!replyRaw.writableEnded) {
                replyRaw.write(`data: ${JSON.stringify({ error: `Ошибка API (${response.status}): ${errMsg}` })}\n\n`);
                replyRaw.end();
            }
            return;
        }

        if (!isStreaming) {
            try {
                const data = await response.json();
                rawResponseData = data;

                if (isInteractionsAPI) {
                    let thoughtText = '';
                    const thoughtStep = data.steps?.find(s => s.type === 'thought');
                    if (thoughtStep?.summary && Array.isArray(thoughtStep.summary)) {
                        thoughtText = thoughtStep.summary.map(c => c.text || '').join('');
                    }

                    const outStep = data.steps?.find(s => s.type === 'model_output');
                    const outputText = outStep?.content?.map(c => c.text || '').join('') || data.output_text || '';

                    if (thoughtText) {
                        fullGeneratedText = `${openTag}\n${thoughtText}\n${closeTag}\n\n${outputText}`;
                    } else {
                        fullGeneratedText = outputText;
                    }
                } else {
                    const parts = data.candidates?.[0]?.content?.parts || [];
                    let thoughtText = '';
                    let outputText = '';
                    for (const p of parts) {
                        if (p.thought) thoughtText += p.text || '';
                        else if (p.text) outputText += p.text;
                    }
                    if (thoughtText) {
                        fullGeneratedText = `${openTag}\n${thoughtText}\n${closeTag}\n\n${outputText}`;
                    } else {
                        fullGeneratedText = outputText;
                    }
                }

                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: ${JSON.stringify({ chunk: fullGeneratedText })}\n\n`);
                }
            } catch (err) {
                errorStatus = '500 PARSE ERROR';
                rawResponseData = { error: "Gemini Parse Error" };
                if (!replyRaw.writableEnded) {
                    replyRaw.write(`data: ${JSON.stringify({ error: "Gemini Parse Error" })}\n\n`);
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
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        // Флаг и теги для перехвата нативных размышлений агента
        let inThoughtStep = false;
        let emittedThoughtText = false;

        const processChunk = (line) => {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data: ')) return;
            if (trimmed === 'data: [DONE]') return;

            try {
                const data = JSON.parse(trimmed.slice(6));

                if (data.error) {
                    throw new Error(data.error.message || JSON.stringify(data.error));
                }

                // ==========================================
                // INTERACTIONS API PARSER (С ПЕРЕХВАТОМ МЫСЛЕЙ)
                // ==========================================
                if (data.event_type) {
                    if (data.event_type === 'step.start' && data.step?.type === 'thought') {
                        inThoughtStep = true;
                        emittedThoughtText = false;
                        const summaryText = Array.isArray(data.step.summary)
                            ? data.step.summary.map(c => c.text || '').join('')
                            : '';
                        if (summaryText.trim()) {
                            emittedThoughtText = true;
                            const chunk = `${openTag}\n${summaryText}`;
                            fullGeneratedText += chunk;
                            if (!replyRaw.writableEnded) {
                                replyRaw.write(`data: ${JSON.stringify({ chunk })}\n\n`);
                            }
                        }
                    }
                    else if (data.event_type === 'step.stop' && inThoughtStep) {
                        inThoughtStep = false;
                        if (emittedThoughtText) {
                            emittedThoughtText = false;
                            const chunk = `\n${closeTag}\n\n`;
                            fullGeneratedText += chunk;
                            if (!replyRaw.writableEnded) {
                                replyRaw.write(`data: ${JSON.stringify({ chunk })}\n\n`);
                            }
                        }
                    }
                    else if (data.event_type === 'step.delta') {
                        let outChunk = "";

                        if (data.delta?.type === 'thought_summary') {
                            const thoughtDelta = Array.isArray(data.delta.content)
                                ? data.delta.content.map(c => c.text || '').join('')
                                : (data.delta.text || data.delta.content?.text || '');
                            if (thoughtDelta) {
                                if (!inThoughtStep) inThoughtStep = true;
                                if (!emittedThoughtText) {
                                    emittedThoughtText = true;
                                    outChunk = `${openTag}\n${thoughtDelta}`;
                                } else {
                                    outChunk = thoughtDelta;
                                }
                            }
                        }
                        else if (data.delta?.type === 'text' && data.delta.text) {
                            if (inThoughtStep && emittedThoughtText) {
                                outChunk += `\n${closeTag}\n\n`;
                            }
                            inThoughtStep = false;
                            emittedThoughtText = false;
                            outChunk += data.delta.text;
                        }

                        if (outChunk) {
                            fullGeneratedText += outChunk;
                            if (!replyRaw.writableEnded) {
                                replyRaw.write(`data: ${JSON.stringify({ chunk: outChunk })}\n\n`);
                            }
                        }
                    }
                    else if (data.event_type === 'error') {
                        const reasonAlert = data.error?.message || `Сбой генерации (Interactions API)`;
                        errorStatus = `200 STOPPED (ERROR)`;
                        if (!replyRaw.writableEnded) {
                            replyRaw.write(`data: ${JSON.stringify({ error: reasonAlert })}\n\n`);
                        }
                    }
                    return;
                }

                // ==========================================
                // ЛЕГАСИ PARSER
                // ==========================================
                const candidate = data.candidates?.[0];
                if (!candidate) return;

                const finishReason = candidate.finishReason;
                if (finishReason && finishReason !== 'STOP') {
                    let reasonAlert = `ОБРЫВ ГЕНЕРАЦИИ - ${finishReason}`;
                    errorStatus = `200 STOPPED (${finishReason})`;

                    if (finishReason === 'SAFETY') {
                        reasonAlert = `Сработал фильтр цензуры Gemini (SAFETY)`;
                        console.warn('[GEMINI] Сработала цензура (SAFETY)');
                    } else if (finishReason === 'MAX_TOKENS') {
                        reasonAlert = `Достигнут лимит токенов (MAX_TOKENS)`;
                    } else if (finishReason === 'RECITATION') {
                        reasonAlert = `Копирайт-блокировка (RECITATION)`;
                    }

                    if (!replyRaw.writableEnded) {
                        replyRaw.write(`data: ${JSON.stringify({ error: reasonAlert })}\n\n`);
                    }
                    return;
                }

                const chunk = candidate.content?.parts?.[0]?.text;
                if (chunk) {
                    fullGeneratedText += chunk;
                    if (!replyRaw.writableEnded) {
                        replyRaw.write(`data: ${JSON.stringify({ chunk })}\n\n`);
                    }
                }
            } catch (e) {
                if (e.message && !e.message.includes('JSON')) {
                    throw e;
                }
            }
        };

        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                let lines = buffer.split('\n');
                buffer = lines.pop();

                for (const line of lines) {
                    processChunk(line);
                }
            }

            if (buffer.trim()) {
                processChunk(buffer);
            }

        } catch (err) {
            if (err.name === 'AbortError' || (err.message && err.message.toLowerCase().includes('aborted'))) {
                console.log('[GOOGLE PROVIDER] Генерация успешно прервана юзером.');
                errorStatus = '499 ABORTED';
                fullGeneratedText += '\n[ПРЕРВАНО ПОЛЬЗОВАТЕЛЕМ]';
                try { reader.cancel().catch(() => { }); } catch (e) { }
            } else {
                console.error(`[GEMINI STREAM ERROR] ${err.message}`);
                errorStatus = '500 STREAM ERROR';
                rawResponseData = { error: err.message };

                if (!replyRaw.writableEnded && !replyRaw.destroyed) {
                    replyRaw.write(`data: ${JSON.stringify({ error: "Обрыв потока Gemini: " + err.message })}\n\n`);
                }
            }
        } finally {
            if (!rawResponseData) {
                rawResponseData = {
                    _format: isInteractionsAPI ? 'interactions' : 'generateContent',
                    text: fullGeneratedText
                };
            }
            if (onLog) onLog(payload, rawResponseData, errorStatus);

            if (!replyRaw.writableEnded && !replyRaw.destroyed) {
                replyRaw.write(`data: [DONE]\n\n`);
                replyRaw.end();
            }
        }
    }
};