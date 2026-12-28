// WebGL2 bokeh: linear-light gather, highlight bloom, halo-safe occlusion, full preview resolution.
import type { Scene } from './lensBlur'

const VS = `#version 300 es
out vec2 v;
void main(){ vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2); v=vec2(p.x,1.-p.y); gl_Position=vec4(p*2.-1.,0,1); }`

const FS = `#version 300 es
precision highp float;
in vec2 v; out vec4 o;
uniform sampler2D img, scene, addM, eraseM;
uniform vec2 size; uniform float maxR, focusAt, keep; uniform int lens;
const int N=128;
vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
float coc(vec2 uv, vec2 s){
  float a=min(1., abs(s.r-focusAt)*2.2)*(1.-s.g*keep);
  return max(a, texture(addM,uv).r)*(1.-texture(eraseM,uv).r);
}
void main(){
  vec3 base=texture(img,v).rgb;
  vec2 s=texture(scene,v).rg;
  float R=maxR*coc(v,s);
  if(R<.6){ o=vec4(base,1); return; }
  vec2 dir=normalize(v-.5+1e-5); float edge=min(1., length(v-.5)*1.414);
  float lod=max(0., log2(R/8.));
  vec3 sum=vec3(0); float total=0.;
  for(int k=0;k<N;k++){
    float r=sqrt((float(k)+.5)/float(N)), a=float(k)*2.39996;
    float hex = lens==1 ? .8660254/cos(mod(a,1.0471976)-.5235988) : 1.;
    vec2 d=r*hex*vec2(cos(a),sin(a));
    if(lens==2) d*=vec2(.55,1.25);
    if(lens==3){ float rad=d.x*(1.-.65*edge); d=vec2(rad*dir.x-d.y*dir.y, rad*dir.y+d.y*dir.x); }
    vec2 uv=clamp(v+d*R/size, 0., 1.);
    vec2 t=texture(scene,uv).rg;
    vec3 c=lin(textureLod(img,uv,lod).rgb);
    float l=dot(c, vec3(.2126,.7152,.0722));
    float w=max(.001, 1.-t.g*keep);
    if(t.r>s.r+.04) w*=clamp(maxR*coc(uv,t)-r*R+1., .02, 1.); // sharp foreground must not bleed back
    w*=1.+9.*smoothstep(.55,1.,l); // bokeh balls
    sum+=c*w; total+=w;
  }
  vec3 blurred=pow(sum/total, vec3(1./2.2));
  float guard=s.g*keep*(1.-texture(addM,v).r);
  o=vec4(mix(base, blurred, min(1., R/1.5)*(1.-guard)), 1);
}`

type GL = { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext; prog: WebGLProgram; tex: WebGLTexture[]; scene?: Scene }
let state: GL | null = null

function init(): GL | null {
  if (state && !state.gl.isContextLost()) return state
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: false })
  if (!gl) return null
  const prog = gl.createProgram()!
  for (const [type, code] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const) {
    const sh = gl.createShader(type)!; gl.shaderSource(sh, code); gl.compileShader(sh); gl.attachShader(prog, sh)
  }
  gl.linkProgram(prog)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null
  gl.useProgram(prog)
  const tex = ['img', 'scene', 'addM', 'eraseM'].map((name, i) => {
    const t = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, i ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR)
    gl.uniform1i(gl.getUniformLocation(prog, name), i)
    return t
  })
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  return (state = { canvas, gl, prog, tex })
}

export function gpuBlur(dst: HTMLCanvasElement, sc: Scene, blur: number, aperture: number, focus: number, add: Uint8Array | null, erase: Uint8Array | null, fw: number, fh: number, lens: number): boolean {
  const s = init()
  if (!s) return false
  const { gl, canvas, prog, tex } = s
  const W = dst.width, H = dst.height
  if (Math.max(W, H) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return false
  canvas.width = W; canvas.height = H; gl.viewport(0, 0, W, H)
  const bind = (i: number) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex[i]) }
  bind(0); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, dst); gl.generateMipmap(gl.TEXTURE_2D)
  if (s.scene !== sc) { // depth and person mask only change with a new photo
    const rg = new Uint8Array(sc.w * sc.h * 2)
    for (let i = 0; i < sc.w * sc.h; i++) { rg[i * 2] = sc.depth[i] * 255; rg[i * 2 + 1] = sc.person[i] * 255 }
    bind(1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, sc.w, sc.h, 0, gl.RG, gl.UNSIGNED_BYTE, rg)
    s.scene = sc
  }
  ;[add, erase].forEach((m, i) => { bind(2 + i); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, m ? fw : 1, m ? fh : 1, 0, gl.RED, gl.UNSIGNED_BYTE, m ?? new Uint8Array(1)) })
  const u = (n: string) => gl.getUniformLocation(prog, n)
  const f = focus / 100
  gl.uniform2f(u('size'), W, H)
  gl.uniform1f(u('maxR'), Math.max(W, H) * .03 * (blur / 100) * (.3 + .7 * aperture / 100))
  gl.uniform1f(u('focusAt'), f)
  gl.uniform1f(u('keep'), sc.subject < 0 ? 0 : Math.max(0, 1 - Math.abs(f - sc.subject) / .25))
  gl.uniform1i(u('lens'), lens)
  gl.drawArrays(gl.TRIANGLES, 0, 3)
  if (gl.getError() !== gl.NO_ERROR) return false
  dst.getContext('2d')!.drawImage(canvas, 0, 0)
  return true
}
