/*
 * 临时菜单注册表（行菜单 / 重新生成菜单 / 模型下拉 / “+”面板 / 工作区菜单 / 选区菜单 / 设置弹窗）。
 *
 * 各菜单模块在加载时用 registerMenu(name, closeFn) 登记自己的关闭函数；
 * 打开某个菜单时调用 closeMenusExcept('自身name') 关闭其余菜单，
 * 这样菜单模块之间不需要互相 import 对方的 closeXxx，避免循环依赖。
 * 各 close 函数内部都自带“未打开则直接返回”的判断，重复调用无副作用。
 */
const closers = new Map();

export function registerMenu(name, closeFn) {
    closers.set(name, closeFn);
}

export function closeMenu(name) {
    const fn = closers.get(name);
    if (fn) fn();
}

export function closeMenusExcept(...keepNames) {
    for (const [name, fn] of closers) {
        if (keepNames.includes(name)) continue;
        fn();
    }
}
