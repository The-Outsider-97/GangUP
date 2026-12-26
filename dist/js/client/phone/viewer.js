/** What the phone's screen looks at: 2D or 3D, the chosen camera, the soldier it follows and tilting. All of this stays on the phone. Neither the host nor the other player is told, and
 *  nothing more is asked of the host: the units to choose from are the player's own, which every message holds anyway. */
import { CAMERA_VIEWS, Tail, flatView, parseCamera } from '../cameras.js';
import { load, save } from '../prefs.js';
import { Tilt, TiltSensor, parseTilt } from './tilt.js';
const CAMERA_KEY = 'gangup.phone.camera', LOOK_KEY = 'gangup.phone.look', TILT_KEY = 'gangup.phone.tilt';
const NO_WEBGL = 'This browser gives no WebGL 2, which 3D needs.';
function savedTilt() { try {
    return parseTilt(JSON.parse(load(TILT_KEY) ?? 'null'));
}
catch {
    return parseTilt(null);
} }
export class Viewer {
    map;
    view = parseCamera(load(CAMERA_KEY));
    /** The map, or the 3D picture. First person is always 3D. */
    dimension = load(LOOK_KEY) === '3d' ? '3d' : '2d';
    /** Why 3D, and first person with it, is not offered; empty while it may be. */
    without = '';
    /** What the player may still do about that, as the words of a button: 3D was too slow, or it stopped. */
    again = '';
    first = null;
    tail = new Tail();
    tilt = new Tilt();
    sensor = new TiltSensor(this.tilt);
    /** The buttons have to be drawn anew. */
    onChange = () => { };
    onNote = () => { };
    loading = false;
    patient = false; // the player wants 3D although it is slow
    canvas;
    walls = [];
    round = 0; // which match: what was loaded for an older one is thrown away
    soldiers = [];
    last = null;
    constructor(map, canvas) {
        this.map = map;
        this.canvas = canvas;
        this.tilt.settings = savedTilt();
        this.sensor.onState = () => this.onChange();
        this.map.camera.set(this.view);
        try {
            if (!document.createElement('canvas').getContext('webgl2'))
                this.without = NO_WEBGL;
        }
        catch {
            this.without = NO_WEBGL;
        }
        if (this.without && this.view === 'first')
            this.view = 'follow';
    }
    // ------------------------------------------------------------------ a match
    begin() {
        this.round++;
        this.close();
        this.walls = [];
        this.soldiers = [];
        this.last = null;
        this.tail.home();
        this.map.camera.set(this.view);
        this.map.camera.cut();
        if (this.wants3d)
            void this.open();
    }
    end() { this.round++; this.close(); this.sensor.stop(); }
    addWalls(v) { this.walls.push(...v); this.first?.addWalls(v); }
    happen(v, now) { this.first?.happen(v, now); }
    // ------------------------------------------------------------------ choosing
    get wants3d() { return !this.without && (this.dimension === '3d' || this.view === 'first'); }
    /** 3D is on the screen, not only chosen: it takes a moment to load. */
    get in3d() { return this.wants3d && this.first !== null; }
    /** 2D or 3D in the same camera. Out of first person, 2D goes to following. */
    show(d, remember = true) {
        if (d === '3d' && this.without)
            return;
        const was = this.in3d;
        this.dimension = d;
        if (remember)
            save(LOOK_KEY, d);
        if (d === '2d' && this.view === 'first') {
            this.view = 'follow';
            if (remember)
                save(CAMERA_KEY, this.view);
        }
        this.picture(was);
    }
    toggle3D() { this.show(this.wants3d ? '2d' : '3d'); }
    /** What the button offers: the other one. */
    get other() { return this.wants3d ? '2D' : '3D'; }
    /** 3D after all, although it was too slow or stopped. */
    retry() { if (!this.again)
        return; this.patient ||= this.again === 'Use 3D anyway'; this.again = this.without = ''; this.show('3d'); }
    get options() { return this.without ? CAMERA_VIEWS.filter((v) => v !== 'first') : CAMERA_VIEWS; }
    choose(v, remember = true) {
        if (!this.options.includes(v))
            return;
        const was = this.in3d;
        this.view = v;
        if (remember)
            save(CAMERA_KEY, v);
        if (v === 'global')
            this.tail.home(); // the whole arena follows nobody
        this.picture(was);
    }
    /** After a choice: put the right picture on the screen. `was`: 3D was there before. */
    picture(was) {
        const v = this.view;
        this.map.camera.set(flatView(v)); // also under 3D: it is what one sees while that loads
        if (v !== 'first')
            this.sensor.stop();
        if (!this.wants3d) {
            if (was) {
                this.map.camera.leave();
                this.canvas.classList.add('hidden');
            }
        }
        else if (!this.first)
            void this.open();
        else if (!was)
            this.enter();
        else {
            const c = this.first.camera;
            if (c.mode === v)
                c.centre();
            else
                c.go(v);
            this.sense();
        }
        this.onChange();
    }
    unit() { const own = this.last?.own ?? []; return own.find((u) => u[0] === this.tail.soldier) ?? own.find((u) => u[1]) ?? null; }
    enter() {
        this.canvas.classList.remove('hidden');
        const u = this.unit();
        if (u)
            this.first?.arrive({ x: u[2], y: u[3], theta: u[4] }, this.view);
        this.sense();
    }
    sense() {
        // a sensor that was allowed before may start again by itself; one that has to ask waits for a tap
        if (this.view === 'first' && this.sensor.state !== 'on' && this.tilt.settings.on && !this.sensor.hopeless && !('requestPermission' in DeviceOrientationEvent))
            void this.sensor.start();
    }
    async open() {
        if (this.loading)
            return;
        this.loading = true;
        const round = this.round;
        this.onChange();
        try {
            const { FirstPerson: Made } = await import('./first.js'), old = this.canvas, fresh = old.cloneNode(false); // a canvas keeps its first WebGL for life
            old.replaceWith(fresh);
            this.canvas = fresh;
            const f = await Made.open(fresh, this.map.side, this.map.zone, this.map.supply);
            if (round !== this.round || !this.wants3d) {
                f.dispose();
                if (round !== this.round && this.wants3d) {
                    this.loading = false;
                    void this.open();
                }
                return;
            }
            f.addWalls(this.walls);
            f.onSlow = (n) => { if (!this.patient)
                this.fail(`3D is switched off: this phone draws only ${n} pictures a second there, and below 30 it is no longer smooth.`, 'Use 3D anyway'); };
            this.first = f;
            this.enter();
        }
        catch (e) {
            if (round === this.round)
                this.fail(`3D is not possible here: ${e?.message ?? e}.`);
        }
        finally {
            this.loading = false;
            this.onChange();
        }
    }
    get waiting() { return this.loading; }
    /** 3D cannot be had: say why, take it off the list, and go on with the map. What the player chose is kept for the next time the page is opened. */
    fail(why, again = 'Try 3D again') {
        this.show('2d', false);
        this.without = why;
        this.again = again;
        this.close();
        this.onNote(why, 'warn');
        this.onChange();
    }
    close() { this.first?.dispose(); this.first = null; this.canvas.classList.add('hidden'); }
    // ------------------------------------------------------------------ following a soldier
    /** Which one it is, from 1. */
    get place() { const s = this.tail.soldier; return s === null ? null : { at: this.soldiers.indexOf(s) + 1, of: this.soldiers.length }; }
    follow(h) {
        if (!this.tail.follow(this.soldiers, h))
            return false;
        if (this.view === 'global')
            this.choose('follow');
        this.moved();
        return true;
    }
    step(by) { if (this.tail.step(this.soldiers, by))
        this.moved(); }
    home() { if (this.tail.home())
        this.moved();
    else
        this.map.camera.back(); }
    moved() { this.map.camera.back(); this.map.camera.glide(); this.first?.camera.glide(); this.onChange(); }
    // ------------------------------------------------------------------ looking around
    look(dx, dy, zoom, cx, cy) {
        if (!this.in3d) {
            this.map.look(dx, dy, zoom, cx, cy);
            return;
        }
        this.first.look(dx, dy, zoom);
    }
    /** Look straight ahead again; with the phone held as it is now. */
    centre() { this.first?.camera.centre(); this.tilt.centre(); }
    get aside() { return this.in3d && (this.first.aside || this.sensor.state === 'on'); }
    setTilt(t) {
        this.tilt.settings = parseTilt({ ...this.tilt.settings, ...t });
        save(TILT_KEY, JSON.stringify(this.tilt.settings));
        if (t.on === true)
            void this.sensor.start();
        else if (t.on === false)
            this.sensor.stop();
        this.onChange();
    }
    // ------------------------------------------------------------------ the picture, and where a finger is on it
    draw(now, dt, v) {
        this.last = v;
        this.soldiers = v.own.filter((u) => !u[1]).map((u) => u[0]).sort((a, b) => a - b);
        if (this.tail.lost(this.soldiers)) {
            this.onNote('The soldier you followed has fallen', 'warn');
            this.moved();
        }
        const f = this.in3d ? this.first : null, u = this.unit();
        if (!f || !u) {
            this.map.draw(now, dt, v.own, v.seen, v.state, this.tail.soldier);
            return;
        }
        if (f.lost) {
            this.fail('3D stopped: the phone\'s graphics gave up.');
            return;
        }
        Object.assign(f.camera.tilted, this.sensor.state === 'on' ? this.tilt.look(dt) : { yaw: 0, down: 0 });
        f.going = this.map.going;
        const [w, h] = this.map.size2d;
        f.draw(this.map.clear(), w, h, this.map.density, dt, now, v, u[0], this.map.top);
        this.map.pain(now);
        this.map.drawBox();
    }
    toWorld(px, py) { return this.in3d ? this.first.toWorld(px, py) : this.map.toWorld(px, py); }
    toScreen(x, y) { return this.in3d ? this.first.toScreen(x, y) : this.map.toScreen(x, y); }
    get reach() { return this.in3d ? this.first.reach : this.map.reach; }
}
//# sourceMappingURL=viewer.js.map