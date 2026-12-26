/** Draws a `FrameData` with WebGL 2, no library. Two passes: first the light map (a picture of the ground from above, holding how much lamp light arrives and from which side,
 *  and beside it the light of shots), then the arena, where every surface looks its light up at its own place. So the cost of light does not depend on how many surfaces there are,
 *  and light stops at cover exactly where sight does. */
import { ARENA } from '../../engine/constants.js';
import { litOutline } from '../lighting.js';
import { SHOT_HEIGHT } from './aim.js';
import { LAMP } from './lightfield.js';
import { STRIDE } from './models.js';
import { QUALITY } from './quality.js';
import { toWorld3 } from './space.js';
const BONES = 16; // the unit itself and up to 15 moving parts
const ROW = BONES * 3 + 2; // texels per instance: three rows of each matrix, then team colour and state
const TEAM_COLOUR = [[0.02, 0.30, 0.075], [0.42, 0.012, 0.014]]; // linear: Green, Red
const GLOW_COLOUR = [[1.0, 0.66, 0.30], [0.22, 0.60, 1.0]]; // warm shot, blue shield
const LIGHT_VS = `#version 300 es
layout(location=0) in vec2 aAt; layout(location=1) in vec4 aLamp; layout(location=2) in vec3 aColour;
out vec2 vAt; flat out vec4 vLamp; flat out vec3 vColour;
void main(){ vAt=aAt; vLamp=aLamp; vColour=aColour; gl_Position=vec4(aAt.x/${ARENA.width}.0*2.0-1.0, 1.0-aAt.y/${ARENA.height}.0*2.0, 0.0, 1.0); }`;
// aLamp: x, y, range, power. rg = side the light comes from (3D axes) x strength, b = the round glow by the unit itself, a = strength
const LIGHT_FS = `#version 300 es
precision highp float; in vec2 vAt; flat in vec4 vLamp; flat in vec3 vColour; out vec4 o;
void main(){ vec2 d=vLamp.xy-vAt; float r=length(d);
  if (vColour.x < 0.0) { float k=clamp(1.0-r/vLamp.z,0.0,1.0); o=vec4(0.0,0.0,vLamp.w*k*k,0.0); return; }
  float k=clamp((vLamp.z-r)/(vLamp.z-${(LAMP.edge * LAMP.minion.range).toFixed(3)}),0.0,1.0);
  float i=vLamp.w/(1.0+(r/${LAMP.reach.toFixed(1)})*(r/${LAMP.reach.toFixed(1)}))*k*k*(3.0-2.0*k);
  vec2 n=d/max(r,0.35); o=vec4(vec2(n.x,-n.y)*i,0.0,i); }`;
const GLOW_FS = `#version 300 es
precision highp float; in vec2 vAt; flat in vec4 vLamp; flat in vec3 vColour; out vec4 o;
void main(){ float k=clamp(1.0-length(vLamp.xy-vAt)/vLamp.z,0.0,1.0); o=vec4(vColour*vLamp.w*k*k*(3.0-2.0*k),1.0); }`;
const lookup = (soft, step) => `
uniform sampler2D uLight, uShots; uniform float uNight;
vec2 mapAt(vec2 w){ return vec2(w.x/${ARENA.width}.0+0.5, w.y/${ARENA.height}.0+0.5); }
vec4 soft(vec2 at){ ${soft ? '' : `vec2 e=vec2(${step}/${ARENA.width}.0,${step}/${ARENA.height}.0); return (texture(uLight,at+e)+texture(uLight,at-e)+texture(uLight,at+vec2(e.x,-e.y))+texture(uLight,at-vec2(e.x,-e.y)))*0.25;`} vec2 d=vec2(${step}/${ARENA.width}.0,${step}/${ARENA.height}.0); vec4 c=texture(uLight,at)*0.25; // rounds off the steps of the map and softens the edge of a shadow
  c+=(texture(uLight,at+vec2(d.x,0.0))+texture(uLight,at-vec2(d.x,0.0))+texture(uLight,at+vec2(0.0,d.y))+texture(uLight,at-vec2(0.0,d.y)))*0.125;
  return c+(texture(uLight,at+d)+texture(uLight,at-d)+texture(uLight,at+vec2(d.x,-d.y))+texture(uLight,at-vec2(d.x,-d.y)))*0.0625; }
vec3 lit(vec3 albedo, vec3 p, vec3 n){
  vec2 at=mapAt(p.xy+n.xy*0.22); vec4 l=soft(at); vec3 s=texture(uShots,at).rgb;
  l.xyw/=1.0+l.a*0.75; // many lamps on one spot add up to a lit spot, not to daylight
  float side=max(0.0,dot(n.xy,l.xy)); float up=l.a*max(0.0,n.z)*0.30; float fill=l.a*0.05;
  vec3 lamp=vec3(0.90,0.96,1.0)*(side+up+fill);
  float roof=1.0-smoothstep(1.95,2.1,p.z)*max(0.0,n.z); // the lamps are lower than a container's roof
  lamp*=roof*(1.0-0.16*smoothstep(0.6,2.2,p.z));
  vec3 around=roof*vec3(0.75,0.88,1.0)*l.b*(0.55+0.45*n.z);
  vec3 night=vec3(0.0075,0.0095,0.0135)*uNight*(0.55+0.45*n.z);
  return albedo*(lamp*2.1+around+s*roof*2.4+night);
}
vec3 finish(vec3 c){ c=c*(1.0+c*0.12)/(1.0+c*0.62); return pow(c,vec3(1.0/2.2)); }`;
const MODEL_VS = `#version 300 es
precision highp float; precision highp sampler2D;
layout(location=0) in vec3 aPos; layout(location=1) in uvec2 aKind; layout(location=2) in vec3 aNormal;
uniform mat4 uVP; uniform float uExtent; uniform int uFirst; uniform sampler2D uInstances;
out vec3 vPos; out vec3 vNormal; flat out int vMat; flat out vec4 vTeam; flat out vec4 vState; out vec3 vLocal;
void main(){ int row=uFirst+gl_InstanceID, b=int(aKind.x)*3;
  vec4 r0=texelFetch(uInstances,ivec2(b,row),0), r1=texelFetch(uInstances,ivec2(b+1,row),0), r2=texelFetch(uInstances,ivec2(b+2,row),0);
  vec4 p=vec4(aPos*uExtent,1.0); vLocal=p.xyz; vPos=vec3(dot(r0,p),dot(r1,p),dot(r2,p));
  vNormal=vec3(dot(r0.xyz,aNormal),dot(r1.xyz,aNormal),dot(r2.xyz,aNormal)); vMat=int(aKind.y);
  vTeam=texelFetch(uInstances,ivec2(${BONES * 3},row),0); vState=texelFetch(uInstances,ivec2(${BONES * 3 + 1},row),0);
  gl_Position=uVP*vec4(vPos,1.0); }`;
const modelFs = (soft, step) => `#version 300 es
precision highp float; precision highp sampler2D;
in vec3 vPos; in vec3 vNormal; flat in int vMat; flat in vec4 vTeam; flat in vec4 vState; in vec3 vLocal; out vec4 o;
uniform vec4 uColour[32]; uniform vec3 uEmissive[32]; uniform int uTeamMat; uniform vec3 uEye;${lookup(soft, step)}
float grit(vec3 p){ vec3 i=floor(p); return fract(sin(dot(i,vec3(12.9898,78.233,37.719)))*43758.5453); }
void main(){ vec3 n=normalize(vNormal); vec4 m=uColour[vMat]; vec3 albedo=vMat==uTeamMat && vTeam.a>0.0 ? vTeam.rgb : m.rgb;
  albedo*=mix(1.0, 0.18+0.55*grit(vLocal*22.0), vState.w); // soot of the damage taken
  vec3 c=lit(albedo,vPos,n); vec3 v=normalize(uEye-vPos); float a=m.a*vState.x; vec3 e=uEmissive[vMat];
  if (m.a<1.0) { a=(0.10+0.55*pow(1.0-abs(dot(n,v)),2.0))*vState.y; e*=1.6; if (a<0.01) discard; }
  c+=e*(m.a<1.0?1.0:1.35)*vState.x; c=mix(c,vec3(1.0,0.16,0.10),vState.z*0.55);
  o=vec4(finish(c),a); }`;
const GROUND_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNormal; uniform mat4 uVP; out vec3 vPos; out vec3 vNormal;
void main(){ vPos=aPos; vNormal=aNormal; gl_Position=uVP*vec4(aPos,1.0); }`;
const groundFs = (soft, step) => `#version 300 es
precision highp float; in vec3 vPos; in vec3 vNormal; out vec4 o; uniform vec4 uZones[2];${lookup(soft, step)}
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
float line(float x,float every,float w){ float d=abs(fract(x/every+0.5)-0.5)*every; float a=fwidth(x); return 1.0-smoothstep(w,w+a*1.5,d); }
void main(){ vec3 n=normalize(vNormal); vec3 base=vec3(0.075,0.082,0.092);
  if (n.z>0.5 && vPos.z<0.01) {
    vec2 p=vPos.xy; float wear=noise(p*0.35)*0.5+noise(p*1.7)*0.3+noise(p*9.0)*0.2; base*=0.72+0.56*wear;
    base*=0.93+0.14*hash(floor(p/5.0));
    float seam=max(line(p.x,5.0,0.025),line(p.y,5.0,0.025)); base*=1.0-0.62*seam;
    for (int i=0;i<2;i++) { vec4 z=uZones[i]; vec2 q=max(z.xy-p,p-z.zw); float d=max(q.x,q.y); vec3 t=i==0?vec3(0.05,0.34,0.13):vec3(0.42,0.05,0.045);
      if (d<0.0) base=mix(base,t,0.13); base=mix(base,t,(1.0-smoothstep(0.07,0.09+fwidth(d),abs(d)))*0.8); }
  } else base*=0.85+0.3*step(0.5,fract(vPos.z*2.5));
  o=vec4(finish(lit(base,vPos,n)),1.0); }`;
const SPRITE_VS = `#version 300 es
layout(location=0) in vec2 aQ; layout(location=1) in vec4 aAt; layout(location=2) in vec4 aColour; uniform mat4 uVP; uniform vec3 uRight, uUp; out vec2 vQ; out vec4 vColour;
void main(){ vQ=aQ; vColour=aColour; vec3 r=uRight, u=uUp; if (aColour.a<0.0) { r=vec3(1,0,0); u=vec3(0,1,0); }
  gl_Position=uVP*vec4(aAt.xyz+(r*aQ.x+u*aQ.y)*aAt.w,1.0); }`;
const SPRITE_FS = `#version 300 es
precision highp float; in vec2 vQ; in vec4 vColour; out vec4 o; void main(){ float k=max(0.0,1.0-length(vQ)); o=vec4(vColour.rgb,1.0)*k*k*abs(vColour.a); }`;
const LAMP_FLAG = [1, 1, 1], ROUND_FLAG = [-1, 0, 0];
export class Scene {
    canvas;
    pack;
    quality;
    gl;
    programs;
    at = new Map();
    models = new Map();
    lightMap;
    shotMap;
    table;
    tableRows = 0;
    tableData = new Float32Array(0);
    fans;
    sprites;
    ground;
    teamMat;
    obstacles = [];
    lost = false;
    constructor(canvas, pack, quality) {
        this.canvas = canvas;
        this.pack = pack;
        this.quality = quality;
        const q = QUALITY[quality], texelsPerMetre = q.light, step = Number((1.35 / q.light).toFixed(4)); // the light is read a little more than one step of its map to every side
        const gl = canvas.getContext('webgl2', { antialias: q.antialias, alpha: false, powerPreference: 'high-performance' });
        if (!gl)
            throw new Error('this browser gives no WebGL 2');
        if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float'))
            throw new Error('this graphics card cannot draw into the light map');
        this.gl = gl;
        canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
        this.programs = { lamp: this.program(LIGHT_VS, LIGHT_FS), glow: this.program(LIGHT_VS, GLOW_FS), model: this.program(MODEL_VS, modelFs(q.soft, step)), ground: this.program(GROUND_VS, groundFs(q.soft, step)), sprite: this.program(SPRITE_VS, SPRITE_FS) };
        this.lightMap = this.target(ARENA.width * texelsPerMetre, ARENA.height * texelsPerMetre);
        this.shotMap = this.target(ARENA.width * 8, ARENA.height * 8);
        for (const name of Object.keys(pack.models))
            this.models.set(name, this.load(name));
        this.teamMat = pack.materials.findIndex((m) => m.name === 'team');
        this.table = gl.createTexture();
        this.fans = this.dynamic([[0, 2, 0], [1, 4, 8], [2, 3, 24]], 36);
        this.sprites = this.dynamic([[1, 4, 0], [2, 4, 16]], 32, true);
        this.ground = this.buildGround();
        gl.useProgram(this.programs.model);
        gl.uniform4fv(this.u(this.programs.model, 'uColour'), new Float32Array(pack.materials.flatMap((m) => [...m.color, m.opacity])));
        gl.uniform3fv(this.u(this.programs.model, 'uEmissive'), new Float32Array(pack.materials.flatMap((m) => m.emissive)));
        gl.uniform1i(this.u(this.programs.model, 'uTeamMat'), this.teamMat);
        const err = gl.getError();
        if (err)
            throw new Error(`WebGL error ${err} while preparing the scene`);
    }
    /** The map to be drawn: its covers (for the light of shots) and its zones. */
    setArena(arena) {
        const gl = this.gl;
        this.obstacles = arena.obstacles;
        gl.useProgram(this.programs.ground);
        gl.uniform4fv(this.u(this.programs.ground, 'uZones'), new Float32Array(arena.zones.flatMap((z) => { const a = toWorld3(z.x0, z.y1), b = toWorld3(z.x1, z.y0); return [a[0], a[1], b[0], b[1]]; })));
    }
    /** Below 1: a coarser picture, for a phone that is too slow for the full one. */
    detail = 1;
    /** Fit the picture to a stage of this many CSS pixels. */
    resize(w, h, density) {
        const q = QUALITY[this.quality].pixels, k = (q < 1 ? q : Math.min(density, q)) * this.detail, W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
        if (this.canvas.width !== W || this.canvas.height !== H) {
            this.canvas.width = W;
            this.canvas.height = H;
        }
    }
    /** Give the graphics memory back. */
    dispose() { this.lost = true; this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
    // ------------------------------------------------------------------ set-up
    program(vs, fs) {
        const gl = this.gl, p = gl.createProgram();
        for (const [type, text] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
            const s = gl.createShader(type);
            gl.shaderSource(s, text);
            gl.compileShader(s);
            if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
                throw new Error(`shader: ${gl.getShaderInfoLog(s)}`);
            gl.attachShader(p, s);
        }
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS))
            throw new Error(`shader: ${gl.getProgramInfoLog(p)}`);
        return p;
    }
    u(p, name) {
        let m = this.at.get(p);
        if (!m)
            this.at.set(p, (m = new Map()));
        if (!m.has(name))
            m.set(name, this.gl.getUniformLocation(p, name));
        return m.get(name) ?? null;
    }
    target(w, h) {
        const gl = this.gl, tex = gl.createTexture(), fbo = gl.createFramebuffer();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
            gl.texParameteri(gl.TEXTURE_2D, k, v);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const marks = gl.createRenderbuffer(); // which teams see a place, for the overlap of both
        gl.bindRenderbuffer(gl.RENDERBUFFER, marks);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, marks);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
            throw new Error('the light map could not be created');
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return { fbo, tex, w, h };
    }
    load(name) {
        const gl = this.gl, d = this.pack.models[name], vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(this.pack.data, d.vertexOffset, d.vertices * STRIDE), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.SHORT, true, STRIDE, 0);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribIPointer(1, 2, gl.UNSIGNED_BYTE, STRIDE, 6);
        gl.enableVertexAttribArray(2);
        gl.vertexAttribPointer(2, 3, gl.BYTE, true, STRIDE, 8);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
        const size = d.wide ? 4 : 2;
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array(this.pack.data, d.indexOffset, d.indices * size), gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        return { vao, type: d.wide ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, size, solid: d.solid, count: d.indices, extent: d.extent, offset: 0 };
    }
    dynamic(attributes, stride, quad = false) {
        const gl = this.gl, vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        if (quad) {
            gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
            gl.enableVertexAttribArray(0);
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
        }
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        for (const [i, n, offset] of attributes) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, offset);
            if (quad)
                gl.vertexAttribDivisor(i, 1);
        }
        gl.bindVertexArray(null);
        return { vao, buffer };
    }
    /** The floor and a low wall around it. */
    buildGround() {
        const gl = this.gl, W = ARENA.width / 2, H = ARENA.height / 2, out = [];
        const quad = (p, n) => { for (const i of [0, 1, 2, 0, 2, 3])
            out.push(...p[i], ...n); };
        quad([[-W, -H, 0], [W, -H, 0], [W, H, 0], [-W, H, 0]], [0, 0, 1]);
        const h = 1.4, t = 0.5;
        for (const [a, b, n] of [[[-W, H], [W, H], [0, -1]], [[W, -H], [-W, -H], [0, 1]], [[-W, -H], [-W, H], [1, 0]], [[W, H], [W, -H], [-1, 0]]]) {
            quad([[...a, 0], [...b, 0], [...b, h], [...a, h]], [...n, 0]);
            const o = (p) => [p[0] - n[0] * t, p[1] - n[1] * t, h];
            quad([[...a, h], [...b, h], o(b), o(a)], [0, 0, 1]);
        }
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(out), gl.STATIC_DRAW);
        for (const i of [0, 1]) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, i * 12);
        }
        gl.bindVertexArray(null);
        return { vao, count: out.length / 6 };
    }
    // ------------------------------------------------------------------ a frame
    draw(f, eye) {
        if (this.lost)
            throw new Error('the graphics card dropped the picture');
        const gl = this.gl;
        this.drawLight(f);
        this.night = f.night;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        gl.clearColor(0.004, 0.005, 0.008, 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.BLEND);
        gl.enable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.depthMask(true);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.lightMap.tex);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.shotMap.tex);
        this.use('ground', eye);
        gl.enable(gl.CULL_FACE); // a wall seen from outside, by a low camera, is not drawn
        gl.bindVertexArray(this.ground.vao);
        gl.drawArrays(gl.TRIANGLES, 0, this.ground.count);
        gl.disable(gl.CULL_FACE);
        this.drawSprites(eye, f.shades.map((s) => { const p = toWorld3(s.x, s.y, 0.012); return [...p, s.r, 0, 0, 0, -0.85]; }), true);
        const order = (i) => (i.front ? 2 : i.opacity < 1 ? 1 : 0);
        const list = [...f.instances].sort((a, b) => order(a) - order(b) || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
        this.upload(list);
        this.use('model', eye);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.table);
        gl.uniform1i(this.u(this.programs.model, 'uInstances'), 2);
        gl.uniform3fv(this.u(this.programs.model, 'uEye'), eye.eye);
        gl.enable(gl.CULL_FACE);
        const groups = [];
        list.forEach((i, row) => {
            const g = groups[groups.length - 1], model = this.models.get(i.model), faded = i.opacity < 1;
            if (!model)
                throw new Error(`the model ${i.model} is missing`);
            if (g && g.model === model && g.faded === faded && !i.front)
                g.n++;
            else
                groups.push({ model, first: row, n: 1, faded, front: !!i.front });
        });
        for (const g of groups)
            if (!g.faded && !g.front)
                this.drawGroup(g, 0, g.model.solid);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
        gl.depthMask(false);
        for (const g of groups)
            if (g.model.count > g.model.solid && !g.front)
                this.drawGroup(g, g.model.solid, g.model.count);
        gl.depthMask(true);
        const faded = groups.filter((g) => g.faded);
        if (faded.length) { // see-through cover: only its nearest surface, or its inside would show as a tangle
            gl.colorMask(false, false, false, false);
            for (const g of faded)
                this.drawGroup(g, 0, g.model.solid);
            gl.colorMask(true, true, true, true);
            gl.depthFunc(gl.LEQUAL);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            for (const g of faded)
                this.drawGroup(g, 0, g.model.solid);
            gl.depthFunc(gl.LESS);
        }
        gl.disable(gl.CULL_FACE);
        this.drawSprites(eye, [
            ...f.glows.map((g) => [...toWorld3(g.x, g.y, SHOT_HEIGHT), 0.16 + g.r * 0.16, ...GLOW_COLOUR[g.tint], Math.min(1, g.a * 3.2)]),
            ...f.lamps.filter((l) => !l.own).map((l) => [...toWorld3(l.x + Math.cos(l.theta) * l.nose, l.y + Math.sin(l.theta) * l.nose, 0.30), 0.22 + 0.30 * l.power, 0.72, 0.88, 1.0, 0.30 + 0.35 * l.power]), // the lamp itself, on the unit's front
        ], false);
        const held = groups.filter((g) => g.front);
        if (held.length) { // the viewer's own weapon: never cut off by a wall it is held against
            gl.clear(gl.DEPTH_BUFFER_BIT);
            gl.useProgram(this.programs.model);
            gl.enable(gl.CULL_FACE);
            gl.disable(gl.BLEND);
            for (const g of held)
                this.drawGroup(g, 0, g.model.solid);
            gl.disable(gl.CULL_FACE);
        }
        gl.bindVertexArray(null);
        gl.disable(gl.BLEND);
        gl.depthMask(true);
    }
    night = 1;
    use(name, eye) {
        const gl = this.gl, p = this.programs[name];
        gl.useProgram(p);
        gl.uniformMatrix4fv(this.u(p, 'uVP'), false, eye.viewProjection);
        gl.uniform1i(this.u(p, 'uLight'), 0);
        gl.uniform1i(this.u(p, 'uShots'), 1);
        gl.uniform1f(this.u(p, 'uNight'), this.night);
    }
    drawGroup(g, from, to) {
        const gl = this.gl, m = g.model;
        gl.uniform1f(this.u(this.programs.model, 'uExtent'), m.extent);
        gl.uniform1i(this.u(this.programs.model, 'uFirst'), g.first);
        gl.bindVertexArray(m.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, to - from, m.type, from * m.size, g.n);
    }
    upload(list) {
        const gl = this.gl, rows = Math.max(1, list.length);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.table);
        if (rows > this.tableRows) {
            this.tableRows = Math.max(64, rows * 2);
            this.tableData = new Float32Array(this.tableRows * ROW * 4);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, ROW, this.tableRows, 0, gl.RGBA, gl.FLOAT, null);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        }
        const t = this.tableData;
        list.forEach((inst, row) => {
            let o = row * ROW * 4;
            for (let b = 0; b < BONES; b++) {
                const m = inst.matrices[b] ?? inst.matrices[0];
                for (let r = 0; r < 3; r++) {
                    t[o++] = m[r];
                    t[o++] = m[4 + r];
                    t[o++] = m[8 + r];
                    t[o++] = m[12 + r];
                }
            }
            const c = inst.team < 0 ? [0, 0, 0, 0] : [...TEAM_COLOUR[inst.team], 1];
            for (const v of [...c, inst.opacity, inst.shield, inst.hurt, inst.damage])
                t[o++] = v;
        });
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW, rows, gl.RGBA, gl.FLOAT, t);
    }
    drawLight(f) {
        const gl = this.gl;
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        this.fanEnd = 0;
        this.open(this.lightMap);
        if (f.overlap) {
            this.markOverlap(f);
            for (const l of f.lamps)
                this.fan(l.x, l.y, l.outline, false, l.range, l.power, LAMP_FLAG);
            this.drawFans(this.programs.lamp);
            gl.disable(gl.STENCIL_TEST);
            this.fanEnd = 0;
        }
        for (const l of f.lamps) {
            if (!f.overlap)
                this.fan(l.x, l.y, l.outline, false, l.range, l.power, LAMP_FLAG);
            const full = l.main ? LAMP.main.power : LAMP.minion.power, r = 1.9 + full * 0.7; // the glow by which the unit's own back can be made out
            this.fan(l.x, l.y, litOutline(this.obstacles, l.x, l.y, r) ?? circle(l.x, l.y, r), true, r, (0.10 + 0.10 * full) * l.back, ROUND_FLAG);
        }
        this.drawFans(this.programs.lamp);
        this.open(this.shotMap);
        if (f.overlap)
            this.markOverlap(f);
        this.fanEnd = 0;
        for (const g of f.glows) {
            const r = g.r * 1.25;
            this.fan(g.x, g.y, litOutline(this.obstacles, g.x, g.y, r) ?? circle(g.x, g.y, r), true, r, g.a, GLOW_COLOUR[g.tint]);
        }
        this.drawFans(this.programs.glow);
        gl.disable(gl.STENCIL_TEST);
    }
    /** From here on only the ground is drawn that units of both teams see: each team marks its own part with a bit of its own. */
    markOverlap(f) {
        const gl = this.gl;
        gl.enable(gl.STENCIL_TEST);
        gl.colorMask(false, false, false, false);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        gl.stencilFunc(gl.ALWAYS, 3, 3);
        for (const team of [0, 1]) {
            this.fanEnd = 0;
            for (const l of f.lamps)
                if (l.team === team)
                    this.fan(l.x, l.y, l.outline, false, l.range, 0, LAMP_FLAG);
            gl.stencilMask(1 << team);
            this.drawFans(this.programs.lamp);
        }
        this.fanEnd = 0;
        gl.stencilMask(0);
        gl.stencilFunc(gl.EQUAL, 3, 3);
        gl.colorMask(true, true, true, true);
    }
    fanData = new Float32Array(9 * 3 * 4096);
    fanEnd = 0;
    /** Triangles from (x, y) to every side of the outline, written straight into the buffer: with a hundred lamps this is most of what the processor does for a picture. */
    fan(x, y, p, closed, range, power, colour) {
        const n = closed ? p.length : p.length - 1;
        if (this.fanEnd + n * 27 > this.fanData.length) {
            const bigger = new Float32Array((this.fanEnd + n * 27) * 2);
            bigger.set(this.fanData);
            this.fanData = bigger;
        }
        const d = this.fanData, [r, g, b] = colour;
        let o = this.fanEnd;
        for (let i = 0; i < n; i++)
            for (let k = 0; k < 3; k++) {
                const v = k === 0 ? null : p[k === 1 || i + 1 < p.length ? i + k - 1 : 0];
                d[o] = v ? v.x : x;
                d[o + 1] = v ? v.y : y;
                d[o + 2] = x;
                d[o + 3] = y;
                d[o + 4] = range;
                d[o + 5] = power;
                d[o + 6] = r;
                d[o + 7] = g;
                d[o + 8] = b;
                o += 9;
            }
        this.fanEnd = o;
    }
    open(t) {
        const gl = this.gl;
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
        gl.viewport(0, 0, t.w, t.h);
        gl.stencilMask(3);
        gl.clearStencil(0);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    }
    drawFans(p) {
        const gl = this.gl;
        if (!this.fanEnd)
            return;
        gl.useProgram(p);
        gl.bindVertexArray(this.fans.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.fans.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this.fanData.subarray(0, this.fanEnd), gl.STREAM_DRAW);
        gl.drawArrays(gl.TRIANGLES, 0, this.fanEnd / 9);
    }
    drawSprites(eye, rows, shade) {
        if (!rows.length)
            return;
        const gl = this.gl, p = this.programs.sprite, m = eye.viewProjection;
        gl.useProgram(p);
        gl.uniformMatrix4fv(this.u(p, 'uVP'), false, m);
        const fx = eye.target[0] - eye.eye[0], fy = eye.target[1] - eye.eye[1], fz = eye.target[2] - eye.eye[2], h = Math.hypot(fx, fy) || 1, l = Math.hypot(h, fz) || 1;
        gl.uniform3f(this.u(p, 'uRight'), fy / h, -fx / h, 0);
        gl.uniform3f(this.u(p, 'uUp'), (-fx * fz) / (h * l), (-fy * fz) / (h * l), h / l);
        gl.enable(gl.BLEND);
        gl.depthMask(false);
        if (shade)
            gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
        else
            gl.blendFunc(gl.ONE, gl.ONE);
        gl.bindVertexArray(this.sprites.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.sprites.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rows.flat()), gl.STREAM_DRAW);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, rows.length);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
    }
}
function circle(x, y, r) {
    return Array.from({ length: 24 }, (_, i) => ({ x: x + Math.cos((i / 24) * Math.PI * 2) * r, y: y + Math.sin((i / 24) * Math.PI * 2) * r }));
}
//# sourceMappingURL=scene.js.map