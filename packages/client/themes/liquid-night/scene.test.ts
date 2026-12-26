import { describe, expect, it, vi } from 'vitest';
import { SCENE_SCALE } from '../scene';
import { createLiquidNight } from './scene';

function fakeGl({ compiles = true } = {}) {
  const uniforms: Record<string, number[]> = {};
  const set = (name: string, ...values: number[]) => {
    uniforms[name] = values;
  };
  const gl = {
    createProgram: () => 'program',
    createShader: () => 'shader',
    createBuffer: () => 'buffer',
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    useProgram: vi.fn(),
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
    expect(uniforms.T).toEqual([40]);
    expect(accent(uniforms.C)).toBe('ff5a9c');
    scene.draw(0.35);
    expect(uniforms.T[0]).toBeCloseTo(41);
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
