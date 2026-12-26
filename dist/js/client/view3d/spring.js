/** A two-way spring: pushed, it swings out quickly, comes back and settles within about a third of a second. For everything that recoils. */
const RATE = 30, DAMPING = 0.6, STEP = 1 / 240;
export class Spring {
    limit;
    x = 0;
    y = 0;
    vx = 0;
    vy = 0;
    constructor(limit) {
        this.limit = limit;
    }
    /** `peak`: about how far this push alone swings it out. */
    push(dx, dy, peak) { const v = peak * RATE * 2.05; this.vx += dx * v; this.vy += dy * v; }
    step(dt) {
        if (this.still)
            return;
        for (let left = Math.min(dt, 0.25); left > 1e-9; left -= STEP) {
            const h = Math.min(STEP, left);
            this.vx += (-RATE * RATE * this.x - 2 * DAMPING * RATE * this.vx) * h;
            this.vy += (-RATE * RATE * this.y - 2 * DAMPING * RATE * this.vy) * h;
            this.x += this.vx * h;
            this.y += this.vy * h;
            const d = Math.hypot(this.x, this.y);
            if (d > this.limit) {
                this.x *= this.limit / d;
                this.y *= this.limit / d;
                this.vx *= 0.5;
                this.vy *= 0.5;
            } // many hits at once add up to a firm push, not to a fall
        }
        if (Math.hypot(this.x, this.y) < 1e-5 && Math.hypot(this.vx, this.vy) < 1e-4)
            this.clear();
    }
    get still() { return this.x === 0 && this.y === 0 && this.vx === 0 && this.vy === 0; }
    clear() { this.x = this.y = this.vx = this.vy = 0; }
}
//# sourceMappingURL=spring.js.map