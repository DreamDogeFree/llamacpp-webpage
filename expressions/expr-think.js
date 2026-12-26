/*
 * 表情：思考 / 困惑
 * 特征：左眼睁大、右眼半眯（歪头打量）、抿着的波浪嘴、
 *       头顶一个大大的问号（？）。
 * blink 帧：左眼也闭上，进入"努力想"的状态。
 */
(function () {
    'use strict';
    if (!window.BuddyExpressions) return;

    const N = 64; // 分辨率细一倍（原 32）：坐标按 2× 重绘
    function build(blink) {
        const g = Array.from({ length: N }, () => Array(N).fill('.'));
        const cx = (N - 1) / 2, cy = (N - 1) / 2;
        const put = (x, y, ch) => { if (x >= 0 && x < N && y >= 0 && y < N) g[y][x] = ch; };

        const faceR = 28.4;
        for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
                const dx = x - cx, dy = y - cy;
                if (dx * dx + dy * dy <= faceR * faceR) {
                    g[y][x] = (dx < -12 && dy < -12 && dx * dx + dy * dy > faceR * faceR - 104) ? 'S' : 'Y';
                }
            }
        }
        // 左眼：睁大（比正常更大一圈，显得专注）
        {
            const ex = 21;
            for (let y = 16; y <= 29; y++) {
                for (let x = Math.round(ex) - 4; x <= Math.round(ex) + 4; x++) {
                    const dx = (x - ex) / 4.8, dy = (y - 23) / 6.8;
                    if (blink) { if (y >= 23 && y <= 25 && x >= Math.round(ex) - 4 && x <= Math.round(ex) + 4) put(x, y, 'K'); }
                    else if (dx * dx + dy * dy <= 1) put(x, y, 'K');
                }
            }
        }
        // 右眼：半眯（一条平线 + 上方压着的眼皮线）
        for (let x = 38; x <= 49; x++) {
            put(x, 26, 'K'); put(x, 27, 'K');
            put(x, 22, 'K'); put(x, 23, 'K');
        }
        // 困惑的波浪嘴（～ 形）
        for (let x = 20; x <= 43; x++) {
            const y = Math.round(42 + Math.sin((x - 20) * 0.45) * 2.4);
            put(x, y, 'K'); put(x, y + 1, 'K');
        }
        // 头顶的大问号（加粗 2px，64 分辨率下更醒目）
        const q = (x, y) => { put(x, y, 'Q'); put(x + 1, y, 'Q'); };
        for (let x = 44; x <= 56; x++) { q(x, 2); q(x, 3); }     // 顶部横杠
        for (let y = 4; y <= 7; y++) { q(44, y); q(57, y); }     // 左右竖
        for (let y = 8; y <= 11; y++) { q(56 - (y - 8), y); }    // 右下弯
        for (let y = 12; y <= 18; y++) { q(50, y); }             // 竖钩
        for (let y = 22; y <= 24; y++) { q(50, y); }             // 中间的点
        return g.map(row => row.join(''));
    }

    window.BuddyExpressions.register({
        id: 'think',
        name: '思考',
        desc: '嗯……让我想想',
        palette: { '.': null, 'Y': '#FFD93D', 'S': '#FFE680', 'K': '#222428', 'Q': '#4E9BFF' },
        frames: { open: build(false), blink: build(true) }
    });
})();
