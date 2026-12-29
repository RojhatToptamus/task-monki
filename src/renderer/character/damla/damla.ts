/**
 * Damla: the bot characters of Task Monki. A body of thick syrup with two dark
 * seeds for eyes. Running tasks are drops that leave the body and come home.
 *
 * Everything is drawn by one fragment shader in one shared WebGL2 context and
 * copied into plain 2D canvases, so the number of bots on a page is not limited
 * by the browser's limit on WebGL contexts. Nothing is drawn between gestures.
 */

export type DamlaKind = 'main' | 'product' | 'reviewer' | 'factory' | 'triage';
export type DamlaState =
  | 'here' | 'listening' | 'thinking' | 'working' | 'asks' | 'done' | 'resting' | 'off';

export const DAMLA_KINDS: readonly DamlaKind[] = ['main', 'product', 'reviewer', 'factory', 'triage'];
export const DAMLA_STATES: readonly DamlaState[] = [
  'here', 'listening', 'thinking', 'working', 'asks', 'done', 'resting', 'off',
];

/** What the character sits on, so that its shadow and its light belong there. */
export interface DamlaPlace {
  /** Color of the surface below, any CSS color. */
  ground: string;
  /**
   * The character sits on the upper edge of a field or card: distance of that
   * edge from the bottom of the canvas in CSS pixels. Without it the ground is
   * an empty page that goes on behind the character.
   */
  edge?: number;
}

export interface DamlaOptions {
  kind: DamlaKind;
  /** Side of the square canvas in CSS pixels. */
  size: number;
  /** false: every state is one still frame. Reduced motion has the same effect. */
  live: boolean;
  place?: DamlaPlace;
}

export interface Damla {
  /** `done` plays once and then returns to `here` by itself. */
  set(state: DamlaState): void;
  /** Number of running tasks. Drops leave or come home until it is reached. */
  setDrops(count: number): void;
  /** A point in viewport pixels (`clientX`, `clientY`). The gaze lets go by itself. */
  lookAt(x: number, y: number): void;
  /** The person's message arrived. */
  nudge(): void;
  /** The mode changed, or the character moved to another surface. */
  setPlace(place: DamlaPlace): void;
  destroy(): void;
}

/** Prerendered stills for a browser without WebGL2. NOTES.md says how to make them again. */
const STILLS_URL = new URL('./damla-stills.webp', import.meta.url).href;
const SHEET = { cell: 256, smallCell: 64 };

// ---------------------------------------------------------------- shader

/** Six drops can be told apart beside the body; three more may be in the air. */
const MAX_SLOTS = 6;
const MAX_FLIGHTS = 3;
const MAX_DROPS = MAX_SLOTS + MAX_FLIGHTS;

const VERTEX = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`;

const HEADER = /* glsl */ `
precision highp float;
out vec4 outColor;
uniform vec2 uResolution;
uniform vec3 uFrame;       // centre x, centre y, half height in world units
uniform float uSmall;      // 1: list size, bigger eyes, less light
uniform vec4 uBody;        // squash, tilt, lift, turn
uniform vec4 uForm;        // a, b, c, d of the outline
uniform vec4 uEyes;        // open left, open right, curve, size
uniform vec4 uGaze;        // x, y, sink, volume of the body
uniform vec4 uFlow;        // slosh, slosh phase, stir, swirl phase
uniform vec3 uTint, uGlow;
uniform vec4 uDrops[${MAX_DROPS}];     // centre, radius
uniform vec2 uDropShape[${MAX_DROPS}]; // height to width, reach of the syrup bridge
uniform int uDropCount;
uniform vec4 uPlace;        // ground color as displayed; 1: it is the edge of a field or card

#define sat(x) clamp(x, 0., 1.)
const vec3 KEY = vec3(-.5169, .6892, .5078);
float pixel; // world size of one rendered pixel

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
// Smooth union: the bridge that surface tension builds between two bodies.
float join(float a, float b, float k) { float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
float cut(float a, float b, float k) { return -join(-a, -b, k); }
float ell(vec3 p, vec3 r) { float a = length(p / r), b = length(p / (r * r)); return a * (a - 1.) / max(b, 1e-4); }
// Capsule with two radii.
float cone(vec3 p, vec3 a, vec3 b, float ra, float rb) {
  vec3 q = p - a, d = b - a; float h = sat(dot(q, d) / dot(d, d)); return length(q - d * h) - mix(ra, rb, h);
}
// Distance to a bent line and the place on it, 0 to 1. After Inigo Quilez.
vec2 bend(vec3 p, vec3 A, vec3 B, vec3 C) {
  vec3 a = B - A, b = A - 2. * B + C, c = a * 2., d = A - p;
  float kk = 1. / max(dot(b, b), 1e-4), kx = kk * dot(a, b), ky = kk * (2. * dot(a, a) + dot(d, b)) / 3., kz = kk * dot(d, a);
  float s = ky - kx * kx, q = kx * (2. * kx * kx - 3. * ky) + kz, h = q * q + 4. * s * s * s;
  if (h >= 0.) {
    h = sqrt(h); vec2 x = (vec2(h, -h) - q) / 2.; vec2 uv = sign(x) * pow(abs(x), vec2(1. / 3.));
    float t = sat(uv.x + uv.y - kx); vec3 w = d + (c + b * t) * t; return vec2(length(w), t);
  }
  float z = sqrt(-s), v = acos(q / (s * z * 2.)) / 3., m = cos(v), n = sin(v) * 1.7320508;
  vec2 t = clamp(vec2(m + m, -n - m) * z - kx, 0., 1.);
  vec3 w0 = d + (c + b * t.x) * t.x, w1 = d + (c + b * t.y) * t.y; float d0 = dot(w0, w0), d1 = dot(w1, w1);
  return d0 < d1 ? vec2(sqrt(d0), t.x) : vec2(sqrt(d1), t.y);
}
float hash(vec3 p) { p = fract(p * .3183099 + vec3(.71, .113, .419)); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

/**
 * The five outlines, in rest space: x to the right, y up from the floor, z to
 * the person. Each gives `form` (distance) and `EYES`: half distance, height,
 * depth and middle of the pair of seeds.
 */
const OUTLINES: readonly string[] = [
  // Main: a heavy bead that touches the floor with little, and a drop that is
  // just about to pinch off. a, b: place of that drop; c: its neck; d: its radius.
  /* glsl */ `
const vec4 EYES = vec4(.245, .80, .50, .06);
float form(vec3 p) {
  float d = ell(p - vec3(-.03, .73, 0.), vec3(1.0, .77, .86));
  d = join(d, ell(p - vec3(.06, 1.10, 0.), vec3(.60, .46, .54)), .42);
  vec3 drop = vec3(uForm.xy, 0.);
  if (uForm.z > .004) d = join(d, cone(p, vec3(.36, 1.30, 0.), drop, .10, uForm.z), .30);
  return join(d, length(p - drop) - uForm.w, .10 + uForm.z);
}`,
  // Product: a drawn-out tip that points. a, b: end of the tip; c: its bend; d: the bead on it.
  /* glsl */ `
const vec4 EYES = vec4(.215, .62, .46, .05);
float form(vec3 p) {
  float d = ell(p - vec3(0., .64, 0.), vec3(.82, .69, .74));
  vec3 end = vec3(uForm.xy, 0.);
  vec2 t = bend(p, vec3(0., .92, 0.), vec3(uForm.z, mix(1.0, uForm.y, .62), .01), end);
  d = join(d, t.x - mix(.36, .045, t.y * (2. - t.y)), .34);
  return join(d, length(p - end) - uForm.w, .09);
}`,
  // Reviewer: two that hold on to each other. a, b, c: place of the small one; d: its radius.
  /* glsl */ `
const vec4 EYES = vec4(.20, .64, .44, -.33);
float form(vec3 p) {
  float d = ell(p - vec3(-.34, .63, 0.), vec3(.74, .66, .68));
  return join(d, ell(p - uForm.xyz, uForm.w * vec3(1.08, .94, 1.)), .24);
}`,
  // Factory: a splash that stands still. a: height of its five arms; b: how far
  // they take turns; c: height of the jet that shoots up in the middle of every
  // real splash; d: how far the arms lean out.
  /* glsl */ `
const vec4 EYES = vec4(.225, .53, .54, .05);
float form(vec3 p) {
  float d = ell(p - vec3(0., .56, 0.), vec3(.88, .61, .78));
  for (int i = 0; i < 5; i++) {
    float turn = float(i) * 1.25664 + .94248; vec2 way = vec2(cos(turn), sin(turn) * .82);
    float top = uForm.x + uForm.y * sin(uFlow.w * 2. + float(i) * 2.513);
    vec3 end = vec3(way.x * uForm.w, top, way.y * uForm.w);
    d = join(d, cone(p, vec3(way.x * .52, .74, way.y * .52), end, .15, .075), .26);
    d = join(d, length(p - end - vec3(0., .03, 0.)) - .13, .10);
  }
  if (uForm.z > .9) {
    d = join(d, cone(p, vec3(0., .85, 0.), vec3(0., uForm.z - .34, 0.), .26, .05), .30);
    d = join(d, length(p - vec3(0., uForm.z, 0.)) - .21, .16);
  }
  return d;
}`,
  // Triage: a wave that travels. a: height of the crest; b: its place from left
  // to right; c: how far it curls over; d: thickness of the low end.
  /* glsl */ `
const vec4 EYES = vec4(.215, .37, .57, -.12);
float form(vec3 p) {
  float d = ell(p - vec3(0., .40, 0.), vec3(1.06, .42 * uForm.w, .76));
  vec2 t = bend(p, vec3(uForm.y - .16, .38, 0.), vec3(uForm.y - .02, uForm.x * 1.12, .01), vec3(uForm.y + uForm.z, uForm.x * .94, 0.));
  return join(d, t.x - mix(.38, .055, t.y * (1.5 - .5 * t.y)), .38);
}`,
];

const BODY = /* glsl */ `
vec3 toRest(vec3 p) {
  p.y -= uBody.z; p.xy = rot(-uBody.y) * p.xy; p.xz = rot(-uBody.w) * p.xz;
  float s = uBody.x; p.y /= s; p.xz *= sqrt(clamp(s, .72, 2.)); p /= uGaze.w;
  p.x += sin(p.y * 3.2 + uFlow.y) * uFlow.x * .10; p.z += cos(p.y * 2.7 + uFlow.y) * uFlow.x * .06;
  return p;
}
float shrink() { return min(uBody.x, 1. / sqrt(clamp(uBody.x, .72, 2.))) * uGaze.w; }

float syrup(vec3 p) {
  vec3 q = toRest(p);
  // The foot is drawn in: the edge of a drop on wax, not of a heap.
  float d = cut(form(q), -q.y, .09) * shrink() * .92;
  for (int i = 0; i < uDropCount; i++) {
    vec4 drop = uDrops[i]; vec3 r = p - drop.xyz; r.y /= uDropShape[i].x;
    d = join(d, (length(r) - drop.w) * min(1., uDropShape[i].x), uDropShape[i].y);
  }
  return d;
}

// Two dark seeds. Open they are drops themselves, closed they are a bent line.
float seeds(vec3 p) {
  float d = 1e9;
  float apart = EYES.x * (1. + .12 * uSmall), size = uEyes.w * (1. + .42 * uSmall);
  for (int i = 0; i < 2; i++) {
    float side = float(i * 2 - 1), open = i == 0 ? uEyes.x : uEyes.y;
    vec3 e = p - vec3(EYES.w + side * apart + uGaze.x * .17, EYES.y + side * .022 + uGaze.y * .13 - uGaze.z * .3, EYES.z - abs(uGaze.x) * .06 - uGaze.z * .3);
    e.xy = rot(-side * .10 - .08) * e.xy;
    e.y += uEyes.z * (min(e.x * e.x, .022) * 5. - .05) * (1. - sat(open) * .9);
    vec3 r = vec3(mix(.125, .088 - .022 * clamp(e.y / .16, -1., 1.), sat(open * 1.4)), max(.158 * open, .032), .055) * size;
    d = min(d, ell(e, r));
  }
  return d;
}
// Air that stayed in the syrup. It rises a little while the syrup is stirred.
float bubbles(vec3 p) {
  float rise = .10 * sin(uFlow.w * .9);
  p -= vec3(EYES.w, 0., 0.);
  float d = length(p - vec3(.50, .42 + rise, .28)) - .040;
  d = min(d, length(p - vec3(.41, .62 - rise * .6, .10)) - .022);
  d = min(d, length(p - vec3(-.50, .36 + rise * .8, .22)) - .028);
  return min(d, length(p - vec3(-.02, .27 + rise * .5, .46)) - .018);
}

vec3 slope(vec3 p, float e) {
  vec2 k = vec2(1., -1.);
  return (k.xyy * syrup(p + k.xyy * e) + k.yyx * syrup(p + k.yyx * e) + k.yxy * syrup(p + k.yxy * e) + k.xxx * syrup(p + k.xxx * e)) / (4. * e);
}
vec3 normal(vec3 p, float e) { return normalize(slope(p, e)); }
vec3 innerNormal(vec3 p) {
  vec2 k = vec2(1., -1.) * .003;
  #define INNER(q) min(seeds(q), bubbles(q))
  return normalize(k.xyy * INNER(p + k.xyy) + k.yyx * INNER(p + k.yyx) + k.yxy * INNER(p + k.yxy) + k.xxx * INNER(p + k.xxx));
}

// The room: one large soft window top left, one strip right, one light behind.
float window(vec3 d, vec3 to, vec2 size, float blur) {
  vec3 u = normalize(cross(vec3(0, 1, 0), to)), v = cross(to, u); float k = dot(d, to); if (k <= .02) return 0.;
  float round = min(size.x, size.y) * .75; vec2 w = vec2(dot(d, u), dot(d, v)) / k, q = abs(w) - size + round;
  float e = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - round; return smoothstep(blur, -blur, e) * (.8 + .35 * w.y / size.y);
}
vec3 room(vec3 d) {
  // Below the horizon the drop mirrors the ground it sits on.
  vec3 ground = mix(vec3(.10, .098, .094), uPlace.rgb * uPlace.rgb, .35);
  vec3 c = mix(ground, vec3(.30, .31, .33), smoothstep(-.3, .65, d.y));
  c += vec3(1., .97, .92) * window(d, normalize(vec3(-.62, .78, .62)), vec2(.42, .30), .06) * 4.8;
  c += vec3(.90, .95, 1.) * window(d, normalize(vec3(.96, .28, .12)), vec2(.10, .75), .06) * 3.0;
  return c + vec3(1., .95, .9) * window(d, normalize(vec3(.1, .55, -.9)), vec2(.8, .16), .08) * 2.2;
}
float fresnel(float c) { return .045 + .955 * pow(1. - c, 5.); }
vec3 tone(vec3 c) { vec3 a = c * (2.5602 * c * .62 + .03), b = c * (2.4786 * c * .62 + .59) + .14; return pow(sat(a / b * 1.06), vec3(1. / 2.2)); }

vec3 shade(vec3 p, vec3 rd) {
  vec3 n = normal(p, .002); float facing = sat(dot(n, -rd));
  vec3 into = refract(rd, n, 1. / 1.30);
  float t = .02, near = 1e9; bool inside = false; vec3 x = p;
  for (int i = 0; i < 40; i++) {
    x = p + into * t; float out_ = -syrup(x); vec3 q = toRest(x); float s = seeds(q) * shrink();
    near = min(near, s); float thing = uSmall > .5 ? s : min(s, bubbles(q) * shrink());
    if (thing < .002) { inside = true; break; }
    if (out_ < 0. || t > 3.) break;
    t += max(min(out_, thing) * .95, .012);
  }
  vec3 back = inside ? -into : -normal(x, .003);

  // Light enters top left and is gathered bottom right, like in every real drop.
  float gather = pow(sat(dot(n, normalize(vec3(.38, -.62, .62)))), 2.2);
  float far = pow(sat(dot(-back, normalize(vec3(.35, -.45, -.80)))), 1.5);
  float low = smoothstep(1.35, .05, p.y - .22 * p.x);
  vec3 behind = vec3(.42) * (.7 + .6 * sat(back.y)) + vec3(1., .97, .9) * (.55 * far + 1.05 * gather + .40 * low);

  // Folds of denser syrup: the ray meets them half way, so they lie deep inside.
  // They are wide and soft; a thin fold below the eyes looks like a mouth.
  vec3 m = toRest(p + into * min(t, .9) * .55); float turn = uFlow.w;
  vec3 w = vec3(m.x, m.y * 1.5, m.z) * 1.5; w.xz = rot(.5 * sin(turn * .5)) * w.xz;
  float fold = noise(w + vec3(turn * .35, 0., turn * .2) + 1.6 * noise(w * .9 + vec3(0., turn * .3, 4.)));
  float veil = smoothstep(.36, .66, fold);
  float depth = t * (1. + uFlow.z * (.80 * veil - .30));

  vec3 c = behind * pow(uTint, vec3(.80 + depth * 1.12)) + uGlow * pow(gather, 2.) * .55 + uTint * .08;
  // The far wall turns the room upside down: a bright bow near the lower edge.
  vec3 leave = refract(into, -back, 1.30); if (dot(leave, leave) < .1) leave = reflect(into, -back);
  if (!inside) c += room(leave) * pow(uTint, vec3(.6 + depth)) * .13;

  if (inside) {
    vec3 q = toRest(x); vec3 s = innerNormal(q); float edge = 1. - sat(dot(s, -into));
    if (seeds(q) < bubbles(q)) c = mix(uTint * uTint * uTint * .02 + .004 + uTint * .16 * edge * edge * edge, c, sat(t * .05));
    else c = mix(c * 1.25, c * .35, smoothstep(.45, .95, edge)) + uGlow * 1.3 * smoothstep(.86, .95, dot(s, normalize(vec3(-.4, .6, .7))));
  } else {
    c *= mix(1., .62, exp(-max(near, 0.) * 16.) * (1. - uSmall));
    // Soft edge of the seeds: a ray that just misses one takes part of its colour.
    c = mix(uTint * uTint * uTint * .02 + .004, c, sat(near / (pixel * 1.1)));
  }
  // At the very rim a real drop mirrors only the room. Here that would draw a grey line around it.
  float f = min(fresnel(facing), .4) * (1. - .6 * uSmall);
  return tone(c * (1. - f) + room(reflect(rd, n)) * f);
}

// What the drop does to the surface below: it keeps light away where it touches,
// and light that went through the syrup lands beside it in the syrup's color.
// Both are measured on the body itself, so they move with it in the same frame.
vec4 surface(vec3 ro, vec3 rd, vec2 uv) {
  // Fades out before the picture ends, on every side: a cut light shows the canvas.
  float inside = smoothstep(.99, .72, abs(uv.x)) * smoothstep(-.99, -.84, uv.y);
  vec3 p;
  if (uPlace.w > .5) { // on the edge of a field or card: the light falls down over its front
    float below = -(uFrame.y + uv.y * uFrame.z); if (below < 0.) return vec4(0.);
    p = vec3(uv.x * uFrame.z, 0., .12 + below * 2.8);
  } else {
    if (rd.y > -.001) return vec4(0.);
    p = ro - rd * ro.y / rd.y;
  }
  if (inside <= 0.) return vec4(0.);

  float held = 0., weight = 1., near = min(uBody.x, 1.);
  for (int i = 0; i < 4; i++) {
    float h = .02 + .11 * float(i);
    float o = sat(1. - syrup(p + vec3(-.10 * h, h, 0.)) / (near * (h * .8 + .05)));
    held += o * o * weight; weight *= .68;
  }
  float through = 0.; // syrup between this place and the light, which comes from above and a little from the left
  for (int i = 0; i < 5; i++) {
    float h = .16 + .24 * float(i);
    through += smoothstep(.26, -.40, syrup(p + vec3(-.58, .78, -.18) * h) / near) * (1. - .13 * float(i));
  }
  float shadow = (1. - exp(-held * .62)) * mix(.42, .30, uPlace.r) * mix(.45, 1., sat(uBody.x)) * inside; // a puddle holds back little
  float light = through * .32 * inside * (1. - .55 * shadow) * (1. - .45 * uSmall);

  // The colour the surface should have, then the smallest cover that turns the
  // given ground into it. So a wrong ground color never shows as a patch.
  vec3 ground = max(uPlace.rgb, .004), tint = pow(uTint, vec3(.45));
  float pale = dot(ground, vec3(.3333));
  vec3 lit = ground * (1. - shadow) * mix(vec3(1.), tint, sat(light * .85) * pale) + pow(uTint, vec3(.8)) * light * light * .80 * (1. - pale);
  vec3 brighter = (lit - ground) / max(1. - ground, .004);
  // A picture cannot hold a colour that is brighter than its cover: some canvases cut it off, and amber turns green.
  float darker = max(1. - lit.r / ground.r, max(1. - lit.g / ground.g, 1. - lit.b / ground.b));
  float cover = sat(max(max(shadow * .6, darker), max(brighter.r, max(brighter.g, brighter.b))));
  return vec4(max(lit - ground * (1. - cover), 0.), cover);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - .5 * uResolution) / (.5 * uResolution.y);
  pixel = 2. * uFrame.z / uResolution.y;
  // A page is seen a little from above. A field is seen from the front, so the body rests on its edge.
  vec3 target = vec3(uFrame.xy, 0.), ro = target + vec3(0., mix(1.15, .30, uPlace.w), 10.);
  vec3 f = normalize(target - ro), r = normalize(cross(f, vec3(0, 1, 0))), u = cross(r, f);
  float far = length(target - ro); vec3 rd = normalize(f * far + (uv.x * r + uv.y * u) * uFrame.z);
  float t = far - 1.25, best = 1e9, at = t; bool hit = false;
  for (int i = 0; i < 64; i++) {
    float d = syrup(ro + rd * t); if (d < best) { best = d; at = t; }
    if (d < .0012) { hit = true; break; }
    t += d; if (t > far + 1.3) break;
  }
  // A ray that misses by less than a pixel covers part of it: smooth outline without multisampling.
  // A flat body reports too short distances. The slope tells by how much.
  float cover = 1.;
  if (!hit) cover = best < pixel * 1.1 ? sat(1. - best / (pixel * 1.1 * max(length(slope(ro + rd * at, .004)), .05))) : 0.;
  vec4 c = surface(ro, rd, uv);
  if (cover > 0.) c = vec4(shade(ro + rd * (hit ? t : at), rd), 1.) * cover + c * (1. - cover);
  outColor = c;
}`;

const fragment = (shape: number) => `#version 300 es${HEADER}${OUTLINES[shape]!}${BODY}`;

// ---------------------------------------------------------------- pose

/**
 * Every value that moves, with its spring: [angular speed, damping].
 * The eyes are fast and the body is slow, so the eyes lead and the body follows.
 */
const SPRINGS = {
  squash: [11, 0.26], tilt: [9, 0.34], lift: [15, 0.6], turn: [8, 0.6], volume: [6, 0.8],
  a: [9, 0.5], b: [10, 0.6], c: [12, 0.75], d: [11, 0.5],
  openL: [22, 0.8], openR: [22, 0.8], curve: [22, 0.8], eye: [20, 0.6], gazeX: [20, 0.7], gazeY: [20, 0.7],
  lid: [60, 1], sink: [6, 0.9],
  slosh: [5, 0.7], stir: [3, 1], swirl: [5, 1],
} as const satisfies Record<string, readonly [number, number]>;
type Channel = keyof typeof SPRINGS;
type Pose = Record<Channel, number>;
const CHANNELS = Object.keys(SPRINGS) as Channel[];

const NEUTRAL: Pose = {
  squash: 1, tilt: 0, lift: 0, turn: 0, volume: 1,
  a: 0, b: 0, c: 0, d: 0,
  openL: 1, openR: 1, curve: 0, eye: 1, gazeX: 0.12, gazeY: 0.05,
  lid: 0, sink: 0,
  slosh: 0, stir: 0.25, swirl: 0,
};

/** The face of a state is the same for all five, so that a state is learned once. */
const FACE: Record<DamlaState, Partial<Pose>> = {
  here: {},
  listening: { eye: 1.09, gazeX: -0.12, gazeY: -0.62 },
  thinking: { openL: 0.95, openR: 0.76, gazeX: 0.5, gazeY: 0.85, stir: 1 },
  working: { openL: 0.56, openR: 0.56, gazeX: 0, gazeY: -0.6, stir: 0.4 },
  asks: { openL: 1.1, openR: 1.1, eye: 1.18, gazeX: 0, gazeY: 0.1 },
  done: { openL: 0, openR: 0, curve: 1, eye: 1.1, gazeX: 0, gazeY: 0.1 },
  resting: { openL: 0, openR: 0, curve: -0.8, gazeX: 0, gazeY: -0.2 },
  off: { openL: 0, openR: 0, curve: -0.3, eye: 0.01, gazeX: 0, gazeY: -0.2, sink: 0.9, stir: 0 },
};

/** One moment of a gesture: after `at` ms these targets hold; `kick` adds speed. */
interface Moment { at: number; to?: Partial<Pose>; kick?: Partial<Pose>; then?: DamlaState }
type Gesture = Moment[];
/** `turn` counts the beats of a state, to change sides. The pause follows the gesture. */
type Beat = (turn: number) => { gesture: Gesture; pause: number };

const between = (low: number, high: number) => low + Math.random() * (high - low);
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
const blink = (at = 0): Gesture => [{ at, to: { lid: 1 } }, { at: at + 90, to: { lid: 0 } }];

// ---------------------------------------------------------------- the five

type Rgb = readonly [number, number, number];
interface KindSpec {
  /** Index of the outline in the shader. */
  shape: number;
  /** Linear light left after one unit of syrup, and the light it gathers. */
  tint: Rgb;
  glow: Rgb;
  /** Half width at the floor. Drops lie outside of it. */
  width: number;
  /** Half width of the contact with the floor: a tilt turns over this point. */
  footing: number;
  /** Where a drop leaves the body. */
  mouth(pose: Pose): readonly [number, number, number];
  /** The body of each state. a, b, c, d mean something else in each outline. */
  states: Record<DamlaState, Partial<Pose>>;
  /** Gathering before a jump or a call, and the top of the jump. */
  crouch: Partial<Pose>;
  cheer: Partial<Pose>;
  beats: Partial<Record<DamlaState, Beat>>;
}

/** sRGB hex to linear light, the space in which syrup absorbs. */
const linear = (hex: number): Rgb =>
  [hex >> 16, (hex >> 8) & 255, hex & 255].map((v) => (v / 255) ** 2.2) as unknown as Rgb;

const COMMON_BEATS: Partial<Record<DamlaState, Beat>> = {
  here: (turn) => (turn % 3 === 2
    ? { gesture: [{ at: 0, to: { gazeX: between(-0.8, 0.8), gazeY: between(-0.2, 0.5) } }, ...blink(40), { at: between(900, 1500), to: { gazeX: 0.12, gazeY: 0.05 } }], pause: between(6000, 9000) }
    : { gesture: blink(), pause: between(5000, 9000) }),
  listening: () => ({ gesture: [...blink(), { at: 260, kick: { squash: -0.8 } }], pause: between(2600, 4200) }),
  resting: () => ({ gesture: [{ at: 0, kick: { squash: 0.45 } }], pause: between(12000, 18000) }),
};

/** One slow fold of the syrup, with the eyes changing sides. */
const ponder = (turn: number, to: Partial<Pose>, back: Partial<Pose>): ReturnType<Beat> => {
  const side = turn % 2 ? 1 : -1;
  return {
    gesture: [
      ...blink(), { at: 50, to: { gazeX: side * 0.5, openL: side > 0 ? 0.95 : 0.74, openR: side > 0 ? 0.74 : 0.95, swirl: 1 } },
      { at: 160, to }, { at: 900, to: back }, { at: 1250, to: { swirl: 0 } },
    ],
    pause: 2300,
  };
};
/** Two short calls and a blink. */
const call = (down: Partial<Pose>, up: Partial<Pose>, rest: Partial<Pose>): Beat => () => ({
  gesture: [{ at: 0, to: down }, { at: 150, to: up }, { at: 320, to: down }, { at: 460, to: rest }, ...blink(820)],
  pause: between(6000, 8000),
});

const KINDS: Record<DamlaKind, KindSpec> = {
  main: {
    shape: 0, tint: linear(0xffb916), glow: linear(0xfff3a6), width: 0.98, footing: 0.34,
    mouth: (p) => [p.a, p.b, 0],
    states: {
      here: { a: 0.66, b: 1.88, c: 0.055, d: 0.19 },
      listening: { squash: 0.95, tilt: 0.08, a: 0.82, b: 1.70, c: 0.07 },
      thinking: { squash: 1.10, tilt: -0.05, a: 0.24, b: 2.02, c: 0, d: 0.18 },
      working: { squash: 0.88, a: 0.70, b: 1.72, c: 0.08, d: 0.15 },
      asks: { squash: 1.08, a: 0.60, b: 2.06, c: 0.045, d: 0.25 },
      done: {},
      resting: { squash: 0.76, a: 0.74, b: 1.40, c: 0.13, d: 0.17 },
      off: { squash: 0.26, a: 0.3, b: 0.6, c: 0, d: 0 },
    },
    crouch: { squash: 0.82, b: 1.5, c: 0.10 },
    cheer: { squash: 1.06, a: 0.5, b: 2.04, c: 0 },
    beats: {
      thinking: (turn) => ponder(turn, { a: turn % 2 ? 0.36 : -0.12, b: 2.10 }, { b: 2.00 }),
      working: (turn) => ({ gesture: [{ at: 0, to: { gazeX: turn % 2 ? 0.6 : -0.6 } }, { at: 200, to: { d: 0.20, c: 0.06, b: 1.80 } }, { at: 620, to: { d: 0.15, c: 0.08, b: 1.72 }, kick: { squash: -0.9 } }], pause: 2400 }),
      asks: call({ b: 1.90, squash: 1.02 }, { b: 2.13, squash: 1.10 }, { b: 2.06, squash: 1.08 }),
    },
  },
  product: {
    shape: 1, tint: linear(0xc85cff), glow: linear(0xf3d0ff), width: 0.82, footing: 0.34,
    mouth: (p) => [p.a, p.b, 0],
    states: {
      here: { a: 0.20, b: 1.92, c: -0.06, d: 0.085 },
      listening: { squash: 0.96, tilt: 0.05, a: 0.52, b: 1.66, c: -0.02 },
      thinking: { squash: 1.05, a: -0.40, b: 1.98, c: 0.22, d: 0.09 },
      working: { squash: 0.90, a: 0.62, b: 1.36, c: 0.16, d: 0.10 },
      asks: { squash: 1.06, a: 0.30, b: 2.12, c: -0.20, d: 0.18 },
      done: {},
      resting: { squash: 0.82, a: 0.80, b: 0.98, c: 0.42, d: 0.10 },
      off: { squash: 0.26, a: 0.3, b: 1.0, c: 0.1, d: 0.01 },
    },
    crouch: { squash: 0.80, a: 0.42, b: 1.40, c: 0.02 },
    cheer: { squash: 1.04, a: -0.22, b: 2.02, c: 0.10 },
    beats: {
      thinking: (turn) => ponder(turn, { a: turn % 2 ? 0.42 : -0.42, c: turn % 2 ? -0.22 : 0.22, b: 1.92 }, { b: 2.0 }),
      // The tip bows, writes one stroke, and comes up again.
      working: (turn) => ({ gesture: [{ at: 0, to: { gazeX: 0.65 } }, { at: 120, to: { a: 0.86, b: 1.14 } }, { at: 420, to: { a: 0.50, b: 1.12, gazeX: 0.3 } }, { at: 700, to: { a: 0.62, b: 1.36 } }, { at: 800, to: { gazeX: turn % 2 ? -0.5 : 0.4 } }], pause: 1900 }),
      asks: call({ b: 1.96, a: 0.46 }, { b: 2.18, a: 0.22 }, { b: 2.12, a: 0.30 }),
    },
  },
  reviewer: {
    shape: 2, tint: linear(0x2fd0e8), glow: linear(0xccfaff), width: 1.0, footing: 0.5,
    mouth: (p) => [p.a, p.b + p.d, 0],
    states: {
      here: { a: 0.62, b: 0.38, c: 0.10, d: 0.40 },
      listening: { squash: 0.96, tilt: 0.05, a: 0.58, b: 0.42, c: 0.22 },
      thinking: { squash: 1.05, a: 0.44, b: 1.18, c: 0, d: 0.33 },
      working: { squash: 0.93, a: 0.64, b: 0.33, c: 0.34, d: 0.34 },
      asks: { squash: 1.03, a: -0.20, b: 1.66, c: 0, d: 0.37 },
      done: {},
      resting: { squash: 0.76, a: 0.40, b: 0.42, c: 0.05, d: 0.44 },
      off: { squash: 0.26, a: 0.66, b: 0.34, c: 0.1, d: 0.40 },
    },
    crouch: { squash: 0.80, a: 0.50, b: 0.50 },
    cheer: { squash: 1.08, a: 0.72, b: 0.80 },
    beats: {
      thinking: (turn) => ponder(turn, { a: turn % 2 ? 0.40 : 0.60, b: turn % 2 ? 1.28 : 0.92 }, {}),
      // The small one goes to look, comes back and tells.
      working: () => ({ gesture: [{ at: 0, to: { gazeX: 0.75 } }, { at: 120, to: { a: 0.78, c: 0.56 } }, { at: 640, to: { a: 0.46, b: 0.52 } }, { at: 760, kick: { squash: 0.9 } }, { at: 980, to: { a: 0.64, b: 0.33, c: 0.34, gazeX: 0.1 } }], pause: 2100 }),
      asks: call({ b: 1.46 }, { b: 1.76 }, { b: 1.66 }),
    },
  },
  factory: {
    shape: 3, tint: linear(0xff6fb4), glow: linear(0xffdcec), width: 0.88, footing: 0.36,
    mouth: (p) => [0.4, p.a + 0.1, 0.4],
    states: {
      here: { a: 1.34, b: 0.05, c: 0, d: 0.70 },
      listening: { squash: 0.96, tilt: 0.05, a: 1.28, d: 0.80 },
      thinking: { squash: 1.06, a: 1.46, b: 0.10, d: 0.44 },
      working: { squash: 0.94, a: 1.27, b: 0.13, d: 0.68 },
      asks: { squash: 1.02, a: 1.12, b: 0.02, c: 2.16, d: 0.80 },
      done: {},
      resting: { squash: 0.82, a: 0.90, b: 0.02, d: 0.60 },
      off: { squash: 0.28, a: 0.90, b: 0, d: 0.66 },
    },
    crouch: { squash: 0.80, a: 1.02, b: 0, c: 0.8, d: 0.74 },
    cheer: { squash: 1.10, a: 1.62, b: 0, d: 0.84 },
    beats: {
      thinking: (turn) => ponder(turn, { d: 0.36 }, { d: 0.46 }),
      // The arms rise and sink in turn, one round, then a rest.
      working: (turn) => ({ gesture: [{ at: 0, to: { swirl: 1.2, gazeX: turn % 2 ? 0.55 : -0.55 } }, { at: 1100, to: { swirl: 0 } }], pause: 2000 }),
      asks: call({ c: 1.90 }, { c: 2.26 }, { c: 2.16 }),
    },
  },
  triage: {
    shape: 4, tint: linear(0xb4e02a), glow: linear(0xf3ffb8), width: 1.0, footing: 0.5,
    mouth: (p) => [p.b + p.c, p.a, 0],
    states: {
      here: { a: 1.20, b: 0.28, c: 0.48, d: 1 },
      listening: { squash: 0.97, tilt: 0.04, a: 1.06, b: 0.26, c: 0.58 },
      thinking: { squash: 1.06, a: 1.42, b: 0.06, c: -0.44 },
      working: { squash: 0.94, a: 0.90, b: 0.36, c: 0.56 },
      asks: { squash: 1.05, a: 1.86, b: 0.24, c: 0.58 },
      done: {},
      resting: { squash: 0.80, a: 0.62, b: 0.34, c: 0.40 },
      off: { squash: 0.30, a: 0.56, b: 0.30, c: 0.2 },
    },
    crouch: { squash: 0.82, a: 0.80, b: 0.36, c: 0.48 },
    cheer: { squash: 1.10, a: 1.54, b: 0.36, c: 0.30 },
    beats: {
      thinking: (turn) => ponder(turn, { b: turn % 2 ? 0.30 : 0.06, c: turn % 2 ? 0.40 : -0.44, a: 1.30 }, { a: 1.42 }),
      // One wave runs through, from the left end to the right.
      working: () => ({ gesture: [{ at: 0, to: { gazeX: -0.6, b: -0.10, a: 0.74, c: 0.2 } }, { at: 480, to: { a: 1.02 } }, { at: 620, to: { gazeX: 0.7, b: 0.48, c: 0.62 } }, { at: 1050, to: { a: 0.90, b: 0.36, c: 0.56 } }], pause: 2100 }),
      asks: call({ a: 1.60 }, { a: 1.94 }, { a: 1.86 }),
    },
  },
};

// ---------------------------------------------------------------- drops

/** `side` of the body, `gap` from its edge to the middle of the drop, `z` to the person. */
interface Place { side: 1 | -1; gap: number; z: number; radius: number }
/** Nearest first, right and left in turn. */
const PLACES: readonly Place[] = [
  { side: 1, gap: 0.28, z: 0.3, radius: 0.165 }, { side: -1, gap: 0.27, z: 0.25, radius: 0.15 },
  { side: 1, gap: -0.03, z: 0.95, radius: 0.115 }, { side: -1, gap: -0.03, z: 0.9, radius: 0.125 },
  { side: 1, gap: 0.54, z: 0.15, radius: 0.095 }, { side: -1, gap: 0.52, z: 0.1, radius: 0.09 },
];
/** At 20 and 32 px two drops can still be seen, six cannot: there two mean "two or more". */
const SMALL_PLACES: readonly Place[] = [
  { side: 1, gap: 0.02, z: 0.5, radius: 0.22 }, { side: -1, gap: 0.02, z: 0.5, radius: 0.20 },
];
/** Two tasks share a drop from the seventh on. Above twelve the drops stop to grow. */
const MAX_TASKS = MAX_SLOTS * 2;
const LAUNCH_GAP = 190;
const FLIGHT_OUT = 0.5;
const FLIGHT_HOME = 0.44;
/** Resting weight: a drop on the floor is a little flat. */
const DROP_FLAT = 0.86;

interface Slot { tasks: number; radius: number; radiusSpeed: number; flat: number; flatSpeed: number }
interface Flight { out: boolean; slot: number; time: number; from: readonly number[] }

// ---------------------------------------------------------------- shared stage

/**
 * Rendered pixels per device pixel, the shortest time between two frames, and
 * how long one frame may take. The app needs the rest of the time.
 */
interface Quality { scale: number; interval: number; budget: number }
const QUALITIES: readonly Quality[] = [
  { scale: 1.5, interval: 0, budget: 5 },
  { scale: 1, interval: 0, budget: 7 },
  { scale: 0.75, interval: 32, budget: 12 },
  { scale: 0.5, interval: 48, budget: 24 },
];
const SAMPLE_EVERY = 24;
/** How often a shader in the making is asked whether it is ready. */
const POLL = 8;
/** Two small draws tell the cost of a pixel without a long first frame on a weak machine. */
const PROBE = { small: 32, large: 128 };
/** The context goes some seconds after the last user, so that a list of stills makes one context, not forty. */
const STAGE_LINGER = 4000;

const SMALL_SIZE = 40;
/** Where the picture looks: a square of `2 * half` world units; the floor is at 0. */
interface Frame { x: number; y: number; half: number }
const FRAME: Frame = { x: 0, y: 1.27, half: 1.74 };
const SMALL_FRAME: Frame = { x: 0, y: 1.2, half: 1.49 };

type Ground = readonly [red: number, green: number, blue: number];
interface Seat { ground: Ground; edge: number | null }
/** Between dark and light: for pictures that are shown on both. */
const ANY_GROUND: Seat = { ground: [0.5, 0.5, 0.5], edge: null };
/** On an edge the drops keep to it instead of lying in front of the card. */
const EDGE_DEPTH = 0.3;

/** One pixel, to read any CSS color as numbers. */
let swatch: CanvasRenderingContext2D | null = null;
function seatOf(place: DamlaPlace | undefined, size: number): Seat {
  if (!place) return ANY_GROUND;
  swatch ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true }) as unknown as CanvasRenderingContext2D;
  const context = swatch;
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = place.ground;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return { ground: [red! / 255, green! / 255, blue! / 255], edge: place.edge === undefined ? null : place.edge / size };
}

const UNIFORMS = [
  'uResolution', 'uFrame', 'uSmall', 'uBody', 'uForm', 'uEyes', 'uGaze', 'uFlow', 'uTint', 'uGlow',
  'uDrops', 'uDropShape', 'uDropCount', 'uPlace',
] as const;
type Uniform = (typeof UNIFORMS)[number];
interface Program { program: WebGLProgram; at: Record<Uniform, WebGLUniformLocation | null>; ready: boolean }

/** What the shader needs for one picture. */
interface Picture {
  kind: DamlaKind; pose: Pose; slosh: number; swirl: number; small: boolean;
  drops: Float32Array; dropShape: Float32Array; dropCount: number; seat: Seat;
}

class Stage {
  private static current: Stage | null = null;
  private static linger = 0;
  private static users = 0;

  /** The shared stage, or null without WebGL2. Every call needs one `release`. */
  static acquire(): Stage | null {
    clearTimeout(Stage.linger);
    Stage.users++;
    Stage.current ??= Stage.create();
    return Stage.current;
  }

  static release(): void {
    if (--Stage.users > 0) return;
    clearTimeout(Stage.linger);
    Stage.linger = window.setTimeout(() => {
      Stage.current?.gl.getExtension('WEBGL_lose_context')?.loseContext();
      Stage.current = null;
    }, STAGE_LINGER);
  }

  private static create(): Stage | null {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1; // square from the start; `draw` only compares the width
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false });
    return gl && new Stage(canvas, gl);
  }

  /** Called when pictures have to be drawn again: a shader became ready, or a lost context is back. */
  readonly redraws = new Set<() => void>();
  private readonly programs = new Map<number, Program>();
  private making: Promise<void> = Promise.resolve();
  private readonly pixel = new Uint8Array(4);
  /** Milliseconds for one pixel, and for a draw of no size at all. */
  private pixelCost = 0;
  private drawCost = 0;
  private drawn = 0;

  private constructor(private readonly canvas: HTMLCanvasElement, private readonly gl: WebGL2RenderingContext) {
    canvas.addEventListener('webglcontextlost', (event) => { event.preventDefault(); this.programs.clear(); });
    canvas.addEventListener('webglcontextrestored', () => { this.redraw(); });
  }

  private redraw(): void { for (const redraw of this.redraws) redraw(); }

  /** The best quality that this machine can draw in time at `side` device pixels. Null: only still frames. */
  quality(side: number): Quality | null {
    return QUALITIES.find(({ scale, budget }) => this.drawCost + this.pixelCost * (side * scale) ** 2 <= budget) ?? null;
  }

  /**
   * Draws into `target`. `scale` 0 follows the measured quality. Returns false
   * while a shader is in the making or the context is lost.
   */
  draw(target: CanvasRenderingContext2D, picture: Picture, scale = 0): boolean {
    const { gl } = this;
    if (gl.isContextLost()) return false;
    const side = target.canvas.width;
    const program = this.program(picture.kind);
    // Without a GPU even the copy below waits for a shader in the making, of whatever kind.
    if (this.busy) return false;
    if (!this.drawn) this.probe(program, picture);
    const pixels = Math.max(16, Math.round(side * (scale || (this.quality(side) ?? QUALITIES.at(-1)!).scale)));
    this.fit(pixels);

    if (this.drawn++ % SAMPLE_EVERY) {
      this.paint(program, picture, pixels);
    } else {
      const measure = () => Math.max(0, this.time(program, picture, pixels) - this.drawCost) / pixels ** 2;
      let cost = measure();
      // One slow frame may be another app. Only a cost that repeats counts.
      if (cost > this.pixelCost * 1.3) cost = Math.min(cost, measure());
      // Down at once, up slowly: a wrong step down looks soft for a moment, a wrong step up stutters.
      this.pixelCost = cost > this.pixelCost ? cost : this.pixelCost * 0.9 + cost * 0.1;
    }

    target.clearRect(0, 0, side, side);
    target.imageSmoothingQuality = 'high';
    target.drawImage(this.canvas, 0, this.canvas.height - pixels, pixels, pixels, 0, 0, side, side);
    return true;
  }

  private paint({ program, at }: Program, picture: Picture, pixels: number): void {
    const { gl } = this;
    const { pose: p, small, seat } = picture;
    const spec = KINDS[picture.kind];
    const frame = small ? SMALL_FRAME : FRAME;
    const open = 1 - p.lid;
    const lift = p.lift + spec.footing * Math.abs(Math.sin(p.tilt));
    // All of the canvas, not only this picture: scaling reads a little over the edge.
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(0, 0, pixels, pixels);
    gl.useProgram(program);
    gl.uniform2f(at.uResolution, pixels, pixels);
    gl.uniform3f(at.uFrame, frame.x, seat.edge === null ? frame.y : frame.half * (1 - 2 * seat.edge), frame.half);
    gl.uniform4f(at.uPlace, ...seat.ground, seat.edge === null ? 0 : 1);
    gl.uniform1f(at.uSmall, small ? 1 : 0);
    gl.uniform4f(at.uBody, p.squash, p.tilt, lift, p.turn);
    gl.uniform4f(at.uForm, p.a, p.b, p.c, p.d);
    gl.uniform4f(at.uEyes, p.openL * open, p.openR * open, p.curve, p.eye);
    gl.uniform4f(at.uGaze, p.gazeX, p.gazeY, p.sink, p.volume);
    gl.uniform4f(at.uFlow, p.slosh, picture.slosh, p.stir, picture.swirl);
    gl.uniform3f(at.uTint, ...spec.tint);
    gl.uniform3f(at.uGlow, ...spec.glow);
    gl.uniform4fv(at.uDrops, picture.drops);
    gl.uniform2fv(at.uDropShape, picture.dropShape);
    gl.uniform1i(at.uDropCount, picture.dropCount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** The canvas only grows: a new size for every draw would allocate every time. */
  private fit(pixels: number): void {
    if (this.canvas.width < pixels) this.canvas.width = this.canvas.height = pixels;
  }

  private probe(program: Program, picture: Picture): void {
    const { small, large } = PROBE;
    this.fit(large);
    const best = (pixels: number) => Math.min(...[0, 1, 2].map(() => this.time(program, picture, pixels)));
    this.drawCost = best(small);
    this.pixelCost = Math.max(0, best(large) - this.drawCost) / (large ** 2 - small ** 2);
  }

  /** Paints and waits for the GPU. `gl.finish` may return early, reading a pixel cannot. */
  private time(program: Program, picture: Picture, pixels: number): number {
    const start = performance.now();
    this.paint(program, picture, pixels);
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, this.pixel);
    return performance.now() - start;
  }

  private get busy(): boolean { return [...this.programs.values()].some(({ ready }) => !ready); }

  /** Resolves when no shader is in the making any more, or the context is lost. */
  async settled(): Promise<void> {
    let last: Promise<void>;
    do { last = this.making; await last; } while (last !== this.making);
  }

  private program(kind: DamlaKind): Program {
    const { shape } = KINDS[kind];
    const known = this.programs.get(shape);
    if (known) return known;
    const { gl } = this;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      return shader;
    };
    const program = gl.createProgram()!;
    const parts = [compile(gl.VERTEX_SHADER, VERTEX), compile(gl.FRAGMENT_SHADER, fragment(shape))];
    for (const part of parts) gl.attachShader(program, part);
    gl.linkProgram(program);
    const made: Program = { program, at: {} as Program['at'], ready: false };
    // One after another: a question about the second would wait for the first draw of the first.
    this.programs.set(shape, made);
    const making = this.making.then(() => this.finish(made, kind, parts));
    this.making = making.catch(() => undefined);
    return made;
  }

  /**
   * Without a GPU a shader takes more than half a second: a part to link, most of
   * it at the first draw. Every question about its result would wait for it and
   * hold the page, so this only asks whether it is done.
   */
  private async finish(made: Program, kind: DamlaKind, parts: readonly WebGLShader[]): Promise<void> {
    const { gl } = this;
    const { program } = made;
    const pause = () => new Promise((resolve) => { setTimeout(resolve, POLL); });
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    // A lost context forgets its programs. Questions about them would never be answered.
    const gone = () => gl.isContextLost() || this.programs.get(KINDS[kind].shape) !== made;
    while (parallel && !gone() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) await pause();
    if (gone()) return;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Damla shader: ${gl.getShaderInfoLog(parts[1]!) || gl.getProgramInfoLog(program)}`);
    }
    for (const part of parts) gl.deleteShader(part);
    for (const name of UNIFORMS) made.at[name] = gl.getUniformLocation(program, name);

    this.paint(made, blankPicture(kind, poseOf(kind, 'here'), false, ANY_GROUND), 1);
    const drawn = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    gl.flush();
    while (!gone() && gl.getSyncParameter(drawn, gl.SYNC_STATUS) !== gl.SIGNALED) await pause();
    if (gone()) return;
    gl.deleteSync(drawn);
    made.ready = true;
    if (!this.busy) this.redraw();
  }
}

// ---------------------------------------------------------------- stills

const poseOf = (kind: DamlaKind, state: DamlaState): Pose => ({
  ...NEUTRAL, ...KINDS[kind].states.here, ...FACE[state], ...KINDS[kind].states[state],
});

/** Puts settled drops of `tasks` tasks into the arrays of a picture. */
function settle(picture: Picture, tasks: number): void {
  const places = picture.small ? SMALL_PLACES : PLACES;
  picture.dropCount = 0;
  places.forEach((place, index) => {
    const load = tasksIn(index, tasks, places.length);
    if (load) addDrop(picture, placeOf(picture.kind, place, picture.seat), dropRadius(place, load), DROP_FLAT, 0);
  });
}

const tasksIn = (slot: number, tasks: number, slots: number) =>
  Math.floor(tasks / slots) + (slot < tasks % slots ? 1 : 0);
/** Volume adds up, so two tasks make a drop 1.26 times as wide. */
const dropRadius = (place: Place, tasks: number) =>
  place.radius * Math.cbrt(Math.min(tasks, MAX_TASKS / MAX_SLOTS));
const placeOf = (kind: DamlaKind, { side, gap, z }: Place, seat: Seat): readonly [number, number] =>
  [side * (KINDS[kind].width + gap), seat.edge === null ? z : z * EDGE_DEPTH];

function addDrop(picture: Picture, [x, z]: readonly [number, number], radius: number, flat: number, y: number): void {
  if (radius < 0.01 || picture.dropCount >= MAX_DROPS) return;
  const index = picture.dropCount++;
  picture.drops.set([x, y || radius * flat, z, radius], index * 4);
  // In the air the syrup still pulls on the drop; on the floor it lies on its own.
  picture.dropShape.set([flat, y ? 0.3 : 0.07], index * 2);
}

const blankPicture = (kind: DamlaKind, pose: Pose, small: boolean, seat: Seat): Picture => ({
  kind, pose, small, seat, slosh: 0, swirl: 0.6,
  drops: new Float32Array(MAX_DROPS * 4), dropShape: new Float32Array(MAX_DROPS * 2), dropCount: 0,
});

/** `working` without a number shows two drops: the state must be readable in a list. */
const STILL_DROPS = 2;
/** Rendered pixels per pixel of a bitmap: it is drawn once, so it may cost more than a frame. */
const STILL_SCALE = { small: 3, large: 1.5 };

let sheet: Promise<HTMLImageElement> | null = null;
function loadSheet(): Promise<HTMLImageElement> {
  sheet ??= new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => { sheet = null; reject(new Error('Damla stills did not load')); };
    image.src = STILLS_URL;
  });
  return sheet;
}

function drawFromSheet(target: CanvasRenderingContext2D, image: HTMLImageElement, { kind, small, seat }: Picture, state: DamlaState): void {
  const cell = small ? SHEET.smallCell : SHEET.cell;
  const top = small ? SHEET.cell * DAMLA_KINDS.length : 0;
  const side = target.canvas.width;
  // The sheet has the floor where the frame has it; move it to the given edge.
  const { y, half } = small ? SMALL_FRAME : FRAME;
  const rise = seat.edge === null ? 0 : (seat.edge - (1 - y / half) / 2) * side;
  target.clearRect(0, 0, side, side);
  target.imageSmoothingQuality = 'high';
  target.drawImage(image, DAMLA_STATES.indexOf(state) * cell, top + DAMLA_KINDS.indexOf(kind) * cell, cell, cell, 0, -rise, side, side);
}

const stills = new Map<string, Promise<ImageBitmap>>();
/** Five kinds in eight states, at two sizes in both modes, with room to spare. */
const MAX_STILLS = 200;

/**
 * A picture for lists and notices, `size * scale` pixels wide. It is drawn once
 * and shared between callers: do not close it.
 */
export function damlaStill(kind: DamlaKind, state: DamlaState, size: number, scale: number, place?: DamlaPlace): Promise<ImageBitmap> {
  const pixels = Math.round(size * scale);
  const small = size <= SMALL_SIZE;
  const key = [kind, state, pixels, small, place?.ground, place?.edge].join(' ');
  const known = stills.get(key);
  if (known) return known;
  const made = drawStill(kind, state, pixels, small, seatOf(place, size));
  if (stills.size >= MAX_STILLS) stills.delete(stills.keys().next().value!);
  stills.set(key, made);
  made.catch(() => stills.delete(key));
  return made;
}

async function drawStill(kind: DamlaKind, state: DamlaState, pixels: number, small: boolean, seat: Seat): Promise<ImageBitmap> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const target = canvas.getContext('2d')!;
  const stage = Stage.acquire();
  try {
    const picture = blankPicture(kind, poseOf(kind, state), small, seat);
    settle(picture, state === 'working' ? STILL_DROPS : 0);
    const draw = () => stage?.draw(target, picture, small ? STILL_SCALE.small : STILL_SCALE.large);
    if (!draw()) {
      await stage?.settled();
      if (!draw()) drawFromSheet(target, await loadSheet(), picture, state);
    }
  } finally {
    Stage.release();
  }
  return createImageBitmap(canvas);
}

// ---------------------------------------------------------------- clock

/** One animation frame loop for all bots. It runs only while something moves. */
const moving = new Set<Bot>();
let frameRequest = 0;
let lastFrame = 0;

function wake(bot: Bot): void {
  moving.add(bot);
  if (frameRequest) return;
  lastFrame = 0;
  frameRequest = requestAnimationFrame(runFrame);
}

function runFrame(now: number): void {
  // `frameRequest` stays set while the bots move: one that wakes another must not start a second loop.
  const interval = Math.max(...[...moving].map((bot) => bot.frameInterval));
  if (!lastFrame || now - lastFrame >= interval) {
    const seconds = lastFrame ? Math.min(0.06, (now - lastFrame) / 1000) : 1 / 60;
    lastFrame = now;
    for (const bot of [...moving]) if (!bot.advance(seconds)) moving.delete(bot);
  }
  frameRequest = moving.size ? requestAnimationFrame(runFrame) : 0;
}

/** A shader is ready within a few frames, or it takes long: then a still stands in for it. */
const STILL_AFTER = 120;

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)');

// ---------------------------------------------------------------- one bot

/** Below this a spring is at rest: about a third of a device pixel at 160 px on a dense display. */
const STILL = 0.004;
const SPRING_STEP = 1 / 120;
const SLOSH_SPEED = 12;
const SWIRL_SPEED = 2.2;
const GAZE_HOLD = 2500;
/** From this distance in CSS pixels on the eyes go as far as they can. */
const GAZE_REACH = 320;
/** How flat and how tall syrup gets. The tall end also keeps a jump inside the picture. */
const SQUASH = { low: 0.2, high: 1.2 };
/** At list size a wobble is only noise. */
const SMALL_DAMPING = 0.65;
/** How far a state lets the gaze go to the person. */
const GAZE_SHARE: Record<DamlaState, number> = {
  here: 1, listening: 0.35, thinking: 0, working: 0.2, asks: 0.8, done: 0.3, resting: 0, off: 0,
};

class Bot implements Damla {
  private readonly target: CanvasRenderingContext2D;
  private readonly stage = Stage.acquire();
  private readonly spec: KindSpec;
  private readonly small: boolean;
  private readonly places: readonly Place[];
  private readonly picture: Picture;
  private readonly pose: Pose;
  private readonly speed = Object.fromEntries(CHANNELS.map((c) => [c, 0])) as Pose;
  private goal: Pose;
  private state: DamlaState = 'here';

  /** Milliseconds up to the last frame. `time` adds the sleep since then. */
  private clock = 0;
  private queue: Moment[] = [];
  private turn = 0;
  private nextBeat = between(2000, 5000);
  private timer = 0;
  private stillTimer = 0;
  private asleepSince: number | null = null;

  private wanted = 0;
  private readonly slots: Slot[];
  private flights: Flight[] = [];
  private nextLaunch = 0;

  private look: { x: number; y: number; until: number } | null = null;
  private gaze = { x: 0, y: 0 };

  private inView = false;
  private visible = false;
  private painted = false;
  private destroyed = false;
  private readonly end = new AbortController();
  private readonly watcher: IntersectionObserver;
  private readonly density = new ResizeObserver(() => this.draw());

  constructor(private readonly canvas: HTMLCanvasElement, private readonly options: DamlaOptions) {
    this.target = canvas.getContext('2d')!;
    canvas.style.width = canvas.style.height = `${options.size}px`;
    this.spec = KINDS[options.kind];
    this.small = options.size <= SMALL_SIZE;
    this.goal = poseOf(options.kind, 'here');
    this.pose = { ...this.goal };
    this.picture = blankPicture(options.kind, this.pose, this.small, seatOf(options.place, options.size));
    this.places = this.small ? SMALL_PLACES : PLACES;
    this.slots = this.places.map(() => ({ tasks: 0, radius: 0, radiusSpeed: 0, flat: DROP_FLAT, flatSpeed: 0 }));

    const { signal } = this.end;
    this.stage?.redraws.add(this.draw);
    reducedMotion().addEventListener('change', this.jump, { signal });
    document.addEventListener('visibilitychange', this.seen, { signal });
    this.watcher = new IntersectionObserver(([entry]) => { this.inView = entry!.isIntersecting; this.seen(); });
    this.watcher.observe(canvas);
    // Zoom or another display changes the number of device pixels, not the size in CSS.
    this.density.observe(canvas, { box: 'device-pixel-content-box' });
    this.draw();
    if (this.stage) this.stillTimer = window.setTimeout(this.showStill, STILL_AFTER);
  }

  get frameInterval(): number { return (this.stage?.quality(this.canvas.width) ?? QUALITIES.at(-1)!).interval; }

  set(state: DamlaState): void {
    if (this.destroyed || state === this.state) return;
    const from = this.state;
    this.state = state;
    this.turn = 0;
    if (!this.moves) { this.jump(); return; }
    this.queue = [];
    this.play(this.entrance(state, from));
    this.nextBeat = this.time + (state === 'here' || state === 'resting' ? 4000 : 1300);
  }

  setDrops(count: number): void {
    this.wanted = clamp(Math.floor(count) || 0, 0, this.small ? this.places.length : MAX_TASKS);
    if (this.destroyed) return;
    if (this.moves) this.start(); else this.jump();
  }

  lookAt(x: number, y: number): void {
    if (this.destroyed || !this.moves || !GAZE_SHARE[this.state]) return;
    this.look = { x, y, until: this.time + GAZE_HOLD };
    this.start();
  }

  nudge(): void {
    if (this.destroyed || !this.moves || this.state === 'off') return;
    // A drop fell into the syrup: a dip, waves, and a look down to the message.
    const { eye, gazeX, gazeY } = this.goal;
    const asleep = this.state === 'resting';
    this.play([
      { at: 0, to: { slosh: 0.8, ...(asleep ? {} : { gazeY: -0.7, gazeX: 0, eye: eye * 1.12 }) }, kick: { squash: -2.4 } },
      { at: 260, to: { slosh: 0 } },
      ...(asleep ? [] : blink(420)),
      { at: 900, to: { eye, gazeX, gazeY } },
    ]);
  }

  setPlace(place: DamlaPlace): void {
    if (this.destroyed) return;
    this.picture.seat = seatOf(place, this.options.size);
    this.draw();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.end.abort();
    this.watcher.disconnect();
    this.density.disconnect();
    clearTimeout(this.timer);
    clearTimeout(this.stillTimer);
    moving.delete(this);
    this.stage?.redraws.delete(this.draw);
    Stage.release();
  }

  /** One step of the shared loop. False: nothing moves any more. */
  advance(seconds: number): boolean {
    this.clock += seconds * 1000;
    this.playDue();
    if (this.time >= this.nextBeat) this.beat();
    const goal = this.aim();
    const flying = this.moveDrops(seconds);
    const swinging = this.moveBody(seconds, goal);
    this.draw();
    if (flying || swinging || this.queue.length) return true;
    this.sleep();
    return false;
  }

  // ---- visibility and still frames

  private readonly seen = () => {
    const visible = this.inView && !document.hidden;
    if (visible === this.visible) return;
    this.visible = visible;
    clearTimeout(this.timer);
    if (visible && this.moves) { this.draw(); this.start(); } else moving.delete(this);
  };

  private get moves(): boolean {
    return this.visible && this.options.live && !!this.stage?.quality(this.canvas.width) && !reducedMotion().matches;
  }

  /** Straight to the end of every movement. */
  private readonly jump = () => {
    this.queue = [];
    this.flights = [];
    this.goal = poseOf(this.options.kind, this.state);
    this.goal.volume = this.volume;
    Object.assign(this.pose, this.goal);
    for (const channel of CHANNELS) this.speed[channel] = 0;
    this.slots.forEach((slot, index) => {
      slot.tasks = tasksIn(index, this.tasks, this.slots.length);
      Object.assign(slot, { radius: this.radius(index), radiusSpeed: 0, flat: DROP_FLAT, flatSpeed: 0 });
    });
    moving.delete(this);
    this.draw();
    this.start();
  };

  private get time(): number { return this.clock + (this.asleepSince === null ? 0 : performance.now() - this.asleepSince); }

  private start(): void {
    if (!this.moves) return;
    clearTimeout(this.timer);
    this.clock = this.time;
    this.asleepSince = null;
    wake(this);
  }

  /** No frame until something is due: one timer waits for the next life sign or the end of a gaze. */
  private sleep(): void {
    this.asleepSince = performance.now();
    const due = Math.min(this.nextBeat, this.look?.until ?? Infinity);
    clearTimeout(this.timer);
    if (Number.isFinite(due)) this.timer = window.setTimeout(() => this.start(), due - this.time);
  }

  // ---- gestures

  private play(gesture: Gesture): void {
    this.queue.push(...gesture.map((moment) => ({ ...moment, at: this.time + moment.at })));
    this.queue.sort((a, b) => a.at - b.at);
    this.start();
  }

  private playDue(): void {
    while (this.queue.length && this.queue[0]!.at <= this.time) {
      const { to, kick, then } = this.queue.shift()!;
      Object.assign(this.goal, to);
      if (kick) for (const channel of Object.keys(kick) as Channel[]) this.speed[channel] += kick[channel]!;
      if (then) this.set(then);
    }
  }

  /** The eyes go first, the body gathers, goes past the goal and settles. */
  private entrance(state: DamlaState, from: DamlaState): Gesture {
    const { crouch, cheer } = this.spec;
    const goal = poseOf(this.options.kind, state);
    goal.volume = this.volume;
    const face = Object.fromEntries((['openL', 'openR', 'curve', 'eye', 'gazeX', 'gazeY'] as const).map((c) => [c, goal[c]]));
    if (from === 'off' && state !== 'done') {
      // Out of the puddle the body rises first: open eyes in a flat body would be two long bars.
      return [{ at: 0, to: { ...goal, squash: 0.66, openL: 0, openR: 0, eye: 0.01 } }, { at: 280, to: { squash: goal.squash, eye: goal.eye } }, { at: 420, to: goal }, ...blink(700)];
    }
    switch (state) {
      case 'asks': {
        const beyond = Object.fromEntries((['squash', 'a', 'b', 'c'] as const).map((c) => [c, goal[c] + (goal[c] - (crouch[c] ?? goal[c])) * 0.06]));
        return [{ at: 0, to: face }, { at: 40, to: { ...goal, ...crouch } }, { at: 220, to: { ...goal, ...beyond } }, { at: 460, to: goal }];
      }
      case 'done': {
        const calm = poseOf(this.options.kind, 'here');
        calm.volume = this.volume;
        return [
          { at: 0, to: { ...calm, ...crouch, squash: 0.74, openL: 0.5, openR: 0.5 } },
          { at: 230, to: { ...calm, ...face, ...cheer, lift: 0.22, slosh: 0.4 } },
          { at: 410, to: { ...calm, ...face, slosh: 0.3 } },
          { at: 620, to: { slosh: 0 } },
          { at: 1600, then: 'here' },
        ];
      }
      case 'resting':
        return [{ at: 0, to: { openL: 0.35, openR: 0.35, gazeY: -0.3 } }, { at: 320, to: { ...poseOf(this.options.kind, 'here'), openL: 0.3, openR: 0.3, volume: this.volume, squash: 1.05 } }, { at: 760, to: goal }];
      case 'off':
        return [{ at: 0, to: { ...face, eye: 1 } }, { at: 300, to: { ...goal, squash: 0.8, sink: 0, eye: 1 } }, { at: 560, to: goal }];
      default:
        return [{ at: 0, to: face }, { at: 90, to: goal }];
    }
  }

  private beat(): void {
    const beat = this.spec.beats[this.state] ?? COMMON_BEATS[this.state];
    if (!beat) { this.nextBeat = Infinity; return; }
    const { gesture, pause } = beat(this.turn);
    this.play(gesture);
    // The longer a state lasts, the rarer its gesture: a night of work must not burn a battery.
    const growth = this.state === 'asks' ? 2 ** Math.min(this.turn, 6) : 1 + Math.min(this.turn, 8) * 0.6;
    this.nextBeat = this.time + pause * growth;
    this.turn++;
  }

  private aim(): Pose {
    const goal = { ...this.goal };
    const share = GAZE_SHARE[this.state];
    if (this.look && this.time < this.look.until) {
      const box = this.canvas.getBoundingClientRect();
      const x = this.look.x - box.x - box.width / 2;
      const y = box.y + box.height * 0.55 - this.look.y;
      const distance = Math.hypot(x, y) || 1;
      const reach = Math.min(1, distance / GAZE_REACH) / distance;
      this.gaze = { x: x * reach, y: y * reach };
    } else if (this.look) {
      this.look = null;
      this.gaze = { x: 0, y: 0 };
    }
    goal.gazeX = clamp(goal.gazeX + this.gaze.x * share, -1, 1);
    goal.gazeY = clamp(goal.gazeY + this.gaze.y * share, -1, 1);
    goal.turn += goal.gazeX * 0.13;
    goal.tilt += goal.gazeX * 0.03;
    return goal;
  }

  private moveBody(seconds: number, goal: Pose): boolean {
    const { pose, speed } = this;
    const steps = Math.ceil(seconds / SPRING_STEP);
    const h = seconds / steps;
    let motion = 0;
    for (const channel of CHANNELS) {
      const [w, natural] = SPRINGS[channel];
      const damping = this.small ? Math.max(natural, SMALL_DAMPING) : natural;
      for (let i = 0; i < steps; i++) {
        speed[channel] += (w * w * (goal[channel] - pose[channel]) - 2 * damping * w * speed[channel]) * h;
        pose[channel] += speed[channel] * h;
      }
      motion = Math.max(motion, Math.abs(goal[channel] - pose[channel]), Math.abs(speed[channel]) * 0.08);
    }
    if (pose.lift < 0) { // the floor turns the fall into a squash
      pose.lift = 0;
      if (speed.lift < -0.4) speed.squash += speed.lift * 1.1;
      speed.lift = 0;
    }
    if (pose.squash < SQUASH.low || pose.squash > SQUASH.high) { pose.squash = clamp(pose.squash, SQUASH.low, SQUASH.high); speed.squash *= -0.1; }
    pose.lid = clamp(pose.lid, 0, 1);
    if (Math.abs(pose.slosh) > 0.01) this.picture.slosh += SLOSH_SPEED * seconds;
    this.picture.swirl += pose.swirl * SWIRL_SPEED * seconds;
    return motion > STILL;
  }

  // ---- drops

  /** `off` calls every drop home. */
  private get tasks(): number { return this.state === 'off' ? 0 : this.wanted; }
  /** The body gives a little of itself to every drop. */
  private get volume(): number { return 1 - 0.01 * Math.min(this.tasks, 8); }
  private lying(slot: number): readonly [number, number] { return placeOf(this.options.kind, this.places[slot]!, this.picture.seat); }
  private radius(slot: number): number { return dropRadius(this.places[slot]!, this.slots[slot]!.tasks); }

  private moveDrops(seconds: number): boolean {
    const launched = this.launch();
    let motion = this.flights.length > 0 || launched;

    for (const [index, slot] of this.slots.entries()) {
      const goal = this.radius(index);
      slot.radiusSpeed += (150 * (goal - slot.radius) - 14 * slot.radiusSpeed) * seconds;
      slot.radius = Math.max(0, slot.radius + slot.radiusSpeed * seconds);
      slot.flatSpeed += (260 * (DROP_FLAT - slot.flat) - 9 * slot.flatSpeed) * seconds;
      slot.flat = clamp(slot.flat + slot.flatSpeed * seconds, 0.5, 1.4);
      motion ||= Math.abs(goal - slot.radius) > STILL || Math.abs(slot.flatSpeed) > 0.05 || Math.abs(DROP_FLAT - slot.flat) > 0.005;
    }

    for (const flight of this.flights) flight.time += seconds;
    for (const flight of this.flights.filter((f) => f.time >= (f.out ? FLIGHT_OUT : FLIGHT_HOME))) this.land(flight);
    return motion;
  }

  /** Starts at most one flight. True while more have to start. */
  private launch(): boolean {
    const out = this.slots.reduce((sum, slot) => sum + slot.tasks, 0) + this.flights.filter((f) => f.out).length;
    const difference = this.tasks - out;
    if (!difference) return false;
    if (this.flights.length >= MAX_FLIGHTS || this.time < this.nextLaunch) return true;
    this.nextLaunch = this.time + LAUNCH_GAP;
    const load = (index: number) => this.slots[index]!.tasks + this.flights.filter((f) => f.out && f.slot === index).length;
    const order = this.slots.map((_, index) => index);
    if (difference > 0) {
      const slot = order.reduce((best, index) => (load(index) < load(best) ? index : best));
      this.flights.push({ out: true, slot, time: 0, from: this.exit(this.places[slot]!) });
      this.speed.d -= 1.2; // the place it left shrinks and grows back
      this.speed.squash += 0.8;
    } else {
      const slot = order.reduce((best, index) => (this.slots[index]!.tasks >= this.slots[best]!.tasks ? index : best));
      if (!this.slots[slot]!.tasks) return true; // still in the air on its way out
      const [x, z] = this.lying(slot);
      this.slots[slot]!.tasks--;
      this.flights.push({ out: false, slot, time: 0, from: [x, this.slots[slot]!.radius, z] });
    }
    this.goal.volume = this.volume;
    return true;
  }

  private land(flight: Flight): void {
    this.flights.splice(this.flights.indexOf(flight), 1);
    if (flight.out) {
      const slot = this.slots[flight.slot]!;
      slot.tasks++;
      slot.radius = Math.max(slot.radius, this.places[flight.slot]!.radius);
      slot.flatSpeed = -7;
    } else { // the body takes it in: a swallow and one wave
      this.speed.squash += 1.3;
      this.play([{ at: 0, to: { slosh: 0.3 } }, { at: 200, to: { slosh: 0 } }]);
    }
  }

  /** The mouth lies on the right. A drop for the left leaves the left shoulder, not through the body. */
  private exit({ side }: Place): readonly number[] {
    return side > 0 ? this.spec.mouth(this.pose) : [-this.spec.width * 0.8, 0.8 * this.pose.squash, 0.2];
  }

  private flightPosition({ out, slot, time, from }: Flight): readonly [number, number, number] {
    const [placeX, placeZ] = this.lying(slot);
    const to = out ? [placeX, this.places[slot]!.radius * DROP_FLAT, placeZ] : [placeX * 0.45, 0.6, 0.15];
    const length = out ? FLIGHT_OUT : FLIGHT_HOME;
    const rise = out ? 1.1 : 3.2;
    const part = clamp(time / length, 0, 1);
    // Just the gravity that ends on the goal in time.
    const gravity = (2 * (from[1]! - to[1]! + rise * length)) / length ** 2;
    // Outwards first, so that it falls beside the body and does not run down on it.
    const way = out ? part ** 0.6 : part;
    const mix = (axis: number) => from[axis]! + (to[axis]! - from[axis]!) * way;
    return [mix(0), from[1]! + rise * time - (gravity * time * time) / 2, mix(2)];
  }

  private readonly draw = () => {
    const { picture } = this;
    const side = Math.round(this.options.size * devicePixelRatio);
    // Both sides: a new canvas is 300 by 150.
    if (this.canvas.width !== side || this.canvas.height !== side) this.canvas.width = this.canvas.height = side;
    picture.dropCount = 0;
    this.slots.forEach((slot, index) => {
      addDrop(picture, this.lying(index), slot.radius, slot.flat, 0);
    });
    for (const flight of this.flights) {
      const [x, y, z] = this.flightPosition(flight);
      addDrop(picture, [x, z], this.places[flight.slot]!.radius, 1, Math.max(y, 0.05));
    }
    if (this.stage?.draw(this.target, picture)) this.painted = true;
    else if (!this.stage) this.showStill();
    // Else the context is away or its shader in the making: the last picture stays.
  };

  private readonly showStill = () => {
    void loadSheet().then((image) => {
      if (!this.painted && !this.destroyed) drawFromSheet(this.target, image, this.picture, this.state);
    }, () => undefined);
  };
}

export function createDamla(canvas: HTMLCanvasElement, options: DamlaOptions): Damla {
  return new Bot(canvas, options);
}
