// Liquid Glass 渲染层，移植自 dashersw/liquid-glass-js（MIT, (c) 2025 Armagan Amcalar）的 WebGL 折射着色器。
// 只改外观：不碰任何游戏逻辑、算法、账号和排行榜。
//
// 原库每个玻璃元素一个 WebGL 画布 + html2canvas 截整页；这里改成一个全屏 WebGL2 画布放在 UI 后面：
//   1. 背景（默认渐变 / 自定义背景图 / 对局回合色）直接画进一张纹理，不需要 html2canvas
//   2. 每个可见的 .glass-panel / .glass-btn 后面画一块玻璃：同样的圆角矩形/胶囊/圆形 SDF、
//      edge/rim/base 折射、cornerBoost、ripple、高斯模糊、上下渐变染色
//   3. DOM 控件仍然在上面，点击、动画都不变；只有位置或背景变了才重画
// 没有 WebGL2 的浏览器：什么都不做，继续用原来的 CSS backdrop-filter 毛玻璃。
// 强制用 CSS 毛玻璃：网址加 ?glass=css

(() => {
    'use strict';
    const params = new URLSearchParams(location.search);
    if (params.get('glass') === 'css') return;

    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!gl) return; // 没有 WebGL2 → CSS 回退

    // 与原库 controls.js 默认值一致
    const P = {
        edgeIntensity: 0.01, rimIntensity: 0.05, baseIntensity: 0.01,
        edgeDistance: 0.15, rimDistance: 0.8, baseDistance: 0.1,
        cornerBoost: 0.02, rippleEffect: 0.1, blurRadius: 5.0,
        tintOpacity: 0.2, warp: 0.0,
    };
    const MAX_GLASS = 64;

    const VS = `#version 300 es
    in vec2 a_pos;            // 0..1 单位方块
    uniform vec4 u_rect;      // x, y, w, h（设备像素，左上为原点）
    uniform vec2 u_canvas;    // 画布像素尺寸
    out vec2 v_coord;         // 元素内 0..1（左上为原点）
    void main() {
        vec2 p = u_rect.xy + a_pos * u_rect.zw;
        vec2 clip = p / u_canvas * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
        v_coord = a_pos;
    }`;

    const FS_BG = `#version 300 es
    precision highp float;
    uniform sampler2D u_image;
    uniform vec2 u_canvas;
    in vec2 v_coord;
    out vec4 outColor;
    void main() { outColor = vec4(texture(u_image, v_coord).rgb, 1.0); }`;

    const FS_GLASS = `#version 300 es
    precision highp float;
    uniform sampler2D u_image;
    uniform vec2 u_canvas;
    uniform vec4 u_rect;
    uniform float u_borderRadius;
    uniform float u_blurRadius, u_warp, u_tintOpacity;
    uniform float u_edgeIntensity, u_rimIntensity, u_baseIntensity;
    uniform float u_edgeDistance, u_rimDistance, u_baseDistance;
    uniform float u_cornerBoost, u_rippleEffect;
    in vec2 v_coord;
    out vec4 outColor;

    float roundedRectDistance(vec2 coord, vec2 size, float radius) {
        vec2 center = size * 0.5;
        vec2 toCorner = abs(coord * size - center) - (center - radius);
        return length(max(toCorner, 0.0)) + min(max(toCorner.x, toCorner.y), 0.0) - radius;
    }
    float circleDistance(vec2 coord, vec2 size, float radius) {
        return length(coord * size - 0.5 * size) - radius;
    }
    bool isPill(vec2 size, float radius) {
        return abs(radius - size.y * 0.5) < 2.0 && size.x > size.y + 4.0;
    }
    bool isCircle(vec2 size, float radius) {
        return abs(radius - min(size.x, size.y) * 0.5) < 1.0 && abs(size.x - size.y) < 4.0;
    }
    float pillDistance(vec2 coord, vec2 size, float radius, out vec2 n) {
        vec2 p = coord * size;
        vec2 a = vec2(radius, size.y * 0.5), b = vec2(size.x - radius, size.y * 0.5);
        vec2 ab = b - a;
        float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
        vec2 d = p - (a + t * ab);
        n = length(d) > 0.0 ? normalize(d) : vec2(0.0, 1.0);
        return length(d) - radius;
    }

    void main() {
        vec2 coord = v_coord;
        vec2 size = u_rect.zw;
        float r = u_borderRadius;

        // 透过玻璃看到的背景像素
        vec2 pagePixel = u_rect.xy + coord * size;
        vec2 textureCoord = pagePixel / u_canvas;

        float sd; vec2 shapeNormal;
        if (isPill(size, r)) {
            sd = pillDistance(coord, size, r, shapeNormal);
        } else if (isCircle(size, r)) {
            sd = circleDistance(coord, size, r);
            shapeNormal = normalize(coord - 0.5 + 1e-5);
        } else {
            sd = roundedRectDistance(coord, size, r);
            shapeNormal = normalize(coord - 0.5 + 1e-5);
        }
        float mask = 1.0 - smoothstep(-1.0, 1.0, sd);
        if (mask <= 0.0) discard;

        float normalizedDistance = max(-sd, 0.0);
        float baseI = 1.0 - exp(-normalizedDistance * u_baseDistance);
        float edgeI = exp(-normalizedDistance * u_edgeDistance);
        float rimI = exp(-normalizedDistance * u_rimDistance);
        float baseComponent = u_warp > 0.5 ? baseI * u_baseIntensity : 0.0;
        float totalIntensity = baseComponent + edgeI * u_edgeIntensity + rimI * u_rimIntensity;
        vec2 baseRefraction = shapeNormal * totalIntensity;

        float cornerDistance = max(min(coord.x, 1.0 - coord.x), min(coord.y, 1.0 - coord.y));
        float cornerBoost = exp(-cornerDistance * min(size.x, size.y) * 0.3) * u_cornerBoost;
        vec2 cornerRefraction = shapeNormal * cornerBoost;

        vec2 perpendicular = vec2(-shapeNormal.y, shapeNormal.x);
        float distFromEdge = normalizedDistance / min(size.x, size.y);
        float ripple = sin(distFromEdge * 25.0) * u_rippleEffect * rimI;
        // 偏移量和原库一样以纹理坐标计（这里纹理与画布都是 y 向下）
        textureCoord += baseRefraction + cornerRefraction + perpendicular * ripple;

        // 高斯模糊（半径 4 格，比原库的 6 格省一半采样，iPad 上更流畅）
        vec2 texel = 1.0 / u_canvas;
        float sigma = max(u_blurRadius / 2.0, 0.5);
        vec2 stepUv = texel * sigma;
        vec4 color = vec4(0.0); float tw = 0.0;
        for (float i = -4.0; i <= 4.0; i += 1.0) {
            for (float j = -4.0; j <= 4.0; j += 1.0) {
                float d = length(vec2(i, j));
                if (d > 4.0) continue;
                float w = exp(-(d * d) / (2.0 * sigma * sigma));
                color += texture(u_image, textureCoord + vec2(i, j) * stepUv) * w;
                tw += w;
            }
        }
        color /= tw;

        // 上亮下暗的简单渐变染色
        vec3 gradientTint = mix(vec3(1.0), vec3(0.7), coord.y);
        vec3 tinted = mix(color.rgb, gradientTint, u_tintOpacity);

        // 采样背景横向平均色做第二层渐变（原库做法，采样数减少）
        float cy = (u_rect.y + size.y * 0.5) / u_canvas.y;
        float h4 = size.y * 0.4 / u_canvas.y;
        vec3 topC = vec3(0.0), midC = vec3(0.0), botC = vec3(0.0);
        for (float x = 0.05; x < 1.0; x += 0.1) {
            topC += texture(u_image, vec2(x, cy - h4)).rgb;
            midC += texture(u_image, vec2(x, cy)).rgb;
            botC += texture(u_image, vec2(x, cy + h4)).rgb;
        }
        topC /= 10.0; midC /= 10.0; botC /= 10.0;
        vec3 sampled;
        if (coord.y < 0.1) sampled = topC;
        else if (coord.y > 0.9) sampled = botC;
        else {
            float tp = (coord.y - 0.1) / 0.8;
            sampled = tp < 0.5 ? mix(topC, midC, tp * 2.0) : mix(midC, botC, (tp - 0.5) * 2.0);
        }
        vec3 finalTinted = mix(tinted, sampled, u_tintOpacity * 0.3);
        outColor = vec4(finalTinted, mask);
    }`;

    function compile(type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        return s;
    }
    function program(fs) {
        const p = gl.createProgram();
        gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
        gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
        gl.bindAttribLocation(p, 0, 'a_pos');
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
        const u = {};
        const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
        for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name] = gl.getUniformLocation(p, name); }
        return { p, u };
    }

    let bgProg, glassProg;
    try { bgProg = program(FS_BG); glassProg = program(FS_GLASS); }
    catch (e) { console.warn('[liquid-glass] shader error, CSS fallback', e); return; }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // ---------- 背景：自己画，不用 html2canvas ----------
    const bgCanvas = document.createElement('canvas');
    const bgCtx = bgCanvas.getContext('2d');
    const imgCache = new Map();
    function loadImg(url) {
        let e = imgCache.get(url);
        if (!e) {
            e = { img: new Image(), ready: false };
            e.img.onload = () => { e.ready = true; dirty = true; };
            e.img.src = url;
            imgCache.set(url, e);
        }
        return e.ready ? e.img : null;
    }
    function drawBackground(W, H, dpr) {
        bgCanvas.width = W; bgCanvas.height = H;
        const c = bgCtx;
        const cs = getComputedStyle(document.body);
        c.fillStyle = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : '#050810';
        c.fillRect(0, 0, W, H);
        const bi = cs.backgroundImage || '';
        const m = bi.match(/url\(["']?(.*?)["']?\)/);
        if (m) {
            const img = loadImg(m[1]);
            if (img) { // background-size: cover; position: center
                const s = Math.max(W / img.naturalWidth, H / img.naturalHeight);
                const w = img.naturalWidth * s, h = img.naturalHeight * s;
                c.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
            }
        } else {
            // --default-bg: radial-gradient(circle at 50% 20%, #102040 0%, #03050a 100%)，farthest-corner
            const cx = W * 0.5, cy = H * 0.2;
            const rr = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy));
            const g = c.createRadialGradient(cx, cy, 0, cx, cy, rr);
            g.addColorStop(0, '#102040'); g.addColorStop(1, '#03050a');
            c.fillStyle = g; c.fillRect(0, 0, W, H);
        }
        // 对局回合色（#game-bg）
        const gb = document.getElementById('game-bg');
        if (gb && gameBgVisible(gb)) {
            c.fillStyle = 'rgb(6,14,36)'; c.fillRect(0, 0, W, H);
            const col = getComputedStyle(gb.querySelector('i')).backgroundColor;
            const g = c.createLinearGradient(0, 0, 0, H);
            g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
            c.globalAlpha = 0.35; c.fillStyle = g; c.fillRect(0, 0, W, H); c.globalAlpha = 1;
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bgCanvas);
    }
    function gameBgVisible(gb) {
        // 与 CSS 规则一致：对局中且没有自定义背景
        return !!document.querySelector('#view-game.active') && !document.body.classList.contains('custom-bg');
    }

    // ---------- 挂载 ----------
    canvas.id = 'lg-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:-2;pointer-events:none;display:block;';
    function mount() {
        document.body.prepend(canvas);
        document.documentElement.classList.add('lg-glass');
        requestAnimationFrame(frame);
    }

    let dirty = true, lastBgKey = '', lastRectKey = '';
    canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        document.documentElement.classList.remove('lg-glass'); // 上下文丢了就退回 CSS 毛玻璃
        canvas.remove();
        stopped = true;
    });
    let stopped = false;

    function collectRects(dpr) {
        const out = [];
        const els = document.querySelectorAll('.glass-panel, .glass-btn');
        for (const el of els) {
            if (out.length >= MAX_GLASS) break;
            if (el.checkVisibility ? !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : !el.getClientRects().length) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
            const rad = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, r.width / 2, r.height / 2);
            out.push([r.left * dpr, r.top * dpr, r.width * dpr, r.height * dpr, rad * dpr]);
        }
        return out;
    }

    function frame() {
        if (stopped) return;
        try {
            const dpr = Math.min(devicePixelRatio || 1, 2);
            const W = Math.max(1, Math.round(innerWidth * dpr)), H = Math.max(1, Math.round(innerHeight * dpr));
            const cs = getComputedStyle(document.body);
            const gb = document.getElementById('game-bg');
            const tintCol = gb && gameBgVisible(gb) ? getComputedStyle(gb.querySelector('i')).backgroundColor : '';
            const bgKey = [W, H, cs.backgroundImage, cs.backgroundColor, tintCol, imgCache.size].join('|');
            if (bgKey !== lastBgKey || dirty) {
                if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
                drawBackground(W, H, dpr);
                lastBgKey = bgKey; dirty = false; lastRectKey = '';
            }
            const rects = collectRects(dpr);
            const rectKey = rects.map(r => r.map(v => v.toFixed(1)).join(',')).join(';');
            if (rectKey !== lastRectKey) {
                render(W, H, rects);
                lastRectKey = rectKey;
            }
        } catch (e) {
            console.warn('[liquid-glass] error, CSS fallback', e);
            document.documentElement.classList.remove('lg-glass');
            canvas.remove();
            stopped = true;
            return;
        }
        requestAnimationFrame(frame);
    }

    function render(W, H, rects) {
        gl.viewport(0, 0, W, H);
        gl.bindVertexArray(vao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);

        gl.disable(gl.BLEND);
        gl.useProgram(bgProg.p);
        gl.uniform1i(bgProg.u.u_image, 0);
        gl.uniform2f(bgProg.u.u_canvas, W, H);
        gl.uniform4f(bgProg.u.u_rect, 0, 0, W, H);
        gl.drawArrays(gl.TRIANGLES, 0, 6);

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        const u = glassProg.u;
        gl.useProgram(glassProg.p);
        gl.uniform1i(u.u_image, 0);
        gl.uniform2f(u.u_canvas, W, H);
        gl.uniform1f(u.u_blurRadius, P.blurRadius);
        gl.uniform1f(u.u_warp, P.warp);
        gl.uniform1f(u.u_tintOpacity, P.tintOpacity);
        gl.uniform1f(u.u_edgeIntensity, P.edgeIntensity);
        gl.uniform1f(u.u_rimIntensity, P.rimIntensity);
        gl.uniform1f(u.u_baseIntensity, P.baseIntensity);
        gl.uniform1f(u.u_edgeDistance, P.edgeDistance);
        gl.uniform1f(u.u_rimDistance, P.rimDistance);
        gl.uniform1f(u.u_baseDistance, P.baseDistance);
        gl.uniform1f(u.u_cornerBoost, P.cornerBoost);
        gl.uniform1f(u.u_rippleEffect, P.rippleEffect);
        for (const [x, y, w, h, rad] of rects) {
            gl.uniform4f(u.u_rect, x, y, w, h);
            gl.uniform1f(u.u_borderRadius, rad);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }
    }

    if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
