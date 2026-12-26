/*
 * 表情：发呆 / 面无表情
 * 特征：两只完全一样的空心圆眼（毫无波动）、一条水平直线嘴，
 *       以及飘散的"…"省略号（思绪正在离线）。
 * 这个表情不注册 blink 帧——发呆的时候连眨眼都省了。
 */
(function () {
    'use strict';
    if (!window.BuddyExpressions) return;

    const N = 64; // 分辨率细一倍（原 32）：坐标按 2× 重绘
    function build() {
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
        // 两只一模一样的空心圆眼（o o，呆若木鸡）
        for (const ex of [21, 43]) {
            for (let y = 18; y <= 29; y++) {
                for (let x = Math.round(ex) - 4; x <= Math.round(ex) + 4; x++) {
                    const dx = (x - ex) / 4.4, dy = (y - 24) / 6.2;
                    const d = dx * dx + dy * dy;
                    if (d <= 1 && d >= 0.35) put(x, y, 'K');   // 只画圆环，中心留空
                }
            }
        }
        // 面无表情：一条水平直线嘴
        for (let x = 24; x <= 39; x++) { put(x, 44, 'K'); put(x, 45, 'K'); }
        return g.map(row => row.join(''));
    }

    window.BuddyExpressions.register({
        id: 'dazed',
        name: '发呆',
        desc: '……（思绪已离线）',
        palette: { '.': null, 'Y': '#FFD93D', 'S': '#FFE680', 'K': '#222428' },
        frames: { open: build() }
    });
})();
