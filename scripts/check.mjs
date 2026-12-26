#!/usr/bin/env node
/*
 * 零依赖静态检查：
 *   1) src 目录下每个 .js 模块做语法检查（node --input-type=module --check）
 *   2) 相对路径 import 的目标存在，且命名导入确实被目标模块导出
 *   3) 模块依赖图无循环（Tarjan 强连通分量）
 *   4) index.html 中引用的本地脚本 / 样式 / manifest / 图标文件存在
 *   5) vendor/file-icons 下三套风格的全部规范图标资源存在且为 SVG
 * 用法：node scripts/check.mjs   （npm run check）
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const files = walk(SRC)
  .filter((f) => f.endsWith('.js'))
  .map((f) => path.relative(SRC, f).replace(/\\/g, '/'))
  .sort();
const texts = new Map(files.map((rel) => [rel, fs.readFileSync(path.join(SRC, rel), 'utf8')]));

let errorCount = 0;
const fail = (msg) => {
  errorCount++;
  console.error('  ✗ ' + msg);
};

// 1) 语法检查
for (const rel of files) {
  const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: texts.get(rel), encoding: 'utf8' });
  if (r.status !== 0) {
    const detail = String(r.stderr || '').split('\n').filter(Boolean).slice(0, 3).join(' | ');
    fail(`语法错误 ${rel}: ${detail}`);
  }
}

// 2) 导出表
const exportsMap = new Map();
for (const rel of files) {
  const txt = texts.get(rel);
  const names = new Set();
  for (const m of txt.matchAll(/^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) {
    names.add(m[1]);
  }
  for (const m of txt.matchAll(/^export\s*\{([^}]*)\}(?:\s*from\s*['"][^'"]+['"])?/gm)) {
    for (const part of m[1].split(',')) {
      const alias = part.trim().split(/\s+as\s+/).pop();
      if (alias && alias.trim()) names.add(alias.trim());
    }
  }
  exportsMap.set(rel, names);
}

// 3) import 校验 + 依赖图
const edges = new Map();
for (const rel of files) {
  const txt = texts.get(rel);
  const deps = new Set();
  for (const m of txt.matchAll(/^import\s+(?:([^'"]*?)\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    const clause = (m[1] || '').trim();
    const spec = m[2];
    if (!spec.startsWith('.')) continue;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    if (!fs.existsSync(path.join(SRC, target))) {
      fail(`${rel}: 找不到导入目标 ${spec}`);
      continue;
    }
    deps.add(target);
    const named = clause.match(/\{([^}]*)\}/);
    if (named) {
      for (const part of named[1].split(',')) {
        const raw = part.trim();
        if (!raw) continue;
        const [orig, alias] = raw.split(/\s+as\s+/).map((s) => s.trim());
        if (!exportsMap.get(target) || !exportsMap.get(target).has(orig)) {
          fail(`${rel}: 导入了 ${target} 未导出的名字 "${orig}"${alias ? ' (as ' + alias + ')' : ''}`);
        }
      }
    }
  }
  edges.set(rel, [...deps]);
}

// 4) 循环依赖（Tarjan SCC）
{
  let counter = 0;
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];
  const strong = (v) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) || []) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp = [];
      for (;;) {
        const w = stack.pop();
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      sccs.push(comp);
    }
  };
  for (const v of files) if (!index.has(v)) strong(v);
  for (const comp of sccs) {
    if (comp.length > 1) fail(`循环依赖（${comp.length} 个模块）: ${comp.sort().join(' ↔ ')}`);
  }
}

// 5) index.html 本地资源存在性
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const ref = m[1].trim();
    if (!ref || /^(https?:|data:|#|mailto:)/.test(ref)) continue;
    const clean = ref.split('?')[0].split('#')[0];
    if (!fs.existsSync(path.join(ROOT, clean))) fail(`index.html 引用的文件不存在: ${ref}`);
  }
}

// 6) 文件图标资源：三套风格 × 全部规范 key 都存在且是 SVG
{
  const mapSrc = fs.readFileSync(path.join(SRC, 'sidebar/file-icon-map.js'), 'utf8');
  // 用 data URL 导入，避免 package.json 未声明 type:module 时的 Node 警告
  const map = await import('data:text/javascript;base64,' + Buffer.from(mapSrc).toString('base64'));
  const expected = [
    ...map.FILE_ICON_KEYS,
    'folder', 'folder-open',
    ...map.FOLDER_ICON_BASE_KEYS.flatMap((base) => [`folder-${base}`, `folder-${base}-open`]),
  ];
  const styleDirs = [
    'catppuccin/mocha', 'catppuccin/latte', 'material', 'vscode',
  ];
  for (const dir of styleDirs) {
    for (const key of expected) {
      const file = path.join(ROOT, 'vendor/file-icons', dir, key + '.svg');
      if (!fs.existsSync(file)) {
        fail(`文件图标缺失: vendor/file-icons/${dir}/${key}.svg`);
        continue;
      }
      const head = fs.readFileSync(file, 'utf8').slice(0, 300);
      if (!head.includes('<svg')) fail(`文件图标不是 SVG: vendor/file-icons/${dir}/${key}.svg`);
    }
  }
}

if (errorCount) {
  console.error(`\ncheck 失败：${errorCount} 个问题`);
  process.exit(1);
}
console.log(`check 通过：${files.length} 个模块，语法 / import 导出 / 无循环依赖 / index.html 引用 / 文件图标资源均正常`);
