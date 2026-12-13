varying vec3 vRay;
void main() {
  vec3 d = normalize(vRay);
  float h = max(0.,d.y);
  float a = atan(d.x, -d.z);
  float b = a+.18;
  float u = fract(.737 + b * .15915494 + .146*sin(b) + .044*sin(2.*b));
  float lift = min(.95,2.38*h/(1.+1.28*h));
  vec2 p = vec2(u * .93 + .07, .022 + lift);
  vec2 gust = vec2(sin(a*6. + lift*4. + uTime*.09), sin(12.*lift + a*3. + uTime*.11));
  p += gust * vec2(.0032,.0071) + vec2(.021*sin(uTime*.12), .007*cos(uTime*.06));
  vec3 clouds = texture2D(uSky, p).rgb;
  if (u > .928) {
    clouds = mix(clouds, texture2D(uSky, p-vec2(.93,0.)).rgb, smoothstep(.928,1.,u));
  }
  vec2 scudUV = vec2(.48,.53)+.237*vec2(d.x,d.z)+.058*vec2(sin(uTime*.14),cos(uTime*.13));
  scudUV.y += .195*sin(7.2*h+.32*d.z);
  vec3 scud = texture2D(uSky,scudUV).rgb;
  float lee = smoothstep(-.68,.54,d.z);
  clouds = mix(clouds,scud*.82,(.12+.42*lee)*smoothstep(.035,.159,h));
  float y = dot(clouds, vec3(.26,.55,.19));
  vec3 base = mix(clouds, vec3(y), .68) * vec3(.67,.824,1.00);
  float stormDark = 1. - .26 * uStorm;
  vec3 color = base*base*(.32 + y*y*.93)*stormDark + vec3(.0014,.0031,.0063);
  float opening = glint(d,uLight,28.);
  color += (.001+.045*opening)*vec3(.63,.77,1.)*(1.-.3*uStorm);
  float away = 1.-smoothstep(.16,.88,dot(d,uLight));
  vec2 bankUV = vec2(.547+.19*d.x-.227*d.z,.104+lift);
  bankUV += .047*vec2(sin(.074*uTime+a*2.+lift*5.),sin(a*6.+uTime*.052));
  float cloud = texture2D(uSky,bankUV).g;
  float billow = smoothstep(.088,.463,cloud*.79+scud.b*.21);
  float curtain = texture2D(uSky,vec2(.51+.37*sin(a+.59+.009*uTime)+.12*h,.042+.212*lift)).g;
  float downpour = smoothstep(.078,.252,curtain)*exp(-34.*sq(h-.06));
  color += vec3(.028,.042,.067)*away*billow*(.69+.31*scud.b);
  color += vec3(.01,.017,.022)*downpour*(.36+.64*away)*(1.+.5*uStorm);
  float source = glint(d,uBolt,34.);
  float core = glint(d,uBolt,992.);
  color += whiteFlash * uFlash * ((.024+source*.43) * (.108+1.06*y) + .71*core);
  color = mix(mist(d), color, smoothstep(-.042,.111+.036*away,d.y+.019*(downpour-.5)));

  // Radiant sunny sky transition upon arriving at Treasure Island.
  if (uSunny > .001) {
    vec3 zenith = vec3(.08, .28, .66);
    vec3 midSky = vec3(.26, .58, .88);
    vec3 horizon = vec3(.86, .76, .58);
    vec3 sunny = mix(horizon, midSky, smoothstep(-.02, .22, h));
    sunny = mix(sunny, zenith, smoothstep(.2, .85, h));
    float fluffy = smoothstep(.42, .82, y) * smoothstep(.04, .32, h) * (1. - smoothstep(.65, .95, h));
    sunny = mix(sunny, vec3(1.02, .99, .94), fluffy * .52);
    float sunDot = max(0., dot(d, sunDir));
    sunny += sunColor * (pow(sunDot, 12.) * .42 + pow(sunDot, 140.) * 1.1 + smoothstep(.9965, .9992, sunDot) * 5.2);
    sunny = mix(mist(d), sunny, smoothstep(-.03, .08, d.y));
    color = mix(color, sunny, uSunny);
  }

  gl_FragColor = vec4(color+beamMist(d,1600.),1.);
}
