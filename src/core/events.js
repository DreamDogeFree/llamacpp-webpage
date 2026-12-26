/*
 * 极简同步事件总线。
 *
 * 用途：UI 刷新（工作区树 / 消息区 / 工具日志）与“切换右侧标签”这类跨模块通知，
 * 让调用方不必 import 具体模块，避免模块之间互相引用形成循环依赖。
 * 监听器在各自模块加载时用 on() 注册；emit() 同步按注册顺序执行，语义与直接函数调用一致。
 */
const listeners = new Map();

export function on(event, handler) {
    let list = listeners.get(event);
    if (!list) {
        list = [];
        listeners.set(event, list);
    }
    list.push(handler);
    return () => off(event, handler);
}

export function off(event, handler) {
    const list = listeners.get(event);
    if (!list) return;
    const index = list.indexOf(handler);
    if (index !== -1) list.splice(index, 1);
}

export function emit(event, ...args) {
    const list = listeners.get(event);
    if (!list || !list.length) return;
    // 拷贝一份再遍历：监听器内部可能再次注册/注销
    for (const handler of list.slice()) {
        handler(...args);
    }
}
