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