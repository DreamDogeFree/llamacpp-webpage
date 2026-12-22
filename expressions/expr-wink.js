/*
 * 表情：眨眼笑脸（第二个示例，用于演示"手动选择表情"）
 * 和 expr-smile.js 的区别：一只眼睛是 wink（眯眼），嘴角更上扬。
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
        // 左眼睁、右眼眯成 ^ 形（wink）；blink 帧则左眼也闭上
        for (let y = 9; y <= 14; y++) {
            for (let x = 10; x <= 12; x++) {
                const dx = (x - 10.5) / 2.2, dy = (y - 12) / 3.1;
                if (blink) { if (y === 12 && x >= 9 && x <= 12) put(x, y, 'K'); }
                else if (dx * dx + dy * dy <= 1) put(x, y, 'K');
            }
        }
        // 右眼 wink：一条上弯的弧
        for (let x = 19; x <= 24; x++) {
            const y = Math.round(12 + Math.abs(x - 21.5) - 1);
            put(x, y, 'K');
        }
        // 更大的笑嘴
        for (let x = 8; x <= 23; x++) {
            const t = (x - 15.5) / 8.5;
            const y = Math.round((blink ? 20 : 21) + (1 - t * t) * 3.5);
            put(x, y, 'K');
            put(x, y - 1, 'K');
        }
        return g.map(row => row.join(''));
    }

    window.BuddyExpressions.register({
        id: 'wink',
        name: '眨眼',
        desc: '调皮地眨一只眼',
        palette: { '.': null, 'Y': '#FFD93D', 'S': '#FFE680', 'K': '#222428' },
        frames: { open: build(false), blink: build(true) }
    });
})();
