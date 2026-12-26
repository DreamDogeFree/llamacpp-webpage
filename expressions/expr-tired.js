/*
 * 表情：疲惫 / 困倦
 * 特征：眼皮下垂（半闭的眼 + 下弯的弧）、下垂的小嘴、脸颊上两粒红晕，
 *       头顶还有一颗慢慢"要睡着"的 Z。
 * blink 帧：眼睛完全闭上（更深的睡眠）。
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
        // 下垂的眼皮：向下弯的弧（∪ 形）
        for (const ex of [21, 43]) {
            for (let x = Math.round(ex) - 6; x <= Math.round(ex) + 6; x++) {
                const t = (x - ex) / 7;
                const y = Math.round(24 + (1 - t * t) * 4) - 2;
                put(x, blink ? y + 2 : y, 'K'); put(x, (blink ? y + 2 : y) + 1, 'K');
            }
            // 疲惫的下睫毛（外眼角向下）
            if (!blink) put(Math.round(ex) + (ex < 32 ? -6 : 6), 27, 'K');
        }
        // 下垂的小嘴（∩ 形，微微撇嘴）
        for (let x = 24; x <= 39; x++) {
            const t = (x - 31.5) / 7;
            const y = Math.round(44 - (1 - t * t) * 3);
            put(x, y, 'K'); put(x, y + 1, 'K');
        }
        // 脸颊红晕
        for (const bx of [14, 48]) {
            for (let y = 34; y <= 38; y++) {
                for (let x = bx - 2; x <= bx + 2; x++) put(x, y, 'R');
            }
        }
        // 头顶的 Z（困意符号，加粗 2px 更醒目）
        const z = (x, y) => { put(x, y, 'Z'); put(x, y + 1, 'Z'); };
        // 大 Z
        for (let x = 46; x <= 56; x++) z(x, 4);
        for (let i = 0; i <= 6; i++) z(56 - i, 6 + i);
        for (let x = 46; x <= 56; x++) z(x, 13);
        // 小 Z
        for (let x = 55; x <= 61; x++) z(x, 17);
        for (let i = 0; i <= 4; i++) z(61 - i, 19 + i);
        for (let x = 55; x <= 61; x++) z(x, 24);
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
