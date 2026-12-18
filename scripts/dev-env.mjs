// Where the development start keeps its data, for the programs that work with it.
import path from 'node:path';

export const root = path.resolve(import.meta.dirname, '..');
export const dataDir = process.env.ARCHIVON_DEV_DATA ?? path.join(root, '.dev-data');
export const dbPort = Number(process.env.ARCHIVON_DEV_DB_PORT ?? 27117);

process.env.ARCHIVON_CONFIG ??= path.join(dataDir, 'app.json');
process.env.ARCHIVON_DATABASE ??= `mongodb://127.0.0.1:${dbPort}/archivon`;
