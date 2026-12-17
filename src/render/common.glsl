uniform float uTime, uFlash, uStorm, uSunny, uRainDensity, uFirePower;
uniform vec3 uLight, uBolt, uHull, uDeckL, uDeckR, uStern, uCabin, uWind, uFirePos;
uniform vec3 uSearch, uForward;
uniform vec4 uAxis, uMonster, uLightState;
uniform vec4 uSpouts[4];
uniform vec2 uSize;
uniform sampler2D uSky;
const vec3 whiteFlash = vec3(.69, .82, 1.);
const vec3 incandescent = vec3(1., .316, .041);
const vec3 searchColor = vec3(1.,.576,.235);
const vec3 sunDir = vec3(.28077, .44122, -.85235);
const vec3 sunColor = vec3(1.55, 1.32, .96);
float sat(float x) { return clamp(x, 0., 1.); }
float sq(float x) { return x*x; }
float fifth(float x) { return x*x*x*x*x; }
// A soft-edged flood mounted above the forward windows. The beam follows
// both pitch and bank. Disabled when mast is destroyed or in bright daylight.
float searchlight(vec3 pos) {
  float power = uLightState.x * (1. - uSunny * .82);
  if (power <= .01) return 0.;
  vec3 delta = pos-uSearch;
  float t = dot(delta,uForward);
  if (t<.02 || t>44.) return 0.;
  vec3 radial = delta-uForward*t;
  float q = dot(radial,radial) / sq(.235 + t*.187);
  return power * (exp(-q*1.36)+.084*exp(-q*.177)) * (1.-smoothstep(23.,44.,t))/(1.+.0095*t*t);
}
// Approximate in-scattering at the nearest point between the camera ray
// and the beam. Stop the integration at the first opaque surface.
vec3 beamMist(vec3 ray, float distanceToSurface) {
  float power = uLightState.x * (1. - uSunny * .88);
  if (power <= .01) return vec3(0.);
  vec3 origin = cameraPosition-uSearch;
  float b = dot(ray,uForward);
  float f = dot(origin,uForward);
  float r = dot(origin,ray);
  float denom = max(.001,1.-b*b);
  float axial = clamp((f-b*r)/denom,0.,34.);
  float t = axial*b-r;
  float radius=.19+axial*.17;
  float span=min(7.,radius*inversesqrt(denom));
  if(t < -span || t > distanceToSurface+span) return vec3(0.);
  vec3 delta = origin+ray*t-uForward*axial;
  float column = exp(-1.18*dot(delta,delta)/(radius*radius));
  float fraction = smoothstep(-span,span,distanceToSurface-t)-smoothstep(-span,span,-t);
  float energy = .0075 * span * fraction * (1.+2.8*pow(sat(-b),8.));
  return power * searchColor * (column*energy*(1.-smoothstep(16.,34.,axial))/(1.+.006*axial*axial));
}
vec2 hullSpace(vec2 world) {
  vec2 off = world - uHull.xz;
  return vec2(dot(off,uAxis.xy),dot(off,vec2(-uAxis.y,uAxis.x)));
}
float glint(vec3 ray, vec3 source, float width) {
  vec3 d = ray-source;
  return exp(-dot(d,d)*width);
}
float lightPath(vec3 ray, vec3 source) {
  return max(0.,dot(normalize(ray.xz + vec2(.0001)),normalize(source.xz)));
}
vec3 mist(vec3 ray) {
  float cloud = pow(lightPath(ray,uLight), 12.);
  vec3 stormMist = vec3(.036,.06,.096) + cloud * vec3(.089,.117,.158) +
         uFlash * whiteFlash * (.054 + pow(lightPath(ray,uBolt),50.)*.189);
  float sunGlow = pow(lightPath(ray, sunDir), 6.);
  vec3 sunnyMist = vec3(.34, .58, .82) + vec3(.48, .36, .18) * sunGlow;
  return mix(stormMist, sunnyMist, uSunny);
}
vec3 air(vec3 color, vec3 ray, float d) {
  float density = mix(.0021 + .0013 * uStorm, .00048, uSunny);
  return mix(color, mist(ray), 1.-exp(-max(0., d - 13.) * density)) + beamMist(ray,d);
}
