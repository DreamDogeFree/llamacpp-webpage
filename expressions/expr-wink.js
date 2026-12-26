/*
 * 表情：眨眼笑脸（第二个示例，用于演示"手动选择表情"）
 * 和 expr-smile.js 的区别：一只眼睛是 wink（眯眼），嘴角更上扬。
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
        // 左眼睁、右眼眯成 ^ 形（wink）；blink 帧则左眼也闭上
        for (let y = 18; y <= 29; y++) {
            for (let x = 20; x <= 25; x++) {
                const dx = (x - 21) / 4.4, dy = (y - 24) / 6.2;
                if (blink) { if (y >= 23 && y <= 25 && x >= 18 && x <= 25) put(x, y, 'K'); }
                else if (dx * dx + dy * dy <= 1) put(x, y, 'K');
            }
        }
        // 右眼 wink：一条上弯的弧（加粗一像素）
        for (let x = 38; x <= 49; x++) {
            const y = Math.round(24 + Math.abs(x - 43) - 2);
            put(x, y, 'K'); put(x, y + 1, 'K');
        }
        // 更大的笑嘴
        for (let x = 16; x <= 47; x++) {
            const t = (x - 31.5) / 17;
            const y = Math.round((blink ? 40 : 42) + (1 - t * t) * 7);
            put(x, y, 'K'); put(x, y - 1, 'K'); put(x, y - 2, 'K');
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
