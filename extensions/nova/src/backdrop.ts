// Built-in wallpapers, drawn by one fragment shader. Nothing to download, sharp at
// any size, and still unless the user turns on animation.

export interface Scene {
  id: string;
  name: string;
  /** Shown before the first frame is ready. */
  base: { dark: string; light: string };
  dark: string[]; // sky top, sky bottom, near layer, light
  light: string[];
  mode: number; // 0 eclipse, 1 ridges, 2 water, 3 sheets of glass
}

export const SCENES: Scene[] = [
  {
    id: 'prisma', name: 'Prisma', mode: 3, base: { dark: '#0c1733', light: '#d5e4f2' },
    dark: ['#0a1330', '#1c5fb8', '#ff7a59', '#ffd08a'], light: ['#dfeaf5', '#5fa8e8', '#ff9a7c', '#ffe3b0'],
  },
  {
    id: 'eclipse', name: 'Eclipse', mode: 0, base: { dark: '#0c1a28', light: '#c9d9e2' },
    dark: ['#07111c', '#143047', '#5fb6d9', '#ff8a4c'], light: ['#dfe9ee', '#a9c5d4', '#4d8fb0', '#ff9a5e'],
  },
  {
    id: 'orilla', name: 'Orilla', mode: 2, base: { dark: '#123042', light: '#bcd8dc' },
    dark: ['#0e2433', '#1d5262', '#0a1a26', '#e7b98a'], light: ['#f3e3cf', '#9fd0d6', '#3f97a8', '#fff4e2'],
  },
  {
    id: 'bosque', name: 'Bosque', mode: 1, base: { dark: '#14231d', light: '#cddccb' },
    dark: ['#2b4a44', '#6f8f6a', '#0b1613', '#e9d58f'], light: ['#eaf0dc', '#c4d8b8', '#4b7358', '#fff3c4'],
  },
  {
    id: 'dunas', name: 'Dunas', mode: 1, base: { dark: '#33202a', light: '#ecc9a8' },
    dark: ['#1d1a33', '#8a4a4d', '#1b1220', '#ffb37a'], light: ['#cfe0e8', '#f3d5b2', '#c47a4e', '#fff1d6'],
  },
];

const VERTEX = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
const FRAGMENT = `
precision highp float;
uniform vec2 size; uniform float time; uniform float mode; uniform vec3 c0,c1,c2,c3;
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*noise(p);p=p*2.03+17.1;a*=.5;}return s;}
void main(){
  vec2 uv=gl_FragCoord.xy/size; float ratio=size.x/size.y;
  vec2 q=vec2((uv.x-.5)*ratio,uv.y-.5);
  float t=time*.03; vec3 col=mix(c1,c0,smoothstep(0.,1.,uv.y));
  if(mode<.5){
    vec2 centre=vec2(.42*min(ratio,1.8),.06); vec2 d=q-centre; float r=length(d); float R=.33;
    float ang=atan(d.y,d.x);
    float rays=fbm(vec2(ang*2.2+t*2.,r*2.5-t))*.6+fbm(vec2(ang*7.,r*1.5+t))*.4;
    float corona=exp(-max(r-R,0.)*5.2)*(.45+.9*rays);
    float hot=pow(max(0.,cos(ang-.95)),3.);
    float day=step(.5,c0.g); // light scenes mix instead of adding, which would burn out
    col=mix(col+mix(c2,c3,hot)*corona*(.5+.75*hot),mix(col,mix(c2,c3,hot),min(1.,corona*(.42+.3*hot))),day);
    float disc=smoothstep(R+.003,R-.003,r);
    vec3 body=mix(c0*.55,c1*.8,smoothstep(-.4,.4,d.x*.5+d.y));
    body+=c2*.10*fbm(d*7.+3.)*smoothstep(R,0.,r);
    body=mix(body,mix(c2*.78,mix(c1,c0,.45),smoothstep(-.45,.45,d.x*.6+d.y)),day);
    col=mix(col,body,disc);
    float rim=smoothstep(.012,0.,abs(r-R))*(.25+hot*1.3);
    col+=mix(mix(c2,c3,.5+.5*hot),vec3(.6),day)*rim*.8;
    float bead=length(q-centre-R*vec2(cos(.95),sin(.95)));
    col+=c3*exp(-bead*26.)*1.4+vec3(1.,.95,.85)*exp(-bead*70.)*1.6;
    float star=hash(floor(gl_FragCoord.xy/2.)); col+=step(.9991,star)*.35*(1.-disc)*(1.-corona)*(1.-day);
  } else if(mode<1.5){
    vec2 sun=vec2(.2*ratio,.16); float s=length(q-sun);
    col+=c3*(exp(-s*3.)*.42+smoothstep(.065,.06,s)*.5);
    for(int i=0;i<6;i++){float k=float(i)/5.;
      float h=.62-.52*k; float f=1.6+k*1.4;
      float ridge=h+(fbm(vec2(uv.x*ratio*f+float(i)*9.7+t*(.3+k),float(i)*3.1))-.5)*(.34-.1*k);
      float m=smoothstep(ridge+.0025,ridge-.0025,uv.y);
      vec3 layer=mix(mix(c1,c3,.18),c2,pow(k,.8));
      layer=mix(layer,c1,.35*smoothstep(ridge-.22,ridge-.55,uv.y)*(1.-k));
      col=mix(col,layer,m);}
  } else if(mode>2.5){
    float day=step(.5,c0.g);
    col=mix(mix(c0,c1,.34),c0,smoothstep(.35,1.,uv.y));
    col=mix(col,c3,.20*exp(-length(q-vec2(.34*ratio,.30))*2.6));
    for(int i=0;i<6;i++){float k=float(i)/5.;
      float edge=.80-.135*float(i)+(.17-.06*k)*sin(q.x*(1.15+.22*float(i))+float(i)*1.9+t*(1.+k))+.035*sin(q.x*3.7-float(i)*2.3+t*2.);
      float d=(uv.y-edge)*.82;
      col*=1.-(.20-.09*day)*exp(-max(d,0.)*13.)*step(0.,d);
      float side=smoothstep(-.75,.75,q.x/ratio*1.5+.32*sin(float(i)*2.4));
      vec3 body=mix(mix(c1,c0,.62-.45*k),mix(c2,c3,.55*k),smoothstep(.25,1.,side*(.55+.6*k)));
      body=mix(body,vec3(1.),day*.16);
      float inside=smoothstep(.0016,-.0016,d);
      float deep=clamp(-d*2.6,0.,1.);
      vec3 sheet=mix(mix(body,vec3(1.),.16+.14*day),mix(body,c0,.34*(1.-day)),deep);
      sheet=mix(sheet,col,.22);
      sheet+=mix(c3,vec3(1.),.6)*(exp(-abs(d+.0035)*420.)*.55+exp(-max(-d,0.)*46.)*.13)*(.35+.65*side);
      col=mix(col,sheet,inside);}
  } else {
    float horizon=.56; vec2 sun=vec2(-.18*ratio,.2); float s=length(q-sun);
    col=mix(mix(c0,c3,.25),c0,smoothstep(horizon,1.,uv.y)); col+=c3*exp(-s*3.4)*.3;
    col=mix(col,c3,.25*fbm(vec2(uv.x*ratio*2.-t,uv.y*9.))*smoothstep(horizon,1.,uv.y));
    if(uv.y<horizon){float depth=(horizon-uv.y)/horizon; float z=1./(depth+.06);
      vec2 w=vec2(q.x*z*1.4,z*2.6); float n=fbm(w+vec2(t*2.,t*5.))+.5*fbm(w*2.3-vec2(t*3.,0.));
      col=mix(c1,c2,smoothstep(0.,.95,depth)*.85);
      float glint=smoothstep(.82,1.1,n)*exp(-pow((q.x-sun.x)*2.2,2.)); col+=c3*glint*.75;
      col+=(n-.7)*.16;
      float foam=smoothstep(.02,.0,abs(depth-.86-.05*fbm(vec2(q.x*4.,t*4.))+.02)); col=mix(col,vec3(1.),foam*.35);
      col=mix(col,mix(c3,c1,.25),smoothstep(.89,.93,depth-.05*fbm(vec2(q.x*4.,t*4.))));}
  }
  col+=(hash(gl_FragCoord.xy+.5)-.5)*.012;
  gl_FragColor=vec4(clamp(col,0.,1.),1.);
}`;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

export class Backdrop {
  private gl: WebGLRenderingContext | null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private scene = SCENES[0];
  private dark = true;
  private animated = false;
  private frame = 0;
  private last = 0;
  private clock = 40;

  constructor(private canvas: HTMLCanvasElement) {
    this.gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power', preserveDrawingBuffer: false });
    if (this.gl) this.compile(this.gl);
    new ResizeObserver(() => this.draw()).observe(canvas);
    document.addEventListener('visibilitychange', () => this.schedule());
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => {
      this.compile(this.gl!);
      this.draw();
    });
  }

  private compile(gl: WebGLRenderingContext) {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('backdrop shader', gl.getProgramInfoLog(program));
      this.gl = null;
      return;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['size', 'time', 'mode', 'c0', 'c1', 'c2', 'c3']) this.uniforms[n] = gl.getUniformLocation(program, n);
  }

  set(sceneId: string, dark: boolean, animated: boolean) {
    this.scene = SCENES.find((s) => s.id === sceneId) ?? SCENES[0];
    this.dark = dark;
    this.animated = animated && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.canvas.style.background = this.scene.base[dark ? 'dark' : 'light'];
    this.draw();
    this.schedule();
  }

  still(sceneId: string, dark: boolean, w: number, h: number): boolean {
    this.scene = SCENES.find((s) => s.id === sceneId) ?? SCENES[0];
    this.dark = dark;
    this.draw({ w, h });
    return !!this.gl;
  }

  private schedule() {
    cancelAnimationFrame(this.frame);
    if (this.animated && !document.hidden) this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = requestAnimationFrame(this.tick);
    // The motion is slow: 30 frames per second look the same and cost less.
    if (now - this.last < 32) return;
    this.clock += Math.min(now - this.last, 100) / 1000;
    this.last = now;
    this.draw();
  };

  private draw(fixed?: { w: number; h: number }) {
    const { gl, canvas } = this;
    if (!gl || !(fixed || canvas.clientWidth)) return;
    const scale = Math.min(devicePixelRatio, 2) * (this.animated ? 0.5 : 1);
    const w = fixed?.w ?? Math.round(canvas.clientWidth * scale);
    const h = fixed?.h ?? Math.round(canvas.clientHeight * scale);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    gl.uniform2f(this.uniforms.size, w, h);
    gl.uniform1f(this.uniforms.time, this.clock);
    gl.uniform1f(this.uniforms.mode, this.scene.mode);
    (this.dark ? this.scene.dark : this.scene.light).forEach((c, i) => gl.uniform3fv(this.uniforms[`c${i}`], rgb(c)));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

/** A small still of a scene, to take colours from. It must be read at once. */
export function sampleScene(id: string, dark: boolean): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas');
  const still = new Backdrop(canvas);
  return still.still(id, dark, 320, 200) ? canvas : null;
}
