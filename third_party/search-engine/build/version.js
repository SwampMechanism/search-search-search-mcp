import { existsSync, readFileSync } from 'node:fs';
const packageUrl = [
    new URL('../../../package.json', import.meta.url),
    new URL('../package.json', import.meta.url),
].find((candidate) => existsSync(candidate));
if (!packageUrl)
    throw new Error('package.json not found');
const pkg = JSON.parse(readFileSync(packageUrl, 'utf8'));
export const PKG_NAME = pkg.name;
export const VERSION = pkg.version;
