/*
 * 主题模块管理器。
 *
 * 每个主题是一个独立模块：themes/theme-<id>.css（颜色变量 + 背景样式），
 * 需要额外 DOM 的主题（如多彩主题的动态背景层）在注册表里提供 mount / unmount。
 *
 * 新增主题：
 *   1) 新建 themes/theme-<id>.css，用 html[data-theme="<id>"] { --变量... } 定义配色；
 *   2) 在 index.html <head> 里加一行 <link rel="stylesheet" data-theme-css="<id>" href="themes/theme-<id>.css" disabled>；
 *   3) 在下面 THEMES 数组里加一项 { id, name, desc }。
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'llama-frontend-theme-v1';
    const DEFAULT_ID = 'night';
    const THEME_TRANSITION_MS = 420;
    // 切换瞬间链接样式表的计算值可能还是旧主题，这里用显式底色做遮罩更可靠。
    const THEME_BG = {
        night: '#0B0D14',
        day: '#EEF2F8',
        colorful: '#0B0D14',
        soda: '#080F14',
        test: '#06040C'
    };
    let transitionSeq = 0;
    let transitionTimer = 0;
    let themeVeil = null;
    // View Transitions 异步回调的竞态防护：只有最新一次 apply 的回调真正切 DOM
    let applySeq = 0;
    let activeVt = null;

    /* ===== 多彩主题：背景层 + 交互式动态（点击涟漪 & 推开光斑） ===== */

    const RIPPLE_COLORS = [
        'rgba(124, 58, 237, .50)',   // 暗紫
        'rgba(37, 99, 235, .48)',    // 深钴蓝
        'rgba(6, 182, 212, .46)',    // 青
        'rgba(168, 85, 247, .48)',   // 亮紫
        'rgba(236, 72, 153, .46)'    // 粉
    ];

    let colorfulPointerHandler = null;

    function prefersReducedMotion() {
        return typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function spawnRipple(bg, x, y) {
        const ripple = document.createElement('div');
        ripple.className = 'ripple';
        const size = 260 + Math.random() * 220; // 260~480px
        ripple.style.width = size + 'px';
        ripple.style.height = size + 'px';
        ripple.style.left = x + 'px';
        ripple.style.top = y + 'px';
        ripple.style.background = RIPPLE_COLORS[Math.floor(Math.random() * RIPPLE_COLORS.length)];
        bg.appendChild(ripple);
        // 动画结束（forwards 停在 100%）后回收，避免 DOM 泄漏
        ripple.addEventListener('animationend', () => ripple.remove());
    }

    function shoveBlobs(x, y) {
        const blobs = Array.from(document.querySelectorAll('.bg .blob'));
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const reach = Math.min(vw, vh) * 0.40; // 影响半径
        blobs.forEach(blob => {
            // 用 getBoundingClientRect 取光斑当前中心（含正在进行的漂移动画）
            const r = blob.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const dx = cx - x;
            const dy = cy - y;
            const dist = Math.hypot(dx, dy);
            if (dist > reach) return; // 太远就不推
            // 推力：越近越强，方向背离点击点
            const force = 1 - dist / reach;
            const pushX = (dx / (dist || 1)) * force * 120;
            const pushY = (dy / (dist || 1)) * force * 120;
            // 叠加到动画之上：先加上 shoved 类触发弹性过渡
            blob.style.transform = `translate3d(${pushX}px, ${pushY}px, 0) scale(1.15)`;
            blob.classList.add('shoved');
            // 弹回原位
            clearTimeout(blob._shoveTimer);
            blob._shoveTimer = setTimeout(() => {
                blob.style.transform = '';
                blob.classList.remove('shoved');
            }, 60);
        });
    }

    function onColorfulPointerDown(event) {
        const bg = document.querySelector('.bg');
        if (!bg) return;
        if (prefersReducedMotion()) return;
        // 点在最上层内容（输入框/按钮）上也照泛涟漪，增强反馈
        spawnRipple(bg, event.clientX, event.clientY);
        shoveBlobs(event.clientX, event.clientY);
    }

    function mountColorfulBg() {
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', () => {
                if (currentId === 'colorful') mountColorfulBg();
            }, { once: true });
            return;
        }
        if (!document.querySelector('.bg')) {
            const bg = document.createElement('div');
            bg.className = 'bg';
            bg.setAttribute('aria-hidden', 'true');
            for (const cls of ['aurora', 'blob b1', 'blob b2', 'blob b3', 'blob b4', 'blob b5', 'blob b6', 'grain']) {
                const el = document.createElement('div');
                el.className = cls;
                bg.appendChild(el);
            }
            document.body.insertBefore(bg, document.body.firstChild);
        }
        if (!colorfulPointerHandler) {
            colorfulPointerHandler = onColorfulPointerDown;
            window.addEventListener('pointerdown', colorfulPointerHandler);
        }
    }

    function unmountColorfulBg() {
        if (colorfulPointerHandler) {
            window.removeEventListener('pointerdown', colorfulPointerHandler);
            colorfulPointerHandler = null;
        }
        const bg = document.querySelector('.bg');
        if (bg) {
            // 清理每个光斑的回弹定时器，避免卸载后仍持有已移除节点的回调
            bg.querySelectorAll('.blob').forEach(blob => {
                if (blob._shoveTimer) {
                    clearTimeout(blob._shoveTimer);
                    blob._shoveTimer = null;
                }
            });
            bg.remove();
        }
    }

    /* ===== test 主题：波浪颗粒动态背景（canvas 程序化绘制） =====
     * 思路：低分辨率画布上逐像素算一个域扭曲的正弦场，场值接近 0 的地方形成
     * 弯曲的"波浪脊线"；用固定噪声表做颗粒抖动（dither），把脊线画成细密颗粒。
     * CSS 再放大画布（image-rendering: pixelated），颗粒感更明显且开销很低。 */

    const TEST_BG_SCALE = 0.5;    // 画布像素 / CSS 像素（越小越省，颗粒越粗）
    const TEST_BG_FPS = 24;

    const testBg = {
        raf: 0, canvas: null, ctx: null, img: null, w: 0, h: 0,
        noiseA: null, noiseB: null, sinT: null,
        /* 三套金属色盘，逐像素按色相场混合：
         * 靛蓝/蓝紫（冷调点缀）｜紫→品红→粉白（主调）｜青铜→暗金→浅金（暖调点缀） */
        indBaseR: null, indBaseG: null, indBaseB: null,
        indDotR: null, indDotG: null, indDotB: null,
        coolBaseR: null, coolBaseG: null, coolBaseB: null,
        coolDotR: null, coolDotG: null, coolDotB: null,
        warmBaseR: null, warmBaseG: null, warmBaseB: null,
        warmDotR: null, warmDotG: null, warmDotB: null,
        start: 0, lastDraw: 0, onResize: null, onVis: null, running: false
    };

    function initTestTables() {
        if (testBg.sinT) return;
        const N = 4096;
        const sinT = new Float32Array(N);
        for (let i = 0; i < N; i++) sinT[i] = Math.sin((i / N) * Math.PI * 2);
        testBg.sinT = sinT;
        const mk = () => new Uint8Array(256);
        const iBaseR = mk(), iBaseG = mk(), iBaseB = mk();
        const iDotR = mk(), iDotG = mk(), iDotB = mk();
        const cBaseR = mk(), cBaseG = mk(), cBaseB = mk();
        const cDotR = mk(), cDotG = mk(), cDotB = mk();
        const wBaseR = mk(), wBaseG = mk(), wBaseB = mk();
        const wDotR = mk(), wDotG = mk(), wDotB = mk();
        for (let i = 0; i < 256; i++) {
            const v = i / 255;
            // ---- 靛蓝盘：深靛 → 蓝紫 → 淡蓝白 ----
            const gi = Math.pow(v, 1.5);
            iBaseR[i] = Math.round(4 + 16 * gi);
            iBaseG[i] = Math.round(5 + 20 * gi);
            iBaseB[i] = Math.round(13 + 44 * gi);
            const di = Math.pow(v, 0.85);
            iDotR[i] = Math.round(52 + 148 * di);
            iDotG[i] = Math.round(60 + 150 * di);
            iDotB[i] = Math.round(140 + 112 * di);
            // ---- 冷色盘：紫 / 品红 / 粉白 ----
            const gc = Math.pow(v, 1.5);
            cBaseR[i] = Math.round(5 + 24 * gc);
            cBaseG[i] = Math.round(3 + 7 * gc);
            cBaseB[i] = Math.round(10 + 40 * gc);
            const dc = Math.pow(v, 0.85);
            cDotR[i] = Math.round(70 + 180 * dc);
            cDotG[i] = Math.round(26 + 128 * dc * dc);
            cDotB[i] = Math.round(112 + 104 * dc);
            // ---- 暖色盘：青铜 / 暗金 / 浅金 ----
            const gw = Math.pow(v, 1.5);
            wBaseR[i] = Math.round(6 + 30 * gw);
            wBaseG[i] = Math.round(4 + 17 * gw);
            wBaseB[i] = Math.round(6 + 8 * gw);
            const dw = Math.pow(v, 0.85);
            wDotR[i] = Math.round(86 + 168 * dw);
            wDotG[i] = Math.round(46 + 150 * dw);
            wDotB[i] = Math.round(22 + 118 * dw * dw);
        }
        testBg.indBaseR = iBaseR; testBg.indBaseG = iBaseG; testBg.indBaseB = iBaseB;
        testBg.indDotR = iDotR; testBg.indDotG = iDotG; testBg.indDotB = iDotB;
        testBg.coolBaseR = cBaseR; testBg.coolBaseG = cBaseG; testBg.coolBaseB = cBaseB;
        testBg.coolDotR = cDotR; testBg.coolDotG = cDotG; testBg.coolDotB = cDotB;
        testBg.warmBaseR = wBaseR; testBg.warmBaseG = wBaseG; testBg.warmBaseB = wBaseB;
        testBg.warmDotR = wDotR; testBg.warmDotG = wDotG; testBg.warmDotB = wDotB;
    }

    function drawTestFrame(timeSec) {
        const bg = testBg;
        if (!bg.ctx || !bg.w || !bg.h) return;
        const data = bg.img.data;
        const nA = bg.noiseA, nB = bg.noiseB;
        const sinT = bg.sinT;
        const iBR = bg.indBaseR, iBG = bg.indBaseG, iBB = bg.indBaseB;
        const iDR = bg.indDotR, iDG = bg.indDotG, iDB = bg.indDotB;
        const cBR = bg.coolBaseR, cBG = bg.coolBaseG, cBB = bg.coolBaseB;
        const cDR = bg.coolDotR, cDG = bg.coolDotG, cDB = bg.coolDotB;
        const wBR = bg.warmBaseR, wBG = bg.warmBaseG, wBB = bg.warmBaseB;
        const wDR = bg.warmDotR, wDG = bg.warmDotG, wDB = bg.warmDotB;
        const w = bg.w, h = bg.h;
        const invW = 1 / w, invH = 1 / h;
        const asp = w / h;
        const t = timeSec * 0.18;
        let p = 0;
        for (let y = 0; y < h; y++) {
            const v = ((y * invH - 0.5) * 2) * 3.2;
            for (let x = 0; x < w; x++) {
                const u = ((x * invW - 0.5) * 2 * asp) * 3.2;
                // 两个方向的域扭曲，让脊线弯成蜿蜒流线
                const w1 = sinT[((v * 0.72 + t * 0.7 + 0.4) * 651.9 | 0) & 4095] * 0.6
                         + sinT[((u * 0.40 - t * 0.45 + 1.1) * 651.9 | 0) & 4095] * 0.4;
                const w2 = sinT[((u * 0.60 + t * 0.55 + 2.0) * 651.9 | 0) & 4095] * 0.6
                         + sinT[((v * 0.45 - t * 0.4) * 651.9 | 0) & 4095] * 0.4;
                // 主方向波 + 两次谐波，f≈0 的地方形成长条蜿蜒的脊线
                const ph = u * 1.15 + v * 1.65 + w1 * 2.4 + w2 * 1.5;
                const f = sinT[((ph + 0.6) * 651.9 | 0) & 4095] * 0.62
                        + sinT[((ph * 2.05 + w1 * 1.5 + 1.3) * 651.9 | 0) & 4095] * 0.26
                        + sinT[((u * 0.9 - v * 1.4 + w2 * 2.0 + 0.7) * 651.9 | 0) & 4095] * 0.22;
                let crest = 1 - Math.abs(f) / 1.1;      // 1 = 脊线中心，0 = 谷底
                if (crest < 0) crest = 0;
                const c2 = crest * crest;
                const c4 = c2 * c2;
                const c8 = c4 * c4;
                const sharp = c8 * c2;                  // crest^10：细亮脊线
                const soft = c4;                        // crest^4：脊线两侧的宽颗粒带
                const glow = c2 * crest;                // crest^3：脊线周围的雾
                // 低频包络：让脊线有的地方宽而亮、有的地方细而淡
                const env = 0.5 + 0.5 * sinT[((u * 0.45 + v * 0.35 + w1 * 1.1 + 2.3) * 651.9 | 0) & 4095];
                let val = sharp * (0.40 + 0.40 * env)
                        + soft * (0.14 + 0.34 * env)
                        + glow * 0.10;
                // 沿脊线的金属高光带：细密的明暗交替，像拉丝金属的反光
                const sheen = 0.84 + 0.16 * sinT[((ph * 4.2 + w1 * 2.2 + t * 0.6) * 651.9 | 0) & 4095];
                val *= sheen;
                if (val > 1) val = 1;
                // 色相场：冷（紫/品红）为主，暖（青铜/暗金）成片穿插，另有少量靛蓝区
                let hf = 0.5 + 0.5 * sinT[((u * 0.75 - v * 0.55 + w2 * 1.1 + t * 0.30 + 0.4) * 651.9 | 0) & 4095];
                hf = hf * 0.66 + 0.34 * (0.5 + 0.5 * sinT[((u * 1.55 + v * 1.15 - w1 * 0.9 - t * 0.22 + 2.2) * 651.9 | 0) & 4095]);
                let tWarm = (hf - 0.60) / 0.26;         // >0.60 渐变到暖色，>0.86 全暖
                if (tWarm < 0) tWarm = 0; else if (tWarm > 1) tWarm = 1;
                let tInd = (0.26 - hf) / 0.26;          // <0.26 渐变到靛蓝，<0 全冷色
                if (tInd < 0) tInd = 0; else if (tInd > 1) tInd = 1;
                const tCool = 1 - tWarm - tInd;
                const idx = (val * 255) | 0;
                // 颗粒密度：随 val 增大，同时叠加第二层随机让颗粒疏密不均
                const density = val * val * (0.5 + 0.85 * nB[p]) * 1.2;
                const o = p << 2;
                if (nA[p] < density) {
                    // 每颗颗粒亮度略有抖动，形成"闪砂 / 金属反光"感
                    let k = 0.58 + 0.46 * nB[p];
                    // 少量高光颗粒：脊线亮处的镜面闪点
                    if (nB[p] > 0.94 && val > 0.45) k = 1.3;
                    const dr = (cDR[idx] * tCool + wDR[idx] * tWarm + iDR[idx] * tInd) * k;
                    const dg = (cDG[idx] * tCool + wDG[idx] * tWarm + iDG[idx] * tInd) * k;
                    const db = (cDB[idx] * tCool + wDB[idx] * tWarm + iDB[idx] * tInd) * k;
                    data[o] = dr > 255 ? 255 : dr;
                    data[o + 1] = dg > 255 ? 255 : dg;
                    data[o + 2] = db > 255 ? 255 : db;
                } else {
                    const br = cBR[idx] * tCool + wBR[idx] * tWarm + iBR[idx] * tInd;
                    const bgc = cBG[idx] * tCool + wBG[idx] * tWarm + iBG[idx] * tInd;
                    const bb = cBB[idx] * tCool + wBB[idx] * tWarm + iBB[idx] * tInd;
                    data[o] = br;
                    data[o + 1] = bgc;
                    data[o + 2] = bb;
                }
                data[o + 3] = 255;
                p++;
            }
        }
        bg.ctx.putImageData(bg.img, 0, 0);
    }

    function testBgLoop(ts) {
        if (!testBg.running) return;
        testBg.raf = requestAnimationFrame(testBgLoop);
        if (!testBg.start) testBg.start = ts;
        if (ts - testBg.lastDraw < 1000 / TEST_BG_FPS - 1) return;
        testBg.lastDraw = ts;
        drawTestFrame((ts - testBg.start) / 1000);
    }

    function mountTestBg() {
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', () => {
                if (currentId === 'test') mountTestBg();
            }, { once: true });
            return;
        }
        initTestTables();
        if (!document.querySelector('.bg-test')) {
            const wrap = document.createElement('div');
            wrap.className = 'bg-test';
            wrap.setAttribute('aria-hidden', 'true');
            const canvas = document.createElement('canvas');
            wrap.appendChild(canvas);
            document.body.insertBefore(wrap, document.body.firstChild);
            testBg.canvas = canvas;
            testBg.ctx = canvas.getContext('2d');
        }
        const resize = () => {
            const cssW = window.innerWidth || 1280;
            const cssH = window.innerHeight || 800;
            const w = Math.max(120, Math.round(cssW * TEST_BG_SCALE));
            const h = Math.max(80, Math.round(cssH * TEST_BG_SCALE));
            if (w === testBg.w && h === testBg.h) return;
            testBg.w = w; testBg.h = h;
            testBg.canvas.width = w; testBg.canvas.height = h;
            testBg.img = testBg.ctx.createImageData(w, h);
            testBg.noiseA = new Float32Array(w * h);
            testBg.noiseB = new Float32Array(w * h);
            for (let i = 0; i < w * h; i++) {
                testBg.noiseA[i] = Math.random();
                testBg.noiseB[i] = Math.random();
            }
            drawTestFrame(testBg.start ? (performance.now() - testBg.start) / 1000 : 0);
        };
        testBg.onResize = resize;
        window.addEventListener('resize', resize);
        resize();
        // 标签页隐藏时暂停绘制
        testBg.onVis = () => {
            if (document.hidden) {
                testBg.running = false;
                cancelAnimationFrame(testBg.raf);
            } else if (document.querySelector('.bg-test') && !prefersReducedMotion()) {
                testBg.running = true;
                testBg.lastDraw = 0;
                testBg.raf = requestAnimationFrame(testBgLoop);
            }
        };
        document.addEventListener('visibilitychange', testBg.onVis);
        if (prefersReducedMotion()) {
            drawTestFrame(0);
        } else if (!testBg.running) {
            testBg.running = true;
            testBg.start = 0;
            testBg.lastDraw = 0;
            testBg.raf = requestAnimationFrame(testBgLoop);
        }
    }

    function unmountTestBg() {
        testBg.running = false;
        cancelAnimationFrame(testBg.raf);
        if (testBg.onResize) { window.removeEventListener('resize', testBg.onResize); testBg.onResize = null; }
        if (testBg.onVis) { document.removeEventListener('visibilitychange', testBg.onVis); testBg.onVis = null; }
        const wrap = document.querySelector('.bg-test');
        if (wrap) wrap.remove();
        testBg.canvas = null; testBg.ctx = null; testBg.img = null;
        testBg.noiseA = null; testBg.noiseB = null;
        testBg.w = 0; testBg.h = 0;
    }

    /* ===== 汽水主题：高密度像素气泡背景（移植自根目录「气泡_汽水.html」） =====
     * 低分辨率画布（CSS 像素 / 2）上跑大量"像素球"气泡：
     *   · 气泡精灵在启动时按 5 套荧光绿配色 × 4 种尺寸预渲染成离屏 canvas，运行时只 drawImage
     *   · 一半气泡从固定"成核点"成串窜出（模拟汽水杯底），一半全底随机冒出
     *   · 上升带浮力加速、正弦摆动与高频颤动；到顶部淡出并"啵"地爆出碎屑
     * CSS 用 image-rendering: pixelated 放大画布，得到复古像素颗粒质感。
     * 性能：上限 900 个气泡；标签页隐藏或减弱动态时完全停止绘制。 */

    const SODA_PIXEL_SIZE = 2;   // 画布像素 / CSS 像素（越小越省、颗粒越粗）
    const SODA_MAX_BUBBLES = 900;
    const SODA_BG_COLOR = '#080f14';

    /* 绿色汽水渐变色阶：[高亮高光, 主体亮绿, 过渡中绿, 边缘暗绿] */
    const SODA_THEMES = [
        ['#e6fff0', '#00ff66', '#05b84d', '#065c29'], // 经典荧光汽水绿
        ['#e0fff9', '#19f5b8', '#08a87b', '#064f3b'], // 薄荷青绿
        ['#f2ffe0', '#66ff4d', '#1cc438', '#0a5e1c'], // 青柠汽水绿
        ['#ccffe6', '#00e676', '#07944a', '#064223'], // 翡翠深绿
        ['#ffffff', '#80ffaa', '#14cc60', '#086330']  // 冰晶高光绿
    ];
    const SODA_SIZES = [2, 3, 4, 5];

    let sodaSprites = null;

    /* 把一个气泡预渲染成"带光照分阶的像素球"精灵图 */
    function createPixelSphereSprite(gridDim, colors) {
        const off = document.createElement('canvas');
        off.width = gridDim;
        off.height = gridDim;
        const octx = off.getContext('2d');
        const [hi, bright, mid, dark] = colors;
        const center = (gridDim - 1) / 2;
        const radius = gridDim / 2;
        const hiX = Math.floor(gridDim * 0.25);
        const hiY = Math.floor(gridDim * 0.25);
        for (let y = 0; y < gridDim; y++) {
            for (let x = 0; x < gridDim; x++) {
                const dx = x - center;
                const dy = y - center;
                // 圆外丢弃：小尺寸时让边缘呈像素圆而非方块
                if (gridDim >= 3 && Math.sqrt(dx * dx + dy * dy) > radius - 0.15) continue;
                // 光照：越靠左上越亮 → 高光 / 亮 / 中 / 暗 四阶
                const lx = (x - center * 0.45) / gridDim;
                const ly = (y - center * 0.45) / gridDim;
                const lightDist = Math.sqrt(lx * lx + ly * ly);
                let fill;
                if (x === hiX && y === hiY) fill = hi;
                else if (lightDist < 0.34) fill = bright;
                else if (lightDist < 0.58) fill = mid;
                else fill = dark;
                octx.fillStyle = fill;
                octx.fillRect(x, y, 1, 1);
            }
        }
        return off;
    }

    function initSodaSprites() {
        if (sodaSprites) return;
        sodaSprites = SODA_THEMES.map((theme) =>
            SODA_SIZES.map((dim) => createPixelSphereSprite(dim, theme))
        );
    }

    /* O(1) 删除：把末尾元素换到被删位置，避免 splice 在 900 长数组上的搬移 */
    function sodaRemoveAt(arr, i) {
        const last = arr.length - 1;
        if (i !== last) arr[i] = arr[last];
        arr.pop();
    }

    const sodaBg = {
        raf: 0, canvas: null, ctx: null,
        bgCanvas: null, bgCtx: null,
        gridW: 0, gridH: 0,
        nucleationSites: [],
        bubbles: [], pops: [],
        spawnAcc: 0, lastTime: 0,
        mouseX: -1000, mouseY: -1000, mouseTimer: 0,
        onResize: null, onVis: null, onMove: null, onClick: null,
        running: false
    };

    function sodaRebuildBackground() {
        const bg = sodaBg;
        if (!bg.bgCanvas) {
            bg.bgCanvas = document.createElement('canvas');
            bg.bgCtx = bg.bgCanvas.getContext('2d', { alpha: false });
        }
        bg.bgCanvas.width = bg.gridW;
        bg.bgCanvas.height = bg.gridH;
        bg.bgCtx.fillStyle = SODA_BG_COLOR;
        bg.bgCtx.fillRect(0, 0, bg.gridW, bg.gridH);
        // 交错点阵底纹：极暗的网点，让纯色背景不显得"空"
        const spacing = 7;
        bg.bgCtx.fillStyle = '#0a2218';
        for (let y = 0; y < bg.gridH; y += spacing) {
            const xOff = (Math.floor(y / spacing) % 2) * 3;
            for (let x = xOff; x < bg.gridW; x += spacing) {
                bg.bgCtx.fillRect(x, y, 1, 1);
            }
        }
        // 成核冒泡点：每约 42px 一个，气泡会沿这些固定位置成串上窜
        const siteCount = Math.max(10, Math.floor(bg.gridW / 42));
        bg.nucleationSites = Array.from({ length: siteCount }, () => Math.random() * bg.gridW);
    }

    function sodaResize() {
        const bg = sodaBg;
        bg.gridW = Math.max(120, Math.ceil((window.innerWidth || 1280) / SODA_PIXEL_SIZE));
        bg.gridH = Math.max(90, Math.ceil((window.innerHeight || 800) / SODA_PIXEL_SIZE));
        bg.canvas.width = bg.gridW;
        bg.canvas.height = bg.gridH;
        bg.ctx.imageSmoothingEnabled = false;
        sodaRebuildBackground();
    }

    function SodaBubble(x, y, burst) {
        const bg = sodaBg;
        this.x = x !== undefined ? x : Math.random() * bg.gridW;
        this.y = y !== undefined ? y : bg.gridH + Math.random() * 4;

        // 尺寸分布：以大量细密微泡为主，夹杂少量中号与大泡
        const r = Math.random();
        this.sizeIdx = r < 0.50 ? 0 : (r < 0.84 ? 1 : (r < 0.96 ? 2 : 3));

        // 上升速度 + 浮力加速度（越升越快，符合真实碳酸气泡）
        this.speedY = burst ? 150 + Math.random() * 210 : 90 + Math.random() * 135;
        this.accelY = burst ? 140 : 85 + Math.random() * 125;
        this.vx = burst ? (Math.random() - 0.5) * 110 : (Math.random() - 0.5) * 12;

        this.angle = Math.random() * Math.PI * 2;
        this.swingSpeed = 5.0 + Math.random() * 6.5;
        this.swingAmp = 5 + Math.random() * 12;

        this.alpha = 0.65 + Math.random() * 0.35;
        this.life = 1.2 + Math.random() * 1.8;
        this.themeIdx = Math.floor(Math.random() * SODA_THEMES.length);
        this.sparkle = Math.random() > 0.70;   // 部分气泡随机提亮，像折射闪点
    }

    SodaBubble.prototype.update = function (dt) {
        this.angle += this.swingSpeed * dt;
        this.speedY += this.accelY * dt;
        const jitter = (Math.random() - 0.5) * 26;      // 高速上升的高频颤动
        const swing = Math.sin(this.angle) * this.swingAmp;
        this.x += (this.vx + swing + jitter) * dt;
        this.y -= this.speedY * dt;
        this.vx *= Math.pow(0.12, dt);                  // 横向阻尼
        if (this.y < this.gridTopFade) this.alpha -= 0.75 * dt;
        this.life -= dt;
    };

    SodaBubble.prototype.draw = function (ctx) {
        const a = this.sparkle && Math.random() > 0.68
            ? Math.min(1, this.alpha + 0.25)
            : Math.max(0, this.alpha);
        if (a <= 0.02) return;
        ctx.globalAlpha = a;
        ctx.drawImage(sodaSprites[this.themeIdx][this.sizeIdx], Math.round(this.x), Math.round(this.y));
    };

    function SodaPop(x, y, color) {
        this.x = x;
        this.y = y;
        this.vx = (Math.random() - 0.5) * 115;
        this.vy = (Math.random() - 0.5) * 85 - 40;
        this.color = color;
        this.alpha = 1.0;
        this.life = 0.14 + Math.random() * 0.16;
        this.maxLife = this.life;
    }

    SodaPop.prototype.update = function (dt) {
        this.x += this.vx * dt;
        this.y += this.vy * dt;
        this.vy += 150 * dt;                            // 碎屑受重力
        this.life -= dt;
        this.alpha = Math.max(0, this.life / this.maxLife);
    };

    SodaPop.prototype.draw = function (ctx) {
        if (this.alpha <= 0.02) return;
        ctx.globalAlpha = this.alpha;
        ctx.fillStyle = this.color;
        ctx.fillRect(Math.round(this.x), Math.round(this.y), 1, 1);
    };

    function sodaFrame(ts) {
        const bg = sodaBg;
        if (!bg.running) return;
        bg.raf = requestAnimationFrame(sodaFrame);
        const dt = Math.min((ts - bg.lastTime) * 0.001, 0.05);
        bg.lastTime = ts;
        if (dt <= 0) return;

        const ctx = bg.ctx;
        ctx.globalAlpha = 1;
        ctx.drawImage(bg.bgCanvas, 0, 0);

        // 生成：一半从成核点成串窜出，一半全底随机；满上限后停止累积
        const spawnPerSec = Math.min(720, Math.max(260, bg.gridW * 0.65));
        bg.spawnAcc += spawnPerSec * dt;
        if (bg.spawnAcc > 40) bg.spawnAcc = 40;         // 卡帧后不要补生成一大波
        const sites = bg.nucleationSites;
        while (bg.spawnAcc >= 1) {
            if (bg.bubbles.length < SODA_MAX_BUBBLES) {
                if (sites.length && Math.random() < 0.45) {
                    const sx = sites[Math.floor(Math.random() * sites.length)] + (Math.random() - 0.5) * 4;
                    bg.bubbles.push(new SodaBubble(sx, bg.gridH + Math.random() * 2));
                } else {
                    bg.bubbles.push(new SodaBubble());
                }
            }
            bg.spawnAcc -= 1;
        }

        // 鼠标划过处持续喷气泡
        if (bg.mouseX > -500 && bg.bubbles.length < SODA_MAX_BUBBLES) {
            for (let k = 0; k < 5; k++) {
                bg.bubbles.push(new SodaBubble(
                    bg.mouseX + (Math.random() - 0.5) * 18,
                    bg.mouseY + (Math.random() - 0.5) * 18
                ));
            }
        }

        const fadeTop = bg.gridH * 0.22;
        for (let i = 0; i < bg.bubbles.length; i++) {
            const p = bg.bubbles[i];
            p.gridTopFade = fadeTop;
            p.update(dt);
            p.draw(ctx);
        }
        // 倒序遍历 + O(1) 删除
        for (let i = bg.bubbles.length - 1; i >= 0; i--) {
            const p = bg.bubbles[i];
            const popChance = p.y < bg.gridH * 0.18 ? 1.8 * dt : (p.y < bg.gridH * 0.42 ? 0.25 * dt : 0);
            if (Math.random() < popChance || p.life <= 0 || p.y < -8 || p.alpha <= 0) {
                if (p.y > 0 && p.y < bg.gridH && Math.random() > 0.4) {
                    const popCount = 2 + Math.floor(Math.random() * 4);
                    const popColor = SODA_THEMES[p.themeIdx][1];
                    for (let j = 0; j < popCount; j++) bg.pops.push(new SodaPop(p.x, p.y, popColor));
                }
                sodaRemoveAt(bg.bubbles, i);
            }
        }

        for (let i = bg.pops.length - 1; i >= 0; i--) {
            const pop = bg.pops[i];
            pop.update(dt);
            pop.draw(ctx);
            if (pop.life <= 0) sodaRemoveAt(bg.pops, i);
        }

        ctx.globalAlpha = 1;
    }

    /* 在指定位置炸出一簇气泡（用于点击反馈） */
    function sodaBurst(clientX, clientY, count) {
        const bg = sodaBg;
        const gx = clientX / SODA_PIXEL_SIZE;
        const gy = clientY / SODA_PIXEL_SIZE;
        for (let i = 0; i < count; i++) {
            if (bg.bubbles.length >= SODA_MAX_BUBBLES) break;
            const angle = Math.random() * Math.PI * 2;
            const dist = Math.random() * 18;
            bg.bubbles.push(new SodaBubble(
                gx + Math.cos(angle) * dist,
                gy + Math.sin(angle) * dist,
                true
            ));
        }
    }

    function sodaStartLoop() {
        const bg = sodaBg;
        if (bg.running) return;
        bg.running = true;
        bg.lastTime = performance.now();
        bg.raf = requestAnimationFrame(sodaFrame);
    }

    function sodaStopLoop() {
        sodaBg.running = false;
        cancelAnimationFrame(sodaBg.raf);
    }

    function mountSodaBg() {
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', () => {
                if (currentId === 'soda') mountSodaBg();
            }, { once: true });
            return;
        }
        initSodaSprites();
        if (!document.querySelector('.bg-soda')) {
            const wrap = document.createElement('div');
            wrap.className = 'bg-soda';
            wrap.setAttribute('aria-hidden', 'true');
            const canvas = document.createElement('canvas');
            wrap.appendChild(canvas);
            document.body.insertBefore(wrap, document.body.firstChild);
            sodaBg.canvas = canvas;
            sodaBg.ctx = canvas.getContext('2d', { alpha: false });
        }

        sodaBg.onResize = sodaResize;
        window.addEventListener('resize', sodaBg.onResize);
        sodaResize();

        // 鼠标移动 → 在光标处喷气泡，停下 180ms 后停止
        sodaBg.onMove = (e) => {
            sodaBg.mouseX = e.clientX / SODA_PIXEL_SIZE;
            sodaBg.mouseY = e.clientY / SODA_PIXEL_SIZE;
            clearTimeout(sodaBg.mouseTimer);
            sodaBg.mouseTimer = setTimeout(() => { sodaBg.mouseX = -1000; }, 180);
        };
        window.addEventListener('pointermove', sodaBg.onMove, { passive: true });

        // 点击任意处（含上层输入框/按钮）→ 炸一簇气泡
        sodaBg.onClick = (e) => sodaBurst(e.clientX, e.clientY, 90);
        window.addEventListener('pointerdown', sodaBg.onClick);

        sodaBg.onVis = () => {
            if (document.hidden) sodaStopLoop();
            else if (!prefersReducedMotion()) sodaStartLoop();
        };
        document.addEventListener('visibilitychange', sodaBg.onVis);

        if (prefersReducedMotion()) {
            // 减弱动态：铺一屏静态气泡就停手，不做动画
            for (let i = 0; i < 420; i++) {
                const b = new SodaBubble(Math.random() * sodaBg.gridW, Math.random() * sodaBg.gridH);
                b.life = Math.random() * b.life;
                sodaBg.bubbles.push(b);
            }
            sodaDrawStatic();
        } else if (!sodaBg.running) {
            // 预铺一屏，避免切进来时"空空如也"
            for (let i = 0; i < 380; i++) {
                const b = new SodaBubble(Math.random() * sodaBg.gridW, Math.random() * sodaBg.gridH);
                b.life = Math.random() * b.life;
                sodaBg.bubbles.push(b);
            }
            sodaStartLoop();
        }
    }

    /* 静态模式下单帧绘制：只更新位置一次再画出，不循环 */
    function sodaDrawStatic() {
        const bg = sodaBg;
        if (!bg.ctx) return;
        bg.ctx.globalAlpha = 1;
        bg.ctx.drawImage(bg.bgCanvas, 0, 0);
        for (const b of bg.bubbles) { b.gridTopFade = bg.gridH * 0.22; b.draw(bg.ctx); }
        bg.ctx.globalAlpha = 1;
    }

    function unmountSodaBg() {
        const bg = sodaBg;
        sodaStopLoop();
        if (bg.onResize) { window.removeEventListener('resize', bg.onResize); bg.onResize = null; }
        if (bg.onMove) { window.removeEventListener('pointermove', bg.onMove); bg.onMove = null; }
        if (bg.onClick) { window.removeEventListener('pointerdown', bg.onClick); bg.onClick = null; }
        if (bg.onVis) { document.removeEventListener('visibilitychange', bg.onVis); bg.onVis = null; }
        clearTimeout(bg.mouseTimer);
        const wrap = document.querySelector('.bg-soda');
        if (wrap) wrap.remove();
        bg.canvas = null; bg.ctx = null; bg.bgCanvas = null; bg.bgCtx = null;
        bg.bubbles = []; bg.pops = [];
        bg.gridW = 0; bg.gridH = 0; bg.nucleationSites = [];
    }

    const THEMES = [
        { id: 'night', name: '黑夜', desc: '深色静态背景 · 默认 · 低开销' },
        { id: 'day', name: '日间', desc: '浅色界面 · 静态背景' },
        { id: 'colorful', name: '多彩', desc: '动态流光背景 · 较耗性能', mount: mountColorfulBg, unmount: unmountColorfulBg },
        { id: 'test', name: 'test', desc: '波浪颗粒动态背景 · 实验主题', mount: mountTestBg, unmount: unmountTestBg },
        { id: 'soda', name: '汽水', desc: '像素气泡动态背景 · 荧光绿系 · 中等开销', mount: mountSodaBg, unmount: unmountSodaBg }
    ];

    let currentId = null;

    /* ===== 切换过渡：不透明遮罩盖住背景层的瞬间替换，再淡出露出新背景 ===== */

    function resetThemeVeil() {
        if (transitionTimer) {
            clearTimeout(transitionTimer);
            transitionTimer = 0;
        }
        if (themeVeil && themeVeil.parentNode) themeVeil.remove();
        themeVeil = null;
    }

    function endThemeTransition() {
        resetThemeVeil();
        document.documentElement.classList.remove('theme-transitioning');
    }

    function reveal(color) {
        if (prefersReducedMotion() || !document.body) return;
        resetThemeVeil();
        const token = ++transitionSeq;
        const rootStyle = getComputedStyle(document.documentElement);
        const bg = color || rootStyle.getPropertyValue('--bg-page').trim() || '#0B0D14';
        document.documentElement.classList.add('theme-transitioning');

        const veil = document.createElement('div');
        veil.className = 'theme-veil';
        veil.setAttribute('aria-hidden', 'true');
        veil.style.background = bg;
        veil.style.opacity = '1';
        document.body.appendChild(veil);
        themeVeil = veil;

        // 先以不透明状态覆盖旧的背景层，下一帧再淡出露出新背景。
        void veil.offsetWidth;
        requestAnimationFrame(() => {
            if (token !== transitionSeq || !themeVeil) return;
            themeVeil.style.opacity = '0';
        });
        transitionTimer = setTimeout(() => {
            if (token === transitionSeq) endThemeTransition();
        }, THEME_TRANSITION_MS + 60);
    }

    function find(id) {
        return THEMES.find(t => t.id === id) || THEMES.find(t => t.id === DEFAULT_ID);
    }

    function applyThemeDom(theme, prev, options) {
        if (prev && prev.id !== theme.id && typeof prev.unmount === 'function') {
            try { prev.unmount(); } catch (error) { console.warn('[Theme] unmount failed:', error); }
        }

        document.documentElement.setAttribute('data-theme', theme.id);
        for (const link of document.querySelectorAll('link[data-theme-css]')) {
            link.disabled = link.getAttribute('data-theme-css') !== theme.id;
        }
        currentId = theme.id;
        if (typeof theme.mount === 'function') {
            try { theme.mount(); } catch (error) { console.warn('[Theme] mount failed:', error); }
        }

        if (!options || options.persist !== false) {
            try { localStorage.setItem(STORAGE_KEY, theme.id); } catch { }
        }
        document.dispatchEvent(new CustomEvent('llama-theme-change', { detail: { id: theme.id, theme } }));
    }

    function resetViewTransition() {
        if (activeVt) {
            // 主动结束进行中的过渡，避免启动时抛 "Transition was skipped" 未捕获异常
            try { activeVt.skipTransition(); } catch (error) { }
            activeVt = null;
        }
    }

    function apply(id, options) {
        const applyToken = ++applySeq;
        const theme = find(id);
        const prev = currentId ? find(currentId) : null;
        const animate = !(options && options.animate === false)
            && !!prev && prev.id !== theme.id
            && !prefersReducedMotion();

        // 连续快速切换时先终止上一次未完成的过渡，防止多个回调乱序
        // 导致 mount/unmount 不配对（如背景层残留）与 AbortError。
        resetViewTransition();

        if (!animate) {
            applyThemeDom(theme, prev, options);
            return theme;
        }

        // 优先使用原生 View Transitions API：GPU 直接对真实旧画面与新画面做交叉淡入淡出，
        // 兼容渐变光晕、Canvas 动态背景与磨砂侧栏，无硬闪与跳色。
        if (typeof document.startViewTransition === 'function' && document.body) {
            resetThemeVeil();
            document.documentElement.classList.remove('theme-transitioning');
            try {
                const vt = document.startViewTransition(() => {
                    // 只有最新一次切换真正写 DOM；被取代的旧过渡回调直接跳过
                    if (applyToken !== applySeq) return;
                    applyThemeDom(theme, prev, options);
                });
                activeVt = vt;
                // ready 与 finished 在被新过渡取代时都会 reject，必须都吞掉避免未捕获异常
                if (vt && vt.ready && typeof vt.ready.catch === 'function') vt.ready.catch(() => {});
                if (vt && vt.finished && typeof vt.finished.catch === 'function') {
                    vt.finished.catch(() => {}).then(() => {
                        if (activeVt === vt) activeVt = null;
                    });
                }
                return theme;
            } catch {
                activeVt = null;
                // 回退到下面的遮罩方案
            }
        }

        // 兜底方案：先用旧主题底色盖住当前背景，再切换 DOM/样式表，最后淡出露出新主题。
        const prevBg = THEME_BG[prev.id]
            || getComputedStyle(document.documentElement).getPropertyValue('--bg-page').trim()
            || '#0B0D14';
        document.documentElement.classList.add('theme-transitioning');
        resetThemeVeil();
        const token = ++transitionSeq;
        if (document.body) {
            const veil = document.createElement('div');
            veil.className = 'theme-veil';
            veil.setAttribute('aria-hidden', 'true');
            veil.style.background = prevBg;
            veil.style.opacity = '1';
            document.body.appendChild(veil);
            themeVeil = veil;
            void veil.offsetWidth;
        }

        applyThemeDom(theme, prev, options);

        if (themeVeil) {
            requestAnimationFrame(() => {
                if (token !== transitionSeq || !themeVeil) return;
                themeVeil.style.opacity = '0';
            });
            transitionTimer = setTimeout(() => {
                if (token === transitionSeq) endThemeTransition();
            }, THEME_TRANSITION_MS + 60);
        } else {
            endThemeTransition();
        }
        return theme;
    }

    function init() {
        let saved = null;
        try { saved = localStorage.getItem(STORAGE_KEY); } catch { }
        const theme = find(saved || DEFAULT_ID);
        apply(theme.id, { persist: false });
    }

    window.LlamaThemes = {
        list: () => THEMES.map(t => ({ id: t.id, name: t.name, desc: t.desc })),
        current: () => currentId,
        apply,
        reveal,
        bgColor: () => THEME_BG[currentId] || getComputedStyle(document.documentElement).getPropertyValue('--bg-page').trim(),
        init
    };

    init();
})();
