attribute float birth;
attribute vec4 flight;
attribute vec4 appearance;
varying vec4 vColor;
varying vec3 vRotate;
void main() {
  float age = uTime-birth;
  float progress = age/flight.w;
  if (age<0. || progress>=1.) {
    gl_Position = vec4(2.,2.,2.,1.);
    gl_PointSize = 1.;
    return;
  }
  float windage = appearance.w;
  float drag = 1.32*windage + .16;
  float elapsed = (1.-exp(-age*drag))/drag;
  vec3 breeze = uWind;
  vec3 p = position + elapsed * flight.xyz + (age-elapsed)*breeze;
  p.y -= (4.905-windage*1.68)*age*age;
  vec4 cam = viewMatrix*vec4(p,1.);
  float dist = -cam.z;
  float pixels = uSize.y*projectionMatrix[1][1]*.5 / max(.75,dist);
  float alpha = appearance.y * (1.-smoothstep(.29,1.,progress));
  float size = appearance.x;
  #ifdef PLUME
    size *= .46+1.06*sqrt(progress);
    alpha *= smoothstep(.0,.074,progress)*(1.-.62*progress);
  #else
    alpha *= min(1.,size*pixels);
  #endif
  float extent = appearance.x > 12. ? 5. : 1.;
  alpha *= smoothstep(1.25,3.4,dist)*(1.-smoothstep(88.,145.,dist/extent));
  float seed=fract(sin(appearance.z*165.31)*17.234);
  float bright = (.156+.145*smoothstep(.28,5.2,p.y-uHull.y)+.13*windage)*(.62+seed*.81);
  float lamp = exp(-.63*length(p-uStern))*max(uLightState.z,uLightState.w)
             + .47*exp(-.67*length(p-uDeckR))*uLightState.w
             + .47*exp(-.67*length(p-uDeckL))*uLightState.z;
  vec3 baseTint = mix(vec3(.64,.777,1.), vec3(1.05,1.02,.96), uSunny);
  vec3 color = bright * baseTint * (1. + uSunny * 1.45) + uFlash*whiteFlash*.326 + incandescent*lamp*.39*(1.-uSunny*.8);
  color += vec3(1.1,.45,.1) * uFirePower * exp(-.45*length(p-uFirePos));
  color += searchColor*searchlight(p)*.56;
  #ifndef PLUME
    color *= 1.46+windage*.54;
  #endif
  vColor = vec4(color,alpha);
  vec3 proj = mat3(viewMatrix) * vec3(flight.x,0.,flight.z);
  float a = appearance.z + sign(proj.x)*.24 - .32*progress;
  vRotate=vec3(cos(a),sin(a),sign(proj.x));
  gl_Position = projectionMatrix*cam;
  gl_PointSize = clamp(size*pixels,1.2,512.);
}
