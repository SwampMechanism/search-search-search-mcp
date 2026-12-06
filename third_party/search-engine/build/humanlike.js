const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(rand(a, b + 1));
// 2-layer randomization: per-call BehaviorParams ranges + per-action rand()
// inside them, so cadence shifts call-to-call and defeats fingerprint locking.
export function generateBehaviorParams() {
    return {
        mouse: {
            steps: [randInt(15, 25), randInt(35, 50)],
            speed: rand(1.0, 2.0),
            overshoot: rand(0.05, 0.15),
        },
        // Human search-box typing runs ~80-200ms/char.
        typing: {
            delay: [randInt(70, 110), randInt(150, 220)],
        },
        delays: {
            afterSearch: [randInt(40, 70), randInt(100, 140)],
            betweenActions: [randInt(60, 110), randInt(140, 200)],
        },
    };
}
function weightedChoice(weights) {
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (const [key, w] of Object.entries(weights)) {
        r -= w;
        if (r <= 0)
            return key;
    }
    return Object.keys(weights)[0];
}
// Avoid first 6 results (where ads/maps usually sit).
function pickSafeTarget(results) {
    if (results.length === 0)
        return null;
    const safeStart = Math.min(6, results.length - 1);
    const idx = randInt(safeStart, results.length - 1);
    return results[idx];
}
export class HumanlikeBehavior {
    params;
    mode;
    constructor(params, mode = 'off') {
        this.params = params;
        this.mode = mode;
    }
    async typeQuery(page, query) {
        const [minD, maxD] = this.params.typing.delay;
        for (const ch of query) {
            await page.keyboard.type(ch, { delay: rand(minD, maxD) });
            if (Math.random() < 0.08)
                await sleep(rand(200, 600));
        }
    }
    async submitQuery(page) {
        await sleep(rand(300, 1200));
        if (Math.random() < 0.6) {
            const tabCount = randInt(1, 3);
            for (let i = 0; i < tabCount; i++) {
                await page.keyboard.press('Tab');
                await sleep(rand(150, 420));
            }
        }
        await page.keyboard.press('Enter');
    }
    async visitRandomResults(page, n) {
        if (n <= 0)
            return;
        try {
            await page.waitForSelector('a[href^="http"] h3', { timeout: 10_000 });
        }
        catch {
            return;
        }
        await sleep(rand(800, 2000));
        for (let i = 0; i < n; i++) {
            const links = page.locator('a[href^="http"]:has(h3)');
            const count = await links.count().catch(() => 0);
            if (count === 0)
                break;
            // top-results bias: squared random concentrates idx near 0
            const cap = Math.min(9, count - 1);
            const idx = Math.floor(Math.random() ** 2 * (cap + 1));
            const link = links.nth(idx);
            try {
                await link.scrollIntoViewIfNeeded({ timeout: 3000 });
            }
            catch { }
            await sleep(rand(400, 1200));
            try {
                await link.hover({ timeout: 3000 });
            }
            catch { }
            await sleep(rand(300, 900));
            try {
                await Promise.all([
                    page.waitForLoadState('domcontentloaded', { timeout: 12_000 }).catch(() => { }),
                    link.click({ timeout: 5000 }),
                ]);
            }
            catch {
                continue;
            }
            await this.readPage(page);
            await sleep(rand(400, 1200));
            try {
                await page.goBack({ timeout: 10_000, waitUntil: 'domcontentloaded' });
            }
            catch { }
            await sleep(rand(800, 2200));
        }
    }
    async readPage(page) {
        const dwellMs = randInt(4_000, 12_000);
        const end = Date.now() + dwellMs;
        await sleep(rand(500, 1500));
        while (Date.now() < end) {
            const r = Math.random();
            if (r < 0.7) {
                await page.mouse.wheel(0, randInt(120, 520)).catch(() => { });
            }
            else if (r < 0.9) {
                await page.mouse.wheel(0, -randInt(80, 240)).catch(() => { });
            }
            else {
                await page.mouse.move(rand(100, 900), rand(100, 600)).catch(() => { });
            }
            await sleep(rand(700, 2400));
        }
    }
    async waitAfterSearch() {
        if (this.mode === 'off') {
            await sleep(rand(50, 110));
            return;
        }
        const [minD, maxD] = this.params.delays.afterSearch;
        await sleep(rand(minD, maxD));
    }
    async waitBetweenActions() {
        if (this.mode === 'off')
            return;
        const [minD, maxD] = this.params.delays.betweenActions;
        await sleep(rand(minD, maxD));
    }
    async simulateBrowsing(page, resultBBoxes) {
        if (this.mode === 'off')
            return;
        const session = this.planSession(resultBBoxes);
        if (this.mode === 'background') {
            this.executeSession(page, session).catch(() => { });
        }
        else {
            await this.executeSession(page, session);
        }
    }
    planSession(resultBBoxes) {
        const actions = [];
        const sessionLength = randInt(2, 6);
        for (let i = 0; i < sessionLength; i++) {
            const actionType = weightedChoice({
                mouse_move: 0.35,
                scroll: 0.20,
                hover: 0.15,
                pause: 0.15,
                sidebar_drag: 0.05,
                tab_blur_focus: 0.05,
                no_action: 0.05,
            });
            const target = pickSafeTarget(resultBBoxes);
            switch (actionType) {
                case 'mouse_move':
                    if (target) {
                        actions.push({
                            type: 'mouse_move',
                            target,
                            style: weightedChoice({
                                bezier: 0.25,
                                random_walk: 0.30,
                                jitter_line: 0.25,
                                overshoot: 0.20,
                            }),
                        });
                    }
                    break;
                case 'scroll':
                    actions.push({
                        type: 'scroll',
                        direction: Math.random() < 0.7 ? 'down' : 'up',
                        amountPx: randInt(150, 500),
                        prePauseMs: [90, 600],
                    });
                    break;
                case 'hover':
                    if (target) {
                        actions.push({ type: 'hover', target, durationMs: [200, 800] });
                    }
                    break;
                case 'pause':
                    actions.push({ type: 'pause', durationMs: [90, 600] });
                    break;
                case 'sidebar_drag':
                    actions.push({ type: 'sidebar_drag', distancePx: randInt(20, 100) });
                    break;
                case 'tab_blur_focus':
                    actions.push({ type: 'tab_blur_focus' });
                    break;
                case 'no_action':
                    actions.push({ type: 'no_action' });
                    break;
            }
            if (Math.random() < 0.3) {
                actions.push({ type: 'pause', durationMs: [90, 600] });
            }
        }
        return actions;
    }
    async executeSession(page, actions) {
        for (const action of actions) {
            try {
                await this.executeAction(page, action);
            }
            catch {
                // single-action failure must not break the session
            }
        }
    }
    async executeAction(page, action) {
        switch (action.type) {
            case 'mouse_move':
                await this.mouseMoveTo(page, action.target, action.style);
                break;
            case 'scroll':
                await sleep(rand(action.prePauseMs[0], action.prePauseMs[1]));
                const dy = action.direction === 'down' ? action.amountPx : -action.amountPx;
                await page.mouse.wheel(0, dy);
                break;
            case 'hover':
                await this.mouseMoveTo(page, action.target, 'jitter_line');
                await sleep(rand(action.durationMs[0], action.durationMs[1]));
                break;
            case 'pause':
                await sleep(rand(action.durationMs[0], action.durationMs[1]));
                break;
            case 'sidebar_drag':
                try {
                    const viewport = page.viewportSize();
                    if (viewport) {
                        const x = viewport.width - 10;
                        const startY = viewport.height / 2;
                        await page.mouse.move(x, startY);
                        await page.mouse.down();
                        await page.mouse.move(x, startY + action.distancePx, { steps: 10 });
                        await page.mouse.up();
                    }
                }
                catch { /* mouse api unavailable */ }
                break;
            case 'tab_blur_focus':
                await page.evaluate(() => {
                    window.dispatchEvent(new Event('blur'));
                    setTimeout(() => window.dispatchEvent(new Event('focus')), 100);
                });
                break;
            case 'no_action':
                break;
        }
    }
    async mouseMoveTo(page, target, style) {
        const tx = target.x + target.w / 2 + rand(-20, 20);
        const ty = target.y + target.h / 2 + rand(-10, 10);
        const [minSteps, maxSteps] = this.params.mouse.steps;
        const speed = this.params.mouse.speed;
        const overshootFrac = this.params.mouse.overshoot;
        // per-step delay scaled by speed, kept random so cadence isn't fixed
        const stepDelay = () => sleep(rand(2, 9) / speed);
        switch (style) {
            case 'bezier': {
                const start = { x: rand(50, 800), y: rand(50, 400) };
                const cp1 = { x: start.x + rand(50, 200), y: start.y + rand(50, 200) };
                const cp2 = { x: tx + rand(-50, 50), y: ty + rand(-50, 50) };
                const steps = randInt(minSteps, maxSteps);
                for (let i = 0; i <= steps; i++) {
                    const t = i / steps;
                    const x = (1 - t) ** 3 * start.x + 3 * (1 - t) ** 2 * t * cp1.x +
                        3 * (1 - t) * t ** 2 * cp2.x + t ** 3 * tx;
                    const y = (1 - t) ** 3 * start.y + 3 * (1 - t) ** 2 * t * cp1.y +
                        3 * (1 - t) * t ** 2 * cp2.y + t ** 3 * ty;
                    await page.mouse.move(x, y);
                    await stepDelay();
                }
                break;
            }
            case 'random_walk': {
                const steps = randInt(minSteps, maxSteps);
                let { x, y } = { x: rand(50, 800), y: rand(50, 400) };
                for (let i = 0; i < steps; i++) {
                    const dx = (tx - x) / (steps - i) + rand(-30, 30);
                    const dy = (ty - y) / (steps - i) + rand(-30, 30);
                    x += dx;
                    y += dy;
                    await page.mouse.move(x, y);
                    await stepDelay();
                }
                break;
            }
            case 'jitter_line': {
                const steps = randInt(minSteps, maxSteps);
                const startX = rand(50, 400);
                const startY = rand(50, 300);
                for (let i = 0; i <= steps; i++) {
                    const t = i / steps;
                    const x = startX + (tx - startX) * t + rand(-5, 5);
                    const y = startY + (ty - startY) * t + rand(-5, 5);
                    await page.mouse.move(x, y);
                    await stepDelay();
                }
                break;
            }
            case 'overshoot': {
                const steps = randInt(minSteps, maxSteps);
                const startX = rand(50, 400);
                const startY = rand(50, 300);
                // overshoot past the target along travel direction, then settle back
                const dist = Math.hypot(tx - startX, ty - startY) || 1;
                const over = dist * overshootFrac * rand(0.7, 1.3);
                const overshootX = tx + ((tx - startX) / dist) * over;
                const overshootY = ty + ((ty - startY) / dist) * over;
                for (let i = 0; i <= steps / 2; i++) {
                    const t = i / (steps / 2);
                    await page.mouse.move(startX + (overshootX - startX) * t, startY + (overshootY - startY) * t);
                    await stepDelay();
                }
                for (let i = 0; i <= steps / 2; i++) {
                    const t = i / (steps / 2);
                    await page.mouse.move(overshootX + (tx - overshootX) * t, overshootY + (ty - overshootY) * t);
                    await stepDelay();
                }
                break;
            }
        }
    }
}
