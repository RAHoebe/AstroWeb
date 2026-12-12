import {language,local,t,words} from './i18n.js';
const $=id=>document.getElementById(id);
const image=$('ir-image'),windowEl=$('ir-window'),line=$('ir-line'),toggle=$('ir-toggle');
const picker=$('compare-source'),split=$('ir-split');
let source=null,entries=[],choice=null,loaded=null,request=null,inventory=null,timer;
let problem=null,checking=false,environment=null,selected=null;
const failed=new Set();

export function setComparisonObject(id){
  if(source===id)return;
  stop();
  source=id;
  entries=[];choice=environment=selected=null;
}
export function layoutComparison(){
  const active=toggle.checked&&loaded&&image.naturalWidth;
  windowEl.hidden=line.hidden=!active;
  if(!active)return;
  const cut=Number(split.value);
  windowEl.style.clipPath='inset(0 '+(100-cut)+'% 0 0)';
  line.style.left=cut+'%';
  const original=$('viewer-original');
  image.style.width=original.style.width;image.style.height=original.style.height;
  image.style.transform=original.style.transform;
}
function moveWipe(event){
  const box=$('original-stage').getBoundingClientRect();
  split.value=Math.max(0,Math.min(100,100*(event.clientX-box.left)/box.width));
  layoutComparison();
}
line.addEventListener('pointerdown',e=>{
  if(!e.isPrimary||e.button!==0)return;
  e.stopPropagation();line.setPointerCapture(e.pointerId);moveWipe(e);
});
line.addEventListener('pointermove',e=>{if(line.hasPointerCapture(e.pointerId))moveWipe(e);});
line.addEventListener('dblclick',e=>e.stopPropagation());
split.addEventListener('input',layoutComparison);

function title(entry){
  if(entry.name&&words['hubble_'+entry.name])return t('hubble_'+entry.name);
  return typeof entry.title==='string'?entry.title:local(entry.title)||entry.name;
}
function renderSources(){
  picker.closest('label').hidden=!entries.length;
  picker.replaceChildren(...entries.map(item=>new Option(title(item),item.id)));
  if(choice)picker.value=choice.id;
  picker.disabled=entries.length<2;
  updateStatus();
}
function updateStatus(){
  split.closest('label').hidden=!loaded;
  $('compare-retry').hidden=!problem||problem==='comparison_missing';
  $('compare-count').textContent=checking?t('compareSearching'):'';
  const link=$('compare-credit');
  link.hidden=!loaded||!/^https:\/\//.test(choice?.source||'');
  if(!link.hidden)link.href=choice.source;
  const stats=[];
  if(loaded){
    stats.push(choice.matches+' '+t('compareStars'));
    stats.push((100*choice.coverage).toLocaleString(language,{maximumFractionDigits:1})+'% '+t('compareCoverage'));
    stats.push(choice.scale.toLocaleString(language,{maximumFractionDigits:2})+' '+t('irScale'));
  }else if(request)stats.push(t('irLoading'));
  else if(!checking&&!problem)stats.push(t('compareEmpty'));
  if(problem)stats.push(t(problem));
  $('ir-status').textContent=stats.join(' · ');
  $('compare-attribution').textContent=loaded?choice.credit||'':'';
}
export function comparisonText(){
  renderSources();
  if(environment)drawEnvironment();
}

function clearImage(){
  request?.abort();request=null;
  image.removeAttribute('src');
  if(loaded)URL.revokeObjectURL(loaded);
  loaded=null;
  layoutComparison();
}
function stop(){
  clearTimeout(timer);
  inventory?.abort();inventory=null;
  clearImage();
  failed.clear();problem=null;checking=false;
}
async function findSources(){
  if(inventory||!source||!toggle.checked)return;
  const controller=inventory=new AbortController();
  checking=true;problem=null;updateStatus();
  try{
    const response=await fetch('/api/objects/'+encodeURIComponent(source)+'/comparisons',{signal:controller.signal});
    const result=await response.json();
    if(inventory!==controller)return;
    if(!response.ok)throw Error(result.error);
    checking=result.checking;
    const valid=result.items.filter(item=>!failed.has(item.id));
    if(!choice||!valid.some(item=>item.id===choice.id)){
      clearImage();
      choice=valid[0];
      if(choice)loadChoice();
    }
    if(entries.length!==valid.length||valid.some((item,i)=>item.id!==entries[i].id)){
      entries=valid;
      renderSources();
    }
    if(checking)timer=setTimeout(findSources,1500);
    else if(!choice&&failed.size)problem='comparison_unavailable';
  }catch(error){
    if(controller.signal.aborted)return;
    checking=false;
    problem=error.message==='comparison_missing'?error.message:'network_error';
  }finally{
    if(inventory===controller){
      inventory=null;
      updateStatus();
    }
  }
}

async function loadChoice(){
  clearImage();
  const controller=request=new AbortController();
  const item=choice;
  problem=null;updateStatus();
  let url;
  try{
    const response=await fetch('/media/'+encodeURIComponent(source)+'/comparison/'+encodeURIComponent(item.id),
      {signal:controller.signal});
    if(!response.ok)throw Error();
    const blob=await response.blob();
    if(controller.signal.aborted)return;
    url=URL.createObjectURL(blob);
    image.src=url;
    await image.decode();
    if(controller.signal.aborted)return;
    loaded=url;
  }catch{
    if(controller.signal.aborted)return;
    failed.add(item.id);
    entries=entries.filter(entry=>!failed.has(entry.id));
    choice=entries[0];
    renderSources();
    if(choice)loadChoice();
    else if(!checking)problem='comparison_unavailable';
  }finally{
    if(url&&url!==loaded)URL.revokeObjectURL(url);
    if(request===controller){
      request=null;
      updateStatus();
      layoutComparison();
    }
  }
}

toggle.addEventListener('change',()=>{
  $('ir-controls').hidden=!toggle.checked;
  stop();
  entries=[];choice=null;
  if(toggle.checked){
    split.value=50;
    renderSources();
    findSources();
  }
});
picker.addEventListener('change',()=>{
  const entry=entries.find(item=>item.id===picker.value);
  if(entry){choice=entry;loadChoice();}
});
$('compare-retry').addEventListener('click',()=>{
  failed.clear();
  findSources();
});

export async function openEnvironment(id){
  if(!environment){
    try{
      const resp=await fetch('/api/objects/'+encodeURIComponent(id)+'/environment');
      if(!resp.ok)throw Error();
      environment=await resp.json();selected=environment.target;
    }catch{$('environment-info').textContent=t('network_error');return;}
  }
  drawEnvironment();
}
function link(text,url){
  const a=document.createElement('a');a.textContent=text+' ↗';a.href=url;a.target='_blank';a.rel='noopener';return a;
}
function drawEnvironment(){
  const data=environment,map=$('environment-map'),select=$('environment-list');
  if(!data||$('environment-panel').hidden)return;
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  const W=800,H=560,unit=235/data.radius;
  svg.setAttribute('viewBox','0 0 '+W+' '+H);
  function shape(tag,attrs,text){
    const el=document.createElementNS(ns,tag);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);
    if(text)el.textContent=text;svg.append(el);return el;
  }
  for(const f of [.5,1])shape('circle',{cx:400,cy:280,r:235*f,class:'env-grid'});
  shape('path',{d:'M400 30V530 M150 280H650',class:'env-grid'});
  shape('text',{x:400,y:24,class:'env-dir'},'N');
  shape('text',{x:126,y:284,class:'env-dir'},language==='nl'?'O':'E');
  shape('text',{x:22,y:535,class:'env-dir'},t('envScale')+' '+data.radius.toLocaleString(language,{maximumFractionDigits:2})+'°');
  if(data.outline.length)shape('polygon',{class:'env-footprint',points:data.outline.map(([x,y])=>(400+x*unit)+','+(280+y*unit)).join(' ')});
  select.replaceChildren();const boxes=[];
  const sorted=[...data.objects].sort((a,b)=>Number(b.id===selected)-Number(a.id===selected));
  for(const obj of data.objects)select.add(new Option(local(obj)===obj.id?obj.id:obj.id+' · '+local(obj),obj.id));
  select.value=selected;
  for(const obj of sorted){
    const x=400+obj.offset[0]*unit,y=280+obj.offset[1]*unit,active=obj.id===selected;
    const mark=shape('circle',{cx:x,cy:y,r:active?7:4,class:'env-mark '+(active?'active':''),role:'button',tabindex:0,'aria-label':obj.id});
    const pick=()=>{selected=obj.id;drawEnvironment();select.focus({preventScroll:true});};
    mark.addEventListener('click',pick);mark.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pick();}});
    if(active||!boxes.some(([bx,by])=>Math.abs(bx-x)<75&&Math.abs(by-y)<18)){
      shape('text',{x:x+10,y:y-6,class:'env-label'},obj.id);boxes.push([x,y]);
    }
  }
  map.replaceChildren(svg);
  const obj=data.objects.find(o=>o.id===selected),info=$('environment-info');
  const relation={target:'envTarget',satellite:'envSatellite',interacting:'envInteracting',projected:'envProjected'};
  const format=n=>n.toLocaleString(language,{maximumFractionDigits:3});
  const p=document.createElement('p');p.textContent=[local(obj.type),t(relation[obj.relation]),t('envAngle')+' '+format(obj.angle)+'°'].join(' · ');
  info.replaceChildren(p);
  const distance=document.createElement('p');
  distance.textContent=obj.distance?t('envDistance')+' ≈ '+format(obj.distance*1e6)+' '+t('lightYears'):t('envUnknown');info.append(distance);
  info.append(link('NASA/IPAC NED',obj.source));
  if(obj.distance_source)info.append(link(t('distanceSource'),obj.distance_source));
  if(obj.relation_source&&obj.relation_source!==obj.distance_source)info.append(link('NASA',obj.relation_source));
}
$('environment-list').addEventListener('change',e=>{selected=e.target.value;drawEnvironment();});
