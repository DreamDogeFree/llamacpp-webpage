/*
 * 文件 / 文件夹图标 key 解析（纯函数，不依赖 DOM，可在 Node 中直接导入做资源校验）。
 *
 * 规范 key 与 vendor/file-icons/<style>/ 下的文件名一一对应：
 *   文件：javascript.svg、markdown.svg、folder-src.svg ...
 *   文件夹：folder.svg / folder-open.svg、folder-src.svg / folder-src-open.svg ...
 * 三套图标库的原始文件名差异只在下载阶段处理，运行期只认这套规范 key。
 */

// 所有文件图标 key（含兜底 file）
export const FILE_ICON_KEYS = [
    'javascript', 'typescript', 'react', 'react-ts', 'vue', 'svelte', 'html', 'css',
    'sass', 'less', 'python', 'c', 'cpp', 'csharp', 'java', 'go', 'rust', 'ruby',
    'php', 'swift', 'kotlin', 'lua', 'dart', 'shell', 'bat', 'pwsh', 'json', 'yaml',
    'toml', 'config', 'env', 'xml', 'csv', 'sql', 'database', 'markdown', 'text',
    'log', 'pdf', 'word', 'excel', 'powerpoint', 'image', 'svg', 'audio', 'video',
    'archive', 'lock', 'git', 'npm', 'yarn', 'pnpm', 'docker', 'makefile', 'license',
    'readme', 'editorconfig', 'tsconfig', 'wasm', 'font', 'file'
];

// 所有具名文件夹图标的基础 key（不含 folder 通用图标；展开态为 folder-<key>-open）
export const FOLDER_ICON_BASE_KEYS = [
    'src', 'docs', 'test', 'config', 'scripts', 'node', 'images', 'assets', 'styles',
    'components', 'hooks', 'api', 'public', 'dist', 'data', 'git', 'github', 'themes',
    'lib', 'server', 'client', 'views', 'fonts', 'audio', 'video', 'temp', 'packages'
];

// 精确文件名（小写）优先于后缀名
const FILE_NAME_MAP = new Map([
    ['package.json', 'npm'],
    ['package-lock.json', 'lock'],
    ['npm-shrinkwrap.json', 'lock'],
    ['yarn.lock', 'yarn'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['bun.lock', 'lock'],
    ['bun.lockb', 'lock'],
    ['cargo.lock', 'lock'],
    ['poetry.lock', 'lock'],
    ['composer.lock', 'lock'],
    ['go.sum', 'go'],
    ['dockerfile', 'docker'],
    ['containerfile', 'docker'],
    ['docker-compose.yml', 'docker'],
    ['docker-compose.yaml', 'docker'],
    ['compose.yml', 'docker'],
    ['compose.yaml', 'docker'],
    ['.dockerignore', 'docker'],
    ['makefile', 'makefile'],
    ['gnumakefile', 'makefile'],
    ['bsdmakefile', 'makefile'],
    ['license', 'license'],
    ['license.md', 'license'],
    ['license.txt', 'license'],
    ['license-mit', 'license'],
    ['license-apache', 'license'],
    ['copying', 'license'],
    ['copying.md', 'license'],
    ['copying.txt', 'license'],
    ['notice', 'license'],
    ['readme', 'readme'],
    ['readme.md', 'readme'],
    ['readme.txt', 'readme'],
    ['readme.markdown', 'readme'],
    ['readme.rst', 'readme'],
    ['.editorconfig', 'editorconfig'],
    ['tsconfig.json', 'tsconfig'],
    ['jsconfig.json', 'tsconfig'],
    ['.gitignore', 'git'],
    ['.gitattributes', 'git'],
    ['.gitmodules', 'git'],
    ['.gitconfig', 'git'],
    ['.gitkeep', 'git'],
    ['.git-blame-ignore-revs', 'git'],
    ['.mailmap', 'git'],
    ['.env', 'env'],
    ['.env.example', 'env'],
    ['go.mod', 'go'],
    ['go.work', 'go'],
    ['requirements.txt', 'python'],
    ['pyproject.toml', 'python'],
    ['setup.py', 'python'],
    ['pipfile', 'python'],
    ['cargo.toml', 'rust'],
    ['gemfile', 'ruby'],
    ['rakefile', 'ruby'],
    ['composer.json', 'php'],
    ['vagrantfile', 'config'],
    ['.npmrc', 'config'],
    ['.nvmrc', 'config'],
    ['.yarnrc', 'config'],
    ['.yarnrc.yml', 'config'],
    ['.browserslistrc', 'config'],
    ['.babelrc', 'config'],
    ['.postcssrc', 'config'],
    ['.stylelintrc', 'config'],
    ['.markdownlintrc', 'config']
]);

// 后缀名（小写，不含点）→ 规范 key
const EXT_GROUPS = {
    javascript: ['js', 'mjs', 'cjs'],
    typescript: ['ts', 'mts', 'cts'],
    react: ['jsx'],
    'react-ts': ['tsx'],
    vue: ['vue'],
    svelte: ['svelte'],
    html: ['html', 'htm', 'xhtml'],
    css: ['css'],
    sass: ['scss', 'sass'],
    less: ['less'],
    python: ['py', 'pyw', 'pyi'],
    c: ['c', 'h'],
    cpp: ['cpp', 'cxx', 'cc', 'hpp', 'hh', 'hxx'],
    csharp: ['cs'],
    java: ['java'],
    go: ['go'],
    rust: ['rs'],
    ruby: ['rb', 'erb'],
    php: ['php'],
    swift: ['swift'],
    kotlin: ['kt', 'kts'],
    lua: ['lua'],
    dart: ['dart'],
    shell: ['sh', 'bash', 'zsh', 'fish', 'ksh'],
    bat: ['bat', 'cmd'],
    pwsh: ['ps1', 'psm1', 'psd1'],
    json: ['json', 'jsonc', 'json5'],
    yaml: ['yml', 'yaml'],
    toml: ['toml'],
    config: ['ini', 'cfg', 'conf', 'properties'],
    env: ['env'],
    xml: ['xml', 'xsl', 'xslt', 'plist'],
    csv: ['csv', 'tsv'],
    sql: ['sql'],
    database: ['db', 'sqlite', 'sqlite3', 'mdb', 'accdb'],
    markdown: ['md', 'markdown', 'mdx', 'mkd'],
    text: ['txt', 'rst', 'rtf'],
    log: ['log'],
    pdf: ['pdf'],
    word: ['doc', 'docx', 'odt'],
    excel: ['xls', 'xlsx', 'xlsm', 'ods'],
    powerpoint: ['ppt', 'pptx', 'odp'],
    image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'tif', 'tiff', 'avif', 'psd'],
    svg: ['svg'],
    audio: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'wma', 'mid', 'midi'],
    video: ['mp4', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', 'm4v'],
    archive: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz', 'lzma', 'cab'],
    lock: ['lock', 'lockb'],
    wasm: ['wasm'],
    font: ['ttf', 'otf', 'woff', 'woff2', 'eot']
};

const FILE_EXT_MAP = new Map();
for (const [key, exts] of Object.entries(EXT_GROUPS)) {
    for (const ext of exts) FILE_EXT_MAP.set(ext, key);
}

// 文件夹名（小写）→ 具名图标基础 key；未命中则用通用 folder / folder-open
const FOLDER_NAME_MAP = new Map([
    ['src', 'src'], ['source', 'src'], ['sources', 'src'],
    ['docs', 'docs'], ['doc', 'docs'], ['documentation', 'docs'],
    ['test', 'test'], ['tests', 'test'], ['__tests__', 'test'], ['spec', 'test'], ['specs', 'test'],
    ['config', 'config'], ['configs', 'config'], ['configuration', 'config'], ['.config', 'config'], ['settings', 'config'],
    ['scripts', 'scripts'], ['script', 'scripts'],
    ['node_modules', 'node'],
    ['images', 'images'], ['image', 'images'], ['img', 'images'], ['icons', 'images'], ['icon', 'images'], ['screenshots', 'images'],
    ['assets', 'assets'], ['asset', 'assets'], ['static', 'assets'], ['resources', 'assets'], ['resource', 'assets'],
    ['styles', 'styles'], ['style', 'styles'], ['css', 'styles'], ['scss', 'styles'], ['sass', 'styles'], ['stylesheets', 'styles'],
    ['components', 'components'], ['component', 'components'], ['widgets', 'components'],
    ['hooks', 'hooks'], ['hook', 'hooks'],
    ['api', 'api'], ['apis', 'api'],
    ['public', 'public'], ['www', 'public'], ['wwwroot', 'public'],
    ['dist', 'dist'], ['build', 'dist'], ['out', 'dist'], ['output', 'dist'], ['release', 'dist'], ['target', 'dist'],
    ['data', 'data'], ['db', 'data'], ['database', 'data'], ['databases', 'data'], ['datasets', 'data'],
    ['.git', 'git'],
    ['.github', 'github'],
    ['themes', 'themes'], ['theme', 'themes'],
    ['lib', 'lib'], ['libs', 'lib'], ['library', 'lib'], ['vendor', 'lib'], ['utils', 'lib'], ['util', 'lib'],
    ['helpers', 'lib'], ['helper', 'lib'], ['shared', 'lib'], ['common', 'lib'],
    ['server', 'server'], ['backend', 'server'], ['servers', 'server'],
    ['client', 'client'], ['frontend', 'client'], ['web', 'client'],
    ['views', 'views'], ['view', 'views'], ['pages', 'views'], ['page', 'views'], ['screens', 'views'],
    ['fonts', 'fonts'], ['font', 'fonts'],
    ['audio', 'audio'], ['audios', 'audio'], ['sounds', 'audio'], ['sound', 'audio'],
    ['video', 'video'], ['videos', 'video'],
    ['temp', 'temp'], ['tmp', 'temp'], ['.temp', 'temp'], ['.tmp', 'temp'],
    ['packages', 'packages'], ['package', 'packages'], ['pkgs', 'packages']
]);

export function fileIconKey(fileName) {
    const raw = String(fileName || '');
    const lower = raw.toLowerCase();
    if (!lower) return 'file';
    if (FILE_NAME_MAP.has(lower)) return FILE_NAME_MAP.get(lower);
    if (lower.startsWith('.env.')) return 'env';
    if (lower.startsWith('dockerfile.') || lower.startsWith('containerfile.')) return 'docker';
    if (lower.startsWith('docker-compose.') || lower.startsWith('compose.')) return 'docker';
    if (lower === '.eslintrc' || lower.startsWith('.eslintrc.') || lower.startsWith('eslint.config.')) return 'config';
    if (lower === '.prettierrc' || lower.startsWith('.prettierrc.') || lower.startsWith('prettier.config.')) return 'config';
    if (lower === '.babelrc' || lower.startsWith('.babelrc.') || lower.startsWith('babel.config.')) return 'config';
    if (lower.endsWith('.config.js') || lower.endsWith('.config.mjs') || lower.endsWith('.config.cjs')
        || lower.endsWith('.config.ts') || lower.endsWith('.config.mts') || lower.endsWith('.config.json')) return 'config';
    if (lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts')) return 'typescript';
    if (lower.endsWith('.lock')) return 'lock';
    const dot = lower.lastIndexOf('.');
    if (dot > 0 && dot < lower.length - 1) {
        const ext = lower.slice(dot + 1);
        if (FILE_EXT_MAP.has(ext)) return FILE_EXT_MAP.get(ext);
    }
    return 'file';
}

export function folderIconKey(folderName, expanded = false) {
    const lower = String(folderName || '').toLowerCase();
    const base = FOLDER_NAME_MAP.get(lower);
    if (!base) return expanded ? 'folder-open' : 'folder';
    return expanded ? `folder-${base}-open` : `folder-${base}`;
}
