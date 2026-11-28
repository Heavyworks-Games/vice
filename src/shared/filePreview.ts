export type PreviewFileKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'markdown'
  | 'code'
  | 'text'
  | 'folder'
  | 'unsupported';

const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.ico',
  '.avif',
]);

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.mkv', '.ogv']);

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac']);

const PDF_EXTS = new Set(['.pdf']);

const MARKDOWN_EXTS = new Set(['.md', '.mdx', '.markdown']);

const CODE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.jsonc',
  '.cs',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.cpp',
  '.cc',
  '.cxx',
  '.c',
  '.h',
  '.hpp',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.env',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.psm1',
  '.bat',
  '.cmd',
  '.sql',
  '.glsl',
  '.hlsl',
  '.shader',
  '.cginc',
  '.uxml',
  '.uss',
  '.asmdef',
  '.csproj',
  '.sln',
  '.props',
  '.targets',
  '.diff',
  '.patch',
  '.pbtxt',
  '.graphql',
  '.prisma',
  '.vue',
  '.svelte',
]);

const TEXT_EXTS = new Set(['.txt', '.log', '.csv', '.tsv', '.env', '.gitignore', '.gitattributes']);

const SPECIAL_TEXT_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  'license',
  'readme',
  '.gitignore',
  '.gitattributes',
  '.env',
  '.npmrc',
  '.editorconfig',
]);

export function parsePathAndLine(raw: string): { cleanPath: string; line?: number } {
  let cleaned = (raw || '').trim().replace(/^["']|["']$/g, '').trim();
  let line: number | undefined;

  const lineMatch = cleaned.match(/:(\d+)(?::\d+)?$/);
  if (lineMatch) {
    line = Number(lineMatch[1]);
    cleaned = cleaned.slice(0, lineMatch.index);
  }

  cleaned = cleaned.replace(/[.,;)\]]+$/, '');
  return { cleanPath: cleaned, line };
}

export function getFileExtension(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

export function getFileBasename(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '').replace(/\\/g, '/');
  return normalized.split('/').pop() || filePath;
}

export function classifyFileKind(filePath: string, isDirectory = false): PreviewFileKind {
  if (isDirectory) return 'folder';
  const ext = getFileExtension(filePath);
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (PDF_EXTS.has(ext)) return 'pdf';
  if (MARKDOWN_EXTS.has(ext)) return 'markdown';
  if (CODE_EXTS.has(ext)) return 'code';
  if (TEXT_EXTS.has(ext)) return 'text';

  const baseLower = getFileBasename(filePath).toLowerCase();
  if (SPECIAL_TEXT_FILENAMES.has(baseLower)) return 'text';
  return 'unsupported';
}

export function isPathPreviewableByName(rawPath: string): boolean {
  const { cleanPath } = parsePathAndLine(rawPath);
  const kind = classifyFileKind(cleanPath, false);
  return kind !== 'unsupported' && kind !== 'folder';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
