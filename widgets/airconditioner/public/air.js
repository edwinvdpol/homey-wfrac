'use strict';

/* eslint-env browser */

const VERTEX_SHADER = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';

// The air leaves the outlet as a few thin sheets, seen in perspective. For every pixel:
// s = distance blown from the outlet, u = place along the outlet it came from.
const FRAGMENT_SHADER = `
  precision highp float;
  uniform float angle, travel, speed, level; uniform vec2 vane, turn; uniform vec3 tint;
  float hash(vec2 p) { p.y = mod(p.y, 256.); vec3 q = fract(p.xyx * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    vec2 px = vec2(gl_FragCoord.x, 320. - gl_FragCoord.y) * 2.;
    const float eye = 440., half_ = 134.;
    float X = px.x - 199., Y = px.y - 110., sum = 0.;
    float top = 94. + X * .017;
    for (int n = 0; n < 6; n++) {
      float k = float(n), a = angle + (k - 2.5) * .055;
      float s = eye * (Y - top) / (eye * sin(a) + Y * cos(a));
      if (s <= 0.) continue;
      float x = X * (eye - s * cos(a)) / eye;
      vec2 m = vane - turn * min(s / speed, 1.2) * .7;
      float mid = (m.x + m.y) * .5, dif = (m.y - m.x) / (2. * half_);
      float u = (x - s * mid) / max(.3, 1. + s * dif);
      float along = s + s * s / 700.;
      float q = (along - travel) * .02;
      float wob = smoothstep(0., 260., s);
      vec2 w = vec2(noise(vec2(u * .02 + k * 7., q)) - .5, noise(vec2(u * .02 + 40. + k * 5., q)) - .5);
      float uu = u + w.x * 70. * wob;
      float f = .55 * noise(vec2(uu * .05 + k * 13., q + w.y * wob * 1.5))
              + .3 * noise(vec2(uu * .13 + k * 17., q * 2. + w.y * wob * 2.))
              + .15 * noise(vec2(uu * .3 + k * 23., q * 4.));
      float wisp = smoothstep(.36, .78, f);
      float soft = 7. + s * .16;
      float edge = smoothstep(half_ + soft, half_ - soft, abs(u + w.x * 40. * wob));
      float reach = 150. + speed * .75;
      sum += (wisp * .85 + .12) * edge * exp(-s / reach) * smoothstep(0., 10., s);
    }
    float d = 1. - exp(-sum * .42 * level);
    d *= smoothstep(640., 470., px.y);
    gl_FragColor = vec4(tint * d, d) * .8;
  }
`;

// Draws the air leaving the unit, and the flap it leaves from
class Air {

  static FRAME_INTERVAL = 30; // Miliseconds
  static LOOP = 12800; // Distance after which the pattern of the air repeats itself

  constructor(canvas, flap) {
    this.flap = flap;
    this.gl = canvas.getContext('webgl', { premultipliedAlpha: true });
    this.still = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.travel = 900;
    this.time = 0;
    this.last = 0;

    // Without WebGL the widget works the same, only without visible air
    if (this.gl) this.prepare();

    canvas.addEventListener('webglcontextlost', (event) => event.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => this.prepare());
  }

  // Angle below horizontal in degrees, sides as the direction of the left and right vanes,
  // speed in pixels per second, level from 0 (no air) to 1
  set(target) {
    this.target = target;

    if (!this.frame) this.frame = requestAnimationFrame((now) => this.step(now));
  }

  step(now) {
    this.frame = requestAnimationFrame((next) => this.step(next));

    if (now - this.last < this.constructor.FRAME_INTERVAL) return;

    const elapsed = Math.min(now - this.last, 80) / 1000;
    this.last = now;

    this.advance(elapsed);
    this.draw();

    // Nothing moves when the unit is off
    if (this.target.level === 0 && this.now.level < 0.01) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }

  // Move the vanes towards their setting, or let them swing, and move the air along
  advance(elapsed) {
    const still = this.still.matches;
    const { swingVertical, swingHorizontal, auto3d } = this.target;

    if (!still) this.time += elapsed;

    const goal = { ...this.target };

    // The unit does not report the position of swinging vanes, so this is an impression.
    // With 3D AUTO the flap and both sides each keep their own rhythm.
    if (swingVertical || auto3d) goal.angle = 34 + 21 * Math.sin(this.time * 0.8);
    if (swingHorizontal || auto3d) {
      goal.left = 0.7 * Math.sin(this.time * 0.62);
      goal.right = 0.7 * Math.sin(this.time * 0.62 + (auto3d ? 1.5 : 0));
    }

    const old = this.now || goal;
    const ease = still || !this.now ? 1 : 1 - Math.exp(-elapsed * 3);

    this.now = {};

    for (const key of ['angle', 'left', 'right', 'speed', 'level']) {
      this.now[key] = old[key] + (goal[key] - old[key]) * ease;
    }

    // Air blown earlier lags behind the vanes
    this.turn = still || !elapsed ? [0, 0] : ['left', 'right'].map((key) => (this.now[key] - old[key]) / elapsed);

    if (!still) this.travel = (this.travel + elapsed * this.now.speed) % this.constructor.LOOP;
  }

  draw() {
    const { gl, now } = this;

    this.drawFlap(now.angle);

    if (!gl || gl.isContextLost()) return;

    gl.clear(gl.COLOR_BUFFER_BIT);

    if (now.level < 0.01) return;

    gl.uniform1f(this.uniforms.angle, Math.max(4, now.angle) * Math.PI / 180);
    gl.uniform2f(this.uniforms.vane, now.left, now.right);
    gl.uniform2f(this.uniforms.turn, ...this.turn);
    gl.uniform1f(this.uniforms.travel, this.travel);
    gl.uniform1f(this.uniforms.speed, now.speed);
    gl.uniform1f(this.uniforms.level, now.level);
    gl.uniform3f(this.uniforms.tint, ...this.target.tint.map((value) => value / 255));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  // The flap hangs from the lower edge of the unit
  drawFlap(angle) {
    const down = 4 + 7 * Math.sin(angle * Math.PI / 180);
    const out = 6 * Math.cos(angle * Math.PI / 180);

    this.flap.setAttribute('d', `M62 202 L336 207 L${334 + out * 0.4} ${206 + down} Q${337 - out} ${207.5 + down} 326 ${207.5 + down}
      L${72 - out} ${203 + down} Q${62 - out} ${203 + down} ${61 - out * 0.6} ${201 + down} Z`);
  }

  prepare() {
    const { gl } = this;
    const program = gl.createProgram();

    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX_SHADER], [gl.FRAGMENT_SHADER, FRAGMENT_SHADER]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }

    gl.bindAttribLocation(program, 0, 'p');
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('Air can not be drawn', gl.getProgramInfoLog(program));
      this.gl = null;

      return;
    }

    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.clearColor(0, 0, 0, 0);

    this.uniforms = {};

    for (const name of ['angle', 'vane', 'turn', 'travel', 'speed', 'level', 'tint']) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
  }

}

window.Air = Air;
