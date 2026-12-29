import { starHashGLSL } from './star-hash';

/** What a scene is drawn from. Its name and the colours on offer are in the registry, by the same ids. */
export interface Background {
  /** From the ground to the light, then the second hue. */
  dyes: Readonly<Record<string, readonly [string, string, string, string, string]>>;
  /** 0 shows the ground alone, 1 the scene in full. */
  glow: number;
  /** How fast its time runs. */
  pace: number;
  /** The moment drawn where nothing may move. */
  still: number;
  /** Where motion begins when it needs a different moment from the still. */
  start?: number;
  /**
   * The shader's times, `P[i]`: each runs at its rate and starts over after a period that everything
   * it moves repeats in. One growing time would lose its fine steps within days.
   */
  clocks: readonly { rate: number; period: number }[];
  /** `vec3 scene(vec2 p, vec2 S)`: p in CSS pixels from the window's middle, y down; S the window. */
  shader: string;
}

const TURN = 2 * Math.PI;

/** The drawn backgrounds. A new one is an entry here, one in the registry and its rules in backgrounds.css. */
export const BACKGROUNDS: Readonly<Record<string, Background>> = {
  // Slow folds of dyed liquid: the plane is bent by itself a few times, light sits on the crests.
  'liquid-night': {
    dyes: {
      magenta: ['090310', '3a0830', '7e1250', 'ff5a9c', '2a1a78'],
      violet: ['05040f', '1a0d48', '44209a', 'a98bff', '0d3f8c'],
      ember: ['0b0405', '3a0d0a', '842813', 'ff9455', '5a1046'],
      lagoon: ['02080c', '04303c', '0a5a66', '6ff0dc', '1b2f92'],
    },
    // The owner's tuning: Glow 33 and Flow 100 on the prototype's sliders, and where its clock starts.
    glow: 33 / 50,
    pace: 100 / 35,
    still: 40,
    // Every speed inside is a hundredth's multiple.
    clocks: [{ rate: 0.2, period: 200 * Math.PI }],
    shader: `
vec3 scene(vec2 p,vec2 S){
vec2 u=p/430.;float t=P[0];u*=mat2(.82,-.57,.57,.82);vec2 w=u;
for(int i=1;i<6;i++){float f=float(i);w+=vec2(sin(w.y*f*.95+t*(.7+.13*f)+f*1.7),cos(w.x*f*.88-t*(.6+.11*f)+f*2.3))*.58/f;}
float a=.5+.5*sin(w.x*1.7+w.y*.8),b=.5+.5*sin(w.y*1.6-w.x*.5+t*.8+1.3),silk=.5+.5*sin(w.x*7.+w.y*4.+a*3.);
float body=smoothstep(.25,.95,a);
vec3 c=C[0];c=mix(c,C[4]*.42,smoothstep(.45,1.,b)*.6);c=mix(c,C[1],body*.9);c=mix(c,C[2],smoothstep(.6,1.,a)*(.3+.6*b)*(.55+.45*silk));
c*=.8+.32*silk*body;c+=C[3]*pow(a,26.)*pow(silk,3.)*b*.34;
return c;}`,
  },
  // Five silhouettes, each standing in mist that drifts and breathes.
  mist: {
    dyes: {
      dusk: ['06050c', '1b1530', '5a3054', 'e59a9e', '4a3a63'],
      'blue-hour': ['04060d', '0f1a33', '29426f', 'a9c4f0', '34507a'],
      'first-light': ['0a0607', '2a1518', '7a3a26', 'ffbe85', '5c3a3e'],
      pine: ['030807', '0b211d', '1f4a40', 'b9e6cd', '2f5a52'],
    },
    glow: 1,
    pace: 2,
    still: 60,
    // Each ridge moves by its own clock, whose wavelengths are all hundredths.
    clocks: [
      { rate: 0.21, period: TURN },
      { rate: 0.04, period: TURN },
      { rate: 0.15, period: TURN },
      ...[0, 1, 2, 3, 4].map((ridge) => ({
        rate: (1.5 + 2.3 * ridge) / (210 + 95 * ridge),
        period: 200 * Math.PI,
      })),
    ],
    shader: `
vec3 scene(vec2 p,vec2 S){
float y=p.y/S.y+.5;vec2 g=(p-vec2(S.x*.22,-S.y*.2))/vec2(620.,330.);
vec3 c=mix(C[0]*1.2,C[1]*1.1,smoothstep(0.,.35,y))+C[2]*(.75+.14*sin(P[0]))*exp(-dot(g,g))+C[3]*(.16+.05*sin(P[0]))*exp(-dot(g,g)*7.);
for(int i=0;i<5;i++){float f=float(i),n=f*.25,w=210.+95.*f,x=p.x/w+P[3+i]+f*17.3;
float b=x+.55*sin(x*.61+f),r=1.-abs(sin(b));
float h=S.y*(-.2+.155*f)-(62.+13.*f)*(r+.42*sin(x*2.3+f*2.)+.13*sin(x*6.1)+.05*sin(x*14.7+f))+30.,d=p.y-h;
float m=smoothstep(-10.,230.+30.*f,d)*(.56+.44*sin(p.x/(260.+40.*f)-P[1]*(5.+f)+f*2.1+1.5*sin(p.y/88.+P[2]+f)));
c=mix(c,mix(mix(C[1]*.8,C[0],n),C[4]*(.95-.5*n),m*.85),smoothstep(0.,3.2,d));}
return c;}`,
  },
  // Wind-made crests in grazing light: they walk, their ripples creep, gusts lift dust off the edge.
  dunes: {
    dyes: {
      rust: ['080405', '331410', '87402a', 'ffb98a', '2a1836'],
      moon: ['040509', '141a28', '46526e', 'd6e0f4', '1c1a3c'],
      rose: ['080409', '32101f', '813350', 'ffb3c6', '241a4a'],
    },
    glow: 1,
    pace: 1,
    still: 30,
    // A dune has its number in its light, which therefore repeats after the 60 of the second clock.
    clocks: [
      { rate: 0.034, period: TURN },
      { rate: 0.034, period: 60 },
      { rate: 0.13, period: TURN },
      { rate: 0.75, period: TURN },
      { rate: 0.42, period: TURN },
      { rate: 2.6, period: TURN },
      { rate: 0.5, period: TURN },
    ],
    shader: `
const float TURN=6.2831853/60.;
vec3 scene(vec2 p,vec2 S){
vec2 q=vec2(p.x*.96+p.y*.45,p.y*1.5-p.x*.36)/430.;
float w=.4*sin(q.x*.9+1.+P[0])+.19*sin(q.x*2.-q.y*.8+2.),h=q.y*.74+w+.05*sin(q.x*4.6+q.y*1.3)+.17*sin(q.y*1.9+q.x*.5+1.)-P[1],s=fract(h),n=floor(h);
float k=.79,up=smoothstep(.02,k,s),lit=up*up*(1.-smoothstep(k,k+.012,s));
float a=.62+.38*sin(q.x*.8+n*TURN*23.+P[2]),r=q.y*88.+q.x*26.+w*30.+2.2*sin(q.x*3.1+q.y*1.7)+1.1*sin(q.x*7.3-q.y*4.)-P[3];
float rip=sin(r+.7*sin(r))*(.55+.45*sin(q.x*5.+q.y*7.));
lit*=a;float lee=smoothstep(k,k+.02,s)*(1.-smoothstep(k,1.,s));
vec3 c=C[0]+C[1]*(.12+.5*up*(1.-smoothstep(.985,1.,s)))+C[4]*.3*lee*a;
c=mix(c,C[2],lit*.72)*(1.+.3*rip*up*(1.-lee))+C[3]*pow(lit,6.)*(.27+.1*rip);
float gust=.5+.5*sin(q.x*1.5-P[4]+n*TURN*16.),dust=.5+.5*sin(q.x*21.-P[5]+3.*sin(q.y*9.+P[6])+n*TURN*19.);
c+=C[3]*.2*gust*gust*dust*lee*lee*lee*a;
return c;}`,
  },
  // A night-long exposure that turns around the pole, twinkles, and now and then has a meteor.
  'star-trails': {
    dyes: {
      indigo: ['04040b', '0d1030', '3c4aa0', 'dfe4ff', '4a2350'],
      ember: ['080506', '25100f', '8a4326', 'ffe0c2', '3c1a4a'],
      teal: ['03070a', '08232c', '24707a', 'dcfbf4', '1c2a5c'],
    },
    glow: 1,
    pace: 2,
    start: 200,
    // One full turn keeps the rings in place and puts the still between meteors.
    still: 200 + 1 / 0.0036,
    // The rings turn a whole number of times a turn; the last clock counts meteors.
    clocks: [
      { rate: 0.0036, period: 1 },
      { rate: 1 / 16, period: TURN },
      { rate: 1 / 22, period: 256 },
    ],
    shader: `${starHashGLSL}
float ring(float r,float a,uint width,int salt,out float h){
float w=float(width),q=r/w,f=fract(q);uint i=uint(q);
uint bits=starHash(ivec2(int(i),salt),STAR_SEED),diameter=(2u*i+1u)*width;
// Ring counts come from the ring centre, so a moving pixel cannot change an arc's count.
float n=1.+float(diameter/420u+(diameter%420u*65536u+840u*bits)/(420u*65536u));
h=float(bits)/65536.;float u=starNoise(ivec2(salt,int(i)+7),STAR_SEED);
float k=fract(a*n+u-P[0]*n),l=.2*n*(.75+.5*u);l=min(l,.86);
float b=smoothstep(0.,.02*n,k)*(1.-smoothstep(l-.05*n,l,k))*(.45+.55*k/l),d=(f-.5+.075*(w-7.)*(u-.5))*w;
b*=.8+.2*sin(P[1]*floor(8.+16.*u)+h*40.+a*60.);
// A last-digit disagreement in the ring index is invisible at its dark boundary.
return b*exp(-d*d*.42)*(.12+.95*h*h*h*h)*smoothstep(0.,.02,min(f,1.-f));}
vec3 scene(vec2 p,vec2 S){
vec2 q=p-vec2(S.x*.2,-S.y*.16);float r=length(q),a=atan(q.y,q.x)*.1591549+.5,h,g;
float y=p.y/S.y+.5;vec3 c=mix(C[0],C[1],smoothstep(.1,1.1,y)*.9)+C[4]*.4*smoothstep(.6,1.2,y+.05*sin(p.x/420.));
float A=ring(r,a,11u,1,h),B=ring(r+4.,a,7u,5,g)*.5;
int n=int(floor(P[2]));float k=fract(P[2])*11.;
float j=starNoise(ivec2(n,3),METEOR_SEED),v=mix(.35,.8,starNoise(ivec2(n,8),METEOR_SEED));
vec2 w=vec2(cos(v),sin(v)),e=p-S*vec2(j*.7-.5,j*.25-.45)-w*k*620.;float b=dot(e,w),x=e.x*w.y-e.y*w.x;
c+=C[3]*exp(-x*x*.5)*smoothstep(-230.,0.,b)*(1.-smoothstep(0.,5.,b))*smoothstep(0.,.15,k)*(1.-smoothstep(.7,1.15,k));
return c+A*mix(C[2]*1.6,C[3],h*h)*.72+B*mix(C[2]*1.3,C[3],g*.5);}`,
  },
  // Sheets of cut paper over a lamp that wanders; each casts its shadow on the one below.
  paper: {
    dyes: {
      coral: ['07040a', '3a1024', 'a03440', 'ffb489', '1e1238'],
      blue: ['04050c', '101c48', '2d4fa4', 'a9d2ff', '1c1040'],
      moss: ['050705', '14261a', '46693a', 'e6efaa', '0c2430'],
      plum: ['06040c', '26104a', '6a35a0', 'f0b8f0', '101a4a'],
    },
    glow: 1,
    pace: 1,
    still: 10,
    // Every speed inside is a tenth's multiple.
    clocks: [
      { rate: 0.13, period: 20 * Math.PI },
      { rate: 0.11, period: TURN },
      { rate: 0.083, period: TURN },
    ],
    shader: `
float field(vec2 q){float t=P[0];
q+=.42*vec2(sin(q.y*1.6+t),cos(q.x*1.4-t*.8));q+=.17*vec2(sin(q.y*3.3-t*.9+1.),cos(q.x*2.9+t*.7));
return 4.4+2.1*sin(q.x*1.25+q.y*.5+t*.3)+1.9*sin(q.y*1.35-q.x*.6+1.-t*.4);}
vec3 sheet(float l,float g,float s){float b=clamp(.98-l/7.,0.,1.)*g;
return (C[0]+C[4]*.22*(1.-b)+C[1]*smoothstep(0.,.5,b)*.8+C[2]*smoothstep(.25,1.,b)*.62+C[3]*smoothstep(.66,1.1,b)*.24)*(1.-.72*s);}
vec3 scene(vec2 p,vec2 S){
vec2 q=p/300.,m=vec2(S.x*(.12+.2*sin(P[1])),S.y*(.04+.24*cos(P[2])));
float v=field(q),u=field(q+vec2(-.07,-.12)),l=floor(v),k=v-l,e=max(fwidth(v),.001);
float r=length((p-m)/vec2(S.x*.62,S.y*.85)),g=.42+.58*exp(-r*r*1.6);
vec3 c=mix(sheet(l-1.,g,smoothstep(0.,1.,u-l)),sheet(l,g,smoothstep(0.,1.,u-l-1.)),smoothstep(0.,e*1.5,k));
return c*(1.+.35*(1.-smoothstep(e,e*4.,k))*smoothstep(0.,e,k));}`,
  },
};
