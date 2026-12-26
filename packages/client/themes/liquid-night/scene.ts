import { SCENE_SCALE, type SceneFactory, type SceneState } from '../scene';
import { createPainter } from '../scene-context';

/** Four dyes from deep to light (the last is the glint), then the cool one they fold into. */
const DYES: Record<string, readonly string[]> = {
  magenta: ['090310', '3a0830', '7e1250', 'ff5a9c', '2a1a78'],
  violet: ['05040f', '1a0d48', '44209a', 'a98bff', '0d3f8c'],
  ember: ['0b0405', '3a0d0a', '842813', 'ff9455', '5a1046'],
  lagoon: ['02080c', '04303c', '0a5a66', '6ff0dc', '1b2f92'],
};
// The owner's tuning: Glow 33 and Flow 100 on the prototype's sliders, and where its clock starts.
const GLOW = 33 / 50;
const PACE = 100 / 35;
const EPOCH = 40;
const EASE_PER_S = 5;

// Slow folds of dyed liquid: the plane is bent by itself a few times, light sits on the crests.
// The plane is measured in CSS pixels from the window's middle, so folds never stretch.
const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 R;uniform float D;uniform float T;uniform float G;uniform vec3 C[5];out vec4 o;
float hash(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
vec3 liquid(vec2 p){
vec2 u=p/430.;float t=T*.2;u*=mat2(.82,-.57,.57,.82);vec2 w=u;
for(int i=1;i<6;i++){float f=float(i);w+=vec2(sin(w.y*f*.95+t*(.7+.13*f)+f*1.7),cos(w.x*f*.88-t*(.6+.11*f)+f*2.3))*.58/f;}
float a=.5+.5*sin(w.x*1.7+w.y*.8),b=.5+.5*sin(w.y*1.6-w.x*.5+t*.8+1.3),silk=.5+.5*sin(w.x*7.+w.y*4.+a*3.);
float body=smoothstep(.25,.95,a);
vec3 c=C[0];c=mix(c,C[4]*.42,smoothstep(.45,1.,b)*.6);c=mix(c,C[1],body*.9);c=mix(c,C[2],smoothstep(.6,1.,a)*(.3+.6*b)*(.55+.45*silk));
c*=.8+.32*silk*body;c+=C[3]*pow(a,26.)*pow(silk,3.)*b*.34;
return mix(C[0],c,G);}
void main(){vec2 p=(vec2(gl_FragCoord.x,R.y-gl_FragCoord.y)-R*.5)*D;
o=vec4(liquid(p)+(hash(gl_FragCoord.xy)-.5)*.012,1.);}`;

function dyes({ options }: SceneState): Float32Array {
  const hues = DYES[options.colour] ?? DYES.magenta;
  return new Float32Array(
    hues.flatMap((hex) => [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)),
  );
}

export const createLiquidNight: SceneFactory = (gl, state) => {
  const { at, draw, dispose } = createPainter(gl, FRAGMENT);
  const uniform = { R: at('R'), D: at('D'), T: at('T'), G: at('G'), C: at('C') };
  gl.uniform1f(uniform.D, 1 / SCENE_SCALE);
  gl.uniform1f(uniform.G, GLOW);

  let still = state.still;
  let target = dyes(state);
  const dye = target.slice();
  let last = 0;

  return {
    resize(width, height) {
      gl.viewport(0, 0, width, height);
      gl.uniform2f(uniform.R, width, height);
    },
    draw(seconds) {
      const k = still ? 1 : 1 - Math.exp(-(seconds - last) * EASE_PER_S);
      last = seconds;
      for (let i = 0; i < dye.length; i++) dye[i] += (target[i] - dye[i]) * k;
      gl.uniform1f(uniform.T, EPOCH + seconds * PACE);
      gl.uniform3fv(uniform.C, dye);
      draw();
    },
    update(next) {
      still = next.still;
      target = dyes(next);
    },
    dispose,
  };
};
