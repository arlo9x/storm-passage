uniform sampler2D frame, tight, broad, halo;
uniform float uTime, uIris, uWet, uFlash, uFade;
uniform vec2 uSize;
float hash(vec2 p) {
  vec3 p3=fract(p.xyx*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
vec3 grade(vec3 c) {
  c = max(vec3(.0),c);
  vec3 fitted = (c*(2.51*c+.055))/(c*(2.43*c+.59)+.165);
  return pow(clamp(fitted,.0,1.),vec3(.4545));
}

// Convex drops refract the HDR image before tone mapping. Each bead swells,
// slips down the glass and thins out on a separate time scale.
vec4 bead(vec2 uv,float scale,float rate,float threshold) {
  vec2 grid=uv*scale;
  vec2 id=floor(grid);
  float seed = hash(id+41.3);
  float t=uTime*(.17+.22*seed)*rate+seed*71.;
  float age=fract(t);
  float choice=hash(id+floor(t)*.153);
  float strength=smoothstep(threshold,threshold+.16,choice+uWet*.21);
  strength*=smoothstep(.0,.05,age)*(1.-smoothstep(.53,1.,age));
  vec2 st=fract(grid)-.5;
  st.x+=(seed-.5)*.68+.011*sin(12.*age+seed*10.);
  float slip=smoothstep(.26,.98,age)*(.063+.63*seed);
  st.y+=slip*(.61+.39*choice)-.32+.476*hash(id+6.9);
  strength*=1.-smoothstep(.29,.48,abs(st.y-slip*(.61+.39*choice)+.32-.476*hash(id+6.9)));
  float radius=.027+.096*hash(id+floor(t)+9.);
  vec2 local=st / vec2(radius,radius*(1.08+slip*.91));
  local.x *= 1.+.172*clamp(local.y,-1.,1.);
  float r=length(local);
  float body=(1.-smoothstep(.32,1.17,r))*strength;
  float sparkle=exp(-23.*dot(local+vec2(.21,.56),local+vec2(.21,.56)))*strength;
  return vec4(local*body*.034,body,sparkle);
}

vec3 soft(sampler2D image,vec2 uv,float r) {
  vec2 d=r/uSize;
  return (texture2D(image,uv).rgb*4.+texture2D(image,uv+d).rgb+texture2D(image,uv-d).rgb+
    texture2D(image,uv+d*vec2(-1.,1.)).rgb+texture2D(image,uv+d*vec2(1.,-1.)).rgb)*.125;
}

float edgeLuma(vec3 c) {
  float y = dot(c,vec3(.25,.61,.14));
  return sqrt(y/(y+.24));
}
// MSAA resolves geometry but leaves subpixel specular glints untouched.
// Reconstruct across high-contrast diagonals without softening the whole image.
vec3 resolveEdges(vec2 uv) {
  vec2 d = .72/uSize;
  vec3 c = texture2D(frame,uv).rgb;
  float m = edgeLuma(c);
  float a = edgeLuma(texture2D(frame,uv-d).rgb);
  float b = edgeLuma(texture2D(frame,uv+vec2(d.x,-d.y)).rgb);
  float e = edgeLuma(texture2D(frame,uv+vec2(-d.x,d.y)).rgb);
  float f = edgeLuma(texture2D(frame,uv+d).rgb);
  float low=min(m,min(min(a,b),min(e,f)));
  float high=max(m,max(max(a,b),max(e,f)));
  float width=high-low;
  if (width<max(.049,.146*high)) return c;
  vec2 edge=vec2((e+f)-(a+b),(a+e)-(b+f));
  float norm=max(abs(edge.x),abs(edge.y))+.013;
  vec2 offset=edge/(norm*uSize);
  vec3 mid=.5*(texture2D(frame,uv+.535*offset).rgb+texture2D(frame,uv-.535*offset).rgb);
  vec3 far=.5*mid+.25*(texture2D(frame,uv+1.57*offset).rgb+texture2D(frame,uv-1.57*offset).rgb);
  float l=edgeLuma(far);
  vec3 filtered=l<low||l>high?mid:far;
  return mix(c,filtered,.71*smoothstep(.055,.24,width));
}
void main() {
  vec2 v = vUv*2.-1.;
  vec2 lens = vUv*vec2(uSize.x/uSize.y,1.);
  vec4 wet = bead(lens+12.,5.9,.91,.785) + bead(lens,15.,1.44,.884)*.61;
  wet *= (.23+.77*smoothstep(.1,.77,dot(v,v)));
  vec2 uv=vUv-wet.xy*vec2(uSize.y/uSize.x,1.);
  vec3 col=resolveEdges(uv);
  if(wet.z>.001) {
    col = mix(col,soft(frame,uv,3.3),min(.86,wet.z*1.6));
    col = col*(1.-.14*wet.z)+vec3(.078,.105,.133)*wet.w*(1.+2.1*uFlash);
  }
  col += soft(tight,uv,3.7)*.113 + soft(broad,uv,12.)*.201 + soft(halo,uv,28.)*.27;
  col *= uIris*(1.-.186*dot(v,v));
  vec3 c = grade(col);
  c += (hash(gl_FragCoord.xy+fract(uTime)*173.)-.5) * .018;
  c *= 1. - clamp(uFade, 0., 1.);
  gl_FragColor=vec4(c,1.);
}
