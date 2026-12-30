// ФАЙЛ: core/system/syntax/declarations/core-nodes.js
const { CobaltRegistry, CobaltCategory, CobaltValueType } = require('../core/CobaltRegistry.js');
const { CobaltParser } = require('../core/CobaltParser.js');
const { CobaltNodeResolver } = require('../core/CobaltNodeResolver.js');
const { NODE_VARIABLE_SHORTHAND_PATTERN } = require('../core/CobaltTokenizer.js');
const droll = require('droll');
const seedrandom = require('seedrandom');
const crypto = require('crypto');

const ELSE_MARKER = '\u0000\u001FELSE\u001F\u0000';

function getStringHash(str) {
    if (!str) return 0;
    return crypto.createHash('md5').update(str).digest('hex').substring(0, 8);
}

const isFalseBoolean = (val) => ['false', '0', 'no', 'off', '', 'null', 'undefined'].includes(String(val).toLowerCase().trim());

function splitOnTopLevelElse(content) {
    const { ast } = CobaltParser.parseDocument(content);
    const triggerNodes = ast?.children?.trigger || [];
    let depth = 0;
    for (const astNode of triggerNodes) {
        const info = CobaltNodeResolver.extractNodeInfo(astNode);
        if (!info) continue;
        const name = info.name.toLowerCase();
        if (name === 'if' && !info.isClosing && info.argCount === 1) {
            depth++;
        } else if (name === 'if' && info.isClosing) {
            depth--;
        } else if (name === 'else' && depth === 0) {
            return {
                thenBranch: content.slice(0, info.startOffset),
                elseBranch: content.slice(info.endOffset + 1),
            };
        }
    }
    return { thenBranch: content, elseBranch: undefined };
}

function splitTopLevelComparison(expr) {
    const ops = ['==', '!=', '>=', '<=', '>', '<'];
    let quote = null;
    for (let i = 0; i < expr.length; i++) {
        const ch = expr[i];
        if ((ch === '"' || ch === "'") && expr[i - 1] !== '\\') {
            quote = quote === ch ? null : (quote || ch);
            continue;
        }
        if (quote) continue;
        for (const op of ops) {
            if (expr.startsWith(op, i)) {
                return {
                    left: expr.slice(0, i).trim(),
                    op,
                    right: expr.slice(i + op.length).trim()
                };
            }
        }
    }
    return null;
}

function resolveIfOperand(rawOperand, resolve) {
    let val = String(rawOperand || '').trim();
    if (
        (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
        (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
        return val.slice(1, -1);
    }

    const varShorthandRegex = new RegExp(`^([.$])(${NODE_VARIABLE_SHORTHAND_PATTERN.source})$`);
    const varMatch = val.match(varShorthandRegex);
    if (varMatch) {
        const [, prefix, varName] = varMatch;
        const nodeName = prefix === '.' ? 'getvar' : 'getglobalvar';
        return resolve(`{{${nodeName}::${varName}}}`).trim();
    }

    const nodeDef = CobaltRegistry.getPrimaryNode(val);
    if (nodeDef && nodeDef.minArgs === 0) {
        return resolve(`{{${val}}}`).trim();
    }

    return val;
}

function compareOperands(left, op, right) {
    const isNum = (s) => s !== '' && Number.isFinite(Number(s));
    const bothNum = isNum(left) && isNum(right);
    const l = bothNum ? Number(left) : left;
    const r = bothNum ? Number(right) : right;

    switch (op) {
        case '==': return l === r;
        case '!=': return l !== r;
        case '>=': return l >= r;
        case '<=': return l <= r;
        case '>': return l > r;
        case '<': return l < r;
        default: return false;
    }
}

function registerCoreNodes() {
    CobaltRegistry.registerNode('space', {
        category: CobaltCategory.UTILITY,
        description: 'Вставляет указанное число пробелов.',
        example: '{{space::4}}',
        unnamedArgs: [{ name: 'count', optional: true, defaultValue: '1', type: CobaltValueType.INTEGER }],
        handler: ({ unnamedArgs: [count] }) => ' '.repeat(Number(count ?? 1)),
    });

    CobaltRegistry.registerNode('newline', {
        category: CobaltCategory.UTILITY,
        description: 'Вставляет указанное число переносов строк.',
        example: '{{newline::2}}',
        unnamedArgs: [{ name: 'count', optional: true, defaultValue: '1', type: CobaltValueType.INTEGER }],
        handler: ({ unnamedArgs: [count] }) => '\n'.repeat(Number(count ?? 1)),
    });

    CobaltRegistry.registerNode('noop', {
        category: CobaltCategory.UTILITY,
        description: 'Пустой макрос, возвращает пустую строку.',
        example: '{{noop}}',
        handler: () => ''
    });

    CobaltRegistry.registerNode('trim', {
        category: CobaltCategory.UTILITY,
        description: 'Удаляет лишние переносы строк вокруг места вставки.',
        example: '{{trim}}',
        isBlock: true,
        unnamedArgs: [{ name: 'content', optional: true }],
        handler: ({ unnamedArgs: [content], isScoped }) => {
            if (isScoped) return content ?? '';
            return '{{trim}}';
        },
    });

    CobaltRegistry.registerNode('if', {
        category: CobaltCategory.UTILITY,
        description: 'Условный блок. Поддерживает отрицание ! и сравнения ==, !=, >, >=, <, <=.',
        example: '{{if .hp > 0}}Жив{{else}}Без сознания{{/if}}',
        snippet: '{{if condition}}\n\n{{else}}\n\n{{/if}}',
        isBlock: true,
        unnamedArgs: [{ name: 'condition' }, { name: 'content', optional: true }],
        delayArgResolution: true,
        handler: ({ unnamedArgs: [rawCondition, rawContent], flags, resolve, trimContent }) => {
            let inverted = false;
            let condition = rawCondition || '';
            if (/^\s*!/.test(rawCondition)) {
                inverted = true;
                condition = rawCondition.replace(/^\s*!\s*/, '');
            }

            condition = resolve(condition).trim();

            let isFalsy;
            const cmp = splitTopLevelComparison(condition);
            if (cmp) {
                const leftVal = resolveIfOperand(cmp.left, resolve);
                const rightVal = resolveIfOperand(cmp.right, resolve);
                isFalsy = !compareOperands(leftVal, cmp.op, rightVal);
            } else {
                condition = resolveIfOperand(condition, resolve);
                isFalsy = condition === '' || isFalseBoolean(condition);
            }

            if (inverted) isFalsy = !isFalsy;

            const { thenBranch, elseBranch } = splitOnTopLevelElse(rawContent || '');
            const chosenBranch = !isFalsy ? thenBranch : elseBranch;

            if (chosenBranch === undefined) return '';

            let result = resolve(chosenBranch);
            if (!flags.preserveWhitespace) result = trimContent(result);
            return result;
        },
    });

    CobaltRegistry.registerNode('else', {
        category: CobaltCategory.UTILITY,
        description: 'Ветка «иначе» внутри блока {{if}}...{{/if}}.',
        example: '{{else}}',
        handler: () => ELSE_MARKER
    });

    CobaltRegistry.registerNode('reverse', {
        category: CobaltCategory.UTILITY,
        description: 'Переворачивает строку задом наперёд.',
        example: '{{reverse::текст}}',
        unnamedArgs: [{ name: 'value', type: CobaltValueType.STRING }],
        handler: ({ unnamedArgs: [value] }) => Array.from(value).reverse().join(''),
    });

    CobaltRegistry.registerNode('//', {
        category: CobaltCategory.UTILITY,
        description: 'Комментарий — вырезается при сборке промпта.',
        example: '{{// служебная заметка}}',
        snippet: '{{// }}',
        handler: () => ''
    });

    CobaltRegistry.registerNode('roll', {
        category: CobaltCategory.RANDOM,
        description: 'Бросок дайсов в формате droll (например 2d6+3 или 20).',
        example: '{{roll::1d20}}',
        unnamedArgs: [{ name: 'formula', type: CobaltValueType.STRING }],
        handler: ({ unnamedArgs: [formula], warn }) => {
            if (/^\d+$/.test(formula)) formula = `1d${formula}`;
            if (!droll.validate(formula)) { warn(`Invalid roll: ${formula}`); return ''; }
            const result = droll.roll(formula);
            return result === false ? '' : String(result.total);
        },
    });

    function readSingleArgsRandomList(listString) {
        if (listString.includes('::')) return listString.split('::').map(item => item.trim());
        return listString.replace(/\\,/g, '##COMMA##').split(',').map(item => item.trim().replace(/##COMMA##/g, ','));
    }

    CobaltRegistry.registerNode('random', {
        category: CobaltCategory.RANDOM,
        description: 'Выбирает случайный элемент списка при каждом проходе.',
        example: '{{random::яблоко::груша::слива}}',
        list: true,
        handler: ({ list }) => {
            if (list.length === 1) list = readSingleArgsRandomList(list[0]);
            if (list.length === 0) return '';
            return list[Math.floor(seedrandom('added entropy.', { entropy: true })() * list.length)];
        },
    });

    CobaltRegistry.registerNode('pick', {
        category: CobaltCategory.RANDOM,
        description: 'Детерминированно выбирает элемент списка по хэшу текста.',
        example: '{{pick::дождь::туман::ясно}}',
        list: true,
        handler: ({ list, globalOffset, env }) => {
            if (list.length === 1) list = readSingleArgsRandomList(list[0]);
            if (!list.length) return '';
            const combinedSeedString = [env.contentHash, globalOffset].join('-');
            const finalSeed = getStringHash(combinedSeedString);
            return list[Math.floor(seedrandom(String(finalSeed))() * list.length)];
        },
    });
}

module.exports = { registerCoreNodes };