/*
 * 表情：思考 / 困惑
 * 特征：左眼睁大、右眼半眯（歪头打量）、抿着的波浪嘴、
 *       头顶一个大大的问号（？）。
 * blink 帧：左眼也闭上，进入"努力想"的状态。
 */
(function () {
    'use strict';
    if (!window.BuddyExpressions) return;

    const N = 32;
    function build(blink) {
        const g = Array.from({ length: N }, () => Array(N).fill('.'));
        const cx = (N - 1) / 2, cy = (N - 1) / 2;
        const put = (x, y, ch) => { if (x >= 0 && x < N && y >= 0 && y < N) g[y][x] = ch; };

        const faceR = 14.2;
        for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
                const dx = x - cx, dy = y - cy;
                if (dx * dx + dy * dy <= faceR * faceR) {
                    g[y][x] = (dx < -6 && dy < -6 && dx * dx + dy * dy > faceR * faceR - 26) ? 'S' : 'Y';
                }
            }
        }
        // 左眼：睁大（比正常更大一圈，显得专注）
        {
            const ex = 10.5;
            for (let y = 8; y <= 14; y++) {
                for (let x = Math.round(ex) - 2; x <= Math.round(ex) + 2; x++) {
                    const dx = (x - ex) / 2.4, dy = (y - 11.5) / 3.4;
                    if (blink) { if (y === 12 && x >= Math.round(ex) - 2 && x <= Math.round(ex) + 2) put(x, y, 'K'); }
                    else if (dx * dx + dy * dy <= 1) put(x, y, 'K');
                }
            }
        }
        // 右眼：半眯（一条平线 + 上方压着的眼皮线）
        for (let x = 19; x <= 24; x++) {
            put(x, 13, 'K');
            put(x, 11, 'K');
        }
        // 困惑的波浪嘴（～ 形）
        for (let x = 10; x <= 21; x++) {
            const y = Math.round(21 + Math.sin((x - 10) * 0.9) * 1.2);
            put(x, y, 'K');
        }
        // 头顶的大问号
        for (let x = 23; x <= 28; x++) put(x, 2, 'Q');           // 问号顶部横杠
        put(22, 3, 'Q'); put(22, 4, 'Q'); put(29, 3, 'Q'); put(29, 4, 'Q');
        put(28, 5, 'Q'); put(27, 6, 'Q'); put(25, 7, 'Q'); put(25, 8, 'Q');
        put(25, 11, 'Q');                                       // 中间的点（与弯钩分开）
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
