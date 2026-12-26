import globals from 'globals';

// 浏览器 + 本地 vendor 脚本（markdown-it / DOMPurify / katex / texmath / mermaid / Prism）暴露的全局
const browserGlobals = {
  ...globals.browser,
  Prism: 'readonly',
  katex: 'readonly',
  texmath: 'readonly',
  mermaid: 'readonly',
  DOMPurify: 'readonly',
};

export default [
  {
    files: ['src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: browserGlobals,
    },
    rules: {
      // 关键检查：未定义标识符（可抓出漏 import / 拼写错误）、重复声明、不可达代码等
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-unreachable': 'error',
      'no-const-assign': 'error',
      'no-redeclare': 'error',
      'no-func-assign': 'error',
      'no-import-assign': 'error',
      'no-self-assign': 'error',
      'no-shadow-restricted-names': 'error',
      'no-loss-of-precision': 'error',
      'no-empty': 'off',
      'no-cond-assign': 'off',
    },
  },
  {
    files: ['mock-server.js', 'scripts/**/*.mjs', 'scripts/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node, WebSocket: 'readonly', fetch: 'readonly' },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { args: 'none', varsIgnorePattern: '^_' }],
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'no-const-assign': 'error',
      'no-redeclare': 'error',
    },
  },
];
