uniform sampler2D uSw, uCh, uRi, uWash;
uniform vec2 uOrigin;
uniform float uInvSize;
varying vec3 vWorld;
varying vec4 vWater;
varying vec2 vSmall;
varying float vChop, vLight;
uniform vec4 uWave, uRidge;
varying vec4 vRogue;

// Same asymmetric crest and drawdown as RogueWave.height (final 100m mega-wave).
float rogue(vec2 point) {
  vRogue = vec4(0.);
  if (uRidge.y <= 0.) return 0.;
  vec2 n = uWave.zw, across = vec2(-n.y,n.x);
  vec2 p = point - uWave.xy;
  float s = dot(p,across);
  float t = uRidge.z;
  vec4 a = vec4(.022*s+.45*t, .068*s-t, .028*s-.55*t, .09*s+t);
  vec4 f = sin(a), g = cos(a);
  float d = dot(p,n) - uRidge.x + 7.5*f.x + 2.4*f.y;
  float bend = .165*g.x + .1632*g.y;
  float ridge = .96 + .085*f.z + .028*f.w;
  float width = d<0. ? 38. : 70.;
  vec3 pos = vec3(d,d+64.,d-108.);
  vec3 inv = 1./vec3(width,32.,48.);
  vec3 w = exp(-pos*pos*inv*inv) * uRidge.y;
  vec3 terms = w * vec3(ridge,-.135,-.058);
  float slope = -2.*dot(terms,pos*inv*inv);
  float crossSlope = slope*bend + w.x*(.00238*g.z+.00252*g.w);
  vRogue = vec4(-n*slope-across*crossSlope, terms.x, d);
  return dot(terms,vec3(1.));
}

vec3 displace(sampler2D field, vec2 uv, int channel) {
  vec3 d = texture2D(field, uv + .5/128.).grb;
  #ifdef ENCODED
  d = (d - .5) * SCALES[channel];
  #endif
  return d;
}

vec3 swell(vec2 uv) {
  vec2 grid = uv*128.;
  vec2 t = fract(grid), s=1.-t;
  vec2 a = s*s*s/6., d = t*t*t/6.;
  vec2 b = (4.-6.*t*t+3.*t*t*t)/6.;
  vec2 w = a+b;
  vec2 first = (floor(grid)-a/w+.5)/128.;
  vec2 last = (floor(grid)+d/(1.-w)+1.5)/128.;
  vec3 lo = mix(texture2D(uSw,vec2(last.x,first.y)).grb,texture2D(uSw,first).grb,w.x);
  vec3 hi = mix(texture2D(uSw,last).grb,texture2D(uSw,vec2(first.x,last.y)).grb,w.x);
  vec3 v = mix(hi,lo,w.y);
  #ifdef ENCODED
  v = (v-.5)*SCALES.x;
  #endif
  return v;
}

void main() {
  vec2 right = normalize(vec2(viewMatrix[0][0],viewMatrix[2][0]));
  vec2 p = cameraPosition.xz + mat2(right, vec2(-right.y,right.x)) * position.xz;
  float dist = length(position.xz);
  vec3 large = swell(p / SPAN0);
  vec2 q = p + large.xz;
  vec3 chop = displace(uCh, q / SPAN1, 1) * (1.-smoothstep(68.,270.,dist));
  vec2 fine = q + chop.xz;
  vec3 rip = displace(uRi, fine / SPAN2, 2) * (1.-smoothstep(5.,33.,dist));
  vec3 world = vec3(p.x,0.,p.y) + large + chop + rip;
  vec2 local = hullSpace(world.xz);
  float speed = smoothstep(0.,9.,abs(uAxis.z));
  vec3 wake = wakeField(uWash, (world.xz - uOrigin)*uInvSize);
  float ridge = abs(local.x) - (2.0 - smoothstep(2.,6.65,-local.y)*2.);
  float bow = exp(-sq((local.y+3.45)*.35) - sq((ridge-.26)*1.57));
  float height = bow * .39 * speed + .225*wake.g + (.062 + rip.y*2.6+chop.y*.38)*wake.b;
  float recess = (1.-smoothstep(-.4,.19,ridge)) * (1.-smoothstep(6.,6.65,abs(local.y)));
  float spoutSurge = 0.;
  for (int i = 0; i < 4; i++) {
    vec4 sp = uSpouts[i];
    if (sp.w > .001) {
      vec2 dv = world.xz - sp.xy;
      float r = length(dv);
      float rad = max(1., sp.z);
      if (r < rad * 3.8) {
        float ang = atan(dv.y, dv.x);
        // Strong upward suction mound & churning collar right where the vortex pulls ocean water upward!
        float suctionCone = exp(-sq(r / (rad * .85))) * 3.6;
        float outerRing = exp(-sq((r - rad * 1.35) / (rad * .68))) * 2.2;
        float choppySpiral = (sin(ang * 6. + r * .38 - uTime * 5.8) * .95
                            + cos(ang * 11. - r * .55 - uTime * 7.2) * .45) * exp(-r / (rad * 1.6));
        spoutSurge += (suctionCone + outerRing + choppySpiral) * sp.w;
      }
    }
  }
  // Violent boiling surge dome & concentric breach shockwaves directly beneath the emerging Sea Monster!
  float monsterSurge = 0.;
  if (uMonster.w > .001) {
    vec2 mdv = world.xz - uMonster.xy;
    float mr = length(mdv);
    float mrad = max(1., uMonster.z);
    if (mr < mrad * 3.2) {
      float mang = atan(mdv.y, mdv.x);
      float dome = exp(-sq(mr / (mrad * .62))) * 3.8;
      float ring = sin(mr * .24 - uTime * 5.2) * exp(-mr / (mrad * 1.45)) * 1.85;
      float churn = (sin(mang * 7. + mr * .31 - uTime * 6.4) * .85
                   + cos(mang * 13. - mr * .44 + uTime * 5.1) * .45) * exp(-mr / (mrad * 1.2));
      monsterSurge = (dome + ring + churn) * uMonster.w;
    }
  }
  world.y += height - recess*.1 + rogue(world.xz) + spoutSurge + monsterSurge;
  vec2 ray = normalize(uLight.xz);
  vec2 bias = vec2(.5/128.);
  float h1=texture2D(uSw,(p+ray*4.2)/SPAN0+bias).r;
  float h2=texture2D(uSw,(p+ray*10.5)/SPAN0+bias).r;
  float h3=texture2D(uSw,(p+ray*21.)/SPAN0+bias).r;
  #ifdef ENCODED
  h1=(h1-.5)*SCALES.x;
  h2=(h2-.5)*SCALES.x;
  h3=(h3-.5)*SCALES.x;
  #endif
  float occluder=max(max(h1-.835,h2-2.11),h3-4.28);
  vLight=mix(smoothstep(-1.73,.84,world.y-occluder), 1., uSunny);
  vWorld = world;
  vWater = vec4(p,q);
  vSmall = fine;
  vChop = chop.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(world,1.);
}
