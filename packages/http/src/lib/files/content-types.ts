import { extname } from 'node:path';

const TEXT = [
  'text/',
  'application/javascript',
  'application/json',
  'application/manifest+json',
  'application/xml',
  'image/svg+xml',
];

const TYPES = new Map(
  Object.entries({
    '.avif': 'image/avif',
    '.css': 'text/css',
    '.csv': 'text/csv',
    '.gif': 'image/gif',
    '.gz': 'application/gzip',
    '.htm': 'text/html',
    '.html': 'text/html',
    '.ico': 'image/x-icon',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.m4a': 'audio/mp4',
    '.map': 'application/json',
    '.md': 'text/markdown',
    '.mjs': 'application/javascript',
    '.mov': 'video/quicktime',
    '.mp3': 'audio/mpeg',
    '.mp4': 'video/mp4',
    '.oga': 'audio/ogg',
    '.ogg': 'audio/ogg',
    '.ogv': 'video/ogg',
    '.otf': 'font/otf',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ttf': 'font/ttf',
    '.txt': 'text/plain',
    '.wasm': 'application/wasm',
    '.wav': 'audio/wav',
    '.webm': 'video/webm',
    '.webmanifest': 'application/manifest+json',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.xml': 'application/xml',
    '.zip': 'application/zip',
  }),
);

export function contentTypeOf(path: string): string {
  const type = TYPES.get(extname(path).toLowerCase());
  if (type === undefined) {
    return 'application/octet-stream';
  }
  return TEXT.some((prefix) => type.startsWith(prefix))
    ? `${type}; charset=utf-8`
    : type;
}
