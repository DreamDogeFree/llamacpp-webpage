/*
 * 应用入口（引导）：先完成一次性旧数据迁移，再加载应用主体。
 *
 * 旧版页面以 file:// 打开，数据存在 file:// 源的 localStorage；新版经 http 访问属于另一个源。
 * 若站点根目录存在 legacy-backup.json，这里会在 store.js 初始化之前把它合并进当前源，
 * 用户打开页面即可看到旧对话；没有该文件则直接进入应用（详见 features/legacy-seed.js）。
 *
 * 应用主体（模块装配 + init 流程）在 app.js。
 */
import { trySeed } from './features/legacy-seed.js';

await trySeed();

await import('./app.js');
