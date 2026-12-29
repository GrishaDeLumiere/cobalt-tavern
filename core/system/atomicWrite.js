// ФАЙЛ: core/system/atomicWrite.js
const fs = require('fs/promises');
const path = require('path');

let tempCounter = 0;

const writeFileAtomic = async (filePath, content, encoding = 'utf-8') => {
    const dir = path.dirname(filePath);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${++tempCounter}.tmp`;

    try {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(tmpPath, content, encoding);
        await fs.rename(tmpPath, filePath);
    } catch (err) {
        try { await fs.unlink(tmpPath); } catch { }
        throw err;
    }
};

const writeJsonAtomic = async (filePath, data) => {
    await writeFileAtomic(filePath, JSON.stringify(data, null, 4), 'utf-8');
};

module.exports = { writeFileAtomic, writeJsonAtomic };