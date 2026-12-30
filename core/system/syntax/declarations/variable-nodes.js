// ФАЙЛ: core/system/syntax/declarations/variable-nodes.js
const { CobaltRegistry, CobaltCategory, CobaltValueType } = require('../core/CobaltRegistry.js');

class VariableStore {
    constructor(map) { this.map = map; }
    set(name, value, opts) {
        if (opts?.index !== undefined) {
            let current = this.map.get(name);
            let obj = (!current) ? (!isNaN(Number(opts.index)) ? [] : {}) : (typeof current === 'string' ? JSON.parse(current) : current);
            obj[opts.index] = value;
            this.map.set(name, JSON.stringify(obj));
        } else {
            this.map.set(name, value);
        }
    }

    add(name, value) {
        let cur = this.map.get(name) ?? '';
        if (!isNaN(cur) && !isNaN(value) && cur !== '') this.map.set(name, Number(cur) + Number(value));
        else this.map.set(name, String(cur) + String(value));
    }

    inc(name) { let v = Number(this.map.get(name)) || 0; this.map.set(name, v + 1); return v + 1; }
    dec(name) { let v = Number(this.map.get(name)) || 0; this.map.set(name, v - 1); return v - 1; }

    get(name, opts) {
        let val = this.map.get(name);
        if (opts?.index !== undefined) {
            try { let obj = JSON.parse(val); return obj ? obj[opts.index] : undefined; } catch (e) { return undefined; }
        }
        return val;
    }

    has(name) { return this.map.has(name); }
    del(name) { this.map.delete(name); }
}

function registerVariableNodes() {
    const getVars = (env, scope) => {
        let vars = env.serverLayer?.variables?.[scope];
        if (!(vars instanceof Map)) {
            vars = new Map();
            if (env.serverLayer?.variables) env.serverLayer.variables[scope] = vars;
        }
        return new VariableStore(vars);
    };

    // LOCAL VARIABLES
    CobaltRegistry.registerNode('setvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Записывает значение в локальную переменную (пустой вывод).',
        example: '{{setvar::mood::calm}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'value', optional: true, defaultValue: '', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, value = ''] }) => { getVars(env, 'local').set(name, value ?? ''); return ''; },
    });

    CobaltRegistry.registerNode('addvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Прибавляет число или дописывает строку к локальной переменной.',
        example: '{{addvar::score::5}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'value', optional: true, defaultValue: '', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, value = ''] }) => { getVars(env, 'local').add(name, value ?? ''); return ''; },
    });

    CobaltRegistry.registerNode('incvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Увеличивает локальную переменную на 1 и возвращает результат.',
        example: '{{incvar::turn}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name], normalize }) => normalize(getVars(env, 'local').inc(name)),
    });

    CobaltRegistry.registerNode('decvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Уменьшает локальную переменную на 1 и возвращает результат.',
        example: '{{decvar::ammo}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name], normalize }) => normalize(getVars(env, 'local').dec(name)),
    });

    CobaltRegistry.registerNode('getvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Читает значение локальной переменной.',
        example: '{{getvar::mood}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name], normalize }) => normalize(getVars(env, 'local').get(name)),
    });

    CobaltRegistry.registerNode('hasvar', {
        aliases: [{ alias: 'varexists' }],
        category: CobaltCategory.VARIABLE,
        description: 'Проверяет существование локальной переменной (true/false).',
        example: '{{hasvar::mood}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name] }) => getVars(env, 'local').has(name) ? 'true' : 'false',
    });

    CobaltRegistry.registerNode('deletevar', {
        aliases: [{ alias: 'flushvar' }],
        category: CobaltCategory.VARIABLE,
        description: 'Удаляет локальную переменную.',
        example: '{{deletevar::mood}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name] }) => { getVars(env, 'local').del(name); return ''; },
    });

    CobaltRegistry.registerNode('setvarkey', {
        aliases: [{ alias: 'setvarindex' }],
        category: CobaltCategory.VARIABLE,
        description: 'Записывает элемент по ключу/индексу в JSON внутри локальной переменной.',
        example: '{{setvarkey::stats::hp::100}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'key', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }, { name: 'value', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, key, value] }) => { getVars(env, 'local').set(name, value, { index: key }); return ''; },
    });

    CobaltRegistry.registerNode('getvarkey', {
        aliases: [{ alias: 'getvarindex' }],
        category: CobaltCategory.VARIABLE,
        description: 'Читает элемент по ключу/индексу из JSON внутри локальной переменной.',
        example: '{{getvarkey::stats::hp}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'key', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, key], normalize }) => normalize(getVars(env, 'local').get(name, { index: key })),
    });

    // GLOBAL VARIABLES
    CobaltRegistry.registerNode('setglobalvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Записывает значение в глобальную переменную (пустой вывод).',
        example: '{{setglobalvar::era::winter}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'value', optional: true, defaultValue: '', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, value = ''] }) => { getVars(env, 'global').set(name, value ?? ''); return ''; },
    });

    CobaltRegistry.registerNode('addglobalvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Прибавляет число или дописывает строку к глобальной переменной.',
        example: '{{addglobalvar::day::1}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'value', optional: true, defaultValue: '', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, value = ''] }) => { getVars(env, 'global').add(name, value ?? ''); return ''; },
    });

    CobaltRegistry.registerNode('incglobalvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Увеличивает глобальную переменную на 1 и возвращает результат.',
        example: '{{incglobalvar::day}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name], normalize }) => normalize(getVars(env, 'global').inc(name)),
    });

    CobaltRegistry.registerNode('decglobalvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Уменьшает глобальную переменную на 1 и возвращает результат.',
        example: '{{decglobalvar::charges}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name], normalize }) => normalize(getVars(env, 'global').dec(name)),
    });

    CobaltRegistry.registerNode('getglobalvar', {
        category: CobaltCategory.VARIABLE,
        description: 'Читает значение глобальной переменной.',
        example: '{{getglobalvar::era}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name], normalize }) => normalize(getVars(env, 'global').get(name)),
    });

    CobaltRegistry.registerNode('hasglobalvar', {
        aliases: [{ alias: 'globalvarexists' }],
        category: CobaltCategory.VARIABLE,
        description: 'Проверяет существование глобальной переменной (true/false).',
        example: '{{hasglobalvar::era}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name] }) => getVars(env, 'global').has(name) ? 'true' : 'false',
    });

    CobaltRegistry.registerNode('deleteglobalvar', {
        aliases: [{ alias: 'flushglobalvar' }],
        category: CobaltCategory.VARIABLE,
        description: 'Удаляет глобальную переменную.',
        example: '{{deleteglobalvar::era}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }],
        handler: ({ env, unnamedArgs: [name] }) => { getVars(env, 'global').del(name); return ''; },
    });

    CobaltRegistry.registerNode('setglobalvarkey', {
        aliases: [{ alias: 'setglobalvarindex' }],
        category: CobaltCategory.VARIABLE,
        description: 'Записывает элемент по ключу/индексу в JSON внутри глобальной переменной.',
        example: '{{setglobalvarkey::world::weather::rain}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'key', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }, { name: 'value', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, key, value] }) => { getVars(env, 'global').set(name, value, { index: key }); return ''; },
    });

    CobaltRegistry.registerNode('getglobalvarkey', {
        aliases: [{ alias: 'getglobalvarindex' }],
        category: CobaltCategory.VARIABLE,
        description: 'Читает элемент по ключу/индексу из JSON внутри глобальной переменной.',
        example: '{{getglobalvarkey::world::weather}}',
        unnamedArgs: [{ name: 'name', type: CobaltValueType.STRING }, { name: 'key', type: [CobaltValueType.STRING, CobaltValueType.NUMBER] }],
        handler: ({ env, unnamedArgs: [name, key], normalize }) => normalize(getVars(env, 'global').get(name, { index: key })),
    });
}

module.exports = { registerVariableNodes };