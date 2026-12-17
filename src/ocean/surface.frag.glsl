uniform sampler2D uN0, uN1, uN2, uFoam, uWash;
uniform vec2 uOrigin;
uniform float uInvSize;
varying vec3 vWorld;
varying vec4 vWater;
varying vec2 vSmall;
varying float vChop, vLight;
uniform vec4 uWave, uRidge;
varying vec4 vRogue;

vec3 reflectedSky(vec3 r) {
  float t = max(.0, r.y);
  float h = smoothstep(-.16,.13,r.y);
  float s = lightPath(r,uLight);
  vec2 reflectedUV = vec2(.64+.19*r.x+.13*r.z,.13+t*.84);
  float pattern = textureLod(uSky,reflectedUV,3.5).g;
  float front = pow(s,18.);
  float bolt = pow(lightPath(r,uBolt), 60.);
  vec3 base = vec3(.026,.052,.094) + vec3(.139,.179,.228)*exp(-t*6.);
  base += vec3(.24,.32,.44)*front*exp(-abs(t-.18)*3.4);
  base += vec3(.44,.58,.74)*glint(r,uLight,58.);
  base += whiteFlash * uFlash * (.094 + bolt * .74 + glint(r,uBolt,126.)*2.1);
  vec3 bounce = vec3(.0085,.025,.039) + vec3(.024,.031,.041)*front;
  vec3 stormRefl = mix(bounce * (1.+uFlash*.8),base,h) * (.59 + pattern*.91);

  vec3 sunnySky = mix(vec3(.38, .66, .88), vec3(.11, .34, .68), smoothstep(.0, .65, t));
  sunnySky += sunColor * (pow(lightPath(r, sunDir), 14.) * .38 + glint(r, sunDir, 68.) * 1.35);
  vec3 sunnyBounce = vec3(.04, .22, .32);
  vec3 sunnyRefl = mix(sunnyBounce, sunnySky, h);
  return mix(stormRefl, sunnyRefl, uSunny);
}

float lamp(vec3 delta, vec3 n, vec3 eye) {
  float d = dot(delta,delta);
  vec3 light = delta * inversesqrt(.001+d);
  float a = sat(dot(n,normalize(eye + light)));
  return (pow(a,193.)*21. + pow(a,29.)*.38 + .037*sat(dot(n,light))) / (1. + d*.98);
}

void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  vec3 eye = toEye / dist;
  float px = dist / uSize.y;
  float area = max(length(dFdx(vWater.xy)),length(dFdy(vWater.xy)));
  float mip = log2(128. * clamp(area,.85*px,5.1*px));
  vec4 w0 = textureLod(uN0,vWater.xy/SPAN0 + .5/128.,mip-log2(SPAN0));
  vec4 w1 = textureLod(uN1,vWater.zw/SPAN1 + .5/128.,mip-log2(SPAN1));
  vec4 w2 = textureLod(uN2,vSmall/SPAN2 + .5/128.,mip-log2(SPAN2));
  vec2 n0 = (w0.rg-.5)/.31;
  vec2 n1 = (w1.rg-.5)/.31;
  vec2 n2 = (w2.rg-.5)/.31;
  vec2 windUV = vSmall + vec2(.413,-.682)*vWorld.y + .24*n1;
  vec2 tiny = textureLod(uN2, windUV.yx*.675 + uTime * vec2(.077,-.032),mip-1.05).gr - .5;
  vec2 rain = textureLod(uN2, (vSmall-.54*n1)*.928 + uTime*vec2(.072,.313),mip-.66).rg - .5;
  vec2 local = hullSpace(vWorld.xz);
  vec2 eddy = n1*.76+n2*.32;
  vec3 wake = wakeField(uWash, (vWorld.xz - uOrigin + eddy)*uInvSize);
  float speed = smoothstep(.3,9.,abs(uAxis.z));
  float rim = abs(local.x) - (2.02 - 2.*smoothstep(2.,6.65,-local.y));
  float along = 1.-smoothstep(5.8,6.9,abs(local.y));
  float side = exp(-sq((rim-.33)*.84))*along;
  float churn = max(max(wake.r,wake.g),side * (.23+.77*speed));
  float shipShadow = (1.-smoothstep(0.,2.3,rim)) * (1.-smoothstep(5.8,8.5,abs(local.y)));
  float calmDamp = mix(1., .18, uSunny);
  vec2 slope = (n0 + n1*(.78 + .67*w0.b) + n2*(.82+.51*w1.b) + tiny*1.48*calmDamp + rain*1.04*(1.-uSunny));
  vec2 longSlope = n0 + .72*n1 + vRogue.xy;
  float facing = dot(eye,normalize(vec3(longSlope.x,1.,longSlope.y)));
  float grazing = (1.-smoothstep(.037,.314,facing)) * (1.-smoothstep(26.,65.,dist)) * (1.-uSunny*.8);
  vec2 wind = vec2(.116,-.064)*uTime;
  float level = log2(px*103.);
  vec2 frontFace = textureLod(uN2,vWorld.xy*.68+wind,level).rg-.5;
  vec2 sideFace = textureLod(uN2,vWorld.zy*.73-wind,level).gr-.5;
  vec2 face = mix(sideFace,frontFace,smoothstep(.23,.83,abs(eye.z)));
  slope = mix(slope,n0+n1+face*3.49,.802*grazing);
  slope += churn*(n1*.4 + n2*.75 + tiny*1.32);
  slope += vRogue.xy;
  vec3 normal = normalize(vec3(slope.x,1.,slope.y));
  normal = normalize(normal+eye*(.27*grazing*max(0.,.174-dot(normal,eye))));
  float noV = sat(dot(normal,eye));
  vec3 refl = reflect(-eye, normal);
  float top = smoothstep(-2.8,4.3,vWorld.y);
  float curl = smoothstep(.34,.89,w0.b*.77 + w1.b*.53 + vChop*.3);
  float shadow = sat(.32 + .68*top - dot(n0,uLight.xz)*.49);
  float back = pow(sat(dot(-eye,normalize(uLight+vec3(0.,-.15,0.)))),5.);
  float sun = glint(refl,uLight,305.)*3.8 + glint(refl,uLight,1180.)*7.;
  float warmSun = (glint(refl,sunDir,240.)*2.4 + glint(refl,sunDir,1100.)*6.5) * uSunny;
  float strike = glint(refl,uBolt,420.)*14.*uFlash;
  vec3 stormScatter = vec3(.0021,.009,.017) + vec3(.002,.018,.024)*top;
  stormScatter += vec3(.001,.071,.068) * (curl*(.39+.61*top)+.22*top) * (.47+1.5*back);
  stormScatter *= (.42+.69*shadow) * (1.+uFlash*(.72+2.15*curl));

  // Eerie abyssal bioluminescent underglow pulsing up from beneath the Sea Monster breach zone!
  float monsterDist = length(vWorld.xz - uMonster.xy);
  float monsterZone = uMonster.w > .001
    ? (1. - smoothstep(uMonster.z * .25, uMonster.z * 2.1, monsterDist)) * clamp(uMonster.w, 0., 1.6)
    : 0.;
  vec3 sunnyScatter = vec3(.012, .115, .175);
  vec3 scatter = mix(stormScatter, sunnyScatter, uSunny);
  scatter += mix(vec3(.015, .16, .16), vec3(.22, .025, .04), .35 + .35 * sin(uTime * 3.5)) * monsterZone * .65;

  float fresnel = .023 + .92*fifth(1.-noV);
  vec3 mirror = reflectedSky(refl);
  vec3 water = mix(scatter,mirror,fresnel)
    + whiteFlash*(sun*(1.-uSunny)+strike)*(.09+fresnel)
    + sunColor * warmSun * (.18 + fresnel);
  water *= mix((.49 + .58*shadow)*(.55+.45*vLight), 1., uSunny) * (1.-.78*shipShadow);

  vec2 foamUV = mix(vWater.xy,vWater.zw,.35) + n1*.174 + n2*.043 + vec2(.34,-.79)*uTime;
  vec2 streak = vec2(.87*foamUV.x+.49*foamUV.y, -.49*foamUV.x+.87*foamUV.y);
  float lace = texture2D(uFoam,streak*vec2(.046,.082)).r;
  float detail = texture2D(uFoam,vSmall.yx*.182 + n2*.063 + vec2(-.2,.08)*uTime).r;
  float spume = texture2D(uFoam,foamUV.yx*.043 - n0*.084).r;
  float network = sat(lace*1.02 + detail*.28 + spume*.19);
  float crowded = w0.b*.98+w1.b*.84+w2.b*.37+.077*detail;
  float cap = smoothstep(.914,1.12,crowded);
  float crest = smoothstep(.38,.74,w0.b) * smoothstep(.42,.86,top);
  float froth = crest * smoothstep(.05,.64,lace+.22*detail) * (.35+.65*fresnel);
  float remnant = w0.a*.78 + w1.a*.78 + w2.a*.43;
  float foam = sat((remnant + cap*.43 - .068)*(.021+1.47*network) +
                     cap*(.36+.42*detail+.3*spume) + .072*sat(spume*2.-.35)*network + froth*.76) * (1. - uSunny * .92);
  float stream = texture2D(uFoam,vec2(foamUV.x*.124,foamUV.y*.064)+n0*.072).r;
  float wash = sat(churn * (.19 + 1.24*stream + .48*network) + wake.b * (.24 + detail*.91));
  foam = max(foam, wash);

  // Violent boiling white sea-foam & concentric shockwave rings erupting around the Sea Monster!
  if (uMonster.w > .001) {
    float mrad = max(1., uMonster.z);
    if (monsterDist < mrad * 2.9) {
      float mnr = monsterDist / (mrad * 2.9);
      vec2 mdv = vWorld.xz - uMonster.xy;
      float mang = atan(mdv.y, mdv.x);
      vec2 muv = vec2(mang * .636 + uTime * .35, mnr * 4.2 - uTime * 1.45);
      float mf1 = texture2D(uFoam, muv).r;
      float mf2 = texture2D(uFoam, muv * vec2(1.9, 1.6) - vec2(.2, uTime * .9)).r;
      float coreBoil = 1. - smoothstep(.18, .66, mnr);
      float shockRing = exp(-sq((mnr - fract(uTime * .48)) * 7.5)) * (1. - mnr);
      float mFoam = clamp((coreBoil * 1.15 + (mf1 * .55 + mf2 * .55) * (1. - smoothstep(.35, 1., mnr)) + shockRing * .85) * uMonster.w, 0., 1.);
      foam = max(foam, mFoam);
    }
  }

  // Intense boiling white sea foam & spiral suction ripples concentrated directly beneath each waterspout!
  for (int i = 0; i < 4; i++) {
    vec4 sp = uSpouts[i];
    if (sp.w > .001) {
      vec2 dv = vWorld.xz - sp.xy;
      float r = length(dv);
      float rad = max(1., sp.z);
      if (r < rad * 3.8) {
        float nr = r / (rad * 3.8);
        float ang = atan(dv.y, dv.x);
        float spiral = ang + log(max(.035, nr)) * 4.8 - uTime * 2.9;
        vec2 puv = vec2(spiral * .477, nr * 3.1 + uTime * 1.25);
        float vf1 = texture2D(uFoam, puv).r;
        float vf2 = texture2D(uFoam, puv * vec2(1.85, 1.55) + vec2(.23, uTime * .82)).r;
        float arms = smoothstep(.14, .82, vf1 * .62 + vf2 * .58);
        float coreBoil = 1. - smoothstep(.15, .58, nr);
        float outerFade = 1. - smoothstep(.45, 1., nr);
        float vFoam = clamp((coreBoil * 1.05 + arms * .88) * outerFade * sp.w, 0., 1.);
        foam = max(foam, vFoam);
      }
    }
  }

  // Final 100m colossal mega-wave wall shading & tumbling foam waterfalls.
  float wall = smoothstep(3.,24.,vRogue.z) * (1.-smoothstep(6.,52.,vRogue.w));
  if (wall > .0001) {
    vec2 sideAxis = vec2(-uWave.w,uWave.z);
    float s = dot(vWorld.xz-uWave.xy,sideAxis);
    vec2 faceUV = vec2(s, vWorld.y + uTime*8.3);
    vec2 warped = faceUV + n0*1.9 + n1*.56 + vec2(1.,4.)*sin(faceUV.y*.12+s*.17);
    float streamers = texture2D(uFoam, warped * vec2(.023,.0074)).r;
    float spray = texture2D(uFoam, warped*vec2(.085,.021)+uTime*vec2(.021,.047)).r;
    float falls = texture2D(uFoam, faceUV*vec2(.007,.0025)+.27).r;
    float lip = 1.-smoothstep(1.,18.,abs(vRogue.w)+5.*n0.x-9.*falls);
    float band = smoothstep(.04,.85,falls+.42*streamers);
    float wf = smoothstep(.21,.9,streamers*.79+spray*.46+falls*.41+lip*.68);
    float crown = smoothstep(22.,42.,vRogue.z);
    vec3 depths = vec3(.001,.008,.017) + vec3(.003,.058,.074)*band;
    depths += vec3(.006,.145,.155)*crown * (.22+band+.26*spray+.37*lip);
    water = mix(water,water*.20 + depths*(1.+uFlash*.83)*(.59+.58*shadow),wall);
    foam = mix(foam,max(wash,foam*.31+wf*(.22+lip*.59+.34*crown)),wall);
  }
  float diffuse = sat(dot(normal, mix(uLight, sunDir, uSunny))*.58+.5);
  float aeration = (.55+.47*detail+.31*lace+.34*w2.b+.15*cap);
  vec3 stormBubbles = vec3(.386,.521,.69) * (.12+.374*shadow+.34*diffuse) * aeration * (.61+.39*vLight);
  vec3 sunnyBubbles = vec3(.86, .92, .96) * (.48 + .52 * diffuse) * aeration;
  vec3 bubbles = mix(stormBubbles, sunnyBubbles, uSunny);
  bubbles += whiteFlash * uFlash * (.176+diffuse*.48);
  bubbles *= 1.-.46*shipShadow;
  water = mix(water,bubbles,foam*.93);

  // Glowing abyssal reflection from the Leviathan's eyes & fiery gullet on the boiling dark sea.
  if (uMonster.w > .01 && monsterDist < 145.) {
    vec3 mawOrigin = vec3(uMonster.x, 12., uMonster.y);
    float mGlow = lamp(mawOrigin - vWorld, normal, eye) * 4.2 * (1. - smoothstep(35., 145., monsterDist)) * clamp(uMonster.w, 0., 1.4);
    water += vec3(.95, .24, .12) * mGlow * (1. - .35 * foam);
    water += vec3(.08, .58, .54) * monsterZone * .16 * (1. - .5 * foam);
  }

  // Ship deck lights, searchlight, and dynamic ship fire/explosion reflection.
  if (dist < 115.) {
    float night = 1. - uSunny * .82;
    float glow = lamp(uDeckL - vWorld,normal,eye) * uLightState.z
               + lamp(uDeckR - vWorld,normal,eye) * uLightState.w;
    glow += .58 * lamp(uStern - vWorld,normal,eye) * max(uLightState.z, uLightState.w)
          + .29 * lamp(uCabin - vWorld,normal,eye) * uLightState.y;
    float d = length(vWorld - uStern);
    float near = exp(-d*1.17) * max(uLightState.z, uLightState.w);
    water += night * incandescent * (glow*(.87-.78*foam) + near*(.07+foam*.62));
    if (uFirePower > .01) {
      float fGlow = lamp(uFirePos - vWorld, normal, eye) * uFirePower * 3.8;
      water += vec3(1.0, .42, .08) * fGlow * (1. - .5 * foam);
    }
    float beam = searchlight(vWorld);
    if (beam>.0005) {
      vec3 ray = normalize(uSearch-vWorld);
      float spot = pow(sat(dot(normal,normalize(eye+ray))),158.);
      water += searchColor * beam * (.047+.39*foam+(.101+foam*.86)*sat(dot(normal,ray))+spot*2.78);
    }
  }
  float haze = 1.-.57*wall;
  gl_FragColor = vec4(air(water,-eye,dist*haze),1.);
}
