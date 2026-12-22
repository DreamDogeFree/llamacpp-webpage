/*
 * 表情：笑脸（示例表情）
 * 这是一个"独立图案文件"——开发者照此格式新建 expr-xxx.js 即可加入新表情。
 * 图案用字符矩阵描述：每个字符对应 palette 里的一种颜色，'.' = 透明。
 * 这里用几何函数生成矩阵（方便调图案）；也可以直接手写字符串数组。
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
        for (const ex of [10.5, 21.5]) {
            if (blink) {
                for (let x = Math.round(ex) - 2; x <= Math.round(ex) + 2; x++) put(x, 12, 'K');
            } else {
                for (let y = 9; y <= 14; y++) {
                    for (let x = Math.round(ex) - 2; x <= Math.round(ex) + 2; x++) {
                        const dx = (x - ex) / 2.2, dy = (y - 12) / 3.1;
                        if (dx * dx + dy * dy <= 1) put(x, y, 'K');
                    }
                }
            }
        }
        const mouthCy = blink ? 20 : 21;
        for (let x = 9; x <= 22; x++) {
            const t = (x - 15.5) / 7.5;
            const y = Math.round(mouthCy + (1 - t * t) * 3);
            put(x, y, 'K');
            if (!blink) put(x, y - 1, 'K');
        }
        return g.map(row => row.join(''));
    }

    window.BuddyExpressions.register({
        id: 'smile',
        name: '笑脸',
        desc: '经典黄色笑脸',
        palette: { '.': null, 'Y': '#FFD93D', 'S': '#FFE680', 'K': '#222428' },
        frames: { open: build(false), blink: build(true) }
    });
})();
