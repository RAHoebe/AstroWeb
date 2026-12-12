import catalogue from './explorer/catalogue.js';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const tv = query.get('tv') === '1';
document.body.classList.toggle('tv',tv);
document.body.classList.toggle('embed',query.get('embed') === '1');
let english = query.get('lang') === 'en';
const tr=(nl,en)=>english?en:nl;
const asText=value=>typeof value==='string'?value:(value?.[english?'en':'nl']||value?.nl||value?.en||'');
const staticText=[...document.querySelectorAll('[data-en],[data-en-label]')].map(element=>({
  element,nl:element.textContent,label:element.getAttribute('aria-label')
}));
function translate(){
  document.documentElement.lang=english?'en':'nl';
  for(const {element,nl,label} of staticText){
    if(element.dataset.en)element.textContent=tr(nl,element.dataset.en);
    if(element.dataset.enLabel)element.setAttribute('aria-label',tr(label,element.dataset.enLabel));
  }
}
translate();
const localAsset=name=>'/static/explorer/'+name;
async function json(url){
  const response=await fetch(url);
  if(!response.ok)throw new Error('HTTP '+response.status);
  return response.json();
}
async function initialize(){
  const capture=query.get('capture');
  if(!capture)throw new Error('Capture required');
  const data=await json('/api/objects/'+encodeURIComponent(capture)+'/explorer');
  const {ephemeris,night}=data;
  const geometry={...data.geometry,andromedaMatrix:catalogue.andromedaMatrix,
    andromedaDetailMatrix:catalogue.andromedaDetailMatrix};
  const images={earth:localAsset('earth.webp'),night:localAsset('night.webp'),gaia:localAsset('gaia.webp'),
    eso:'/media/panorama/eso0932a.jpg',detail:localAsset('gaia-detail.webp'),photo:data.photo,
    archive:geometry.archive,near:geometry.near,andromeda:localAsset('m31-optical.webp'),
    andromedaDetail:localAsset('m31-dss2.webp')};
  const detailReady={archive:false,near:false};
  const planetNames={sun:['Zon','Sun'],moon:['Maan','Moon'],mercury:['Mercurius','Mercury'],
    venus:['Venus','Venus'],mars:['Mars','Mars'],jupiter:['Jupiter','Jupiter'],saturn:['Saturnus','Saturn'],
    uranus:['Uranus','Uranus'],neptune:['Neptunus','Neptune']};
  const bodyTitle=id=>tr(...planetNames[id]);
  const surveyCredit=data.survey==='PanSTARRS'?'Pan-STARRS1 · STScI / MAST':'DSS2 · STScI / CDS';
  const siteDescription=()=>data.assumed?tr('Referentielocatie · Midden-Nederland','Reference site · central Netherlands'):
    tr('Opnamelocatie','Capture site');
  const deg = Math.PI / 180;
  const plus = (a,b) => a.map((v,i)=>v+b[i]);
  const minus = (a,b) => a.map((v,i)=>v-b[i]);
  const times = (a,s) => a.map(v=>v*s);
  const dot = (a,b) => a.reduce((s,v,i)=>s+v*b[i],0);
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const norm = a => times(a,1/Math.max(1e-10,Math.hypot(...a)));
  const clamp = (x,l,h) => Math.min(h,Math.max(l,x));
  const mix = (a,b,t) => a.map((v,i)=>v+(b[i]-v)*t);
  const direction = (lon,lat) => [Math.cos(lat)*Math.cos(lon),Math.cos(lat)*Math.sin(lon),Math.sin(lat)];
  const stars=catalogue.stars.map(([ra,dec,g,bp,id])=>({icrs:direction(ra*deg,dec*deg),g,bp:bp??.7,id}));
  const deepSky=catalogue.objects.map(([id,nl,kind,ra,dec,major,minor,prominent,en,kindEn])=>({
    icrs:direction(ra*deg,dec*deg),id,nl,en,kind,kindEn,major,minor,prominent
  }));
  const objectName=object=>tr(object.nl,object.en);
  const captureHorizontal = minus(plus(data.corners[1],data.corners[2]),plus(data.corners[0],data.corners[3]));
  const [lon,lat]=data.location.map(x=>x*deg);
  const up = direction(lon,lat);
  const east = [-Math.sin(lon),Math.cos(lon),0];
  const north = cross(up,east);
  const timestamp = Date.parse(data.stamp);
  let timezone,readoutFormat,coord,clockFormat;
  function formats(){
    const locale=tr('nl-NL','en-GB');
    timezone=new Intl.DateTimeFormat(locale,{timeZone:data.timezone,day:'numeric',month:'short',year:'numeric',
      hour:'2-digit',minute:'2-digit',timeZoneName:'short'});
    readoutFormat=new Intl.NumberFormat(locale,{minimumFractionDigits:1,maximumFractionDigits:1});
    coord=new Intl.NumberFormat(locale,{maximumFractionDigits:2,minimumFractionDigits:2});
    clockFormat=new Intl.DateTimeFormat(locale,{timeZone:data.timezone,hour:'2-digit',minute:'2-digit'});
  }
  formats();
  const showClock=minutes=>clockFormat.format(timestamp+minutes*60000);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const [slon,slat] = [lon-.62,lat-.34];
  const start = {orbit:orbitAt(slon,slat),distance:3.26,field:40};
  const state = {...start, mode:'earth', blend:0, minutes:0, grid:false, catalog:true, eso:false, photoFade:0, archiveOpacity:0, photoOpacity:0, roll:0, skyYaw:0, skyPitch:0};
  const showGaiaStars=()=>state.catalog&&!state.eso;
  const stage = $('viewport');
  const canvas = $('world');
  const overlay = $('overlay');
  const pen = overlay.getContext('2d');
  const captureLink=$('capture-link');
  const timeControl=$('time');
  const nightPlot=$('night-plot');
  const nightPen=nightPlot.getContext('2d');
  timeControl.min=Math.ceil(night.minimum);
  timeControl.max=Math.floor(night.maximum);
  $('capture-time-label').style.left=((0-night.minimum)/(night.maximum-night.minimum)*100)+'%';
  function nightLabels(){
    $('sunset-label').textContent=showClock(night.minimum);
    $('sunrise-label').textContent=showClock(night.maximum);
    $('capture-time-label').textContent=tr('Opname ','Capture ')+showClock(0);
    $('night-peak').textContent=readoutFormat.format(night.peak[1])+tr('° om ','° at ')+showClock(night.peak[0]);
    $('night-object').textContent=data.targetName;
  }
  let frame=0, motion=null, flight=null, finishedFlight=false, landing=null, paintWorld=null;
  let markers=[], lastCamera=null, lastSky=null, solarChoice=null, selectedDirection=null;
  const solarRows=new Map();
  const pointers=new Map();
  let showCapture=true;
  let clickStart=null,nightRun=null,nightStarted=false;
  $('thumbnail').src=images.photo;
  $('full-photo').src=images.photo;
  $('fallback-photo').href='/viewer/'+encodeURIComponent(data.id)+'#original';
  stage.dataset.capture=data.id;
  stage.dataset.observedAt=data.stamp;
  stage.dataset.site=data.assumed?'reference':'capture';
  function captureLabels(){
    const name=asText(data.name)||data.targetName;
    $('heading').textContent=name;
    $('photo-dialog-name').textContent=name;
    $('object-label').textContent=[data.targetName,asText(data.constellation)].filter(Boolean).join(' · ');
    $('thumbnail').alt=$('full-photo').alt=name;
    $('telescope-name').textContent=data.telescope||tr('Telescoop','Telescope');
    const coordinates=coord.format(Math.abs(data.location[1]))+'° '+(lat>=0?'N':tr('Z','S'))+
      ' · '+coord.format(Math.abs(data.location[0]))+'° '+(lon>=0?tr('O','E'):'W');
    $('site-position').textContent=siteDescription()+(data.assumed?'':' · '+coordinates);
    nightLabels();
  }
  captureLabels();

  const vertex=`#version 300 es
  layout(location=0) in vec2 screenPoint;
  void main(){gl_Position=vec4(screenPoint,0,1);}`;
  const fragment=`#version 300 es
  precision highp float;
  uniform vec2 resolution;
  uniform vec3 eye, right, head, front, sunlight;
  uniform mat3 toIcrs;
  uniform float lens, ground, photoFade, archiveFade, nearFade, photoOpacity, twilight;
  uniform bool useEso;
  uniform sampler2D earthMap, nightMap, skyMap, esoMap, skyDetail, archiveMap, nearMap, captureMap, andromedaMap, andromedaDetail;
  uniform mat3 archiveProjection, nearProjection, captureProjection, andromedaProjection, andromedaDetailProjection;
  uniform vec4 detailBounds;
  out vec4 pixel;
  const float TAU=6.28318530718;
  const mat3 gal=mat3(-0.0548755604,0.4941094279,-0.8676661490,
    -0.8734370902,-0.4448296300,-0.1980763734,-0.4838350155,0.7469822445,0.4559837762);
  // The photographic plate uses the same calibrated rotation as the Hemelreis.
  const mat3 esoRotation=mat3(.997977,-.055707,.030649,
    .056263,.998262,-.017562,-.029617,.019251,.999376);
  vec2 uv(vec3 p,float sign){return vec2(.5+sign*atan(p.y,p.x)/TAU,.5-2.*asin(clamp(p.z,-1.,1.))/TAU);}
  vec4 wrapLongitude(sampler2D img,vec2 coord){
    vec2 dx=dFdx(coord),dy=dFdy(coord);
    dx.x-=round(dx.x);
    dy.x-=round(dy.x);
    return textureGrad(img,coord,dx,dy);
  }
  float edgeDistance(vec2 uv){
    return min(min(uv.x,uv.y),min(1.-uv.x,1.-uv.y));
  }
  void main(){
    vec2 p=(gl_FragCoord.xy-.5*resolution)/resolution.y;
    vec3 ray=normalize(front+lens*(p.x*right+p.y*head));
    vec3 icrs=toIcrs*ray;
    vec3 milky=normalize(gal*icrs);
    vec3 sky;
    if(useEso){
      sky=wrapLongitude(esoMap,uv(normalize(esoRotation*milky),-1.)).rgb;
    }else{
      vec2 skyUv=uv(milky,-1.);
      vec3 raw=wrapLongitude(skyMap,skyUv).rgb;
      if(ground>.03 && all(greaterThan(skyUv,detailBounds.xy)) && all(lessThan(skyUv,detailBounds.zw))){
        vec2 detailUV=(skyUv-detailBounds.xy)/(detailBounds.zw-detailBounds.xy);
        vec2 fade=smoothstep(vec2(0.),vec2(.085),min(detailUV,1.-detailUV));
        raw=mix(raw,texture(skyDetail,detailUV).rgb,fade.x*fade.y*smoothstep(.03,.6,ground));
      }
      float luma=dot(raw,vec3(.21,.72,.07));
      sky=pow(raw,vec3(1.22))*mix(.73,1.02,ground)+vec3(.012,.017,.031);
      sky+=vec3(.04,.053,.077)*pow(luma,.62);
    }
    vec3 plate=andromedaProjection*icrs;
    if(plate.z>0.){
      vec2 tex=plate.xy/plate.z;
      float radius=length((tex-.5)*2.);
      if(radius<1.){
        vec3 optical=texture(andromedaMap,tex).rgb;
        float overlap=1.-smoothstep(.35,1.,radius);
        // The locally aligned patch is the same photographic source, with more precise registration.
        if(useEso)sky=mix(sky,optical,overlap);
        else sky+=(1.-sky)*max(optical-.18,0.)*overlap;
        if(lens<.20){
          vec3 survey=andromedaDetailProjection*icrs;
          vec2 coords=survey.xy/survey.z;
          float edge=smoothstep(0.,.20,edgeDistance(coords));
          float amount=(1.-smoothstep(.068,.20,lens))*edge;
          vec3 detailed=texture(andromedaDetail,coords).rgb;
          sky=mix(sky, pow(detailed,vec3(.88))*.92+vec3(.009,.013,.024),amount);
        }
      }
    }
    float b=dot(eye,ray);
    float radius=dot(eye,eye);
    float closest=radius-b*b;
    float disc=1.-closest;
    if(b<0. && disc>0.){
      float t=-b-sqrt(disc);
      vec3 n=normalize(eye+t*ray);
      vec2 tex=uv(n,1.);
      vec3 day=wrapLongitude(earthMap,tex).rgb;
      vec3 city=wrapLongitude(nightMap,tex).rgb;
      float sun=dot(n,sunlight);
      float shade=smoothstep(-.13,.16,sun);
      float view=clamp(dot(n,-ray),0.,1.);
      float rim=pow(1.-view,3.8);
      float fl=pow(1.-clamp(abs(sun),0.,1.),5.);
      vec3 oceanLight=vec3(.016,.043,.076);
      vec3 lit=day*(.48+.65*max(sun,0.))+vec3(.014,.028,.052);
      vec3 night=day*vec3(.18,.23,.32)+oceanLight*.53
        +pow(city,vec3(1.12))*vec3(1.13,.78,.49)*1.55;
      vec3 globe=mix(night,lit,shade)
        +rim*vec3(.145,.339,.647)*(.38+.62*shade)
        +fl*vec3(.11,.044,.019)*.48;
      globe=mix(globe,vec3(.035,.047,.075),ground*.82);
      sky=mix(sky,globe,smoothstep(0.,max(.004,1.25*fwidth(disc)),disc));
    }
    if(b<0. && closest>1.){
      float halo=exp(-max(sqrt(closest)-1.,0.)*32.)*.28;
      vec3 tang=normalize(eye-b*ray);
      float lit=.25+.75*smoothstep(-.30,.35,dot(tang,sunlight));
      sky+=halo*lit*vec3(.24,.46,.91)*(1.-ground*.78);
    }
    float h=dot(ray,normalize(eye));
    sky+=ground*exp(-abs(h)*8.)*vec3(.026,.037,.071);
    sky*=1.-.18*dot(p,p);
    if(archiveFade>0.){
      vec3 atlas=archiveProjection*icrs;
      vec2 tex=atlas.xy/atlas.z;
      if(atlas.z>0.){
        float edge=1.-smoothstep(.42,1.,length((tex-.5)*2.));
        vec3 optical=texture(archiveMap,tex).rgb+vec3(.013,.018,.028);
        sky=mix(sky,optical,archiveFade*edge);
      }
    }
    if(nearFade>0.){
      vec3 atlas=nearProjection*icrs;
      if(atlas.z>0.){
        vec2 coords=atlas.xy/atlas.z;
        float edge=1.-smoothstep(.64,1.,length((coords-.5)*2.));
        vec3 optical=texture(nearMap,coords).rgb+vec3(.013,.018,.028);
        sky=mix(sky,optical,nearFade*edge);
      }
    }
    if(twilight>0.){
      float glow=pow(max(0.,dot(ray,sunlight)),5.)*exp(-abs(h)*4.);
      vec3 air=mix(vec3(.13,.25,.44),vec3(.61,.30,.15),glow);
      sky=mix(sky,air,twilight*(.22+.43*exp(-abs(h)*4.)));
    }
    sky=mix(sky,vec3(.028,.033,.052),photoFade);
    if(photoOpacity>0.){
      vec3 frame=captureProjection*icrs;
      vec2 tex=frame.xy/frame.z;
      if(frame.z>0.){
        float a=smoothstep(0.,max(fwidth(edgeDistance(tex)),.012*(1.-photoOpacity)),edgeDistance(tex));
        sky=mix(sky,texture(captureMap,tex).rgb,photoOpacity*a);
      }
    }
    pixel=vec4(clamp(sky,0.,1.),1.);
  }`;

  const starsVertex=`#version 300 es
  precision highp float;
  layout(location=0) in vec3 position;
  layout(location=1) in vec2 photometry;
  uniform vec3 eye,right,head,front;
  uniform mat3 toIcrs;
  uniform vec2 resolution;
  uniform float lens,density,scale,fade,photoOpacity,archiveFade;
  uniform mat3 captureProjection,archiveProjection;
  out float alpha;
  out vec3 tint;
  void main(){
    vec3 ray=transpose(toIcrs)*position;
    float z=dot(ray,front), g=photometry.x;
    float b=dot(eye,ray), closest=dot(eye,eye)-b*b;
    if(z<=0.01 || (b<0. && closest<1.) || g>density+.12){
      gl_Position=vec4(3.,3.,1.,1.);
      gl_PointSize=1.;
      alpha=0.;
      return;
    }
    gl_Position=vec4(2.*dot(ray,right)*resolution.y/(lens*resolution.x),
                     2.*dot(ray,head)/lens,0.,z);
    float bright=clamp((8.-g)/7.,0.,1.);
    gl_PointSize=(3.9+bright*6.6)*scale;
    alpha=(.59+.40*bright)*smoothstep(g-.12,g+.60,density)*fade;
    if(archiveFade>0.){
      vec3 tile=archiveProjection*position;
      if(tile.z>0.){
        vec2 uv=tile.xy/tile.z;
        float edge=1.-smoothstep(.42,1.,length((uv-.5)*2.));
        alpha*=1.-archiveFade*edge;
      }
    }
    if(photoOpacity>0.){
      vec3 frame=captureProjection*position;
      if(frame.z>0.&&all(greaterThan(frame.xy,vec2(0.)))&&all(lessThan(frame.xy,vec2(frame.z))))alpha*=1.-photoOpacity;
    }
    float hue=clamp((photometry.y-.15)/2.3,0.,1.);
    tint=mix(vec3(.70,.84,1.),vec3(1.,.78,.52),hue);
  }`;
  const starsFragment=`#version 300 es
  precision highp float;
  in float alpha;
  in vec3 tint;
  out vec4 pixel;
  void main(){
    float r=length(gl_PointCoord-.5)*2.;
    float core=1.-smoothstep(.14,.46,r);
    float halo=exp(-r*r*3.8)*(1.-smoothstep(.76,1.,r));
    pixel=vec4(mix(tint,vec3(1.),core*.57),max(core,.38*halo)*alpha);
  }`;

  function loadImage(src) {
    return new Promise((ok,fail)=>{
      const img=new Image();
      img.onload=()=>ok(img);
      img.onerror=fail;
      img.src=src;
    });
  }

  async function renderer() {
    const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,powerPreference:'high-performance'});
    if(!gl)throw new Error('WebGL 2');
    function shader(type,source) {
      const result=gl.createShader(type);
      gl.shaderSource(result,source);
      gl.compileShader(result);
      if(!gl.getShaderParameter(result,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(result));
      return result;
    }
    const program=gl.createProgram();
    gl.attachShader(program,shader(gl.VERTEX_SHADER,vertex));
    gl.attachShader(program,shader(gl.FRAGMENT_SHADER,fragment));
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const layers={earthMap:images.earth,nightMap:images.night,skyMap:images.gaia,esoMap:images.eso,
      skyDetail:images.detail,archiveMap:images.archive,nearMap:images.near,captureMap:images.photo,andromedaMap:images.andromeda,andromedaDetail:images.andromedaDetail};
    const names=Object.keys(layers);
    const later=new Set(['archiveMap','nearMap']);
    const tex=await Promise.all(names.map(name=>later.has(name)?null:loadImage(layers[name])));
    const maxSize=Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE),tv?2560:4096);
    function upload(i,texture,img){
      gl.activeTexture(gl.TEXTURE0+i);
      gl.bindTexture(gl.TEXTURE_2D,texture);
      if(!img)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
      else{
        let source=img;
        if(Math.max(img.width,img.height)>maxSize){
          source=document.createElement('canvas');
          const scale=maxSize/Math.max(img.width,img.height);
          source.width=Math.round(img.width*scale);source.height=Math.round(img.height*scale);
          source.getContext('2d').drawImage(img,0,0,source.width,source.height);
        }
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,source);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    names.forEach((name,i)=>{
      const texture=gl.createTexture();
      upload(i,texture,tex[i]);
      const wrap=['earthMap','nightMap','skyMap','esoMap'].includes(name);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,wrap?gl.REPEAT:gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.uniform1i(gl.getUniformLocation(program,name),i);
      if(later.has(name)){
        loadImage(layers[name]).then(img=>{
          upload(i,texture,img);
          const key=name==='archiveMap'?'archive':'near';
          detailReady[key]=performance.now();
          stage.dataset[key+'Ready']='true';
          schedule();
        }).catch(()=>{});
      }
    });
    gl.uniform4fv(gl.getUniformLocation(program,'detailBounds'),catalogue.detailBounds);
    const matrixColumns=matrix=>matrix.map((_,i)=>matrix.map(row=>row[i])).flat();
    for(const [name,matrix] of [['archiveProjection',geometry.archiveMatrix],['nearProjection',geometry.nearMatrix],['captureProjection',geometry.captureMatrix],
      ['andromedaProjection',geometry.andromedaMatrix],['andromedaDetailProjection',geometry.andromedaDetailMatrix]]){
      gl.uniformMatrix3fv(gl.getUniformLocation(program,name),false,matrixColumns(matrix));
    }
    const loc=Object.fromEntries(['resolution','eye','right','head','front','sunlight','toIcrs','lens','ground',
      'photoFade','archiveFade','nearFade','photoOpacity','twilight','useEso'].map(k=>[k,gl.getUniformLocation(program,k)]));
    const sceneVao=gl.createVertexArray();
    gl.bindVertexArray(sceneVao);
    const triangle=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,triangle);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
    const starProgram=gl.createProgram();
    gl.attachShader(starProgram,shader(gl.VERTEX_SHADER,starsVertex));
    gl.attachShader(starProgram,shader(gl.FRAGMENT_SHADER,starsFragment));
    gl.linkProgram(starProgram);
    if(!gl.getProgramParameter(starProgram,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(starProgram));
    const starLoc=Object.fromEntries(['resolution','eye','right','head','front','toIcrs','lens','density','scale','fade','photoOpacity','archiveFade'].map(k=>[k,gl.getUniformLocation(starProgram,k)]));
    gl.useProgram(starProgram);
    gl.uniformMatrix3fv(gl.getUniformLocation(starProgram,'captureProjection'),false,matrixColumns(geometry.captureMatrix));
    gl.uniformMatrix3fv(gl.getUniformLocation(starProgram,'archiveProjection'),false,matrixColumns(geometry.archiveMatrix));
    const starVao=gl.createVertexArray();
    gl.bindVertexArray(starVao);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    const positions=new Float32Array(stars.length*5);
    stars.forEach((star,i)=>positions.set([...star.icrs,star.g,star.bp],i*5));
    gl.bufferData(gl.ARRAY_BUFFER,positions,gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,20,0);
    gl.enableVertexAttribArray(1);gl.vertexAttribPointer(1,2,gl.FLOAT,false,20,12);
    gl.bindVertexArray(null);

    return (view,sky) => {
      gl.useProgram(program);
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.uniform2f(loc.resolution,canvas.width,canvas.height);
      for(const k of ['eye','right','head','front'])gl.uniform3fv(loc[k],view[k]);
      gl.uniform3fv(loc.sunlight,sky.sun);
      // The row-major ICRS-to-Earth rotation is its transpose in GLSL's column order.
      gl.uniformMatrix3fv(loc.toIcrs,false,sky.matrix.flat());
      gl.uniform1f(loc.lens,view.lens);
      gl.uniform1f(loc.ground,state.blend);
      gl.uniform1i(loc.useEso,state.eso);
      gl.uniform1f(loc.photoFade,state.photoFade);
      const strength=Math.max(state.archiveOpacity,surveyStrength(state.field)*state.blend);
      const now=performance.now();
      function weight(loaded){
        if(!loaded)return 0;
        const alpha=reduced.matches?1:smooth((now-loaded)/680);
        if(alpha<1&&strength>0)schedule();
        return alpha;
      }
      const survey=weight(detailReady.archive)*strength;
      const close=weight(detailReady.near)*strength*(1-smooth(state.field/geometry.nearField-.64));
      const twilight=(flight||finishedFlight?0:state.blend)*(1-smooth((-angleAboveHorizon(sky.bodies[0].local)-1)/17));
      gl.uniform1f(loc.archiveFade,survey);
      gl.uniform1f(loc.nearFade,close);
      gl.uniform1f(loc.twilight,twilight);
      const photoOpacity=flight||finishedFlight?state.photoOpacity:showCapture?state.blend:0;
      gl.uniform1f(loc.photoOpacity,photoOpacity);
      gl.bindVertexArray(sceneVao);
      gl.drawArrays(gl.TRIANGLES,0,3);
      if(showGaiaStars() && !finishedFlight){
        gl.useProgram(starProgram);
        gl.bindVertexArray(starVao);
        gl.uniform2f(starLoc.resolution,canvas.width,canvas.height);
        for(const k of ['eye','right','head','front'])gl.uniform3fv(starLoc[k],view[k]);
        gl.uniformMatrix3fv(starLoc.toIcrs,false,sky.matrix.flat());
        gl.uniform1f(starLoc.lens,view.lens);
        gl.uniform1f(starLoc.density,starLimit());
        gl.uniform1f(starLoc.scale,canvas.width/(canvas.clientWidth||1));
        gl.uniform1f(starLoc.fade,(.83+.17*state.blend)*(1.-twilight*.77));
        gl.uniform1f(starLoc.photoOpacity,photoOpacity);
        gl.uniform1f(starLoc.archiveFade,survey);
        gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE);
        gl.drawArrays(gl.POINTS,0,stars.length);
        gl.disable(gl.BLEND);
        gl.bindVertexArray(null);
      }

    };
  }

  function orientation() {
    const index=(state.minutes-data.firstMinute)/data.step;
    const i=clamp(Math.floor(index),0,data.matrices.length-1);
    const j=Math.min(i+1,data.matrices.length-1);
    const t=index-i;
    const matrix=data.matrices[i].map((r,k)=>mix(r,data.matrices[j][k],t));
    const rotate=v=>norm(matrix.map(row=>dot(row,v)));
    const target=rotate(data.target);
    const bodies=ephemeris.map(body=>({
      id:body.id,color:body.color,radius:body.radius,
      orbit:norm(mix(body.position[i][0],body.position[j][0],t)),
      local:norm(mix(body.position[i][1],body.position[j][1],t))
    }));
    return {matrix, sun:bodies[0].orbit, target, centre:rotate(geometry.centre),
      corners:data.corners.map(rotate), archiveCorners:geometry.archiveCorners.map(rotate),
      horizontal:rotate(captureHorizontal),bodies};
  }
  function angleAboveHorizon(v){return Math.asin(clamp(dot(v,up),-1,1))/deg;}
  function angles(v) {
    return [Math.atan2(dot(v,east),dot(v,north)),Math.asin(clamp(dot(v,up),-1,1))];
  }
  function local(a,e) {
    return plus(times(up,Math.sin(e)),times(plus(times(north,Math.cos(a)),times(east,Math.sin(a))),Math.cos(e)));
  }
  [state.skyYaw,state.skyPitch]=angles(orientation().target);

  function orbitAt(yaw,pitch){
    return {radial:direction(yaw,pitch),right:[-Math.sin(yaw),Math.cos(yaw),0]};
  }
  function rotateAround(v,axis,angle){
    const c=Math.cos(angle),s=Math.sin(angle);
    return plus(plus(times(v,c),times(cross(axis,v),s)),times(axis,dot(axis,v)*(1-c)));
  }
  function turnBetween(a,b,fallback){
    const crossAxis=cross(a,b),s=Math.hypot(...crossAxis);
    return {axis:s>1e-8?times(crossAxis,1/s):fallback,angle:Math.atan2(s,dot(a,b))};
  }
  function camera(width,height) {
    const {radial,right:earthRight}=state.orbit;
    const t=state.blend;
    const earthFront=times(radial,-1);
    let eye=times(radial,state.distance),front=earthFront,right=earthRight;
    if(t>0){
      const skyFront=local(state.skyYaw,state.skyPitch);
      let nearestRight=cross(skyFront,up);
      if(Math.hypot(...nearestRight)<1e-6)nearestRight=cross(skyFront,north);
      const skyRight=norm(nearestRight);
      const turn=turnBetween(earthFront,skyFront,earthRight);
      front=rotateAround(earthFront,turn.axis,turn.angle*t);
      const across=rotateAround(earthRight,turn.axis,turn.angle*t);
      const endRight=rotateAround(earthRight,turn.axis,turn.angle);
      const twist=Math.atan2(dot(skyFront,cross(endRight,skyRight)),dot(endRight,skyRight));
      right=rotateAround(across,front,t*twist-state.roll);
      const lift=turnBetween(radial,up,earthRight);
      eye=times(rotateAround(radial,lift.axis,lift.angle*t),state.distance+(1.001-state.distance)*t);
    }
    const head=cross(right,front);
    const lens=2*Math.tan((44*(1-t)+state.field*t)*deg/2);
    function projectRelative(rel) {
      const z=dot(rel,front);
      if(z<=.002)return null;
      const scale=height/(z*lens);
      return [width/2+dot(rel,right)*scale,height/2-dot(rel,head)*scale];
    }
    function project(v,isDirection=false) {
      return projectRelative(isDirection?v:minus(v,eye));
    }
    function edge(start,end){
      const a=dot(start,front),b=dot(end,front),near=.003;
      if(a<near&&b<near)return [];
      return [projectRelative(a<near?mix(start,end,(near-a)/(b-a)):start),
        projectRelative(b<near?mix(end,start,(near-b)/(a-b)):end)];
    }
    return {eye,front,right,head,lens,project,edge};
  }

  function polyline(points,closed=false) {
    pen.beginPath();
    let seen=false;
    for(const p of points) {
      if(!p){seen=false;continue;}
      if(seen)pen.lineTo(...p);
      else pen.moveTo(...p);
      seen=true;
    }
    if(closed && points.every(Boolean))pen.closePath();
    pen.stroke();
  }
  function measureLabel(text) {
    pen.font='600 11px Segoe UI, sans-serif';
    return pen.measureText(text).width+16;
  }
  function labelBox(point,text,width,height,offset){
    if(!point || point[0]<5 || point[0]>width-5 || point[1]<40 || point[1]>height-24)return null;
    const box=measureLabel(text);
    return [clamp(point[0]+offset[0],8,width-box-8),clamp(point[1]+offset[1],46,height-32),box,22];
  }
  function drawTag(box,text,accent){
    const [x,y,w,h]=box;
    pen.fillStyle='#101724ee';
    pen.strokeStyle='#8c75637d';
    pen.lineWidth=1;
    pen.beginPath();pen.roundRect(x,y,w,h,4);pen.fill();pen.stroke();
    pen.fillStyle=accent;pen.textBaseline='middle';pen.fillText(text,x+8,y+h/2);
  }
  function tag(point,text,width,height,accent='#ffd4a7',offset=[13,-23]){
    const box=labelBox(point,text,width,height,offset);
    if(box)drawTag(box,text,accent);
  }
  function marker(p,r=6) {
    pen.setLineDash([]);
    pen.strokeStyle='#ffd2a1';pen.lineWidth=1.5;
    pen.beginPath();pen.arc(...p,r,0,Math.PI*2);pen.stroke();
    pen.fillStyle='#ffe2bd';pen.beginPath();pen.arc(...p,2,0,Math.PI*2);pen.fill();
  }
  function earthGrid(view) {
    pen.lineWidth=.6;pen.strokeStyle='#c1e6ff3d';
    function sample(n) { return dot(n,minus(view.eye,n))>.008?view.project(times(n,1.002)):null; }
    for(let lon=-180;lon<180;lon+=30)polyline(Array.from({length:61},(_,i)=>sample(direction(lon*deg,(-90+3*i)*deg))));
    for(let lat=-60;lat<=60;lat+=30)polyline(Array.from({length:121},(_,i)=>sample(direction((-180+3*i)*deg,lat*deg))));
  }
  function telescope(view, aim) {
    const site=times(up,1.008);
    const horizontal=norm(minus(aim,times(up,dot(aim,up))));
    const side=norm(cross(horizontal,up));
    const lensUp=norm(cross(side,aim));
    const pieces=[];
    const origin=(x,y,z)=>plus(site,plus(times(side,x),plus(times(horizontal,y),times(up,z))));
    const face=(points,color,shade=true)=>pieces.push({points,color,shade});

    function extrusion(center,a,b,axis,width,height,length,bevel,color) {
      const x=width/2,y=height/2,r=bevel;
      const shape=[[-x+r,-y],[x-r,-y],[x,-y+r],[x,y-r],[x-r,y],[-x+r,y],[-x,y-r],[-x,-y+r]];
      const ring=sign=>shape.map(([u,v])=>plus(center,plus(times(axis,sign*length/2),plus(times(a,u),times(b,v)))));
      const lo=ring(-1),hi=ring(1);
      face([...lo].reverse(),color);face(hi,color);
      for(let i=0;i<shape.length;i++){
        const j=(i+1)%shape.length;
        face([lo[i],lo[j],hi[j],hi[i]],color);
      }
    }

    function tube(start,end,r1,r2,color,segments=12) {
      const axis=norm(minus(end,start));
      const a=norm(cross(axis,Math.abs(dot(axis,up))>.9?side:up));
      const b=cross(axis,a);
      const ring=(point,r)=>Array.from({length:segments},(_,i)=>{
        const t=i/segments*Math.PI*2;
        return plus(point,plus(times(a,r*Math.cos(t)),times(b,r*Math.sin(t))));
      });
      const lo=ring(start,r1),hi=ring(end,r2);
      face([...lo].reverse(),color);
      for(let i=0;i<segments;i++){
        const j=(i+1)%segments;
        face([lo[i],lo[j],hi[j],hi[i]],color);
      }
      face(hi,color);
    }

    for(const a of [15,135,255]){
      const foot=origin(.176*Math.cos(a*deg),.176*Math.sin(a*deg),-.011);
      tube(foot,origin(0,0,.142),.016,.025,[64,73,91],8);
      tube(foot,plus(foot,times(norm(minus(origin(0,0,.142),foot)),.031)),.023,.022,[70,78,91],8);
    }
    tube(origin(0,0,.137),origin(0,0,.185),.061,.064,[54,60,74],12);
    extrusion(origin(.002,0,.209),side,up,horizontal,.185,.084,.144,.019,[209,214,220]);
    extrusion(origin(-.061,0,.318),side,up,horizontal,.078,.235,.141,.024,[229,230,224]);
    extrusion(origin(-.062,-.074,.322),side,up,horizontal,.047,.165,.009,.014,[40,47,63]);
    tube(origin(-.061,-.080,.274),origin(-.061,-.088,.274),.009,.008,[255,146,69],12);
    const pivot=origin(.043,0,.366);
    extrusion(pivot,side,lensUp,aim,.139,.149,.158,.026,[223,227,233]);
    const front=plus(pivot,times(aim,.081));
    extrusion(front,side,lensUp,aim,.11,.119,.012,.02,[31,39,55]);
    const lensBase=plus(front,times(lensUp,.014));
    const lens=plus(lensBase,times(aim,.017));
    tube(plus(lensBase,times(aim,.005)),lens,.044,.045,[20,29,42],16);
    tube(lens,plus(lens,times(aim,.004)),.033,.036,[66,133,156],16);
    tube(plus(lens,times(aim,.004)),plus(lens,times(aim,.007)),.026,.026,[35,70,114],14);
    tube(plus(plus(lens,times(aim,.009)),times(lensUp,.008)),plus(plus(lens,times(aim,.011)),times(lensUp,.008)),.009,.008,[144,216,218],10);
    const tiny=plus(plus(front,times(lensUp,-.042)),times(aim,.010));
    tube(tiny,plus(tiny,times(aim,.009)),.012,.013,[90,116,157],10);
    const light=norm(plus(times(up,.65),plus(times(side,-.45),times(horizontal,.6))));
    const modelScale=1/8;
    const scalePoint=p=>plus(site,times(minus(p,site),modelScale));
    const visible=pieces.map(({points,color,shade})=>{
      const normal=norm(cross(minus(points[1],points[0]),minus(points[2],points[0])));
      const centre=times(points.reduce(plus,[0,0,0]),1/points.length);
      const at=points.map(point=>view.project(scalePoint(point)));
      return {at,depth:dot(minus(centre,view.eye),view.front),color,brightness:shade ? .55+Math.abs(dot(normal,light))*.49 : 1};
    }).filter(piece=>piece.at.every(Boolean)).sort((a,b)=>b.depth-a.depth);
    pen.setLineDash([]);
    for(const {at,color,brightness} of visible) {
      pen.fillStyle='rgb('+color.map(x=>Math.min(255,Math.round(x*brightness))).join(',')+')';
      pen.beginPath();pen.moveTo(...at[0]);at.slice(1).forEach(p=>pen.lineTo(...p));pen.closePath();pen.fill();
    }
    return scalePoint(lens);
  }

  function drawField(view,corners){
    corners.forEach((corner,i)=>polyline(view.edge(corner,corners[(i+1)%corners.length])));
  }
  function updateCaptureLink(view,sky,width,height){
    const target=view.project(sky.centre,true);
    const visible=target&&target[0]>10&&target[0]<width-10&&target[1]>40&&target[1]<height-38;
    captureLink.hidden=!!(flight||finishedFlight||motion)||!visible;
    if(captureLink.hidden)return;
    const frame=sky.corners.map(c=>view.project(c,true)).filter(Boolean);
    const top=Math.min(target[1],...frame.map(p=>p[1]));
    const right=Math.max(target[0],...frame.map(p=>p[0]));
    const linkWidth=captureLink.offsetWidth,linkHeight=captureLink.offsetHeight;
    captureLink.style.left=clamp(right+9,8,width-linkWidth-8)+'px';
    captureLink.style.top=clamp(top-linkHeight-4,44,height-linkHeight-48)+'px';
  }
  function isFramePoint(x,y){
    if(flight||finishedFlight||motion||!lastCamera||!lastSky)return false;
    const width=stage.clientWidth,height=stage.clientHeight;
    const {front,right,head,lens}=lastCamera;
    const ray=plus(front,times(plus(times(right,(x-width/2)/height),times(head,(height/2-y)/height)),lens));
    const icrs=ray.map((_,i)=>lastSky.matrix.reduce((sum,row,k)=>sum+row[i]*ray[k],0));
    const [u,v,z]=geometry.captureMatrix.map(row=>dot(row,icrs));
    return z>0 && u>=0 && v>=0 && u<=z && v<=z;
  }
  function orbitalGuide(view,sky,width,height) {
    const site=times(up,1.008);
    const point=view.project(site);
    if(!point)return;
    const near=dot(up,minus(view.eye,site))>0;
    const lens=near?telescope(view,sky.centre):site;
    // The limit of the physical sight ray is the projection of the sky direction.
    // Clip only against the camera plane so off-screen targets lead to the correct edge.
    const ray=view.edge(minus(lens,view.eye),sky.centre);
    pen.setLineDash([5,5]);pen.lineWidth=3.7;pen.strokeStyle='#10131de0';polyline(ray);
    pen.lineWidth=1.5;pen.strokeStyle=near?'#ffcd90':'#e6b49b';polyline(ray);pen.setLineDash([]);
    marker(point,4.7);
    const name=near?(data.telescope||tr('Telescoop','Telescope')):tr('Telescoop · achterzijde','Telescope · far side');
    tag(point,name,width,height,'#ffdebc',[-measureLabel(name)/2,13]);

    if(!flight){
      pen.strokeStyle='rgba(255,210,161,'+clamp(4/state.distance,.18,1)+')';
      pen.lineWidth=1.25;
      drawField(view,sky.corners);
    }
  }
  function earthOverlay(view,sky,width,height) {
    if(state.grid)earthGrid(view);
    orbitalGuide(view,sky,width,height);
  }

  function starLimit(){
    return 7.55+2.55*clamp((37-state.field)/30,0,1)*state.blend;
  }
  function drawCatalogue(view,sky,width,height,target) {
    const boxes=[];
    markers=[];
    if(!state.catalog || state.archiveOpacity>.22 || state.photoOpacity>.12)return;
    for(const object of deepSky){
      const world=norm(sky.matrix.map(row=>dot(row,object.icrs)));
      if(dot(world,up)<-.006)continue;
      const p=view.project(world,true);
      if(!p||p[0]<10||p[0]>width-10||p[1]<51||p[1]>height-43)continue;
      if(target&&span(p,target)<23)continue;
      const alpha=object.prominent ? .66 : .31;
      const r=clamp(object.major*height/(3438*view.lens)*.5,3.8,20);
      pen.strokeStyle='rgba(153,219,210,'+alpha+')';
      pen.lineWidth=object.prominent?1.1:.7;
      pen.setLineDash(object.prominent?[3,3]:[]);
      pen.beginPath();pen.ellipse(...p,r,r*.79,-.24,0,Math.PI*2);pen.stroke();
      const marker={point:p,r,object};
      markers.push(marker);
      if(!object.prominent||boxes.length>=9||(target&&span(p,target)<55))continue;
      const bx=p[0]+r+5,by=p[1]-13,bw=measureLabel(objectName(object));
      if(bx+bw>=width-8||boxes.some(([x,y,w])=>Math.abs(by-y)<28&&bx<x+w+9&&bx+bw+9>x))continue;
      pen.setLineDash([]);
      tag(p,objectName(object),width,height,'#bdf1e6',[r+5,-13]);
      boxes.push([bx,by,bw]);
      marker.label=[bx,by,bw];
    }
    pen.setLineDash([]);
  }
  function selectCatalogue(x,y) {
    if(!state.catalog||state.mode!=='sky'||flight||finishedFlight||!lastCamera||!lastSky)return;
    let selected=null,dist=Infinity;
    for(const item of markers){
      const d=Math.hypot(x-item.point[0],y-item.point[1]);
      const label=item.label;
      if(label && x>=label[0] && x<=label[0]+label[2] && y>=label[1] && y<=label[1]+22){
        selected=item.object;break;
      }
      if(d<Math.max(9,item.r+4)&&d<dist){selected=item.object;dist=d;}
    }
    if(!selected&&showGaiaStars()){
      for(const star of stars){
        if(star.g>starLimit())continue;
        const world=lastSky.matrix.map(row=>dot(row,star.icrs));
        if(dot(world,up)<0)continue;
        const p=lastCamera.project(world,true);
        const d=p?Math.hypot(p[0]-x,p[1]-y):Infinity;
        if(d<6&&d<dist){selected=star;dist=d;}
      }
    }
    if(!selected){$('object-info').hidden=true;return;}
    const star=!selected.kind;
    $('object-name').textContent=star?'Gaia DR4 '+selected.id:
      selected.id===objectName(selected)?selected.id:objectName(selected)+' · '+selected.id;
    $('object-kind').textContent=star?tr('Ster · G-magnitude ','Star · G magnitude ')+readoutFormat.format(selected.g):
      tr(selected.kind,selected.kindEn)+(selected.major?' · '+readoutFormat.format(selected.major)+'′':'');
    $('object-source').href=star?'https://gaia.ari.uni-heidelberg.de/singlesource.html':
      'https://simbad.cds.unistra.fr/simbad/sim-id?Ident='+encodeURIComponent(selected.id);
    $('object-source').textContent=star?tr('Gaia-archief ↗','Gaia archive ↗'):'SIMBAD ↗';
    selectedDirection=selected.icrs;
    $('object-info').dataset.star=String(star);
    $('object-info').hidden=false;
  }

  function skyOverlay(view,sky,width,height) {
    const target=view.project(sky.target,true);
    drawCatalogue(view,sky,width,height,target);
    if(state.grid||(nightStarted&&!flight)) {
      pen.setLineDash([3,5]);pen.strokeStyle='#c3ced592';pen.lineWidth=1;
      polyline(Array.from({length:181},(_,i)=>view.project(local(i*2*deg,0),true)));
      pen.setLineDash([]);
      for(const [i,name] of tr(['N','O','Z','W'],['N','E','S','W']).entries())tag(view.project(local(i*Math.PI/2,0),true),name,width,height,'#e2eefc',[4,-27]);
      for(const e of state.grid?[30,60]:[]){
        pen.strokeStyle='#8badd249';
        polyline(Array.from({length:181},(_,i)=>view.project(local(i*2*deg,e*deg),true)));
      }
    }
    if(!flight){
      pen.strokeStyle='#ffc995';pen.lineWidth=1.4;drawField(view,sky.corners);
    }
    if(!flight&&target&&target[0]>0&&target[0]<width&&target[1]>0&&target[1]<height){
      marker(target,4);
      tag(target,data.targetName,width,height,'#ffdeb6',[13,9]);
    }
  }

  function bodyName(body,skyMode){
    const a=angles(body.local)[1]/deg;
    return bodyTitle(body.id)+(skyMode&&a<0?tr(' · onder horizon',' · below horizon'):'');
  }
  function planetaryOverlay(view,sky,width,height,skyMode) {
    if(state.archiveOpacity>.12||state.photoOpacity>.12)return;
    const visible=[];
    for(const body of sky.bodies){
      const d=skyMode?body.local:body.orbit;
      const below=dot(body.local,up)<0;
      const b=dot(view.eye,d);
      const hiddenByEarth=b<0&&dot(view.eye,view.eye)-b*b<1;
      const selected=solarChoice===body.id;
      if(skyMode?below&&!selected:hiddenByEarth)continue;
      const p=view.project(d,true);
      if(!p||p[0]<9||p[0]>width-9||p[1]<53||p[1]>height-34)continue;
      const r=body.radius*(below&&skyMode ? .83 : 1);
      visible.push({body,p,r,name:bodyName(body,skyMode)});
      const shade=pen.createRadialGradient(p[0]-r*.23,p[1]-r*.3,0,p[0],p[1],r);
      shade.addColorStop(0,'#ffffff');
      shade.addColorStop(body.id==='sun' ? .55 : .40,body.color);
      shade.addColorStop(1,body.color+'78');
      pen.save();
      if(below&&skyMode)pen.globalAlpha*=.47;
      pen.shadowColor=body.color;pen.shadowBlur=body.id==='sun'?19:7;
      pen.fillStyle=shade;pen.beginPath();pen.arc(...p,r,0,Math.PI*2);pen.fill();
      pen.shadowBlur=0;
      if(body.id==='saturn'){
        pen.strokeStyle=body.color;pen.lineWidth=1.1;pen.beginPath();
        pen.ellipse(...p,r*1.65,r*.48,-.4,0,Math.PI*2);pen.stroke();
      }
      pen.restore();
    }
    const boxes=visible.map(({p:[x,y],r})=>[x-r,y-r,2*r,2*r]);
    const overlaps=([x,y,w,h],[a,b,c,d])=>x<a+c+3&&x+w+3>a&&y<b+d+3&&y+h+3>b;
    for(const {body,p,r,name} of visible){
      const left=-measureLabel(name)-r-9,right=r+9;
      const preferred=body.id==='sun'?left:right,opposite=body.id==='sun'?right:left;
      const offsets=[[preferred,-11],[preferred,-38],[preferred,16],[opposite,-11],[opposite,-38],[opposite,16]];
      const box=offsets.map(offset=>labelBox(p,name,width,height,offset))
        .find(b=>b&&!boxes.some(other=>overlaps(b,other)));
      if(box){drawTag(box,name,body.color);boxes.push(box);}
    }
  }
  function chooseBody(id){
    const sky=orientation();
    const body=sky.bodies.find(b=>b.id===id);
    if(!body)return;
    solarChoice=id;
    mode('sky');
    [state.skyYaw,state.skyPitch]=angles(body.local);
    state.skyPitch=clamp(state.skyPitch,-1.55,1.55);
    $('solar-panel').hidden=true;$('solar-system').setAttribute('aria-expanded','false');
    schedule();
  }
  function updateBodiesPanel(sky){
    if($('solar-panel').hidden)return;
    for(const body of sky.bodies){
      if(!solarRows.has(body.id)){
        const row=document.createElement('button');row.type='button';row.className='solar-row';row.dataset.body=body.id;
        const dot=document.createElement('i');dot.setAttribute('aria-hidden','true');dot.style.setProperty('--planet',body.color);
        const label=document.createElement('span');
        const altitude=document.createElement('span'),azimuth=document.createElement('span');
        row.append(dot,label,altitude,azimuth);row.addEventListener('click',()=>chooseBody(body.id));
        $('solar-list').append(row);
        solarRows.set(body.id,{row,label,altitude,azimuth});
      }
      const [az,elev]=angles(body.local);
      const {row,label,altitude,azimuth}=solarRows.get(body.id);
      label.textContent=bodyTitle(body.id);
      altitude.textContent=readoutFormat.format(elev/deg)+'°';
      azimuth.textContent=readoutFormat.format((az/deg+360)%360)+'°';
      row.title=elev<0?tr('Onder de horizon op deze tijd','Below the horizon now'):tr('Richt de hemel op ','Centre the sky on ')+bodyTitle(body.id);
      row.setAttribute('aria-label',bodyTitle(body.id)+' · '+altitude.textContent+' / '+azimuth.textContent);
      row.classList.toggle('below',elev<0);
    }
  }

  function updateReadouts(sky) {
    const [az,elev]=angles(sky.target);
    const a=(((az/deg)%360)+360)%360;
    const compass=tr(['N','NO','O','ZO','Z','ZW','W','NW'],['N','NE','E','SE','S','SW','W','NW'])[Math.round(a/45)%8];
    $('altitude').textContent=readoutFormat.format(elev/deg)+'°';
    $('azimuth').textContent=readoutFormat.format(a)+'° '+compass;
    $('horizon-state').textContent=elev>=0?tr('Boven de horizon','Above the horizon'):tr('Onder de horizon','Below the horizon');
    $('horizon-state').dataset.visible=String(elev>=0);
    $('timestamp').textContent=timezone.format(timestamp+state.minutes*60000);
    $('time').setAttribute('aria-valuetext', $('timestamp').textContent);
    if(tv){
      $('scene-capture').textContent=asText(data.name)||data.targetName;
      $('scene-time').textContent=[$('timestamp').textContent,siteDescription(),
        $('altitude').textContent+' / '+$('azimuth').textContent].join(' · ');
    }
  }

  function updateNightPlot(sky){
    const w=nightPlot.clientWidth,h=nightPlot.clientHeight;
    if(!w||!h)return;
    const dpr=Math.min(1.65,devicePixelRatio||1);
    const pw=Math.round(w*dpr),ph=Math.round(h*dpr);
    if(nightPlot.width!==pw||nightPlot.height!==ph){nightPlot.width=pw;nightPlot.height=ph;}
    const x=m=>clamp((m-night.minimum)/(night.maximum-night.minimum)*w,0,w);
    const y=alt=>5+(90-alt)/135*(h-11);
    nightPen.setTransform(dpr,0,0,dpr,0,0);
    nightPen.clearRect(0,0,w,h);
    const edges=[night.start,...night.twilight.map(pair=>pair[0]),...night.twilight.slice().reverse().map(pair=>pair[1]),night.end];
    const colors=['#493844','#30344b','#242c42','#172232','#242c42','#30344b','#493844'];
    for(let i=0;i<colors.length;i++){
      const left=x(edges[i]),right=x(edges[i+1]);
      nightPen.fillStyle=colors[i];nightPen.fillRect(left,0,right-left,h);
    }
    function vertical(at,line){
      nightPen.strokeStyle=line;nightPen.beginPath();nightPen.moveTo(x(at),0);nightPen.lineTo(x(at),h);nightPen.stroke();
    }
    nightPen.strokeStyle='#8593a979';nightPen.lineWidth=1;
    nightPen.beginPath();nightPen.moveTo(0,y(0));nightPen.lineTo(w,y(0));nightPen.stroke();
    nightPen.setLineDash([3,3]);vertical(0,'#deb192');nightPen.setLineDash([]);
    for(const [index,color,altitude] of [[1,'#f2b68b',angleAboveHorizon(sky.target)],[2,'#a6c8f1',angleAboveHorizon(sky.bodies[1].local)]]){
      nightPen.strokeStyle=color;nightPen.lineWidth=1.5;nightPen.beginPath();
      night.samples.forEach((point,i)=>{
        const pos=[(point[0]-night.minimum)/(night.maximum-night.minimum)*w,y(point[index])];
        if(i)nightPen.lineTo(...pos);else nightPen.moveTo(...pos);
      });
      nightPen.stroke();
      nightPen.fillStyle=color;nightPen.beginPath();nightPen.arc(x(state.minutes),y(altitude),2.6,0,Math.PI*2);nightPen.fill();
    }
    nightPen.lineWidth=.85;vertical(state.minutes,'#f6ead38f');
  }
  function updateNightButton(){
    const button=$('play-night');
    button.firstElementChild.textContent=nightRun?'Ⅱ':'▶';
    button.lastElementChild.textContent=nightRun?tr('Pauzeer','Pause'):
      nightStarted&&state.minutes<night.end?tr('Hervat nacht','Resume night'):tr('Speel nacht','Play night');
    document.body.classList.toggle('night-visible',nightStarted);
  }
  function pauseNight(reset=false){
    nightRun=null;
    if(reset)nightStarted=false;
    updateNightButton();
  }
  function playNight(){
    if(nightRun){pauseNight();schedule();return;}
    const fromJourney=!!(flight||finishedFlight);
    stopFlight();
    const restart=!nightStarted||state.minutes>=night.end;
    if(restart)state.minutes=night.start;
    if(restart||fromJourney||state.mode==='earth'){
      mode('sky');
      [state.skyYaw,state.skyPitch]=night.camera;
      state.field=94;
      solarChoice=null;
    }
    nightStarted=true;
    nightRun={started:performance.now(),from:state.minutes};
    timeControl.value=state.minutes;
    updateNightButton();
    schedule();
  }
  function advanceNight(now){
    const elapsed=Math.max(0,now-nightRun.started);
    state.minutes=Math.min(night.end,nightRun.from+elapsed*(night.end-night.start)/32000);
    timeControl.value=Math.round(state.minutes);
    if(state.minutes>=night.end)pauseNight();
  }

  const smooth=t=>{const x=clamp(t,0,1);return x*x*(3-2*x);};
  const lerp=(a,b,t)=>a+(b-a)*t;
  const surveyStrength=field=>1-smooth((field/geometry.archiveField-1)/2.25);
  function setPerspective(name) {
    $('earth').setAttribute('aria-pressed',String(name==='earth'));
    $('sky').setAttribute('aria-pressed',String(name==='sky'));
    $('photo-overlay').hidden=name!=='sky'||!!flight||finishedFlight;
    updateCatalogueControl();
    $('sky-map').hidden=!!flight||finishedFlight;
    updateMapCredits();
  }
  function updateCatalogueControl(){
    const control=$('catalogue');
    control.hidden=!!flight||finishedFlight||(state.eso&&state.mode==='earth');
    const label=state.eso?tr('Catalogusobjecten','Catalogue objects'):state.mode==='earth'?tr('Gaia-sterren','Gaia stars'):
      tr('Gaia-sterren en catalogusobjecten','Gaia stars and catalogue objects');
    control.setAttribute('aria-label',tr('Toon ','Show ')+label);
    control.title=label;
  }
  function updateMapCredits(detail=false){
    const base=detail?surveyCredit:state.eso?'ESO/S. Brunier · DSS2':'Gaia · ESO · DSS2';
    const text=(state.mode==='earth'?'NASA · ':'')+base;
    if($('scene-credits').textContent!==text)$('scene-credits').textContent=text;
  }
  const sceneTitle=()=>state.mode==='earth'?tr('Aarde vanuit de ruimte','Earth from space'):tr('Hemel vanaf de telescoop','Sky from the telescope');
  function stopFlight() {
    if(!flight&&!finishedFlight)return;
    const wasPlaying=!!flight;
    flight=null;finishedFlight=false;landing=null;
    state.photoFade=0;state.archiveOpacity=0;state.photoOpacity=0;state.roll=0;
    if(wasPlaying){
      state.mode=state.blend>=.5?'sky':'earth';
      state.blend=state.mode==='sky'?1:0;
    }
    $('journey-status').hidden=true;
    $('fly').firstElementChild.textContent=tr('Reis vanaf de telescoop','Journey from the telescope');
    $('scene-name').textContent=sceneTitle();
    setPerspective(state.mode);
    schedule();
  }
  function prepareJourney(sky,fromFrame=false){
    pauseNight();
    motion=null;
    solarChoice=null;
    $('solar-panel').hidden=true;$('solar-system').setAttribute('aria-expanded','false');
    finishedFlight=false;
    $('object-info').hidden=true;
    captureLink.hidden=true;
    stage.classList.remove('frame-hover');
    const centre=sky.centre;
    const level=norm(cross(centre,up));
    const top=cross(level,centre);
    const roll=Math.atan2(dot(sky.horizontal,top),dot(sky.horizontal,level));
    const right=plus(times(level,Math.cos(roll)),times(top,Math.sin(roll)));
    const head=cross(right,centre);
    const limits=sky.corners.map(c=>[Math.abs(dot(c,right)/dot(c,centre)),Math.abs(dot(c,head)/dot(c,centre))]);
    const fromAim=state.mode==='sky'?local(state.skyYaw,state.skyPitch):centre;
    const turn=turnBetween(fromAim,centre,east);
    const fromPhoto=state.mode==='sky'&&showCapture?1:0;
    flight={started:performance.now(),duration:fromFrame?5500:11700,phase:'',roll,limits,fromFrame,
      fromAim,turn,fromPhoto,fromBlend:state.blend,fromField:state.field};
    [state.skyYaw,state.skyPitch]=angles(fromAim);
    landing=null;
    $('journey-status').hidden=false;
    $('fly').firstElementChild.textContent=tr('Stop reis','Stop journey');
    setPerspective(state.mode);
    if(reduced.matches)advanceFlight(flight.started+flight.duration,stage.clientWidth,stage.clientHeight);
    schedule();
  }
  function startFlight(){
    if(flight){stopFlight();return;}
    Object.assign(state,start,{mode:'earth',blend:0,photoFade:0,archiveOpacity:0,photoOpacity:0,roll:0});
    prepareJourney(orientation());
  }
  function startFrameFlight(){
    if(flight||finishedFlight)return;
    prepareJourney(orientation(),true);
  }

  function fitField(limits,width,height){
    const fullWidth=width/(width-Math.min(width*.12,72));
    const fullHeight=height/(height-Math.min(height*(width<500?.23:.16),86));
    const limit=Math.max(...limits.map(([x,y])=>Math.max(fullWidth*x*height/width,fullHeight*y)));
    return 2*Math.atan(limit)/deg;
  }
  function zoomField(from,to,t){
    const wide=Math.tan(from*deg/2),close=Math.tan(to*deg/2);
    return 2*Math.atan(wide*(close/wide)**t)/deg;
  }
  function advanceFlight(now,width,height) {
    const t=clamp((now-flight.started)/flight.duration,0,1);
    const endField=fitField(flight.limits,width,height);
    let phase;
    const lastMode=state.mode;
    if(flight.fromFrame){
      const pan=smooth(t/.60);
      [state.skyYaw,state.skyPitch]=angles(rotateAround(flight.fromAim,flight.turn.axis,flight.turn.angle*pan));
      state.blend=lerp(flight.fromBlend,1,smooth(t/.57));
      state.field=zoomField(flight.fromField,endField,smooth((t-.10)/.90));
      state.roll=flight.roll*smooth((t-.34)/.62);
      state.archiveOpacity=0;
      state.photoOpacity=lerp(flight.fromPhoto,1,smooth((t-.54)/.45));
      state.photoFade=smooth((t-.75)/.25)*.63;
      state.mode=state.blend<.56?'earth':'sky';
      phase=t<.51?tr('Door het gouden kader','Through the golden frame'):tr('Naar je eigen opname','Towards your capture');
    }else{
      const approach=smooth((t-.035)/.19);
      state.orbit=orbitAt(lerp(slon,lon-.38,approach),lerp(slat,lat-.22,approach));
      state.distance=lerp(start.distance,2.52,approach);
      state.blend=smooth((t-.20)/.30);
      state.field=zoomField(start.field,endField,smooth((t-.34)/.66));
      state.roll=flight.roll*smooth((t-.58)/.38);
      state.archiveOpacity=smooth((t-.49)/.19);
      state.photoOpacity=smooth((t-.74)/.245);
      state.photoFade=smooth((t-.87)/.13)*.63;
      state.mode=t<.37?'earth':'sky';
      phase=t<.20?tr('Naar de telescoop','Towards the telescope'):t<.53?tr('Volg de kijkrichting','Follow the line of sight'):
        t<.79?tr('Inzoomen op het object','Zooming into the target'):tr('Naar je eigen opname','Towards your capture');
    }
    if(phase!==flight.phase||lastMode!==state.mode){
      flight.phase=phase;
      $('journey-phase').textContent=phase;
      $('scene-name').textContent=phase;
      setPerspective(state.mode);
      if(t>=.53&&detailReady.archive)$('scene-credits').textContent=surveyCredit;
    }
    $('journey-progress').value=t;
    if(t>=1){
      state.blend=1;
      state.photoOpacity=1;
      landing=flight.limits;
      const fromFrame=flight.fromFrame;
      flight=null;finishedFlight=true;
      $('journey-status').hidden=true;
      $('scene-name').textContent=tr('Eigen opname','Your capture')+' · '+data.targetName;
      $('fly').firstElementChild.textContent=fromFrame?tr('Reis vanaf de telescoop','Journey from the telescope'):tr('Speel de reis opnieuw','Replay journey');
      setPerspective('sky');
      $('scene-credits').textContent=tr('Eigen opname','Your capture')+(detailReady.archive?' · '+surveyCredit:'');
    }
  }

  function journeyFields(view,sky,width,height){
    pen.strokeStyle='rgba(160,218,211,'+(state.archiveOpacity*(1-state.photoOpacity)*.64)+')';
    pen.lineWidth=1.2;
    if(state.archiveOpacity>.08&&state.photoOpacity<.90)drawField(view,sky.archiveCorners);

    const points=sky.corners;
    pen.strokeStyle='rgba(255,209,152,'+Math.max(.7,state.photoOpacity)+')';
    drawField(view,points);
    if(state.blend>.78&&state.photoOpacity<.24){
      const corner=view.project(points[1],true);
      tag(corner,tr('Kader eigen opname','Capture footprint'),width,height,'#ffd3a6',[10,-25]);
    }
  }

  function paint(now) {
    frame=0;
    if(!active)return;
    const {width:w,height:h}=stage.getBoundingClientRect();
    if(w<1||h<1)return;
    if(flight)advanceFlight(now,w,h);
    if(nightRun)advanceNight(now);
    if(landing)state.field=fitField(landing,w,h);
    if(motion){
      const t=clamp((now-motion.start)/motion.duration,0,1);
      const ease=t*t*(3-2*t);
      state.blend=motion.from+(motion.to-motion.from)*ease;
      if(motion.fromAim){
        const {fromAim,turn}=motion;
        [state.skyYaw,state.skyPitch]=angles(rotateAround(fromAim,turn.axis,turn.angle*ease));
      }
      if(t>=1)motion=null;
    }
    const dpr=Math.min(tv?1.15:1.65,devicePixelRatio||1);
    const width=Math.round(w*dpr),height=Math.round(h*dpr);
    for(const c of [canvas,overlay])if(c.width!==width||c.height!==height){c.width=width;c.height=height;}
    const sky=orientation();
    updateReadouts(sky);updateBodiesPanel(sky);updateNightPlot(sky);
    if(paintWorld){
      const view=camera(w,h);lastCamera=view;lastSky=sky;
      paintWorld(view,sky);
      pen.setTransform(dpr,0,0,dpr,0,0);pen.clearRect(0,0,w,h);
      if(!finishedFlight){
        if(state.blend<.6){
          pen.globalAlpha=clamp(1-state.blend*2,0,1);planetaryOverlay(view,sky,w,h,false);earthOverlay(view,sky,w,h);
        }else{
          pen.globalAlpha=clamp((state.blend-.55)*2.4,0,1)*(1-state.photoFade);
          planetaryOverlay(view,sky,w,h,true);skyOverlay(view,sky,w,h);
        }
      }
      pen.globalAlpha=1;
      if(flight||finishedFlight)journeyFields(view,sky,w,h);
      else {
        const focus=view.project(sky.centre,true);
        updateMapCredits(detailReady.archive&&state.blend>.9&&state.field<18&&!!focus&&focus[0]>0&&focus[0]<w&&focus[1]>0&&focus[1]<h);
      }
      updateCaptureLink(view,sky,w,h);
    }
    if(motion||flight||nightRun)schedule();
  }
  let active=true;
  function schedule(){if(active&&!frame)frame=requestAnimationFrame(paint);}
  function mode(name,centre=false) {
    stopFlight();
    if(name==='sky'&&(centre||state.mode!=='sky'))[state.skyYaw,state.skyPitch]=angles(orientation().centre);
    state.mode=name;
    const to=name==='sky'?1:0;
    if(reduced.matches){state.blend=to;motion=null;}
    else motion={start:performance.now(),duration:1250,from:state.blend,to};
    $('object-info').hidden=true;
    setPerspective(name);
    $('scene-name').textContent=sceneTitle();
    schedule();
  }
  function zoom(diff) {
    stopFlight();
    if(state.mode==='earth')state.distance=clamp(state.distance*Math.exp(diff),1.85,36);
    else state.field=clamp(state.field*Math.exp(diff),1.6,112);
    schedule();
  }
  function pan(dx,dy) {
    stopFlight();
    if(motion?.fromAim)motion=null;
    if(state.mode==='earth'){
      const {radial,right}=state.orbit;
      const head=cross(radial,right);
      const axis=norm(plus(times(head,-dx),times(right,-dy)));
      const angle=Math.hypot(dx,dy)*.006;
      const nextRadial=norm(rotateAround(radial,axis,angle));
      const nextRight=rotateAround(right,axis,angle);
      state.orbit={radial:nextRadial,right:norm(minus(nextRight,times(nextRadial,dot(nextRadial,nextRight))))};
    }else{
      const k=state.field*deg/(stage.clientHeight||480);
      state.skyYaw-=dx*k;
      state.skyPitch=clamp(state.skyPitch+dy*k,-1.49,1.49);
    }
    schedule();
  }
  stage.addEventListener('pointerdown',e=>{
    if(e.button!==0||e.target.closest('button, #solar-panel, #object-info'))return;
    const point=[e.clientX,e.clientY];
    pointers.set(e.pointerId,point);
    clickStart=pointers.size===1?{id:e.pointerId,point}:null;
    stage.classList.add('dragging');stage.setPointerCapture(e.pointerId);
  });
  const span = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1]);
  stage.addEventListener('pointermove',e=>{
    const point=pointers.get(e.pointerId);
    if(!point){
      const rect=stage.getBoundingClientRect();
      stage.classList.toggle('frame-hover',isFramePoint(e.clientX-rect.left,e.clientY-rect.top));
      return;
    }
    const next=[e.clientX,e.clientY];
    if(clickStart&&span(clickStart.point,next)>4)clickStart=null;
    if(pointers.size===2){
      const other=[...pointers].find(([id])=>id!==e.pointerId)[1];
      zoom(clamp(Math.log(Math.max(span(point,other),1)/Math.max(span(next,other),1)),-.24,.24));
    }else if(pointers.size===1&&!clickStart){
      pan(next[0]-point[0],next[1]-point[1]);
    }
    pointers.set(e.pointerId,next);
  });
  stage.addEventListener('pointerup',e=>{
    if(clickStart?.id===e.pointerId){
      const rect=stage.getBoundingClientRect();
      const x=e.clientX-rect.left,y=e.clientY-rect.top;
      if(isFramePoint(x,y))startFrameFlight();
      else selectCatalogue(x,y);
    }
    clickStart=null;
  });
  stage.addEventListener('pointerleave',()=>stage.classList.remove('frame-hover'));
  stage.addEventListener('lostpointercapture',e=>{
    pointers.delete(e.pointerId);
    if(!pointers.size)stage.classList.remove('dragging');
  });
  stage.addEventListener('wheel',e=>{
    if(e.target.closest('button, #solar-panel, #object-info'))return;
    e.preventDefault();zoom(clamp(e.deltaY*.0012,-.25,.25));
  },{passive:false});
  stage.addEventListener('keydown',e=>{
    const moves={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]};
    if(moves[e.key]){e.preventDefault();pan(...moves[e.key]);}
    if(e.key==='+'||e.key==='='){e.preventDefault();zoom(-.16);}
    if(e.key==='-'){e.preventDefault();zoom(.16);}
  });
  $('earth').addEventListener('click',()=>mode('earth'));
  $('sky').addEventListener('click',()=>mode('sky'));
  function displayCapture(value){
    showCapture=value;
    $('photo-overlay').setAttribute('aria-pressed',String(value));
    schedule();
  }
  $('photo-overlay').addEventListener('click',()=>displayCapture(!showCapture));
  $('fly').addEventListener('click',startFlight);
  captureLink.addEventListener('click',startFrameFlight);
  $('sky-map').addEventListener('click',()=>{
    state.eso=!state.eso;
    $('sky-map').setAttribute('aria-pressed',String(state.eso));
    $('map-label').textContent=state.eso?'ESO':'Gaia';
    if(state.eso&&$('object-info').dataset.star==='true')$('object-info').hidden=true;
    updateCatalogueControl();
    updateMapCredits();
    schedule();
  });
  $('catalogue').addEventListener('click',()=>{
    state.catalog=!state.catalog;
    $('catalogue').setAttribute('aria-pressed',String(state.catalog));
    $('object-info').hidden=true;
    schedule();
  });
  $('close-object').addEventListener('click',()=>$('object-info').hidden=true);
  $('focus-object').addEventListener('click',()=>{
    if(!selectedDirection)return;
    pauseNight();
    const world=norm(orientation().matrix.map(row=>dot(row,selectedDirection)));
    const fromAim=local(state.skyYaw,state.skyPitch);
    const turn=turnBetween(fromAim,world,east);
    if(reduced.matches)[state.skyYaw,state.skyPitch]=angles(world);
    else motion={start:performance.now(),duration:820,from:1,to:1,fromAim,turn};
    $('object-info').hidden=true;
    schedule();
  });
  $('grid').addEventListener('click',()=>{state.grid=!state.grid;$('grid').setAttribute('aria-pressed',String(state.grid));schedule();});
  $('plus').addEventListener('click',()=>zoom(-.18));
  $('minus').addEventListener('click',()=>zoom(.18));
  $('play-night').addEventListener('click',playNight);
  timeControl.addEventListener('input',e=>{stopFlight();pauseNight();state.minutes=Number(e.target.value);schedule();});
  $('reset-time').addEventListener('click',()=>{
    stopFlight();pauseNight(true);timeControl.value=0;state.minutes=0;schedule();
  });
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&nightRun)pauseNight();
  });
  $('reset-view').addEventListener('click',()=>{
    stopFlight();pauseNight(true);
    Object.assign(state,start);
    [state.skyYaw,state.skyPitch]=angles(orientation().target);
    mode('earth');
  });
  $('open-photo').addEventListener('click',()=>$('photo-dialog').showModal());
  $('solar-system').addEventListener('click',()=>{
    const panel=$('solar-panel');panel.hidden=!panel.hidden;
    $('solar-system').setAttribute('aria-expanded',String(!panel.hidden));schedule();
  });
  $('sources').addEventListener('click',()=>$('sources-dialog').showModal());
  $('fullscreen').addEventListener('click',async()=>{
    try {
      if(document.fullscreenElement)await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    }catch(error){console.info('Volledig scherm is niet beschikbaar',error);}
  });
  document.addEventListener('fullscreenchange',()=>{
    $('fullscreen').lastElementChild.textContent=document.fullscreenElement?tr('Verlaat volledig scherm','Exit full screen'):tr('Volledig scherm','Full screen');
    schedule();
  });
  const remoteMenu=$('remote-menu');
  let remoteIndex=0,remoteZoom=false;
  function paintRemote(){
    if(!tv)return;
    $('remote-hint').textContent=remoteZoom?tr('↑ ↓  Zoom · OK  Bedieningsmenu','↑ ↓  Zoom · OK  Controls'):
      tr('← ↑ ↓ →  Beweeg · OK  Bedieningsmenu','← ↑ ↓ →  Move · OK  Controls');
    [...remoteMenu.children].forEach((button,index)=>button.setAttribute('aria-current',String(index===remoteIndex)));
  }
  function remoteActions(){
    const actions=[
      [tr('Aarde','Earth'),()=>mode('earth')],
      [tr('Hemel','Sky'),()=>mode('sky')],
      [state.eso?tr('Gaia-kaart','Gaia map'):tr('ESO-kaart','ESO map'),()=>$('sky-map').click()],
      [tr('Vlieg naar de opname','Fly to capture'),startFrameFlight],
      [tr('Reis vanaf telescoop','Journey from telescope'),startFlight],
      [nightRun?tr('Pauzeer nacht','Pause night'):tr('Speel opnamenacht','Play observation night'),playNight],
      [tr('Opnametijd','Capture time'),()=>$('reset-time').click()],
      [remoteZoom?tr('Beweegstand','Pan mode'):tr('Zoomstand','Zoom mode'),()=>{remoteZoom=!remoteZoom;}],
      [tr('Beginstand','Reset view'),()=>$('reset-view').click()]
    ];
    remoteMenu.replaceChildren(...actions.map(([label,action])=>{
      const button=document.createElement('button');button.type='button';button.textContent=label;
      button.addEventListener('click',()=>{
        remoteMenu.hidden=true;
        if(finishedFlight)stopFlight();
        action();paintRemote();
      });
      return button;
    }));
    remoteMenu.hidden=false;
    paintRemote();
  }
  function setActive(value){
    active=value;
    if(!active){
      pauseNight();
      if(flight)stopFlight();
      if(frame)cancelAnimationFrame(frame);
      frame=0;remoteMenu.hidden=true;
    }else schedule();
  }
  if(tv){
    $('scene-facts').hidden=false;
    $('remote-hint').hidden=false;
    paintRemote();
    window.mapKey=command=>{
      if(!active)return;
      if(command==='toggle'||command==='play'||command==='pause'){
        if((command==='play'&&nightRun)||(command==='pause'&&!nightRun))return;
        playNight();return;
      }
      if(command==='home'){
        remoteMenu.hidden=true;
        $('reset-view').click();return;
      }
      if(command==='select'){
        if(remoteMenu.hidden){
          remoteIndex=0;remoteActions();
        }else remoteMenu.children[remoteIndex]?.click();
        return;
      }
      const deltas={previous:-1,next:1,in:-3,out:3};
      if(!(command in deltas))return;
      if(!remoteMenu.hidden){
        remoteIndex=clamp(remoteIndex+deltas[command],0,remoteMenu.children.length-1);paintRemote();return;
      }
      if(remoteZoom&&(command==='in'||command==='out')){
        zoom(command==='in'?-.15:.15);return;
      }
      const moves={previous:[-36,0],next:[36,0],in:[0,-32],out:[0,32]};
      pan(...moves[command]);
    };
    window.collectionBack=()=>{
      if(!remoteMenu.hidden){remoteMenu.hidden=true;return true;}
      if(flight||finishedFlight){stopFlight();return true;}
      if(nightRun){pauseNight();schedule();return true;}
      return false;
    };
    window.viewActive=setActive;
  }
  window.addEventListener('message',event=>{
    if(event.source!==parent||event.origin!==location.origin)return;
    if(event.data?.type==='astroweb-active')setActive(!!event.data.active);
    if(event.data?.type==='astroweb-language'){
      english=event.data.language==='en';
      translate();formats();captureLabels();updateNightButton();
      if(!flight&&!finishedFlight)$('scene-name').textContent=sceneTitle();
      $('object-info').hidden=true;
      setPerspective(state.mode);schedule();
    }
  });
  const resizeObserver=new ResizeObserver(schedule);
  resizeObserver.observe(stage);
  resizeObserver.observe(nightPlot);
  schedule();
  try{
    paintWorld=await renderer();
    stage.dataset.ready='true';
    $('boot').hidden=true;
    schedule();
  }catch(error){
    console.info(error);
    $('boot').hidden=true;
    $('fallback').hidden=false;
  }
}
initialize().catch(error=>{
  console.error(error);
  $('boot').textContent=tr('Verkenner niet beschikbaar voor deze opname.','Explorer unavailable for this capture.');
});
