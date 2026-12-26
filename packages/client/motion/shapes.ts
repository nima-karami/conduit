import { createPainter, openContext } from '../themes/scene-context';
import type { Box } from './piece';

export interface Shape {
  box: Box;
  radius: number;
  /** How far it reaches for its neighbours, in CSS pixels. */
  blend: number;
  /** Shapes of one field melt together. Shapes of the same field follow each other. */
  field: number;
  /** How strongly it throws a floating thing's shadow, from 0 to 1; null is a panel's shadow. */
  lift: number | null;
}
/** Over which heights a layer turns from the panels' colours into the raised ones, in that order;
 *  upward where `from` is the lower one. Null is not at all. */
export type Raise = readonly [from: number, to: number] | null;

export interface Renderer {
  draw(out: CanvasRenderingContext2D, shapes: readonly Shape[], raise: Raise): void;
  /** Reads the theme's colours and the window's size again. */
  measure(): void;
  /** Gives back the memory of the picture until the next draw. */
  rest(): void;
  dispose(): void;
}

export const MAX_SHAPES = 24;
const MAX_SCALE = 2;

// Rounded boxes as distances, melted into each other where they come near. The numbers are the
// approved prototype's; the shadow is the one CSS paints, so a panel that has settled looks the same
// drawn either way.
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec4 B[${MAX_SHAPES}];uniform vec4 C[${MAX_SHAPES}];uniform int N;uniform float S;uniform float H;
uniform vec3 P[2];uniform vec3 E[2];uniform vec3 G[2];uniform vec2 U;out vec4 o;
vec3 box(vec2 p,vec4 b,float r){vec2 q=p-b.xy;vec2 a=abs(q)-b.zw+r;vec2 m=max(a,0.);float l=length(m);vec2 g=l>0.?m/l:(a.x>a.y?vec2(1.,0.):vec2(0.,1.));return vec3(l+min(max(a.x,a.y),0.)-r,g*sign(q));}
vec3 join(vec3 a,vec3 b,float k){k=max(k*clamp(1.-dot(a.yz,b.yz),0.,1.),.01);float h=clamp(.5+.5*(b.x-a.x)/k,0.,1.);return vec3(mix(b.x,a.x,h)-k*h*(1.-h),mix(b.yz,a.yz,h));}
float field(vec2 p,bool low){float best=1e4,at=-1.;vec3 s=vec3(1e4,0.,1.);
for(int i=0;i<N;i++){if(low&&C[i].w>=0.)continue;vec3 b=box(p,B[i],min(C[i].x,min(B[i].z,B[i].w)));
if(C[i].z!=at){best=min(best,s.x);s=b;at=C[i].z;}else s=join(s,b,max(C[i].y,.01));}
return min(best,s.x);}
float shadow(vec3 g,float d){return g.z/(1.+exp(1.7*d/g.y));}
void main(){
vec2 p=vec2(gl_FragCoord.x,H-gl_FragCoord.y)/S;
float d=field(p,false),w=max(.55,.55/S),up=U.x<=U.y?smoothstep(U.x,U.y,p.y):1.-smoothstep(U.y,U.x,p.y);
vec3 fill=mix(P[0],P[1],up),edge=mix(E[0],E[1],up);
fill=mix(fill,edge,smoothstep(-1.-w,-1.+w,d));
float A=smoothstep(w,-w,d),shade=0.;
if(A<1.){shade=shadow(G[0],field(p-vec2(0.,G[0].x),true));
for(int i=0;i<N;i++)if(C[i].w>0.)shade=1.-(1.-shade)*(1.-C[i].w*shadow(G[1],box(p-vec2(0.,G[1].x),B[i],C[i].x).x));}
o=vec4(fill*A,A+(1.-A)*shade);
}`;

type Rgba = readonly [number, number, number, number];

/** Whatever way a theme writes a colour, one painted pixel tells what it is. */
function colourReader(): (css: string) => Rgba {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pixel = canvas.getContext('2d', { willReadFrequently: true });
  return (css) => {
    if (!pixel) return [0, 0, 0, 1];
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = css;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    return [r / 255, g / 255, b / 255, a / 255];
  };
}

/** A theme's shadow (`0 10px 30px rgba(0, 0, 0, 0.35)`) as offset, softness and strength. */
function shadow(css: string, colour: (css: string) => Rgba): [number, number, number] {
  const [, down, blur, ink] = css.trim().match(/^\S+\s+(\S+)\s+(\S+)\s+(.+)$/) ?? [];
  if (!ink) return [0, 1, 0];
  return [Number.parseFloat(down), Math.max(1, Number.parseFloat(blur) / 2), colour(ink)[3]];
}

export function createRenderer(onLost: () => void): Renderer {
  const canvas = document.createElement('canvas');
  const gl = openContext(canvas, true, onLost);
  const { at, draw, dispose } = createPainter(gl, FRAGMENT);
  const uniform = {
    B: at('B'),
    C: at('C'),
    N: at('N'),
    S: at('S'),
    H: at('H'),
    P: at('P'),
    E: at('E'),
    G: at('G'),
    U: at('U'),
  };
  const colour = colourReader();
  const boxes = new Float32Array(MAX_SHAPES * 4);
  const traits = new Float32Array(MAX_SHAPES * 4);
  let size = { width: 1, height: 1 };

  return {
    measure() {
      const scale = Math.min(MAX_SCALE, window.devicePixelRatio || 1);
      size = {
        width: Math.round(window.innerWidth * scale),
        height: Math.round(window.innerHeight * scale),
      };
      const tokens = getComputedStyle(document.documentElement);
      const token = (name: string) => tokens.getPropertyValue(name).trim();
      const fills = [colour(token('--panel')), colour(token('--raise'))];
      const lines = [colour(token('--border')), colour(token('--border-2'))];
      const edges = fills.map((fill, i) =>
        [0, 1, 2].map((c) => fill[c] + (lines[i][c] - fill[c]) * lines[i][3]),
      );
      gl.uniform3fv(uniform.P, new Float32Array(fills.flatMap((fill) => fill.slice(0, 3))));
      gl.uniform3fv(uniform.E, new Float32Array(edges.flat()));
      const shadows = ['--elev-1', '--elev-3'].flatMap((name) => shadow(token(name), colour));
      gl.uniform3fv(uniform.G, new Float32Array(shadows));
      gl.uniform1f(uniform.S, scale);
      gl.uniform1f(uniform.H, size.height);
    },
    draw(out, shapes, raise) {
      const { width, height } = size;
      // Setting a canvas size clears it even when it is the same size.
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      if (out.canvas.width !== width || out.canvas.height !== height) {
        out.canvas.width = width;
        out.canvas.height = height;
      }
      let count = 0;
      for (const { box, radius, blend, field, lift } of shapes) {
        const [left, top, right, bottom] = box;
        if (right - left < 1.2 || bottom - top < 1.2 || count === MAX_SHAPES) continue;
        boxes.set(
          [(left + right) / 2, (top + bottom) / 2, (right - left) / 2, (bottom - top) / 2],
          count * 4,
        );
        traits.set([radius, blend, field, lift ?? -1], count * 4);
        count++;
      }
      gl.uniform4fv(uniform.B, boxes);
      gl.uniform4fv(uniform.C, traits);
      gl.uniform1i(uniform.N, count);
      gl.uniform2f(uniform.U, raise?.[0] ?? 1e6, raise?.[1] ?? 2e6);
      draw();
      out.globalCompositeOperation = 'copy';
      out.drawImage(canvas, 0, 0);
    },
    rest() {
      canvas.width = canvas.height = 1;
    },
    dispose() {
      dispose();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.width = canvas.height = 1;
    },
  };
}
