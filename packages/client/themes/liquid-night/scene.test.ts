import { describe, expect, it, vi } from 'vitest';
import { SCENE_SCALE } from '../scene';
import { BACKGROUNDS } from './backgrounds';
import { clocksAt, createLiquidNight } from './scene';

function fakeGl({ compiles = true } = {}) {
  const uniforms: Record<string, number[]> = {};
  let textures = 0;
  const set = (name: string, ...values: number[]) => {
    uniforms[name] = values;
  };
  const gl = {
    NO_ERROR: 0,
    getError: vi.fn(() => 0),
    createProgram: () => 'program',
    createShader: () => 'shader',
    createBuffer: () => 'buffer',
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    useProgram: vi.fn(),
    createTexture: () => ++textures,
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    copyTexImage2D: vi.fn(),
    deleteTexture: vi.fn(),
    enable: vi.fn(),
    blendFunc: vi.fn(),
    disable: vi.fn(),
    uniform1i: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getShaderParameter: () => compiles,
    getShaderInfoLog: () => 'bad token',
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    getAttribLocation: () => 0,
    getUniformLocation: (_: unknown, name: string) => name,
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    viewport: vi.fn(),
    drawArrays: vi.fn(),
    deleteProgram: vi.fn(),
    deleteShader: vi.fn(),
    deleteBuffer: vi.fn(),
    uniform1f: set,
    uniform2f: set,
    uniform1fv: (name: string, values: Float32Array) => set(name, ...values),
    uniform3fv: (name: string, values: Float32Array) => set(name, ...values),
  };
  return { gl: gl as unknown as WebGL2RenderingContext, raw: gl, uniforms };
}

const hex = (values: number[]) =>
  values.map((v) =>
    Math.round(v * 255)
      .toString(16)
      .padStart(2, '0'),
  );
const accent = (dye: number[]) => hex(dye.slice(9, 12)).join('');

describe('Liquid Night', () => {
  it("feeds the shader the owner's values", () => {
    const { gl, uniforms } = fakeGl();
    const scene = createLiquidNight(gl, { options: {}, still: false });
    scene.resize(720, 450);
    scene.draw(0);
    expect(uniforms.R).toEqual([720, 450]);
    expect(uniforms.D).toEqual([1 / SCENE_SCALE]);
    expect(uniforms.G).toEqual([0.66]);
    // Its clock, 40 on the prototype's and a fifth as fast.
    expect(uniforms.P[0]).toBeCloseTo(40 * 0.2);
    expect(accent(uniforms.C)).toBe('ff5a9c');
    scene.draw(0.35);
    expect(uniforms.P[0]).toBeCloseTo(41 * 0.2);
  });

  it.each([
    ['violet', 'a98bff'],
    ['ember', 'ff9455'],
    ['lagoon', '6ff0dc'],
    ['nonsense', 'ff5a9c'],
  ])('colour %s', (colour, expected) => {
    const { gl, uniforms } = fakeGl();
    createLiquidNight(gl, { options: { colour }, still: false }).draw(0);
    expect(accent(uniforms.C)).toBe(expected);
  });

  it('eases to a new colour', () => {
    const { gl, uniforms } = fakeGl();
    const scene = createLiquidNight(gl, { options: {}, still: false });
    scene.draw(0);
    scene.update({ options: { colour: 'lagoon' }, still: false });
    scene.draw(0.1);
    const green = uniforms.C[10] * 255;
    expect(green).toBeGreaterThan(0x5a);
    expect(green).toBeLessThan(0xf0);
    scene.draw(4);
    expect(accent(uniforms.C)).toBe('6ff0dc');
  });

  it('takes a new colour at once when still', () => {
    const { gl, uniforms } = fakeGl();
    const scene = createLiquidNight(gl, { options: {}, still: true });
    scene.draw(0);
    scene.update({ options: { colour: 'lagoon' }, still: true });
    scene.draw(0);
    expect(accent(uniforms.C)).toBe('6ff0dc');
  });

  it('throws when the shader fails to compile', () => {
    const { gl } = fakeGl({ compiles: false });
    expect(() => createLiquidNight(gl, { options: {}, still: false })).toThrow('bad token');
  });

  it('frees what it made', () => {
    const { gl, raw } = fakeGl();
    createLiquidNight(gl, { options: {}, still: false }).dispose();
    expect(raw.deleteProgram).toHaveBeenCalled();
    expect(raw.deleteShader).toHaveBeenCalledTimes(2);
    expect(raw.deleteBuffer).toHaveBeenCalled();
  });
});

const mist = { background: 'mist', colour: 'dusk' };
const look = (options: Record<string, string>, still = false) => ({ options, still });

describe('a change of background', () => {
  const started = (still = false) => {
    const fake = fakeGl();
    const scene = createLiquidNight(fake.gl, look({ background: 'dunes', colour: 'moon' }, still));
    scene.resize(720, 450);
    scene.draw(0);
    return { ...fake, scene };
  };
  it('frees the old scene before creating the new one and fades its frozen frame', () => {
    const t = started();
    t.scene.draw(100);
    t.scene.update(look(mist));
    t.scene.draw(100.05);
    expect(t.raw.copyTexImage2D).toHaveBeenCalledOnce();
    expect(t.raw.copyTexImage2D.mock.invocationCallOrder[0]).toBeLessThan(
      t.raw.deleteProgram.mock.invocationCallOrder[0],
    );
    expect(t.raw.deleteProgram).toHaveBeenCalledTimes(1);
    expect(t.raw.deleteProgram.mock.invocationCallOrder[0]).toBeLessThan(
      t.raw.linkProgram.mock.invocationCallOrder[1],
    );
    expect(t.raw.useProgram).toHaveBeenNthCalledWith(2, null);
    expect(t.raw.useProgram.mock.invocationCallOrder[1]).toBeLessThan(
      t.raw.deleteProgram.mock.invocationCallOrder[0],
    );
    expect(t.raw.deleteShader).toHaveBeenCalledTimes(2);
    expect(t.raw.deleteBuffer).toHaveBeenCalledTimes(1);
    expect(accent(t.uniforms.C)).toBe('e59a9e');
    expect(t.uniforms.R).toEqual([720, 450]);
    expect(t.uniforms.P).toEqual([...clocksAt(BACKGROUNDS.mist, 0)]);
    expect(t.uniforms.G).toEqual([1]);
    expect(t.uniforms.opacity).toEqual([1]);
    t.scene.draw(100.4);
    expect(t.uniforms.opacity[0]).toBeCloseTo(0.5);
    expect(t.raw.deleteTexture).not.toHaveBeenCalled();
    t.scene.draw(100.76);
    expect(t.raw.deleteTexture).toHaveBeenCalledOnce();
    expect(t.raw.deleteProgram).toHaveBeenCalledTimes(2);
  });

  it('freezes the last blend at its original opacity before freeing it', () => {
    const t = started();
    t.scene.update(look(mist));
    t.scene.draw(0.05);
    t.scene.draw(0.25);
    const opacity = t.uniforms.opacity[0];
    const previousBlend = t.raw.enable.mock.calls.length;
    t.raw.copyTexImage2D.mockImplementationOnce(() => {
      expect(t.raw.enable).toHaveBeenCalledTimes(previousBlend + 1);
      expect(t.uniforms.opacity).toEqual([opacity]);
      expect(t.raw.deleteTexture).not.toHaveBeenCalled();
    });
    t.scene.update(look({ background: 'paper', colour: 'plum' }));
    t.scene.draw(0.28);
    expect(t.raw.deleteTexture.mock.calls).toEqual([[1]]);
    expect(t.raw.copyTexImage2D).toHaveBeenCalledTimes(2);
    t.scene.dispose();
    expect(t.raw.deleteTexture.mock.calls).toEqual([[1], [2]]);
  });

  it('releases both textures when the interrupted freeze fails', () => {
    const t = started();
    t.scene.update(look(mist));
    t.scene.draw(0.05);
    t.scene.draw(0.25);
    t.raw.getError.mockReturnValueOnce(1282);
    t.scene.update(look({ background: 'paper', colour: 'plum' }));
    expect(() => t.scene.draw(0.28)).toThrow('WebGL error 1282');
    expect(t.raw.deleteTexture.mock.calls).toEqual([[2], [1]]);
    t.scene.dispose();
    expect(t.raw.deleteTexture).toHaveBeenCalledTimes(2);
  });

  it('is at once where nothing may move', () => {
    const t = started(true);
    t.scene.update(look(mist, true));
    t.scene.draw(0);
    expect(t.uniforms.G).toEqual([1]);
    expect(accent(t.uniforms.C)).toBe('e59a9e');
    expect(t.raw.copyTexImage2D).not.toHaveBeenCalled();
    expect(t.raw.linkProgram).toHaveBeenCalledTimes(2);
  });

  it('drops an active fade when the scene is told to hold still', () => {
    const t = started();
    t.scene.update(look(mist));
    t.scene.draw(0.1);
    t.scene.update(look(mist, true));
    t.scene.draw(0);
    expect(t.uniforms.G).toEqual([1]);
    expect(t.raw.deleteTexture).toHaveBeenCalledOnce();
    expect(t.uniforms.P).toEqual([...clocksAt(BACKGROUNDS.mist, 0)]);
  });

  it('is settled before it and after it, not during it', () => {
    const t = started();
    expect(t.scene.settled()).toBe(true);
    t.scene.update(look(mist));
    expect(t.scene.settled()).toBe(false);
    t.scene.draw(0.1);
    expect(t.scene.settled()).toBe(false);
    for (let at = 4; at < 90; at++) t.scene.draw(at / 30);
    expect(t.scene.settled()).toBe(true);
  });

  it('shows the first background for one it does not know', () => {
    const { gl, uniforms } = fakeGl();
    createLiquidNight(gl, look({ background: 'constructor', colour: 'toString' })).draw(0);
    expect(accent(uniforms.C)).toBe('ff5a9c');
  });
});

const WEEK_S = 7 * 24 * 3600;
describe.each(Object.entries(BACKGROUNDS))('the clocks of %s', (id, background) => {
  const { clocks, pace } = background;
  const apart = (a: number, b: number, period: number) => {
    const d = Math.abs(a - b) % period;
    return Math.min(d, period - d);
  };

  it('uses the correct first moving frame and still frame', () => {
    const { gl, uniforms } = fakeGl();
    const options = { background: id };
    const scene = createLiquidNight(gl, { options, still: false });
    scene.draw(0);
    expect(uniforms.P).toEqual([...clocksAt(background, 0)]);
    scene.update({ options, still: true });
    scene.draw(12);
    expect(uniforms.P).toEqual([...clocksAt(background, 0, true)]);
    if (id !== 'star-trails') {
      expect(background.start).toBeUndefined();
      expect(clocksAt(background, 0)).toEqual(clocksAt(background, 0, true));
    }
  });

  it('stay small for a week, so that a frame is still a fine step', () => {
    for (const seconds of [0, 60, WEEK_S, WEEK_S * 4]) {
      clocksAt(background, seconds).forEach((value, i) => {
        expect(Math.abs(value)).toBeLessThanOrEqual(clocks[i].period / 2 + 1e-3);
      });
    }
    for (const at of [WEEK_S, WEEK_S + 1 / 3]) {
      const [a, b] = [clocksAt(background, at), clocksAt(background, at + 1 / 30)];
      clocks.forEach(({ rate, period }, i) => {
        const step = (rate * pace) / 30;
        // Off by less than a hundredth of the fastest wave's turn, where a growing clock is off by whole steps.
        expect(Math.abs(apart(a[i], b[i], period) - step)).toBeLessThan(6e-5);
      });
    }
  });

  it('start over without a jump', () => {
    clocks.forEach(({ rate, period }, i) => {
      const wraps = (period / 2 / rate - (background.start ?? background.still)) / pace;
      const at = wraps < 0 ? wraps + period / rate / pace : wraps;
      const [before, after] = [at - 1e-3, at + 1e-3].map((s) => clocksAt(background, s)[i]);
      expect(Math.abs(after - before)).toBeGreaterThan(period * 0.9);
      expect(apart(before, after, period)).toBeLessThan(0.02);
    });
  });
});

it('keeps the Star Trails rings in place while the still skips the meteor', () => {
  const stars = BACKGROUNDS['star-trails'];
  const moving = clocksAt(stars, 0);
  const still = clocksAt(stars, 0, true);
  const meteorPhase = (clock: number) => (clock - Math.floor(clock)) * 11;
  expect(stars.start).toBe(200);
  expect(moving[0]).toBeCloseTo(still[0], 6);
  expect(meteorPhase(moving[2])).toBeLessThan(1.15);
  expect(meteorPhase(still[2])).toBeGreaterThan(1.15);
});
