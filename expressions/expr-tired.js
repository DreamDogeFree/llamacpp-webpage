/*
 * 表情：疲惫 / 困倦
 * 特征：眼皮下垂（半闭的眼 + 下弯的弧）、下垂的小嘴、脸颊上两粒红晕，
 *       头顶还有一颗慢慢"要睡着"的 Z。
 * blink 帧：眼睛完全闭上（更深的睡眠）。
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
        // 下垂的眼皮：向下弯的弧（∪ 形）
        for (const ex of [10.5, 21.5]) {
            for (let x = Math.round(ex) - 3; x <= Math.round(ex) + 3; x++) {
                const t = (x - ex) / 3.5;
                const y = Math.round(12 + (1 - t * t) * 2) - 1;
                put(x, blink ? y + 1 : y, 'K');
            }
            // 疲惫的下睫毛（外眼角向下）
            if (!blink) put(Math.round(ex) + (ex < 16 ? -3 : 3), 13, 'K');
        }
        // 下垂的小嘴（∩ 形，微微撇嘴）
        for (let x = 12; x <= 19; x++) {
            const t = (x - 15.5) / 3.5;
            const y = Math.round(22 - (1 - t * t) * 1.5);
            put(x, y, 'K');
        }
        // 脸颊红晕
        for (const bx of [7, 24]) {
            for (let y = 17; y <= 18; y++) {
                for (let x = bx - 1; x <= bx + 1; x++) put(x, y, 'R');
            }
        }
        // 头顶的 Z（困意符号）
        for (let x = 24; x <= 28; x++) put(x, 3, 'Z');
        put(28, 4, 'Z'); put(26, 5, 'Z'); put(25, 6, 'Z');
        for (let x = 28; x <= 30; x++) put(x, 8, 'Z');
        put(30, 9, 'Z'); put(29, 10, 'Z'); put(28, 11, 'Z');
        return g.map(row => row.join(''));
    }

    window.BuddyExpressions.register({
        id: 'tired',
        name: '疲惫',
        desc: '眼皮打架，想睡了',
        palette: { '.': null, 'Y': '#FFD93D', 'S': '#FFE680', 'K': '#222428', 'R': '#FF9D9D', 'Z': '#8A93A6' },
        frames: { open: build(false), blink: build(true) }
    });
})();
