export const STAR_SEED = 29;
export const METEOR_SEED = 1475;

// Arc geometry must survive differences in floating-point sine between drivers.
export const starHashGLSL = `
precision highp int;
const uint STAR_SEED = ${STAR_SEED}u;
const uint METEOR_SEED = ${METEOR_SEED}u;
uint starHash(ivec2 p,uint seed){
  uint x=uint(p.x)*0x9e3779b9u^uint(p.y)*0x85ebca6bu^seed;
  x=(x^(x>>16u))*0x7feb352du;
  x=(x^(x>>15u))*0x846ca68bu;
  return (x^(x>>16u))>>16u;
}
float starNoise(ivec2 p,uint seed){return float(starHash(p,seed))/65536.;}
`;
