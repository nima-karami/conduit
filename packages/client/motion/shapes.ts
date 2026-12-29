import { createPainter, openContext } from '../themes/scene-context';
import { POINTS } from './body';
import type { Box } from './piece';

export interface Shape {
  box: Box;
  /** The points of its edges, left, top, right, bottom, where these are not straight. */
  strings: readonly ArrayLike<number>[] | null;
  radius: number;
  /** How far it reaches for its kin, in CSS pixels; of two, the shorter reach counts. */
  reach: number;
  /** The places in the list of those it melts together with. One of the two has to know. */
  kin: readonly number[];
  /** How far it keeps from all others, or null where they may lie over each other. */
  gap: number | null;
  /** How round the line is along which it is pressed against others. */
  soft: number;
  /** How strongly it throws a floating thing's shadow, from 0 to 1; null is a panel's shadow. */
  lift: number | null;
  tone: Tone;
  /** How much of the wine fill and lit rim of the app's start it has, from 0 (as when absent) to 1. */
  wet?: number;
}
/** The panels' colours, those of what floats, or any two that CSS can write. */
export type Tone = 'panel' | 'raised' | Paint;
export interface Paint {
  readonly fill: string;
  readonly edge: string;
}

export interface Renderer {
  draw(out: CanvasRenderingContext2D, shapes: readonly Shape[]): void;
  /** Reads the theme's colours and the window's size again. */
  measure(): void;
  /** Gives back the memory of the picture until the next draw. */
  rest(): void;
  /** Leaves it, compiled, to the next who asks for one: compiling costs several frames. */
  handOn(): void;
  dispose(): void;
}

export const MAX_SHAPES = 24;
/** None at all would be a division by zero. */
const NO_REACH = 0.01;
const NO_GAP = -1000;
const MAX_SCALE = 2;
const TONES: Record<Extract<Tone, string>, Paint> = {
  panel: { fill: '--panel', edge: '--border' },
  raised: { fill: '--raise', edge: '--border-2' },
};
/** Further in than any melting, rounding or gap reaches. */
const DEEP = 40;

// Rounded boxes as distances, their edges bowed by a smooth curve through the points of each string.
// Kin are melted into each other where they come near; all others keep their gap, and where they are
// pressed together the line between them is a rounded one. The shadow is the one CSS paints, so a
// panel that has settled looks the same drawn either way.
const FRAGMENT = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D D;uniform vec4 F[${MAX_SHAPES}];uniform vec4 J[${MAX_SHAPES}];uniform vec4 I[${MAX_SHAPES}];uniform vec4 C[${MAX_SHAPES}];uniform vec2 T[${MAX_SHAPES}];uniform int K[${MAX_SHAPES}];
uniform int N;uniform float S;uniform float H;uniform float W;uniform bool V;
uniform vec3 P[${MAX_SHAPES}];uniform vec3 E[${MAX_SHAPES}];uniform vec3 G[2];out vec4 o;
// Whose colours a place has.
int own=0;
// How wet it is there: between two bodies the one runs into the other.
float wet=0.;
struct Near{vec3 d;vec3 c;};
vec4 bow(int b,float s,out vec4 slope){float x=clamp(s,0.,1.)*${POINTS - 1}.;int i=min(int(x),${POINTS - 2});float t=x-float(i),u=1.-t;
vec4 a=texelFetch(D,ivec2(max(i-1,0),b),0),c=texelFetch(D,ivec2(i,b),0),d=texelFetch(D,ivec2(i+1,b),0),e=texelFetch(D,ivec2(min(i+2,${POINTS - 1}),b),0);
slope=s<0.||s>1.?vec4(0.):(-u*u*a+(3.*t*t-4.*t)*c+(-3.*t*t+2.*t+1.)*d+t*t*e)*.5*${POINTS - 1}.;
return (u*u*u*a+(3.*t*t*t-6.*t*t+4.)*c+(-3.*t*t*t+3.*t*t+3.*t+1.)*d+t*t*t*e)/6.;}
Near body(vec2 p,int i,float most){vec4 f=F[i];vec2 z=max(f.zw-f.xy,vec2(1.)),away=max(J[i].xy-p,p-J[i].zw);float far=max(away.x,away.y);
if(far>most){vec3 none=vec3(far,0.,1.);return Near(none,none);}
vec2 q=(p-f.xy)/z;vec4 da=vec4(0.),db=da,a=f,b=f;if(J[i]!=I[i]){a=bow(i,q.y,da);b=bow(i,q.x,db);}
float cx=(a.x+a.z)*.5,hx=(a.z-a.x)*.5,cy=(b.y+b.w)*.5,hy=(b.w-b.y)*.5;bool r=p.x>cx,d=p.y>cy;
float sx=(r?da.z:da.x)/z.y,sy=(d?db.w:db.y)/z.x,R=max(0.,min(C[i].x,min(hx,hy)));
vec2 w=vec2(abs(p.x-cx)-hx,abs(p.y-cy)-hy)+R,m=max(w,0.);float l=length(m);vec2 g=vec2(r?1.:-1.,d?1.:-1.);
vec2 k=l>0.?m/l:(w.x>w.y?vec2(1.,0.):vec2(0.,1.));
vec2 n=k.x*vec2(g.x,-sx*g.x)+k.y*vec2(-sy*g.y,g.y);
// A leaning edge is nearer than it is straight across.
float e=max(length(n),.7);vec3 v=vec3((l+min(max(w.x,w.y),0.)-R)/e,n/e);
float soft=T[i].y;if(soft<.5||l>0.)return Near(v,v);
float h=max(soft-abs(w.x-w.y),0.)/soft,t=clamp(.5+.5*(w.x-w.y)/soft,0.,1.);
n=normalize(mix(vec2(-sy*g.y,g.y),vec2(g.x,-sx*g.x),t));return Near(v,vec3((min(max(w.x,w.y)+h*h*soft*.25,0.)-R)/e,n));}
vec3 join(vec3 a,vec3 b,float k){k=max(k*clamp(1.-dot(a.yz,b.yz),0.,1.),.01);float h=clamp(.5+.5*(b.x-a.x)/k,0.,1.);return vec3(mix(b.x,a.x,h)-k*h*(1.-h),mix(b.yz,a.yz,h));}
float field(vec2 p,bool low){Near b[${MAX_SHAPES}];int m=-1;float best=1e9;
for(int i=0;i<N;i++){if(low&&C[i].z>=0.)continue;b[i]=body(p,i,90.);if(b[i].c.x<best){best=b[i].c.x;m=i;}}
if(m<0)return 1e4;
if(!low){own=m;if(V){float all=0.;wet=0.;for(int i=0;i<N;i++){float near=exp((best-b[i].c.x)/14.);wet+=near*C[i].w;all+=near;}wet/=all;}}
vec3 s=vec3(1e4,0.,1.),c=s,other=s;float gap=0.,reach=0.;bool first=true;
for(int i=0;i<N;i++){if(low&&C[i].z>=0.)continue;
if(i==m||(K[m]&(1<<i))!=0){if(first){s=b[i].d;c=b[i].c;reach=C[i].y;first=false;}
else{float k=min(C[i].y,reach);s=join(s,b[i].d,k);c=join(c,b[i].c,k);reach=max(reach,C[i].y);}}
else if(b[i].c.x<other.x){other=b[i].c;gap=T[i].x;}}
gap=max(gap,T[m].x);
if(gap<-100.||other.x>60.)return s.x;
return max(s.x,((c.x-other.x)*.5+gap*.5)/max(length(c.yz-other.yz)*.5,.12));}
// Far inside one, and clear of all it has to keep from: there no edge can change the colour, and
// that is most of the window.
bool deep(vec2 p){if(V)return false;for(int i=N-1;i>=0;i--){vec2 q=min(p-I[i].xy,I[i].zw-p);if(min(q.x,q.y)<${DEEP}.)continue;
bool clear=true;for(int j=0;j<N;j++){if(j==i||(K[i]&(1<<j))!=0)continue;vec2 a=max(J[j].xy-p,p-J[j].zw);if(max(a.x,a.y)<12.){clear=false;break;}}
if(clear){own=i;return true;}}return false;}
float shadow(vec3 g,float d){return g.z/(1.+exp(1.7*d/g.y));}
void main(){
vec2 p=vec2(gl_FragCoord.x,H-gl_FragCoord.y)/S;
float d=deep(p)?-1e3:field(p,false),w=max(.55,.55/S);
float edge=smoothstep(-1.-w,-1.+w,d);
vec3 fill=mix(P[own],E[own],edge);
if(wet>0.){
// Its own slope tells which way the outline faces.
vec2 n=vec2(dFdx(d),-dFdy(d))*S;
// Where two bodies meet the slope jumps, and a line would light up there.
float steep=length(n),l=clamp(steep,.35,1.5),deepIn=max(-d/l,0.),slope=smoothstep(.35,.95,steep)*smoothstep(2.4,1.5,steep),lit=dot(n/l,normalize(vec2(-.35,-.94)));
vec3 wine=mix(vec3(.058,.045,.084),vec3(.088,.042,.070),smoothstep(-.1,1.05,gl_FragCoord.x/W+.25-p.y*S/(H*2.7)));
vec3 under=mix(P[own],wine,wet);
under+=vec3(.2,.115,.175)*wet*(exp(-deepIn/7.)*(.28+.72*max(lit,0.))+.22*exp(-deepIn/34.)*max(lit,0.))*1.05*slope;
under*=1.-.38*wet*exp(-deepIn/16.)*max(-lit,0.);
fill=mix(under,mix(E[own],vec3(.54,.32,.43),wet),edge);}
float A=smoothstep(w,-w,d),shade=0.;
if(A<1.){shade=shadow(G[0],field(p-vec2(0.,G[0].x),true));
for(int i=0;i<N;i++)if(C[i].z>0.)shade=1.-(1.-shade)*(1.-C[i].z*shadow(G[1],body(p-vec2(0.,G[1].x),i,160.).d.x));}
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

/**
 * Compiles the shader and waits for it to have drawn: the card's driver keeps it for the page's own
 * context, and some drivers only finish it at the first drawing.
 */
export function compileShapes(canvas: OffscreenCanvas): void {
  const gl = openContext(canvas, true, () => {});
  const { draw, dispose } = createPainter(gl, FRAGMENT);
  draw();
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  dispose();
  gl.getExtension('WEBGL_lose_context')?.loseContext();
}

/** Gives the renderer that was handed on to its next owner. */
let handedOn: ((onLost: () => void) => Renderer) | null = null;

export function createRenderer(onLost: () => void): Renderer {
  if (handedOn) return handedOn(onLost);
  const canvas = document.createElement('canvas');
  let lost = onLost;
  const gl = openContext(canvas, true, () => lost());
  const { at, draw, dispose } = createPainter(gl, FRAGMENT);
  const uniform = {
    F: at('F'),
    J: at('J'),
    I: at('I'),
    C: at('C'),
    T: at('T'),
    K: at('K'),
    N: at('N'),
    S: at('S'),
    H: at('H'),
    W: at('W'),
    V: at('V'),
    P: at('P'),
    E: at('E'),
    G: at('G'),
  };
  const colour = colourReader();
  /** What a tone comes to, read once for each move. */
  const mixed = new Map<Tone, readonly [fill: readonly number[], edge: readonly number[]]>();
  const fills = new Float32Array(MAX_SHAPES * 3);
  const edges = new Float32Array(MAX_SHAPES * 3);
  const cssOf = (name: string) =>
    name.startsWith('--')
      ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
      : name;
  function mix(tone: Tone) {
    const known = mixed.get(tone);
    if (known) return known;
    const { fill, edge } = typeof tone === 'string' ? TONES[tone] : tone;
    const under = colour(cssOf(fill)).slice(0, 3);
    const line = colour(cssOf(edge));
    const pair = [under, under.map((c, i) => c + (line[i] - c) * line[3])] as const;
    mixed.set(tone, pair);
    return pair;
  }
  const boxes = new Float32Array(MAX_SHAPES * 4);
  /** The furthest that the strings reach. */
  const bounds = new Float32Array(MAX_SHAPES * 4);
  /** Where every string leaves them whole. */
  const wholes = new Float32Array(MAX_SHAPES * 4);
  const traits = new Float32Array(MAX_SHAPES * 4);
  const spaces = new Float32Array(MAX_SHAPES * 2);
  const kinship = new Int32Array(MAX_SHAPES);
  /** One row for each shape, one texel for each point of its four strings. */
  const points = new Float32Array(POINTS * MAX_SHAPES * 4);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  let size = { width: 1, height: 1 };

  const renderer: Renderer = {
    measure() {
      const scale = Math.min(MAX_SCALE, window.devicePixelRatio || 1);
      size = {
        width: Math.round(window.innerWidth * scale),
        height: Math.round(window.innerHeight * scale),
      };
      const tokens = getComputedStyle(document.documentElement);
      const token = (name: string) => tokens.getPropertyValue(name).trim();
      mixed.clear();
      const shadows = ['--elev-1', '--elev-3'].flatMap((name) => shadow(token(name), colour));
      gl.uniform3fv(uniform.G, new Float32Array(shadows));
      gl.uniform1f(uniform.S, scale);
      gl.uniform1f(uniform.H, size.height);
      gl.uniform1f(uniform.W, size.width);
    },
    draw(out, shapes) {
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
      const drawn = shapes
        .map((_, i) => i)
        .filter((i) => {
          const [left, top, right, bottom] = shapes[i].box;
          return right - left >= 1.2 && bottom - top >= 1.2;
        })
        .slice(0, MAX_SHAPES);
      kinship.fill(0);
      for (const [row, i] of drawn.entries()) {
        const { box, strings, radius, reach, kin, gap, soft, lift, tone, wet = 0 } = shapes[i];
        const [fill, line] = mix(tone);
        fills.set(fill, row * 3);
        edges.set(line, row * 3);
        boxes.set(box, row * 4);
        for (let edge = 0; edge < 4; edge++) {
          const [furthest, nearest] = edge < 2 ? [Math.min, Math.max] : [Math.max, Math.min];
          let bound = box[edge];
          let whole = box[edge];
          for (let n = 0; n < POINTS; n++) {
            const at = strings?.[edge][n] ?? box[edge];
            points[(row * POINTS + n) * 4 + edge] = at;
            bound = furthest(bound, at);
            whole = nearest(whole, at);
          }
          bounds[row * 4 + edge] = bound;
          wholes[row * 4 + edge] = whole;
        }
        traits.set([radius, Math.max(NO_REACH, reach), lift ?? -1, wet], row * 4);
        spaces.set([gap ?? NO_GAP, soft], row * 2);
        for (const other of kin) {
          const place = drawn.indexOf(other);
          if (place < 0) continue;
          kinship[row] |= 1 << place;
          kinship[place] |= 1 << row;
        }
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, POINTS, MAX_SHAPES, 0, gl.RGBA, gl.FLOAT, points);
      gl.uniform4fv(uniform.F, boxes);
      gl.uniform4fv(uniform.J, bounds);
      gl.uniform4fv(uniform.I, wholes);
      gl.uniform4fv(uniform.C, traits);
      gl.uniform2fv(uniform.T, spaces);
      gl.uniform1iv(uniform.K, kinship);
      gl.uniform1i(uniform.N, drawn.length);
      gl.uniform1i(uniform.V, shapes.some(({ wet }) => wet) ? 1 : 0);
      gl.uniform3fv(uniform.P, fills);
      gl.uniform3fv(uniform.E, edges);
      draw();
      out.globalCompositeOperation = 'copy';
      out.drawImage(canvas, 0, 0);
    },
    rest() {
      canvas.width = canvas.height = 1;
    },
    handOn() {
      renderer.rest();
      lost = () => {
        handedOn = null;
      };
      handedOn = (next) => {
        handedOn = null;
        lost = next;
        return renderer;
      };
    },
    dispose() {
      dispose();
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.width = canvas.height = 1;
    },
  };
  return renderer;
}
