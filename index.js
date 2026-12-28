// Shared host adapter. Installer is evaluated once in the extension or helper realm.
(()=>{
  const releaseConfig={"version":"0.2.0","repository":"tomatomatoooo/jiuguo"};
  const owner=window;
  const host=owner.parent!==owner && owner.parent.SillyTavern ? owner.parent : owner;
  const doc=host.document;
  const context=()=>host.SillyTavern?.getContext?.();
  const say=message=>host.toastr?.warning?host.toastr.warning(message):host.alert(message);
  const id='encounter-reader-launch';
  let layer=null,reader=null,button=null,backup=null;
  const safeName=name=>typeof name==='string' && name.trim() && !/[\/\\\x00-\x1f]/.test(name) && name!=='.' && name!=='..';
  // Only inspect PNG text chunks. Never decode an image as HTML or run a card.
const decoder=new TextDecoder('utf-8',{fatal:true});
function normalizeCard(raw,includeTrial=true){
  const card=raw.data??raw;
  const lines=[card.first_mes??raw.first_mes,...(Array.isArray(card.alternate_greetings)?card.alternate_greetings:[])];
  const openings=lines.map((body,slot)=>({body,slot,uid:card.opening_ids?.[slot]??card.extensions?.opening_ids?.[slot]})).filter(x=>typeof x.body==='string' && x.body.trim());
  const name=card.name??raw.name;
  if(typeof name!=='string' && !openings.length)throw Error('Invalid metadata');
  return {rules:card.extensions?.regex_scripts,uid:card.uuid??card.id??card.extensions?.uuid,name:typeof name==='string'?name.trim().slice(0,100):'',openings,
    ...(includeTrial?{trial:{description:card.description,personality:card.personality,scenario:card.scenario,examples:card.mes_example,book:card.character_book,link:card.extensions?.world,
      profile:[card.description,card.personality,card.scenario].filter(s=>typeof s==='string').join('\n')}}:{})};
}
async function readCard(blob,signal,includeTrial=false) {
  const bytes=async (pos,count)=>{
    signal?.throwIfAborted();
    const result=await blob.slice(pos,pos+count).arrayBuffer();
    signal?.throwIfAborted();
    return new Uint8Array(result);
  };
  const sig=[137,80,78,71,13,10,26,10];
  const head=await bytes(0,24);
  if(head.length!==24 || !sig.every((b,i)=>head[i]===b)) throw Error('Invalid PNG');
  const dimensions=new DataView(head.buffer);
  const pixels=dimensions.getUint32(16)*dimensions.getUint32(20);
  const chunks=new Map();
  let p=8, count=0, ended=false;
  while(p+12<=blob.size && ++count<=4096) {
    const h=await bytes(p,16);
    const size=new DataView(h.buffer).getUint32(0);
    const type=String.fromCharCode(...h.slice(4,8));
    if(p+size+12>blob.size) throw Error('Truncated PNG');
    if(type==='IEND'){ ended=true; break; }
    if(type==='tEXt'){
      const key=String.fromCharCode(...h.slice(8)).split('\0')[0].toLowerCase();
      if(['ccv3','chara'].includes(key) && !chunks.has(key) && size>key.length+1 && size<=16*1024*1024 && h[8+key.length]===0){
        chunks.set(key,[p+9+key.length,size-key.length-1]);
      }
    }
    p+=size+12;
  }
  if(!ended) throw Error('Missing end');
  for(const version of ['ccv3','chara']){
    if(!chunks.has(version)) continue;
    try {
      const data=atob(decoder.decode(await bytes(...chunks.get(version))));
      const decoded=new Uint8Array(data.length);
      for(let i=0;i<data.length;i++) decoded[i]=data.charCodeAt(i);
      const raw=JSON.parse(decoder.decode(decoded));
      return {...normalizeCard(raw,includeTrial),image:pixels>0 && pixels<=16000000,version};
    }catch{ signal?.throwIfAborted(); }
  }
  throw Error('No supported metadata');
}

// Conservative display subset. Suppress markup, do not try to evaluate it.
function preview(body,name,user='你') {
  if(!body) return {value:'',limited:true};
  const source=body.slice(0,200000);
  if (/<%|\{\{[^{}]*\{\{|<[^<>]{0,3000}(?:display\s*:\s*none|visibility\s*:\s*hidden|\bhidden\b)/i.test(source))
    return {value:'',limited:true};
  const reduced=source
    .replace(/<!--[\s\S]*?(?:-->|$)/g,'')
    .replace(/\x60\x60\x60(?:html|js|javascript|css|json|yaml|xml)\b[\s\S]*?(?:\x60\x60\x60|$)/gi,'')
    .replace(/<(script|style|iframe|svg|template|head|details|UpdateVariable|initvar|thinking|think|statusblock|StatusPlaceHolder)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'')
    .replace(/<\/?(?:br|p|div|li|h[1-6])\b[^>]*>/gi,'\n')
    .replace(/<\/?[a-z!][^<>]{0,3000}>/gi,'')
    .replace(/\{\{char\}\}/gi,()=>name).replace(/\{\{user\}\}/gi,()=>user)
    .replace(/\{\{[^{}]*\}\}/g,'')
    .replace(/!\[[^\]\n]{0,512}\]\([^)]{0,4096}\)/g,'')
    .replace(/&(?:nbsp|amp|lt|gt|quot);/g,m=>({'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"'}[m]))
    .replace(/\r/g,'').replace(/\n{3,}/g,'\n\n').trim();
  return {value:reduced.slice(0,32000),limited:body.length>200000 || reduced.length>32000 || /<\/?[a-z!]|\{\{|\x60\x60\x60/i.test(source)};
}

function floatingReader(container,root,host,doc){
  let suspended=false,button=null,top=0,drag=null,ignore=false,right=true,y=0,notice=false;
  const log=root.getElementById('log');
  function snap(){
    if(!button)return;
    const rect=button.getBoundingClientRect();
    y=Math.max(48,Math.min(y,host.innerHeight-rect.height-40));
    button.style.left=(right?Math.max(0,host.innerWidth-rect.width-6):6)+'px';
    button.style.top=y+'px';
  }
  function cleanup(){
    host.removeEventListener('resize',snap);
    button?.remove();button=null;drag=null;
  }
  function restore(){
    if(!suspended||!container.isConnected)return;
    cleanup();suspended=false;container.showModal();
    if(notice)api.onResult?.();else log.scrollTop=top;
    notice=false;
  }
  function minimize(){
    if(suspended||!container.open)return;
    api.beforeHide?.();top=log.scrollTop;suspended=true;notice=false;
    container.close();
    button=doc.createElement('button');button.type='button';button.id='encounter-resume';button.textContent='酒果';
    button.setAttribute('aria-label','恢复酒果');button.style.cssText='position:fixed;z-index:2147483646;min-width:52px;height:48px;padding:0 10px;background:#25252e;color:white;border:1px solid #fff8;border-radius:25px;box-shadow:0 3px 12px #0004;touch-action:none;user-select:none;font:600 14px system-ui';
    doc.body.append(button);y||=host.innerHeight*.63;snap();host.addEventListener('resize',snap);
    button.onpointerdown=e=>{
      if(!e.isPrimary)return;
      const rect=button.getBoundingClientRect();ignore=false;
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:rect.left,top:rect.top};
      button.setPointerCapture(e.pointerId);
    };
    button.onpointermove=e=>{
      if(!drag||drag.id!==e.pointerId)return;
      const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
      if(!ignore&&Math.hypot(dx,dy)<7)return;
      ignore=true;right=e.clientX>host.innerWidth/2;y=drag.top+dy;
      button.style.left=Math.max(0,Math.min(drag.left+dx,host.innerWidth-button.offsetWidth))+'px';
      button.style.top=y+'px';
    };
    button.onpointerup=button.onpointercancel=()=>{drag=null;snap();};
    button.onclick=e=>{if(!ignore||!e.detail)restore();ignore=false;};
  }
  const api={minimize,restore,cleanup,get suspended(){return suspended;},notify(text){
    if(!button)return;
    notice=true;button.textContent=text;button.setAttribute('aria-label','恢复酒果 · '+text);snap();
  }};
  return api;
}

const stable=value=>typeof value==='string'&&value.trim()||Number.isSafeInteger(value)?String(value):'';
async function openingRef(opening){
  if(stable(opening.uid))return 'i:'+opening.uid;
  if(!globalThis.crypto?.subtle)return '';
  const data=new TextEncoder().encode(opening.body.replace(/\r\n?/g,'\n'));
  const hash=await crypto.subtle.digest('SHA-256',data);
  return 'h:'+Array.from(new Uint8Array(hash,0,16),n=>n.toString(16).padStart(2,'0')).join('');
}



// Each host.list() snapshots the current catalog. Reuse lookups within one scan only.
const noteCatalogs=new WeakMap();
function noteCatalog(files){
  if(!noteCatalogs.has(files)){
    const names=new Set(),ids=new Map();
    for(const f of files){
      names.add(f.name);
      const key='i:'+f.uid;
      if(!ids.has(key))ids.set(key,new Set());
      ids.get(key).add(f.name);
    }
    noteCatalogs.set(files,{names,ids});
  }
  return noteCatalogs.get(files);
}
// Identity evidence only. Never persist profile text, filenames of unrelated cards or greetings.
async function noteIdentity(item,card,files){
  const digest=body=>body?openingRef({body}).catch(()=>''):'';
  const refs=card.openings.map(o=>o.ref||'');
  const stableId=item.cardKey.startsWith('i:');
  const {names,ids}=noteCatalog(files),same=ids.get(item.cardKey);
  const duplicates=stableId&&!!same&&same.size>Number(same.has(item.filename));
  const [profile,story]=stableId?['','']:await Promise.all([
    digest(card.trial?.profile),refs.length&&refs.every(Boolean)?digest(JSON.stringify([...refs].sort())):''
  ]);
  return {cardKey:item.cardKey,filename:item.filename,scoped:duplicates,profile,story,refs,
    files:names};
}
function noteTarget(identity,ref=null){
  const {cardKey,filename,scoped,profile,story,refs}=identity;
  if(ref!==null&&(!ref||refs.filter(r=>r===ref).length!==1))return null;
  if(!cardKey.startsWith('i:')&&!profile&&!story)return null;
  return {cardKey,filename,scoped,profile,story,ref};
}
function sameNoteCard(a,b,files){
  if(a.cardKey.startsWith('i:')||b.cardKey.startsWith('i:')){
    return a.cardKey===b.cardKey&&(!(a.scoped||b.scoped)||a.filename===b.filename);
  }
  const profile=!!a.profile&&a.profile===b.profile,story=!!a.story&&a.story===b.story;
  if(a.filename===b.filename)return profile||story;
  // A renamed file without a stable ID needs two independent matches and no surviving original.
  return !!files&&!files.has(a.filename)&&profile&&story;
}
function resolveNote(records,target,files){
  if(!target)return {blocked:true};
  const matches=records.filter(n=>n.ref===target.ref&&sameNoteCard(n,target,files));
  const exact=matches.filter(n=>n.filename===target.filename);
  const chosen=exact.length?exact:matches;
  return chosen.length>1?{blocked:true}:{record:chosen[0]};
}
function notePending(n,files,identity){
  if(identity){
    const current=sameNoteCard(n,identity,identity.files);
    if(current){
      if(n.ref===null)return false;
      return !noteTarget(identity,n.ref);
    }
    if(n.filename===identity.filename)return true;
  }
  if(n.cardKey.startsWith('i:')&&!n.scoped){
    const matches=files.filter(f=>'i:'+f.uid===n.cardKey);
    if(matches.length===1)return false;
    if(matches.length>1)return !matches.some(f=>f.name===n.filename);
  }
  return !files.some(f=>f.name===n.filename&&(!n.cardKey.startsWith('i:')||f.uid==null||'i:'+f.uid===n.cardKey));
}
function validateNotes(input){
  if(!Array.isArray(input))throw Error('notes');
  const ids=new Set(),unique=new Set();
  const refOk=s=>typeof s==='string'&&/^(?:i:.+|h:[0-9a-f]{32})$/u.test(s);
  return input.map(({id,cardKey,filename,profile,story,scoped,ref,text,modified})=>{
    const k=JSON.stringify([cardKey,filename,profile,story,ref]);
    if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id)||ids.has(id)||unique.has(k)||
      typeof text!=='string'||!text.trim()||typeof filename!=='string'||!filename||/[\\/\0]/.test(filename)||
      typeof cardKey!=='string'||(!/^i:.+$/u.test(cardKey)&&cardKey!=='f:'+filename)||
      ![profile,story].every(s=>s===''||typeof s==='string'&&/^h:[a-f0-9]{32}$/.test(s))||
      (!cardKey.startsWith('i:')&&!profile&&!story)||typeof scoped!=='boolean'||
      !(ref===null||refOk(ref))||!Number.isSafeInteger(modified)||modified<1||modified>8640000000000000)throw Error('notes');
    ids.add(id);unique.add(k);
    return {id,cardKey,filename,profile,story,scoped,ref,text,modified};
  });
}
function mergeNotes(existing,incoming,replace=false){
  const records=existing.slice();
  let conflicts=0,added=0;
  for(const next of incoming){
    const matches=records.filter(n=>n.id===next.id||n.ref===next.ref&&sameNoteCard(n,next));
    if(matches.length>1)throw Error('ambiguous');
    const old=matches[0];
    if(!old){records.push(next);added++;continue;}
    if(old.ref!==next.ref||old.cardKey!==next.cardKey&&old.cardKey.startsWith('i:'))throw Error('identity');
    if(old.text===next.text)continue;
    conflicts++;
    if(replace)records[records.indexOf(old)]={...next,id:old.id};
  }
  return {records,conflicts,added};
}
function editNote(records,target,record,text,id,modified){
  if(!target||typeof text!=='string'||!text.trim())throw Error('empty');
  const value={...target,id:record?.id??id,text,modified};
  return record?records.map(n=>n.id===record.id?value:n):[...records,value];
}

// Shared read-only metadata path. Never request an original image for notes or search.
const readerScope=()=> 'encounter:host:'+String(context()?.userHandle??context()?.currentUser?.handle??'local');
function openReaderDB(){
  return new Promise((resolve,reject)=>{
    const r=host.indexedDB.open(readerScope(),1);
    r.onupgradeneeded=()=>r.result.createObjectStore('reader');
    r.onerror=()=>reject(r.error);r.onsuccess=()=>resolve(r.result);
  });
}
async function inspectFile(file,signal,files=cardList(),rawEntry=null){
  const ctx=context();
  let raw=rawEntry??ctx.characters.find(c=>c?.avatar===file.name);
  if(!raw)throw Error('removed');
  if(raw.shallow||!raw.data||!('first_mes' in raw.data)){
    const r=await host.fetch('/api/characters/get',{method:'POST',headers:ctx.getRequestHeaders(),signal,redirect:'error',
      body:JSON.stringify({avatar_url:file.name})});
    if(!r.ok)throw Error('unavailable');
    raw=await r.json();
    if(raw.avatar&&raw.avatar!==file.name)throw Error('mismatch');
  }
  const card=normalizeCard(raw);
  if(stable(file.uid)&&stable(card.uid)!==stable(file.uid))throw Error('changed');
  const cardKey=stable(card.uid)?'i:'+card.uid:'f:'+file.name;
  for(const o of card.openings){signal?.throwIfAborted();o.ref=await openingRef(o).catch(()=>'');}
  const identity=await noteIdentity({cardKey,filename:file.name},card,files);
  signal?.throwIfAborted();
  return {file,card,identity,data:raw.data??raw};
}
function importJournal(){
  let detach,drawerScope,token=0,mount,root,list,save,skip,status,panel,handle,timer,controller,writing=false;
  const queued=new Map(),rows=new Map();
  const viewport=host.visualViewport;
  function layout(){
    if(!mount)return;
    mount.style.top=(viewport?.offsetTop||0)+'px';
    panel.style.maxHeight=Math.round((viewport?.height||host.innerHeight)*.7)+'px';
    if(root.activeElement?.tagName==='TEXTAREA')root.activeElement.scrollIntoView({block:'nearest'});
  }
  function clear(){
    clearTimeout(timer);controller?.abort();queued.clear();rows.clear();
    viewport?.removeEventListener('resize',layout);viewport?.removeEventListener('scroll',layout);
    mount?.remove();mount=root=list=panel=save=skip=status=handle=null;writing=false;
  }
  function stop(){token++;detach?.();detach=null;clear();}
  function count(){
    const filled=[...rows.values()].filter(r=>r.input.value.trim()).length;
    save.textContent=filled?'保存 '+filled+' 条':'保存';save.disabled=writing||!filled;skip.disabled=writing;
    handle.textContent='新卡手记 · '+rows.size+' 张';
  }
  function fold(value){
    panel.hidden=value;handle.hidden=!value;
    if(value)root.activeElement?.blur();else layout();
  }
  function create(){
    drawerScope=readerScope();
    mount=doc.createElement('div');mount.id='jiuguo-import';
    mount.style.cssText='position:fixed;inset:0 0 auto;z-index:2147483600;pointer-events:none';
    root=mount.attachShadow({mode:'open'});
    root.innerHTML=`<style>
      :host{all:initial}*{box-sizing:border-box} [hidden]{display:none!important}
      section,button{pointer-events:auto;color:#392c33;font:15px/1.5 system-ui,sans-serif}
      section{display:flex;flex-direction:column;background:#fffaf2;box-shadow:0 10px 36px #24152c40;
        padding:env(safe-area-inset-top) 14px 10px;max-width:510px;margin:auto;border-radius:0 0 20px 20px}
      header,footer,label{display:flex;align-items:center;gap:10px}header{touch-action:none;cursor:grab}
      b{font:700 19px Georgia,STSong,serif;flex:1}small{color:#854159}main{min-height:0;overflow:auto;overscroll-behavior:contain}
      button{border:0;background:none;min-height:44px;padding:6px 12px;cursor:pointer}
      button:last-child:not(header button){background:#80354f;color:white;border-radius:24px}
      button:disabled{opacity:.5}label{align-items:start;padding:12px 0;border-top:1px solid #dccfc2}
      img,i{flex:none;display:grid;place-items:center;font:600 20px STSong,serif;width:44px;height:54px;object-fit:cover;border-radius:6px;background:#eadfda}
      span{flex:1;overflow-wrap:anywhere;min-width:0}textarea{display:block;margin-top:6px;width:100%;font:16px/1.55 system-ui;
        border:1px solid #dfd1c7;color:#392c33;background:#fffdf9;padding:8px;border-radius:8px;resize:vertical}
      footer{justify-content:space-between;padding-top:4px}footer button:last-child{min-width:42%}
      #resume{display:block;margin:calc(env(safe-area-inset-top) + 6px) auto}
      @media(prefers-reduced-motion:no-preference){section{animation:arrive .2s ease-out}@keyframes arrive{from{transform:translateY(-75%);opacity:.3}}}
    </style><section aria-label="导入新卡时填写备注"><header><b>新卡手记</b><small>酒果</small><button aria-label="收起手记">收起 ↑</button></header>
    <main></main><small role="status">卡已导入，想记再写。空白会跳过。</small><footer><button>全部跳过</button><button>保存</button></footer></section>
    <button hidden id="resume"></button>`;
    const get=s=>root.querySelector(s);
    panel=get('section');list=get('main');status=get('[role=status]');handle=get('#resume');skip=get('footer button');save=get('footer button:last-child');
    get('header button').onclick=()=>fold(true);handle.onclick=()=>fold(false);skip.onclick=clear;save.onclick=submit;
    let y;
    get('header').onpointerdown=e=>{if(e.target.closest('button'))return;y=e.clientY;e.currentTarget.setPointerCapture(e.pointerId);};
    get('header').onpointerup=e=>{if(y-e.clientY>32)fold(true);y=null;};
    root.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape')fold(true);});
    root.addEventListener('keyup',e=>e.stopPropagation());
    doc.body.append(mount);layout();viewport?.addEventListener('resize',layout);viewport?.addEventListener('scroll',layout);
  }
  function append(file){
    if(rows.has(file.name))return;
    if(!mount)create();
    const label=doc.createElement('label'),img=doc.createElement('img'),span=doc.createElement('span'),input=doc.createElement('textarea');
    img.alt='';img.loading='lazy';img.onerror=()=>{const fallback=doc.createElement('i');fallback.textContent=Array.from(file.title)[0];img.replaceWith(fallback);};
    img.src='/thumbnail?type=avatar&file='+encodeURIComponent(file.name);
    span.textContent=file.title+' · '+file.name;input.rows=2;input.placeholder='人物特点、想玩的梗，或是当初吸引你的地方……';
    input.oninput=count;input.onfocus=layout;input.autocomplete='off';input.spellcheck=false;
    span.append(input);label.append(img,span);list.append(label);rows.set(file.name,{file,input,label});count();
  }
  async function submit(){
    if(writing)return;
    if(drawerScope!==readerScope()){status.textContent='酒馆账号已变化，未写入。请返回原账号后保存。';return;}
    const active=mount,files=cardList(),jobs=[...rows.values()],done=[];
    writing=true;count();controller=new AbortController();
    for(const r of jobs)r.input.readOnly=true;
    let db;
    try{
      db=await openReaderDB();
      for(const r of jobs){
        if(active!==mount)return;
        if(!r.input.value.trim()){done.push(r);continue;}
        try{
          const {identity}=await inspectFile(r.file,controller.signal,files);
          const target=noteTarget(identity);
          if(!target||active!==mount)continue;
          const id=Array.from(host.crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
          await new Promise((resolve,reject)=>{
            const tx=db.transaction('reader','readwrite'),store=tx.objectStore('reader'),read=store.get('private-notes-v1');
            tx.oncomplete=resolve;tx.onabort=()=>reject(Error('write'));
            read.onsuccess=()=>{
              try{
                const {records,version}=read.result??{records:[],version:0};
                const old=resolveNote(validateNotes(records),target,identity.files);
                if(active!==mount||readerScope()!==drawerScope||old.blocked||old.record||!context().characters.some(c=>c?.avatar===r.file.name)){
                  tx.abort();return;
                }
                store.put({version:version+1,tags:read.result?.tags??[],records:editNote(records,target,null,r.input.value,id,Date.now())},'private-notes-v1');
              }catch{tx.abort();}
            };
          });
          done.push(r);
        }catch{ /* Preserve just this input for retry. */ }
      }
    }catch{}finally{
      db?.close();
      if(active===mount){
        for(const r of done){rows.delete(r.file.name);r.label.remove();}
        writing=false;reader?.refreshNotes?.();
        if(!rows.size)clear();
        else{
          for(const r of rows.values())r.input.readOnly=false;
          status.textContent=done.length<jobs.length?'未保存的输入已保留。请重试，已有备注请在角色资料中修改。':'新卡已追加。';count();
        }
      }
    }
  }
  function poll(){
    if(!queued.size)return;
    const files=new Map(cardList().map(f=>[f.name,f]));
    for(const [name,until] of queued){
      if(files.has(name)){queued.delete(name);append(files.get(name));}
      else if(Date.now()>until)queued.delete(name);
    }
    if(queued.size)timer=setTimeout(poll,500);
  }
  function set(on){
    if(on&&detach)return true;
    stop();if(!on)return true;
    const original=host.fetch,epoch=token,scope=readerScope();
    if(typeof original!=='function')return false;
    let active=true;
    function observe(input,init){
      const result=Reflect.apply(original,this,arguments);
      if(!active||typeof input==='string'&&!input.includes('/api/characters/import'))return result;
      try{
        if((init?.method??input?.method)!=='POST'||new URL(input?.url??input,host.location.href).href!==new URL('/api/characters/import',host.location.href).href)return result;
        if(init?.body?.get?.('preserved_name')||scope!==readerScope())return result;
        const before=new Set(cardList().map(c=>c.name));
        result.then(async response=>{
          if(!active||!response.ok||epoch!==token)return;
          const data=await response.clone().json();
          if(!active||scope!==readerScope()||data.error||typeof data.file_name!=='string'||!data.file_name)return;
          const name=data.file_name+'.png';
          if(!safeName(name)||before.has(name)||rows.has(name))return;
          queued.set(name,Date.now()+45000);clearTimeout(timer);timer=setTimeout(poll,220);
        }).catch(()=>{});
      }catch{}
      return result;
    }
    try{host.fetch=observe;}catch{return false;}
    if(host.fetch!==observe)return false;
    detach=()=>{active=false;if(host.fetch===observe)host.fetch=original;};
    return true;
  }
  async function start(){
    const epoch=token;
    let db;
    try{
      db=await openReaderDB();
      const r=db.transaction('reader').objectStore('reader').get('v1');
      r.onsuccess=()=>{if(epoch===token&&r.result?.prefs?.importNotes===true)set(true);};
    }catch{}finally{db?.close();}
  }
  return {set,start,stop};
}

  const journal=importJournal();
  function cardList(){
    const records=new Map();
    for(const c of Array.from(context()?.characters??[])){
      if(!safeName(c?.avatar)||!/\.png$/i.test(c.avatar)||records.has(c.avatar))continue;
      const name=typeof c.name==='string'?c.name:'', character=typeof c.data?.name==='string'?c.data.name:'';
      records.set(c.avatar,{name:c.avatar,title:name||character||c.avatar.replace(/\.png$/i,''),character,
        uid:c.data?.uuid??c.data?.id??c.data?.extensions?.uuid});
    }
    return [...records.values()];
  }
  function close(){
    if(!layer)return;
    const old=layer;
    layer=null;
    try{reader?.floating.cleanup();reader?.dispose?.();}finally{
      reader=null;
      old.close();old.remove();
    }
  }
  function boot(){
    if(layer){reader?.floating.restore();return;}
    const files=cardList();
    if(!files.length)say('酒果 · 尚未读到 PNG 角色，仍可查看手记和设置。');
    const container=doc.createElement('dialog');
    container.id='encounter-reader';
    container.style.cssText='position:fixed!important;inset:0!important;margin:0 auto!important;width:100vw!important;height:100dvh!important;max-width:none!important;max-height:none!important;padding:0!important;border:0!important;background:#0b1014!important;overflow:hidden!important;border-radius:0!important;';
    const mount=doc.createElement('div');
    const root=mount.attachShadow({mode:'open'});
    // Static UI only. Neither card nor host data is interpolated here.
    root.innerHTML="<style>:host{all:initial;display:block}\n*{box-sizing:border-box}\n.encounterRoot{margin:0;background:#253f42;color:#322e29;font:14px \"Microsoft YaHei\",sans-serif;--red:#954329;--sea:#235558;--paper:#f3ecdd}\nmain{height:100vh;height:100dvh;max-width:530px;min-height:390px;margin:auto;background:var(--paper);box-shadow:0 0 70px #11262677;display:flex;flex-direction:column;overflow:hidden;position:relative}\nheader,nav,form,.row,footer{display:flex;align-items:center;justify-content:space-between;gap:8px}\nheader{padding:max(16px,env(safe-area-inset-top)) 6% 0;z-index:1}\nb{color:var(--sea);font:bold 23px STSong,SimSun,serif;letter-spacing:.18em}\nsmall,#info{font-size:12px;color:#655f56}\nbutton,input{background:none;color:inherit;font:inherit;border:0;min-height:40px}\nbutton{cursor:pointer;color:var(--sea);padding:0 6px}\nbutton:disabled{color:#655f56;cursor:default}\n#story{min-height:0;flex:1;display:flex;flex-direction:column;position:relative}\n#art,.row,h1{touch-action:none;user-select:none}\n#art{height:min(26dvh,224px,42vw);width:100%;object-fit:contain;mix-blend-mode:multiply;flex:none;mask-image:linear-gradient(transparent,#000 15%,#000 86%,transparent)}\n.row,nav,footer{margin:0 6%}\n#person{color:var(--red);font-weight:bold;letter-spacing:.2em;margin-right:8px}\n#counter{font:italic 15px Georgia;letter-spacing:2px;margin-right:auto}\nh1{color:var(--sea);font:bold clamp(26px,4dvh,36px) STSong,SimSun,serif;letter-spacing:.06em;margin:4px 6% 14px}\n#log{overflow:auto;overscroll-behavior:contain;padding:0 6%;font:18px/1.86 STSong,SimSun,serif;overflow-wrap:anywhere;scrollbar-width:thin;flex:1;white-space:pre-line}\np{margin:0 0 14px}\n.user{color:var(--sea);text-align:right;border-right:2px solid;padding-right:12px}\nnav{border-top:1px solid #a4968066;padding:4px 0}\nform{background:#fffcf6aa;margin:0 6%;border:1px solid #a4968066;border-radius:28px;padding:4px}\ninput{width:0;flex:1;font-size:16px;padding-left:14px;outline-offset:-2px;border-radius:20px}\ninput::placeholder{color:#655f56}\n#send{background:var(--sea);color:var(--paper);border-radius:24px;width:72px}\nfooter{font-size:12px;padding-bottom:max(6px,env(safe-area-inset-bottom))}\n@media(max-height:600px){#art{height:46px}header{padding-top:6px}#log{font-size:16px;line-height:1.55}h1{margin:0 6% 6px;font-size:23px}}\n.library #art{mix-blend-mode:normal;object-fit:contain;mask-image:none;margin:8px 0;height:min(30dvh,285px)}\n.library #title{font-size:clamp(21px,3.7dvh,30px);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}\n.library #person{letter-spacing:0;font-weight:normal;font-size:13px}\n#pick{font-weight:bold;text-decoration:underline;text-underline-offset:5px}\n.library #send{width:88px}\nsmall{font-size:11px}\n#info{text-align:center;flex:1}\n#hint{min-width:0}\n#books{white-space:nowrap}\nfooter{padding-top:2px}\n@media(max-height:600px){.library #art{height:64px}}\n[hidden],.feedOnly{display:none!important}\n#theme{border:1px solid #9d988866;min-height:30px;border-radius:18px;padding:0 10px;font-size:13px}\ndialog{color:var(--sea);background:var(--paper);border:0;border-radius:22px;padding:14px 20px 24px;width:min(90vw,410px);max-height:75dvh;box-shadow:0 12px 60px #0004}\ndialog::backdrop{background:#090e1599}\ndialog>div:first-child{display:flex;justify-content:space-between;align-items:center;font-size:18px}\n#dismiss{font-size:26px;min-width:38px}\n#items button{display:block;width:100%;text-align:left;padding:14px 6px;border-top:1px solid #90877841;font-size:16px;overflow-wrap:anywhere}\n#items input{width:100%;border:1px solid #7778;margin:8px 0}\n#items p{line-height:1.7;opacity:.8}\n.night{background:#0f1216;color:#dacdb8;--sea:#dec19a;--paper:#191d22;--red:#c58c71}\n.night #art{display:none}\n.night #log{padding:0 7%;font:18px/1.95 STSong,SimSun,serif;letter-spacing:.03em;touch-action:pan-y}\n.night #title{font-size:24px;margin:8px 8% 18px}\n.night .row{margin:12px 8% 0;border-top:1px solid #84796b66}\n.night form{background:#ffffff08}\n.night #info,.night small,.night button:disabled,.night input::placeholder{color:#b6ad9f}\n.feed{background:#090a0d;color:white;--sea:white;--paper:#19191f}\n.feed main{background:#101116;box-shadow:none}\n.feed header,.feed nav,.feed footer,.feed form{display:none}\n.feed .feedOnly{display:flex!important}\n.feed #story{overflow:hidden;isolation:isolate;justify-content:end;padding:0 74px 14px 16px;touch-action:none}\n.feed #story #art,.feed #shade,.feed #scenic{position:absolute;inset:0;width:100%;height:100%;margin:0;mask-image:none;mix-blend-mode:normal;object-fit:cover;object-position:center 28%;z-index:-3;pointer-events:none}\n.feed #scenic{z-index:-4;background:linear-gradient(#102336,#6c8696 40%,#231c26)}\n.feed #scenic svg{width:100%;height:100%}\n.feed:not(.library) #story #art{display:none}\n.feed.library #scenic{display:none!important}\n.feed.library #story{background:#161820}\n.feed.library #story #art{object-fit:cover;object-position:50% 28%;filter:none;opacity:1}\n.feed.library #art:not([src]),.feed.library #portrait:not([src]){visibility:hidden}\n.feed.library.fullCard #story #art{object-fit:contain;object-position:center}\n.feed.library.fullCard #story>:not(#art),.feed.library.fullCard #tabs,\n.feed.library.fullCard #composer,.feed.library.fullCard footer,.feed.library.fullCard #dock{display:none!important}\n.feed.library.fullCard #story{cursor:zoom-out;touch-action:pinch-zoom}\n.feed.library.fullCard #returnCard{display:block!important;position:absolute;z-index:4;top:max(14px,env(safe-area-inset-top));right:15px;background:#0009;border-radius:30px;padding:0 16px}\n#returnCard{display:none}\n.feed #shade{z-index:-1;background:linear-gradient(#0006,transparent 17%,transparent 37%,#0005 56%,#000b 77%,#000c)}\n#tabs{position:absolute;top:0;left:0;right:0;z-index:2;align-items:center;justify-content:center;gap:clamp(6px,3vw,18px);padding:max(10px,env(safe-area-inset-top)) 12px 10px}\n#tabs button{font-size:17px;font-weight:600;color:#fffC;text-shadow:0 1px 5px #0008}\n#tabs svg{width:24px;fill:none;stroke:white;stroke-width:2.2;stroke-linecap:round;vertical-align:middle}\n#tabs #recommend{color:white;font-size:19px;position:relative}\n#recommend:after{content:\"\";position:absolute;bottom:0;background:white;height:3px;width:23px;left:50%;transform:translateX(-50%);border-radius:5px}\n#menu{margin-right:auto}#search{margin-left:auto}\n.feed aside{position:absolute;right:7px;bottom:17px;flex-direction:column;gap:clamp(9px,2.5dvh,24px);align-items:center}\naside button{display:flex;flex-direction:column;align-items:center;gap:4px;font-size:12px;text-shadow:0 1px 4px #0009}\naside svg{width:34px;height:34px;fill:currentColor;filter:drop-shadow(0 2px 4px #0004)}\n#face{position:relative;margin-bottom:9px}\n#portrait{width:48px;height:48px;object-fit:cover;border-radius:50%;border:2px solid white;background:#49576a}\n#face strong{position:absolute;bottom:-9px;background:#fe2c55;border-radius:50%;font:20px/21px Arial;width:21px;text-shadow:none}\n#heart[aria-pressed=true] svg{color:#ff2854}#star[aria-pressed=true] svg{color:#ffce40}\n#disc{background:repeating-radial-gradient(#141419,#343439 3px,#111 4px);width:46px;height:46px;border-radius:50%;justify-content:center}\n#disc span{background:#936049;font:16px/26px STSong,serif;width:26px;border-radius:50%}\n.feed .row,.feed #title,.feed #log,.feed #expand{margin:0;text-shadow:0 1px 4px #0009}\n.feed .row{justify-content:flex-start;gap:10px}\n.feed #person{font-size:17px;font-weight:700;color:white;letter-spacing:0;margin:0}\n.feed #person:before{content:\"@\"}\n.feed.library #person,.feed #counter{display:none}\n.feed.library #title:before{content:\"@\"}\n.feed #line{padding:3px 7px;min-height:25px;font-size:12px;border-radius:4px;background:#ffffff25;color:white}\n.feed:not(.library) .row:after{content:\"模拟\";font-size:11px;border:1px solid #ffffff70;border-radius:4px;padding:1px 4px;color:#ffffffdd}\n.feed #title{font:600 18px/1.45 \"Microsoft YaHei\",sans-serif;color:#fff;letter-spacing:0;margin:7px 0 4px}\n.feed #log{font:15px/1.58 \"Microsoft YaHei\",sans-serif;flex:none;max-height:7.9em;overflow:hidden;padding:0;white-space:pre-line;touch-action:none!important}\n.feed #log p{margin:0 0 4px;white-space:normal}\n.feed #log .user{color:#80f1ed}\n.feed #expand{align-self:flex-start;align-items:center;font-size:13px;padding:0;min-height:31px;color:#fff}\n.feed.reading #shade{background:#000c}\n.feed.reading #story{touch-action:pan-y}\n.feed.reading #log{max-height:52dvh;overflow:auto;touch-action:pan-y!important;white-space:pre-line}\n.feed.reading #log p{white-space:pre-line}\n#dock{justify-content:space-around;align-items:center;min-height:56px;background:#0d0d12;padding:4px 5px max(4px,env(safe-area-inset-bottom))}\n#dock button{font-size:15px;color:#bbb;font-weight:600;min-width:48px}\n#dock #home{color:white}\n#plus span{display:block;font:26px/23px Arial;height:28px;width:40px;color:white;border-radius:8px;border:2.5px solid white;box-shadow:-4px 0 #23eeea,4px 0 #fe2450}\n.feed.composing form,.feed.composing footer{display:flex}\n.feed.composing form{position:relative;margin:8px 12px 0;background:#27272e}\n.feed.composing footer{margin:0 18px;min-height:36px;padding-bottom:env(safe-area-inset-bottom)}\n.feed.composing :is(#send,#liveSend){background:#ff3156;color:white}\n#collapse{align-items:center;font:24px/1 Arial;padding:0 9px 8px}\n.feed.composing #reply{padding-left:0}\n.feed.composing #dock{display:none!important}\n.feed input::placeholder{color:#aaa}\n.feed.composing #story{padding-bottom:0}\n.feed #story[data-plate=\"1\"] #scenic{filter:hue-rotate(36deg)}\n.feed #story[data-plate=\"2\"] #scenic{filter:hue-rotate(305deg)}\n.feed #story[data-plate=\"3\"] #scenic{filter:saturate(.45) hue-rotate(32deg)}\n#scenic :is(#beacon,#sail,#post,#lastbus){display:none}\n#story[data-plate=\"0\"] #beacon,#story[data-plate=\"1\"] #sail,#story[data-plate=\"2\"] #post,#story[data-plate=\"3\"] #lastbus{display:inline}\n@media(max-height:650px){.feed aside{gap:7px;bottom:6px}.feed aside svg{width:26px;height:26px}.feed #disc{display:none}.feed #log{max-height:6.32em}.feed.reading #log{max-height:42dvh}.feed #story{padding-bottom:6px}}\n@media(max-height:495px){.feed #face,.feed #share,.feed #star{display:none}.feed #log{max-height:3.16em}.feed.reading #log{max-height:25dvh}}\n@media(max-width:355px){header{padding-inline:10px;gap:3px}#theme{padding:0 6px}#tabs{gap:5px}#dock button{font-size:13px}}\n\n/* ENCOUNTER VISUAL LAB: original code and assets, no remote textures or libraries. */\n:where(button):focus-visible{outline:2px solid currentColor;outline-offset:3px}\n#gestureHint{position:absolute;z-index:6;top:44%;left:50%;transform:translate(-50%,-50%);padding:10px 18px;border-radius:8px;color:#fff;background:#17232ae8;box-shadow:0 3px 16px #0003;font:600 13px/1.4 system-ui,sans-serif;pointer-events:none;white-space:nowrap}\n#openingRail{display:none!important;gap:5px;align-items:center;min-height:22px;flex-wrap:nowrap}\n.feed #openingRail{display:flex!important}\n#openingRail[hidden]{display:none!important}\n#openingRail button{min-height:30px;min-width:28px;padding:0 5px;position:relative;white-space:nowrap}\n#openingRail button:before{content:\"\";display:block;border-radius:3px;width:100%;height:3px;background:currentColor;opacity:.34}\n#openingRail button[aria-current=true]:before{height:5px;opacity:1}\n#openingRail button[aria-current=true]{font-weight:bold}\n#openingRail button.railAll:before{display:none}\n.feed #openingRail{color:#fff;text-shadow:0 1px 4px #0009}\n.feed #counter,.feed.library #counter{display:inline;font:11px/1.5 system-ui,sans-serif;letter-spacing:.06em;color:#fffd;margin-right:auto}\n.feed #line{margin-left:auto}\n.feed .row{min-width:0}\n.feed #person{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:45%}\n.feed #line{white-space:nowrap}\n.feed.reading #openingRail{display:none!important}\n.feed #expand{min-height:38px}\n.feed #dock button,.feed #tabs button{min-height:44px}\n.feed #heart,.feed #star,.feed #talk,.feed #share{min-height:44px;min-width:44px}\n.feed #recommend:after{width:20px}\n#items button[data-skin]{display:grid;grid-template-columns:36px 1fr;gap:12px;align-items:center;min-height:56px}\n#items button[data-skin]:before{content:\"\";width:32px;height:34px;border-radius:6px;border:1px solid #7776;background:var(--swatch)}\n#items button[data-skin=feed]{--swatch:linear-gradient(145deg,#18202a 55%,#ef2a58 55%,#ef2a58 70%,#3fe6dd 70%)}\n#items button[data-skin=paper]{--swatch:linear-gradient(145deg,#eadfcb 65%,#2a6064 65%)}\n#items button[data-skin=night]{--swatch:linear-gradient(145deg,#191d22 65%,#dec19a 65%)}\n#items button[data-skin=film]{--swatch:linear-gradient(145deg,#25252c 65%,#e0ba74 65%,#e0ba74 82%,#ac4a3a 82%)}\n#items button[data-skin=archive]{--swatch:linear-gradient(145deg,#b9d5dc 55%,#fdf9e9 55%,#fdf9e9 83%,#214f67 83%)}\n#items button[aria-current=true]{font-weight:700}\n#items button[aria-current=true]:after{content:\"当前\";font-size:11px;grid-column:2;opacity:.7;margin-top:-10px}\n#items button[data-skin]{text-align:left}\n\n/* Film: a single framed still, small amber scene/shot labels, quiet reading tray. */\n.film{background:#0d1116;color:#eeeae1;--sea:#ead6aa;--paper:#1b232b;--red:#dfac65}\n.film main{background:#141a20;border-inline:1px solid #34383b;box-shadow:0 0 45px #0005}\n.film #tabs{position:relative;background:#151a20;border-bottom:1px solid #c7b48d44;gap:12px;padding: max(5px,env(safe-area-inset-top)) 12px 5px}\n.film #tabs button{font:600 12px/1.2 system-ui,sans-serif;letter-spacing:.09em;color:#cbc3b7;text-shadow:none}\n.film #tabs #recommend{font-size:14px;color:#eac58a}\n.film #recommend:after{background:#eac58a}\n.film #story{padding:0 18px 10px;gap:0;justify-content:flex-end;background:#171d22}\n.film #story #art,.film #scenic{inset:0 12px auto;width:calc(100% - 24px);height:100%;object-position:center 23%;border-inline:1px solid #e6cc9d40;border-radius:2px}\n.film #scenic{background:#17272f}\n.film #shade{background:linear-gradient(0deg,#151b21 0%,#151b21 18%,#151b21f0 29%,#151b21c5 39%,transparent 72%,#151b2144 100%)}\n.film #story:before{content:\"\";position:absolute;inset:5px 3px 4px;pointer-events:none;z-index:-2;border-inline:7px solid #141a20;background:repeating-linear-gradient(to bottom,transparent 0 10px,#d0b38a55 10px 16px,transparent 16px 28px);mask-image:linear-gradient(90deg,#000 0 7px,transparent 7px calc(100% - 7px),#000 calc(100% - 7px))}\n.film #story:after{content:\"JIUGUO / STILL\";position:absolute;top:12px;left:22px;color:#f1dbb5;background:#151a20d9;border:1px solid #e9cb9c55;padding:5px 7px;font:10px/1.2 ui-monospace,monospace;letter-spacing:.13em;pointer-events:none}\n.film .row{order:1;gap:8px}\n.film #person,.film #counter,.film #line{text-shadow:none}\n.film #person{color:#f0c78a;font:600 13px/1.3 system-ui,sans-serif;max-width:54%}\n.film #person:before{content:\"人物 · \"}\n.film #counter{color:#c5b28e;font-family:ui-monospace,monospace}\n.film #line{color:#efd1a0;background:#1b242c;border:1px solid #d5b17f65;border-radius:4px}\n.film #openingRail{order:2;color:#cfa86f;gap:7px}\n.film #title{order:3;font:600 clamp(23px,3.7dvh,35px)/1.15 STSong,SimSun,serif;letter-spacing:.04em;color:#f8ecdc;margin:3px 0 8px;text-shadow:0 2px 7px #000b}\n.film.library #title:before{content:\"\"}\n.film #log{order:4;font:16px/1.72 \"Microsoft YaHei\",system-ui,sans-serif;color:#e8e0d3;max-height:6.9em;background:#181e24e6;border:1px solid #b59a713e;border-radius:5px;padding:10px 12px;text-shadow:none}\n.film #expand{order:5;align-self:flex-end;color:#e3bd81;min-height:34px}\n.film aside{position:static;order:6;display:flex!important;flex-direction:row;justify-content:space-around;gap:4px;background:#1d252c;border-block:1px solid #b9a68838;padding:4px 2px}\n.film aside button{color:#e4d9c7;gap:2px;font:11px/1.2 system-ui,sans-serif;min-height:46px;text-shadow:none}\n.film aside svg{width:21px;height:21px;filter:none}\n.film #face,.film #disc{display:none}\n.film #dock{min-height:52px;background:#11181d;border-top:1px solid #c7ad7d36}\n.film #dock button{font-size:12px;font-weight:500;color:#cfc6b7}\n.film #plus span{border:1px solid #d9b879;box-shadow:none;border-radius:2px;color:#e8cc99}\n.film.reading #shade{background:#13191fed}\n.film.reading #log{max-height:53dvh;overflow:auto}\n.film.composing #composer{background:#1b242c;border-color:#bba27966}\n.film.composing :is(#send,#liveSend){color:#171b20;background:#e4bd84}\n.film.composing footer{color:#ddd0bc}\n.film.library.fullCard #story #art{inset:0;width:100%;height:100%;object-fit:contain}\n.film.fullCard #story:before,.film.fullCard #story:after{display:none}\n\n/* Archive: compact old portable file viewer, no imitation brand, no CRT flicker. */\n.archive{background:#b7d5dc;color:#233d4a;--sea:#244c60;--paper:#fbf8eb;--red:#954e59}\n.archive main{background:#dce8e7;border-inline:1px solid #8299a1;box-shadow:0 0 36px #1c465335}\n.archive #tabs{position:relative;min-height:50px;background:#d2e2e4;color:#234858;gap:5px;padding:max(5px,env(safe-area-inset-top)) 9px 4px;border-bottom:1px solid #79949d}\n.archive #tabs button{color:#254a5d;text-shadow:none;font:600 12px/1.3 system-ui,sans-serif}\n.archive #tabs svg{stroke:#244c60;width:19px}\n.archive #tabs #recommend{color:#244c60;font-size:14px}\n.archive #recommend:after{background:#244c60}\n.archive.feed #story{padding:0 11px 8px;gap:0;justify-content:flex-start;background:#dce8e7;isolation:isolate}\n.archive #story:before{content:\"✳  JIUGUO.FILE   /   只读档案\";display:flex;align-items:center;flex:none;height:27px;padding:0 8px;color:#f4f9f7;background:#31596d;border:1px solid #24414f;border-top:0;font:600 11px/1.2 ui-monospace,system-ui,sans-serif;letter-spacing:.06em;order:0}\n.archive #story #art,.archive.feed:not(.library) #story #art{display:block;position:relative;inset:auto;z-index:0;flex:none;order:1;margin:0 0 9px;width:100%;height:clamp(88px,25dvh,250px);object-fit:contain;object-position:center;background:#c0d8d9;border:1px solid #789ba6;border-top:0;mask-image:none;pointer-events:auto}\n.archive #shade,.archive #scenic{display:none!important}\n.archive .row{order:2;background:#f9f6e9;border:1px solid #94adb0;border-bottom:0;padding:7px 10px 0;gap:6px;text-shadow:none}\n.archive #person{color:#31556a;text-shadow:none;font:700 13px/1.35 system-ui,sans-serif;max-width:45%}\n.archive #person:before{content:\"FROM \"}\n.archive.feed #counter{color:#597783;text-shadow:none;font-family:ui-monospace,monospace}\n.archive #line{border:1px solid #8ba5aa;border-radius:3px;color:#234455;background:#e5eeeb;min-height:29px}\n.archive #openingRail{order:3;background:#f9f6e9;border-inline:1px solid #94adb0;padding:0 10px;color:#527680;text-shadow:none}\n.archive #title{order:4;margin:0;padding:8px 10px;color:#244756;font:700 clamp(21px,3.2dvh,30px)/1.3 STSong,SimSun,serif;text-shadow:none;background:#f9f6e9;border-inline:1px solid #94adb0;letter-spacing:.04em}\n.archive.library #title:before{content:\"\"}\n.archive #log{order:5;flex:1;min-height:0;max-height:none;padding:5px 11px 8px;color:#263e46;background:#f9f6e9;border-inline:1px solid #94adb0;overflow:hidden;text-shadow:none;font:15px/1.75 \"Microsoft YaHei\",system-ui,sans-serif}\n.archive #log .user{color:#305c68;border-color:#a67a81}\n.archive #expand{order:6;align-self:stretch;justify-content:flex-end;padding:0 10px;min-height:37px;color:#355f73;background:#f9f6e9;border:1px solid #94adb0;border-top:1px dashed #b1bcb5;text-shadow:none;font-weight:600}\n.archive aside{order:7;position:static;display:flex!important;flex-direction:row;justify-content:space-around;gap:2px;align-items:center;margin-top:6px;background:#c9dcdf;border:1px solid #90a8ad;border-radius:2px;padding:3px}\n.archive aside button{color:#2f5362;font:600 11px/1.25 system-ui,sans-serif;gap:2px;text-shadow:none;min-height:44px}\n.archive aside svg{width:22px;height:22px;filter:none}\n.archive #face,.archive #disc{display:none}\n.archive #heart[aria-pressed=true] svg{color:#aa5563}\n.archive #star[aria-pressed=true] svg{color:#987026}\n.archive #dock{background:#b8d0d6;min-height:52px;border-top:1px solid #93aeb5}\n.archive #dock button{color:#244756;font-size:12px;font-weight:600}\n.archive #dock #home{color:#1c4257}\n.archive #plus span{background:#f4f2e9;color:#244756;box-shadow:1px 2px #7797a2;border:1px solid #527585;border-radius:3px}\n.archive.reading #story #art{height:clamp(58px,12dvh,110px)}\n.archive.reading #log{overflow:auto;max-height:none;touch-action:pan-y!important}\n.archive.reading #shade{display:none!important}\n.archive.composing #composer{background:#f4f7ef;border:1px solid #82a1aa;margin:4px 10px;border-radius:4px}\n.archive.composing #reply{color:#244756}\n.archive input::placeholder{color:#526f7b}\n.archive.composing :is(#send,#liveSend){background:#31596d;color:#fff;border-radius:3px}\n.archive.composing footer{color:#355565}\n.archive.library.fullCard #story{background:#203743;justify-content:center}\n.archive.library.fullCard #story #art{position:absolute;inset:0;height:100%;width:100%;border:0;background:#203743;object-fit:contain;z-index:0}\n.archive.library.fullCard #story:before{display:none}\n.archive.library.fullCard #returnCard{background:#31596d;color:#fff}\n.archive dialog{border:1px solid #6e8b96;border-radius:5px;box-shadow:4px 5px #5778884d}\n.film dialog{border:1px solid #ac94716b;border-radius:8px}\n@media(max-width:355px){\n  .film #story{padding-inline:13px}.archive #story{padding-inline:7px}\n  .film #tabs,.archive #tabs{gap:3px;padding-inline:6px}\n  .feed #openingRail button{min-width:24px}\n  .feed #counter{font-size:10px}\n  .film #log,.archive #log{font-size:14px}\n}\n@media(max-height:650px){\n  .film #story{padding-bottom:5px}.film #log{max-height:5.7em;padding:6px 9px}\n  .film.reading #log{max-height:42dvh}.film #title{font-size:21px}\n  .archive #story #art{height:clamp(55px,19dvh,115px)}\n  .archive.reading #story #art{height:43px}\n  .archive #title{padding-block:5px;font-size:20px}\n  .film aside,.archive aside{gap:2px}.film aside svg,.archive aside svg{width:20px;height:20px}\n  .film #dock,.archive #dock{min-height:44px}\n  .film #expand,.archive #expand{min-height:30px}\n}\n@media(max-height:495px){.archive #story #art{height:44px}.archive #story:before{height:20px}.film #story:after{display:none}.film #log{max-height:3.6em}.film.reading #log{max-height:28dvh}.film #openingRail,.archive #openingRail{display:none!important}.archive #log{padding-block:2px}}\n@media(prefers-reduced-motion:reduce){#gestureHint,#story #art,#scenic,#heart svg,#star svg{animation:none!important;transition:none!important}}\n\n/* Final contrast and small-screen polish. */\n#openingRail{min-width:0;overflow-x:auto;scrollbar-width:none;flex-shrink:0}\n#openingRail button{flex:none}\n.archive.feed:not(.library) .row:after{color:#385765;border-color:#8da9ad;background:#e9efe6}\n.film #story:before{z-index:0;border:0;background:repeating-linear-gradient(to bottom,transparent 0 10px,#d1b78b99 10px 16px,transparent 16px 29px);mask-image:linear-gradient(90deg,#000 0 5px,transparent 5px calc(100% - 5px),#000 calc(100% - 5px))}\n.film .row{background:#171d22c9;padding:3px 5px;border-radius:3px}\n.film #counter{color:#f1d4a0}\n\n/* Four views share the same controls and touch model. */\n.feed{--accent:#ff3156;--gold:#ffcd52;--panel:#24252c}\n.feed.film{--accent:#ecab6a;--gold:#ffe093;--panel:#252b32;--sea:#eadac1;--paper:#1d242b}\n.feed.archive{--accent:#a63646;--gold:#906006;--panel:#dce9e9;--sea:#244c60;--paper:#faf8ee}\n.feed.night{--accent:#dfa381;--gold:#eacf89;--panel:#27262b;--sea:#e1cfb2;--paper:#1c1d22}\n.feed #disc{display:none!important}\n.feed #face,.feed #share,.feed #star{display:flex}\n.feed #heart[aria-pressed=true] svg,.feed aside #heart[aria-pressed=true]{color:var(--accent)}\n.feed #star[aria-pressed=true] svg,.feed aside #star[aria-pressed=true]{color:var(--gold)}\n.feed .burst{position:absolute;z-index:5;pointer-events:none;width:86px;left:calc(50% - 43px);top:43%;fill:var(--accent);filter:drop-shadow(0 3px 14px #0003)}\n.feed #items p{white-space:pre-wrap;overflow-wrap:anywhere;max-height:50dvh;overflow:auto}\n.feed dialog{color:var(--sea);background:var(--paper);overscroll-behavior:contain}\n.feed dialog button{color:var(--sea)}\n.feed dialog>div:first-child{position:sticky;top:-14px;background:var(--paper);z-index:1;overflow-wrap:anywhere}\n.feed #items label{display:block;margin-top:14px;font-size:13px}\n.feed #items input,.feed textarea{display:block;width:100%;background:var(--panel);border:1px solid #9997;border-radius:10px;padding:9px 12px;color:inherit;font:16px/1.5 system-ui;margin:5px 0 12px}\n.feed textarea{min-height:122px;resize:vertical}\n.feed #items .primary{background:var(--accent);color:white;text-align:center;border-radius:12px}\n.film #items .primary,.night #items .primary{color:#16171b}\n.feed #userMenu{display:grid;flex:0 0 40px;place-items:center;padding:0}\n.avatar{display:grid;place-items:center;width:34px;height:34px;position:relative;border-radius:50%;background:var(--panel);font-size:15px;color:var(--sea);border:1px solid var(--gold);overflow:hidden;flex:none}\n.avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}\n#items button.personRow{display:flex;align-items:center;gap:12px}\n#items button.personRow[aria-current=true]:after{margin:0 0 0 auto;flex:none;color:var(--accent)}\n.feed.composing #composer{gap:4px;flex:none;margin:6px 10px 0;padding:4px}\n.feed.composing :is(#send,#liveSend){flex:none;width:clamp(58px,19vw,82px);min-height:38px}\n.feed #reply{min-width:0;overflow:hidden;text-overflow:ellipsis}\n.feed #collapse{width:29px;justify-content:center;flex:none}\n.feed.composing footer{flex:none;margin:0 13px;min-height:34px;line-height:1.6}\n.feed #hint{font-size:12px;cursor:pointer}\n.feed #story>*:not(#log){flex-shrink:0}\n.feed #log{min-height:0;flex-shrink:1}\n.feed.reading #log{user-select:text;-webkit-user-select:text}\n.feed:not(.archive):not(.film):not(.night) #story{padding-top:calc(60px + env(safe-area-inset-top))}\n.feed:not(.archive):not(.film):not(.night) #shade{background:linear-gradient(#0009,transparent 26%,#0007 55%,#000b)}\n.feed:not(.archive):not(.film):not(.night).reading #shade{background:#000a}\n.feed:not(.archive):not(.film):not(.night) .row{justify-content:flex-start}\n.feed:not(.archive):not(.film):not(.night) #line{margin-left:0}\n.feed:not(.archive):not(.film):not(.night).library #counter{display:none}\n:is(.film,.archive,.night) #face{margin:0;justify-content:center}\n:is(.film,.archive,.night) #face strong{display:none}\n:is(.film,.archive,.night) #portrait{width:32px;height:32px;border:1px solid currentColor}\n.archive #portrait,.archive .avatar{border-radius:4px}\n.archive .burst{filter:drop-shadow(3px 3px #f2ae96)}\n.film .burst{filter:drop-shadow(0 0 12px #ffc27caa)}\n.film #items input,.film textarea,.archive #items input,.archive textarea{border-radius:3px}\n.night main,.night #dock{background:#17181c}\n.night #tabs{position:relative;border-bottom:1px solid #c5aa8344;gap:6px;padding: max(6px,env(safe-area-inset-top)) 8px 6px}\n.night #tabs button,.night #tabs #recommend,.night #title,.night #line,.night #person,.night #counter,.night #expand,.night aside button,.night #dock button{color:#e6d4b8;font-family:STSong,SimSun,serif;text-shadow:none}\n.night #tabs svg{stroke:#dac7ab}\n.night #recommend:after{background:var(--accent)}\n.night.feed #story{background:#17181c;padding:10px 16px 0;justify-content:flex-start}\n.night #scenic,.night #shade,.night.reading #shade{display:none!important}\n.night #title{font:bold 22px/1.6 STSong,serif;margin:10px 0}\n.night .row{margin:0;border-top:none}\n.night #openingRail{color:var(--gold)}\n.night #log,.night.reading #log{font:18px/1.84 STSong,SimSun,serif;max-height:none;flex:1;color:#ded4c5;text-shadow:none}\n.night aside{position:static;order:10;flex-direction:row;justify-content:space-between;gap:2px;border-block:1px solid #c5aa8338;padding:6px 0}\n.night aside svg{width:21px;height:21px;fill:transparent;stroke:currentColor;stroke-width:1.4;overflow:visible}\n.night aside [aria-pressed=true] svg{fill:currentColor}\n.night #plus span{box-shadow:none;border:1px solid #d4b797;color:#d4b797}\n.night.composing :is(#send,#liveSend){background:#dfbf98;color:#1c1916}\n.night.composing #composer{background:#28272a}\n.night.fullCard #art{display:block}\n@media(max-height:520px){\n  .feed aside{gap:1px;bottom:0}\n  .feed aside svg{width:19px;height:19px}\n  .feed #portrait{width:30px;height:30px}\n  .feed #face strong{display:none}\n  .feed main{min-height:0}\n  .feed #openingRail{display:none!important}\n  .archive:not(.fullCard) #story #art{max-height:14dvh}\n}\n\n\n.feed:not(.reading) #log{user-select:none;-webkit-user-select:none}\n\n.feed #reply:focus{outline:none}\n.feed #composer:focus-within{border-color:var(--gold)}\n.feed aside #face:has(img:not([src])):before{content:\"人设\";position:absolute;top:25%;font-size:12px}\n.feed #tabs button{white-space:nowrap}\n.feed #items .personRow .avatar{margin-right:2px}\n\n.feed #items .loreRow{display:flex;align-items:flex-start;gap:6px;border-top:1px solid #948b804f}\n.feed #items .loreRow label{display:flex;align-items:center;gap:5px;margin:0;min-width:66px;min-height:46px;cursor:pointer}\n.feed #items .loreRow input{margin:0;padding:0;width:20px;height:20px;min-height:20px;flex:none;accent-color:var(--accent)}\n.loreRow details{min-width:0;flex:1;overflow-wrap:anywhere}\n.loreRow summary{cursor:pointer;min-height:46px;padding:12px 0;line-height:1.55}\n.feed #items .loreRow p{overflow:visible;max-height:none}\n#resetLore+span{display:block;padding:0 6px 12px}\n.personName{min-width:0;flex:1;overflow:hidden}\n.personName .personLabel{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}\n.personName small{color:inherit;display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;opacity:.88;font:13px/1.65 system-ui}\n.feed #items textarea.personaNote{min-height:64px}\n.feed #items :is(summary,input,textarea):focus-visible{outline:2px solid currentColor;outline-offset:1px}\n.onlineTrial #liveSend{border-radius:24px;font-weight:600}\n.onlineTrial.composing footer #send{margin-left:auto;background:transparent;color:inherit;font-size:13px;width:46px;min-height:40px;padding:0;text-decoration:underline;text-underline-offset:4px}\n.onlineTrial #items details>summary{padding:12px 0;cursor:pointer;overflow-wrap:anywhere}\n.onlineTrial #items #confirmLive{margin-top:10px}\n.onlineTrial #log p{margin-top:14px;white-space:pre-wrap;overflow-wrap:anywhere}\n.onlineTrial #log .user{padding-right:10px;border-right:2px solid currentColor}\n.onlineTrial.film #log .user,.onlineTrial.night #log .user{color:var(--gold)}\n.onlineTrial #composer[aria-busy=true] #liveSend{background:transparent;color:inherit;border:1px solid currentColor}\n\n.onlineTrial.composing footer #viewReplies{flex:none;color:inherit;min-height:42px;font-weight:600;font-size:14px;text-decoration:underline;text-underline-offset:4px}\n.onlineTrial #log .assistant:before{display:block;content:attr(data-speaker);font:600 13px/1.8 system-ui;opacity:.85;margin-bottom:4px;overflow-wrap:anywhere}\n.onlineTrial #items .replyPair{overflow-wrap:anywhere;padding:12px 0;border-top:1px solid #8886}\n.onlineTrial #items .replyPair p{margin:5px 0 14px;max-height:none;overflow:visible;opacity:1;white-space:pre-wrap}\n.onlineTrial #items .replyPair strong{font-size:13px;opacity:.85}\n.onlineTrial #caption{min-width:0;overflow-wrap:anywhere}\n.onlineTrial.composing footer #viewReplies:not([hidden])~#hint{line-height:1.35}\n\n#items .skinGrid{display:grid;grid-template-columns:1fr 1fr;gap:4px;padding-bottom:10px}\n#items .skinGrid button[data-skin]{font-size:13px;grid-template-columns:20px 1fr;gap:6px;min-height:44px;padding:5px;border:1px solid #8885;border-radius:6px}\n#items .skinGrid button[data-skin]:before{width:18px;height:23px}\n#items .skinGrid button[data-skin][aria-current=true]{border-color:currentColor}\n#items .skinGrid button[data-skin][aria-current=true]:after{content:none}\n.feed #items button:disabled{opacity:.43;cursor:default}\n.rollTools{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font:13px system-ui}\n.feed .rollTools button{min-height:40px;color:inherit;text-decoration:underline;text-underline-offset:3px}\n\n.onlineTrial #log .user{width:fit-content;max-width:94%;margin-inline-start:auto;padding:8px 12px;border:0;border-radius:14px 14px 3px 14px;background:color-mix(in srgb,currentColor 12%,transparent);text-align:start}\n.onlineTrial #log .pending{font:14px/1.65 system-ui;padding-block:10px}\n.pending button{display:inline-block;padding-inline:10px;min-height:44px;text-decoration:underline;color:inherit}\n#sheet[data-view=approval] #items p{white-space:pre-line;line-height:1.8;overflow-wrap:anywhere}\n.onlineTrial #log .modelNotes{white-space:pre-wrap;font:14px/1.75 system-ui;margin-block:6px;overflow-wrap:anywhere}\n.onlineTrial #log .modelNotes summary,#items details>summary{cursor:pointer;min-height:42px;padding-block:9px}\n.privateNotes .memoStatus{font:13px/1.6 system-ui;opacity:.86;white-space:pre-line;overflow-wrap:anywhere;padding:5px 0 10px}\n.feed #items .memoRow{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:48px}\n.memoRow strong{font-weight:500}.memoRow span{font-size:13px;opacity:.86}\n.feed #items .privateNotes p{font-size:14px;margin:6px 0;max-height:13dvh}\n.feed #items #memoText{min-height:112px;height:clamp(112px,25dvh,280px);line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text}\n.memoActions{display:grid;grid-template-columns:1fr 1.5fr;gap:10px;margin:4px 0 10px}\n.feed #items .memoActions button,.feed #items #memoDelete{text-align:center;min-height:44px;border-radius:10px}\n.feed #items #memoDelete,.feed #items #memoConfirm{font-size:14px;text-decoration:underline;text-underline-offset:3px}\n.feed #items #memoDelete[hidden]{display:none}\n\n#items .cardSearchRow{display:flex;align-items:center;gap:10px;min-height:60px}\n#items .cardSearchRow img{width:40px;height:48px;flex:none;border-radius:5px;object-fit:cover;background:#80808022}\n#items .cardSearchRow span{min-width:0;display:grid;gap:4px}\n#items .cardSearchRow strong,#items .cardSearchRow small{overflow-wrap:anywhere;word-break:break-word}\n#items .cardSearchRow small{font-size:11px;color:inherit;opacity:.76}\n#items #cardSearchStatus{font-size:12px;margin:4px 0}\n#items #cardQuery{min-height:44px}\n\n.feed #title #memoPen{display:inline-flex;position:relative;align-items:center;justify-content:center;vertical-align:middle;width:42px;height:42px;margin:-6px 0;padding:0;background:transparent;border:0;border-radius:50%;color:inherit;touch-action:manipulation}\n#memoPen.written:after{content:\"\";position:absolute;right:4px;top:6px;border-radius:50%;width:7px;height:7px;background:currentColor;box-shadow:0 0 0 1px #8886}\n.feed #items .memoActions button[aria-pressed=true]{background:#8883;box-shadow:inset 0 -2px currentColor}\n#memoPen:focus-visible,#items :focus-visible{outline:2px solid currentColor;outline-offset:-2px}\n\n.diaryRow{padding:14px 0;border-bottom:1px solid #8885;overflow-wrap:anywhere}\n.diaryRow>div:first-child,.journalActions{display:flex;align-items:center;gap:8px}\n.diaryRow img{flex:none;border-radius:5px;object-fit:cover}\n.diaryRow small{font-size:12px;opacity:.8}\n.diaryText{white-space:pre-wrap;line-height:1.7;margin:9px 0;user-select:text;max-height:42dvh;overflow:auto}\n.feed #items .journalActions button{min-height:44px;font-size:14px;text-align:center;padding:6px 3px}\n.feed #items .journalActions [hidden],.feed #items button[hidden]{display:none}\n\n.flavorGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:0 8px}\n.flavorGrid label,.flavorOptions summary{min-height:44px;display:flex;align-items:center;gap:7px;cursor:pointer}\n.feed #items .flavorGrid input{display:inline-block;width:18px;height:18px;flex:none;appearance:auto;margin:0;accent-color:currentColor}\n.feed #items .storyHit{line-height:1.6;font-size:15px;white-space:pre-wrap}\n.storyHit>small{display:block;margin-bottom:4px}\n.storyHit small,#items .flavorGrid label{font-size:13px;opacity:.88}\n.storyHit mark{background:#ffdda0;color:#462a19;border-radius:3px}\n#items #diaryQuery,#items #flavorQuery{font-size:16px;min-height:44px}\n\n.feed #items .storyHit small,.feed #items .diaryRow small,.feed #items .flavorOptions+small{color:inherit;font-size:13px;opacity:.84}\n.feed #items .storyHit div{margin:4px 0}\n.feed #items .flavorOptions summary{min-height:44px}\n.feed #items .diaryRow button[hidden]{display:none}\n\n.diaryAvatar{display:grid;place-items:center;border-radius:6px;background:#8882;width:36px;height:44px;flex:none;font-size:18px}\n.diaryRow small{display:block;line-height:1.6;margin:5px 0}\n\n.connectionEditor{display:flex;flex-direction:column;gap:7px}\n.connectionRow{display:flex;align-items:center;gap:4px;min-width:0}\n.connectionRow>span{width:4.7em;flex:none;font-size:13px}\n.feed #items .connectionRow :is(input,select){flex:1;min-width:0;width:0;margin:0;font-size:16px;min-height:44px;padding:6px;background:var(--panel);color:inherit;border:1px solid #8888;border-radius:8px}\n.feed #items .connectionRow button{flex:none;width:42px;min-height:44px;font-size:14px;border:0;background:#8882;border-radius:8px;padding:0;text-align:center}\n.feed #items .connectionRow #refreshModels{font-size:23px}\n.feed #items .configLine select{flex:0 0 32px;padding:0;color:transparent;cursor:pointer}\n.feed #items .configLine select option{color:CanvasText;background:Canvas}\n.feed #items .configLine{position:relative}\n.configLine:after{content:'▾';position:absolute;right:92px;width:32px;text-align:center;pointer-events:none}\n.connectionEditor>.memoStatus:empty{display:none}\n.modelChoices{max-height:22dvh;overflow:auto;overscroll-behavior:contain}\n.feed #items .connectionEditor p{font-size:13px;margin:0;line-height:1.55;max-height:none}\n.feed #items .connectionEditor p:empty{display:none}\n.feed #items .connectionEditor .primary{min-height:44px;text-align:center;border-radius:10px}\n\n/* Shared controls inherit the reading surface and its ink. */\n.feed.onlineTrial{--edge:18px;--wash:color-mix(in srgb,var(--accent) 10%,transparent)}\n.feed.night{--edge:14px}\n.feed.film{--edge:6px}\n.feed.archive{--edge:4px}\n.onlineTrial #sheet{border-radius:var(--edge);max-height:min(84dvh,calc(100dvh - 38px));padding:0 16px 16px;scroll-padding-block:56px 16px}\n.onlineTrial #sheet>div:first-child{top:0;min-height:54px;padding-block:5px;border-bottom:1px solid #8884;margin-bottom:8px;z-index:3}\n.onlineTrial #caption{font-size:18px;letter-spacing:.03em}\n.onlineTrial:is(.film,.night) #caption{font-family:STSong,serif;color:var(--gold)}\n.onlineTrial.archive #caption{border-left:3px solid var(--accent);padding-left:9px}\n.onlineTrial #dismiss{width:44px;height:44px;flex:none;margin-right:-8px}\n.onlineTrial #items>button:not(.primary,.personRow,.cardSearchRow,.storyHit){min-height:46px;padding:11px 5px;font-size:15px;line-height:1.5}\n.onlineTrial #items :is(input,textarea,select,.primary,button[data-skin]){border-radius:min(10px,var(--edge))}\n.onlineTrial #items :is(input,textarea,select){font-size:16px;scroll-margin-block:10px}\n.onlineTrial #items :is(input,textarea,select):focus{border-color:var(--accent)}\n.onlineTrial #items button[data-skin][aria-current=true]{background:var(--wash);border-color:var(--accent)}\n.onlineTrial #items #cloudUpdate{position:relative;display:flex;justify-content:center;align-items:center;gap:10px;font-size:13px;font-variant-numeric:tabular-nums}\n#cloudUpdate.available svg{color:var(--accent)}\n#cloudUpdate.available:after{content:'';width:8px;height:8px;border-radius:50%;background:var(--accent);margin:-16px 0 0 -12px}\n.onlineTrial #items .connectionEditor{gap:5px}\n.onlineTrial #items .connectionEditor .primary{position:sticky;bottom:-16px;box-shadow:0 5px 0 6px var(--paper);z-index:1}\n.onlineTrial #log .assistant:before{color:var(--accent);opacity:1;margin:12px 0 7px}\n.onlineTrial:not(.archive):not(.night):not(.film) #log .assistant:before{color:#ffc2ce;text-shadow:0 1px 4px #000}\n.onlineTrial #log .user{background:var(--wash);padding:9px 12px;border-radius:var(--edge) 2px 2px var(--edge);margin:16px 0 10px 6%}\n.onlineTrial.archive #log .user{color:#244c60}\n.onlineTrial .rollTools{margin-top:9px;border-top:1px solid #8884;gap:9px}\n.onlineTrial .rollTools button{min-height:44px;padding-inline:6px}\n.onlineTrial #gestureHint{border-radius:var(--edge);border:1px solid var(--accent);background:var(--paper);color:var(--sea)}\n@media(max-width:359px){.onlineTrial #sheet{width:95vw;padding-inline:11px}.connectionRow>span{width:4.3em}}\n@media(prefers-reduced-motion:no-preference){\n  .onlineTrial #sheet[open]{animation:journalEnter .16s ease-out}\n  .onlineTrial #gestureHint:not([hidden]){animation:journalFade .12s ease-out}\n  .onlineTrial :is(#items,aside,.rollTools) button{transition:background-color .14s,transform .12s}\n  .onlineTrial :is(#items,aside,.rollTools) button:enabled:active{background-color:var(--wash);transform:scale(.975)}\n  @keyframes journalEnter{from{transform:translateY(7px)}}\n  @keyframes journalFade{from{opacity:0}}\n}\n\n</style><div class=\"encounterRoot\"><main>\n<button id=\"returnCard\">收起原图</button>\n<header><b>酒果</b><small id=\"mode\">离线试刷 · 模拟回复</small><button id=\"theme\" aria-label=\"切换界面\">换肤</button><button id=\"pick\">选本地卡</button><input hidden type=\"file\" multiple accept=\".png,image/png\" id=\"files\"></header>\n<div id=\"tabs\" class=\"feedOnly\"><button id=\"menu\" aria-label=\"界面与设置\"><svg viewBox=\"0 0 24 24\"><path d=\"M2 5h20M2 12h20M2 19h15\"/></svg></button><button id=\"savedTab\">收藏</button><button id=\"likedTab\">喜欢</button><button id=\"recommend\" aria-current=\"page\">推荐</button><button aria-label=\"查找角色卡\" id=\"search\"><svg viewBox=\"0 0 24 24\"><circle cx=\"10\" cy=\"10\" r=\"8\"/><path d=\"m16 16 6 6\"/></svg></button></div>\n<section id=\"story\">\n<div id=\"scenic\" class=\"feedOnly\"><!-- scene --></div>\n<img id=\"art\" alt=\"\" draggable=\"false\">\n<div id=\"shade\" class=\"feedOnly\"></div>\n<aside class=\"feedOnly\">\n<button id=\"face\" aria-label=\"查看角色人设\"><img id=\"portrait\" alt=\"\"><strong>+</strong></button>\n<button id=\"heart\" aria-pressed=\"false\"><svg viewBox=\"0 0 32 32\"><path d=\"M16 29C13 26 1 18 1 10A8 8 0 0 1 16 6A8 8 0 0 1 31 10C31 18 19 26 16 29\"/></svg>喜欢</button>\n<button id=\"talk\"><svg viewBox=\"0 0 32 32\"><path fill-rule=\"evenodd\" d=\"M15 2C-3 2-4 24 13 26L12 31Q30 25 30 14C30 7 24 2 15 2M7 14a2 2 0 1 0 4 0a2 2 0 1 0-4 0M14 14a2 2 0 1 0 4 0a2 2 0 1 0-4 0M21 14a2 2 0 1 0 4 0a2 2 0 1 0-4 0\"/></svg>回复</button>\n<button id=\"star\" aria-pressed=\"false\"><svg viewBox=\"0 0 32 32\"><path d=\"M16 1 21 11 32 12 24 20 26 31 16 25 6 31 8 20 0 12 11 11Z\"/></svg>收藏</button>\n<button id=\"share\"><svg viewBox=\"0 0 32 32\"><path d=\"M2 28Q2 12 17 10V3L31 15 17 26V19Q8 19 2 28\"/></svg>转发</button>\n<button id=\"disc\" aria-label=\"夜读\"><span>文</span></button>\n</aside>\n<div id=\"gestureHint\" hidden aria-hidden=\"true\"></div><div class=\"row\"><span id=\"person\"></span><span id=\"counter\"></span><button id=\"line\"></button></div><div id=\"openingRail\" class=\"feedOnly\" role=\"group\" aria-label=\"开场选择\"></div>\n<h1 id=\"title\"></h1><div id=\"log\" aria-live=\"polite\"></div>\n<button class=\"feedOnly\" id=\"expand\" aria-expanded=\"false\">展开全文</button>\n</section>\n<nav><button id=\"back\">↑ 上一张</button><span id=\"info\" role=\"status\"></span><button id=\"next\">下一张 ↓</button></nav>\n<form id=\"composer\" autocomplete=\"off\"><button class=\"feedOnly\" id=\"collapse\" type=\"button\" aria-label=\"收起回复框\">⌄</button><input id=\"reply\" maxlength=\"500\" placeholder=\"试着回一句…\" aria-label=\"回复\"><button type=\"button\" id=\"userMenu\" aria-label=\"选择 User\"></button><button id=\"send\">发送</button></form>\n<footer><span id=\"hint\" role=\"status\">刷新即清空 · 每段两轮样例</span><button id=\"restore\">测试重启恢复</button><button hidden id=\"books\">选世界书</button><input type=\"file\" multiple hidden id=\"bookFiles\" accept=\".json\"></footer>\n<div class=\"feedOnly\" id=\"dock\"><button id=\"home\">首页</button><button id=\"prevFeed\">上一张</button><button id=\"plus\" aria-label=\"试吃回复\"><span>+</span></button><button id=\"nextFeed\">下一张</button><button id=\"mine\">我</button></div>\n<dialog id=\"sheet\" aria-labelledby=\"caption\"><div><strong id=\"caption\"></strong><button id=\"dismiss\" aria-label=\"关闭\">×</button></div><div id=\"items\"></div></dialog>\n</main></div>";
    container.append(mount);
    doc.body.append(container);
    layer=container;
    const floating=floatingReader(container,root,host,doc);
    container.addEventListener('cancel',e=>{e.preventDefault();if(reader?.requestClose)reader.requestClose();else close();});
    container.addEventListener('close',()=>{if(layer===container&&!container.open&&!floating.suspended)close();});
    root.addEventListener('keydown',e=>e.stopPropagation());
    const encounterHost={
      context,host,root,floating,journal,inspectFile,minimize:floating.minimize,body:root.querySelector('.encounterRoot'),close,
      files,list:cardList,thumbnail:name=>safeName(name)?new URL('/thumbnail?type=avatar&file='+encodeURIComponent(name),host.location.href).href:'',
      async read({name},signal){
        const current=context();
        const entry=current.characters.find(c=>c?.avatar===name);
        if(!entry)throw Error('Card removed');
        let file=null;
        try{
          const response=await host.fetch('/characters/'+encodeURIComponent(name),{signal,redirect:'error'});
          if(response.ok){
            const blob=await response.blob();
            const rawHead=await blob.slice(0,24).arrayBuffer();
            if(rawHead.byteLength===24){
              const h=new DataView(rawHead);
              if(h.getUint32(0)===0x89504e47 && h.getUint32(4)===0x0d0a1a0a &&
                h.getUint32(16)*h.getUint32(20)<=16000000)file=blob;
            }
            if(entry.shallow || !entry.data || !('first_mes' in entry.data)){
              try{return {...await readCard(blob,signal,true),file};}catch{signal.throwIfAborted();}
            }
          }
        }catch{signal.throwIfAborted();}
        signal.throwIfAborted();
        if(entry.shallow){
          const response=await host.fetch('/api/characters/get',{method:'POST',signal,redirect:'error',
            headers:current.getRequestHeaders(),body:JSON.stringify({avatar_url:name})});
          if(!response.ok)throw Error('No metadata');
          const data=await response.json();
          if(data.avatar && data.avatar!==name)throw Error('Card mismatch');
          return {...normalizeCard(data),file};
        }
        return {...normalizeCard(entry),file};
      },
      async book(name){
        if(!safeName(name))return;
        const current=context();
        try{
          const names=current.getWorldInfoNames?.()??current.worldNames;
          if(!current.loadWorldInfo || (Array.isArray(names)&&names.length&&!names.includes(name)))return;
          const result=await current.loadWorldInfo(name);
          if(result?.entries && typeof result.entries==='object')return result;
        }catch{ /* Fall back to the embedded book. */ }
      }
    };
    reader=encounterHost;
    try{
      container.showModal();
      mountReader(encounterHost);
    }catch{
      close();say('酒果 · 界面初始化失败，请检查当前客户端是否支持弹窗。');
    }
  }
  function launch(){
    try{boot();}catch{close();say('酒果 · 当前宿主无法提供只读卡库。');}
  }
  function install(){
    if(doc.getElementById(id)||doc.getElementById(id+'-settings'))return;
    journal.start();
    const menu=doc.querySelector('#extensionsMenu');
    if(menu){
      button=doc.createElement('div');button.id=id;
      button.className='list-group-item flex-container flexGap5';
      button.innerHTML='<div class="fa-solid fa-compass"></div><span>酒果 · 刷卡</span>';
      button.addEventListener('click',launch);menu.append(button);
    }
    const settings=doc.querySelector('#extensions_settings, #extensions_settings2');
    if(settings){
      backup=doc.createElement('button');backup.type='button';backup.id=id+'-settings';
      backup.className='menu_button';backup.style.cssText='width:fit-content;white-space:nowrap';
      backup.textContent='酒果 · 打开刷卡';backup.addEventListener('click',launch);settings.append(backup);
    }
  }
  let observer,expiry;
  function stopWaiting(){
    observer?.disconnect();owner.clearTimeout(expiry);
  }
  function ready(){
    install();
    if(button||backup||doc.getElementById(id)||doc.getElementById(id+'-settings'))return;
    observer=new MutationObserver(()=>{
      if(doc.querySelector('#extensionsMenu,#extensions_settings,#extensions_settings2')){
        stopWaiting();install();
      }
    });
    observer.observe(doc.body,{childList:true,subtree:true});
    expiry=owner.setTimeout(stopWaiting,15000);
  }
  function uninstall(){
    stopWaiting();
    journal.stop();close();button?.remove();backup?.remove();
    button=backup=null;
    doc.removeEventListener('DOMContentLoaded',ready);
  }
  if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',ready,{once:true});
  else ready();
  owner.addEventListener('pagehide',uninstall);
  owner.addEventListener('pageshow',e=>{if(e.persisted)ready();});
  function mountReader(encounterHost){
    const plates=[];
    // Explicit, normalized inputs only. No host imports, DOM, storage or dispatch.
function check(ok, reason) {
  if (!ok) throw new Error(reason);
}
function fields(item, allowed) {
  check(item && Object.getPrototypeOf(item) === Object.prototype &&
    Object.keys(item).every(k => allowed.includes(k)), 'Unsupported fields');
}
function text(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 32768, 'Invalid text');
  return value;
}

function render(template, story, vars, initialize = false) {
  const residue = text(template).replace(/\{\{[^{}]*\}\}/g,'');
  check(!residue.includes('{{') && !residue.includes('}}'), 'Nested or unclosed macro');
  return template.replace(/\{\{([^{}]*)\}\}/g, (_, token) => {
    if (token === 'char') return text(story.name);
    if (token === 'user') return text(story.user);
    const [op, key, value, ...extra] = token.split('::');
    check(!extra.length && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key ?? ''), 'Unsupported macro');
    if (op === 'getvar' && value === undefined && Object.hasOwn(vars,key)) return vars[key];
    if (initialize && op === 'setvar' && value !== undefined) {
      vars[key] = text(value);
      return '';
    }
    throw new Error('Unsupported macro or missing variable');
  });
}

function start(story) {
  const vars = {};
  const greeting = render(story.greeting, story, vars, true).trim();
  return { vars, effects: {}, history: [{ role: 'assistant', content: text(greeting) }] };
}

function scan(story, state) {
  const depth = state.history.length;
  const corpus = state.history.slice(-2).map(m => m.content.toLowerCase());
  const entries = story.entries;
  check(Array.isArray(entries) && entries.length <= 256, 'Invalid world');
  const active = new Map(), seen = new Set(), effects = {};
  const candidates = [];
  for (const e of entries) {
    fields(e, ['id','key','content','only','sticky','cooldown','delay','order','position','constant',
      'secondary','logic','noRecurse','initialOnly','depth','atDepth','role']);
    check(!seen.has(text(e.id)), 'Duplicate entry');
    seen.add(e.id);
    check(['before','after','depth'].includes(e.position) && Number.isSafeInteger(e.order), 'Unsupported placement');
    if(e.position==='depth') check(Number.isSafeInteger(e.atDepth)&&e.atDepth>=0&&
      ['system','user','assistant'].includes(e.role),'Invalid depth');
    for (const n of [e.delay,e.sticky,e.cooldown]) {
      check(n === undefined || (Number.isSafeInteger(n) && n >= 0 && n <= 10000), 'Invalid timing');
    }
    check(!e.sticky || !e.cooldown, 'Combined timing unsupported');
    if (e.only !== undefined && text(e.only) !== story.card) continue;
    check(e.constant === undefined || typeof e.constant === 'boolean', 'Invalid constant');
    check(Array.isArray(e.key) && (e.constant || e.key.length), 'Invalid keys');
    const normalize = k => {
      check(!text(k).startsWith('/') && !k.includes('{{'), 'Unsupported key');
      return k.toLowerCase();
    };
    const keys=e.key.map(normalize), secondary=(e.secondary??[]).map(normalize);
    check([0,1,2,3].includes(e.logic??0),'Invalid secondary rule');
    const id = JSON.stringify(e.id);
    const until = state.effects[id] ?? 0;
    if (until > depth) effects[id] = until;
    if (depth < (e.delay ?? 0) || (e.cooldown && until > depth)) continue;
    candidates.push({e,id,keys,secondary,sticky:e.sticky && until > depth});
  }
  // Each entry can activate once, including cycles in the recursion graph.
  let added;
  do {
    added = false;
    const more=[];
    for (const {e,id,keys,secondary,sticky} of candidates) {
      if (active.has(e)) continue;
      if(e.initialOnly && corpus.length>Math.min(2,depth)) continue;
      const pool=e.depth===1?[corpus[Math.min(2,depth)-1],...corpus.slice(Math.min(2,depth))]:corpus;
      const match=k=>pool.some(s=>s.includes(k));
      if (!sticky && !e.constant){
        if(!keys.some(match)) continue;
        if(secondary.length){
          const all=secondary.every(match), any=secondary.some(match);
          if(![any,!all,!any,all][e.logic??0]) continue;
        }
      }
      const content = render(e.content,story,state.vars);
      active.set(e,content);
      if(!e.noRecurse) more.push(content.toLowerCase());
      if (!sticky && (e.sticky || e.cooldown)) effects[id] = depth + (e.sticky || e.cooldown);
    }
    corpus.push(...more);
    added=more.length>0;
  } while (added);
  const ordered = entries.filter(e => active.has(e)).sort((a,b) => a.order-b.order);
  const slot = p => ordered.filter(e => e.position === p).map(e => active.get(e)).join('\n');
  const inserts=ordered.filter(e=>e.position==='depth').sort((a,b)=>b.atDepth-a.atDepth)
    .map(e=>({at:Math.max(0,depth-e.atDepth),role:e.role,content:active.get(e)}));
  return {effects, ids:ordered.map(e=>e.id), before:slot('before'), after:slot('after'),inserts};
}

function trialParts(story, current, input) {
  const draft = structuredClone(current);
  draft.history.push({role:'user',content:text(input)});
  const world = scan(story,draft);
  draft.effects = world.effects;
  const slots = new Map([
    ['charDescription',render(story.description,story,draft.vars)],
    ['personaDescription',render(story.persona,story,draft.vars)],
    ['worldInfoBefore',world.before],['worldInfoAfter',world.after]
  ]);
  return {draft,world,slots};
}

function prepare(story,current,input){
  const {draft,world,slots}=trialParts(story,current,input);
  const messages = [], used = new Set();
  check(Array.isArray(story.preset) && story.preset.length <= 64,'Invalid preset');
  for (const part of story.preset) {
    if (typeof part !== 'string') {
      fields(part,['role','content']);
      check(part.role === 'system', 'Unsupported role');
      messages.push({role:part.role,content:render(part.content,story,draft.vars)});
      continue;
    }
    check(!used.has(part), 'Repeated slot');
    used.add(part);
    if (part === 'chatHistory') {
      for(let i=0;i<=draft.history.length;i++){
        for(const {at,role,content} of world.inserts) if(at===i)messages.push({role,content});
        if(i<draft.history.length)messages.push(draft.history[i]);
      }
    }
    else {
      check(slots.has(part), 'Unsupported slot');
      if (slots.get(part)) messages.push({role:'system',content:slots.get(part)});
    }
  }
  check(used.size === slots.size+1,'Missing slot');
  return {draft, messages:structuredClone(messages), ids:world.ids};
}



const keyOf = (card,opening) => JSON.stringify([text(card),text(opening)]);
const maxSessions = 20;
const maxTurns = 64;
const maxSnapshot = 4 * 1024 * 1024;

function createEngine({stories, revision, request, timeoutMs=10000, resume}) {
  text(revision);
  check(typeof request === 'function' && Number.isInteger(timeoutMs) &&
    timeoutMs > 0 && timeoutMs <= 120000, 'Invalid transport');
  const catalog = new Map(), sessions = new Map();
  const sizes = new Map();
  let total = 0;
  function row(key,state) {
    return [key,state.history.slice(1).map(m=>m.content)];
  }
  function commit(key,state) {
    const size = JSON.stringify(row(key,state)).length;
    const next = total - (sizes.get(key) ?? 0) + size;
    // Reserve space for selection, version, separators and revision.
    check(next <= maxSnapshot - 65536, 'Snapshot limit');
    sessions.set(key,state);
    sizes.set(key,size);
    total=next;
  }
  check(revision.length<=256,'Revision too long');
  for (const story of structuredClone(stories)) {
    fields(story,['card','opening','name','user','description','persona','greeting','entries','preset']);
    const key = keyOf(story.card, story.opening);
    check(key.length<=2048,'Key too long');
    check(!catalog.has(key),'Duplicate story');
    catalog.set(key,story);
  }
  let selected=null, pending=null, closed=false;
  function ready() { check(!closed, 'Closed'); }
  function view() {
    ready();
    const story = catalog.get(selected);
    if (!story) return null;
    return structuredClone({card:story.card, opening:story.opening, name:story.name,
      busy:!!pending, state:sessions.get(selected) ?? null, greeting:story.greeting});
  }
  function cancel(reason='cancelled') {
    const old=pending;
    if (!old) return;
    pending=null;
    clearTimeout(old.timer);
    old.finish({status:reason});
    old.controller.abort();
  }
  function select(card,opening) {
    ready();
    const key=keyOf(card,opening);
    check(catalog.has(key),'Unknown story');
    selected=key;
    cancel();
    return view();
  }
  async function send(input) {
    ready();
    const key=selected, story=catalog.get(key);
    check(story,'Select a story');
    check(!pending,'Busy');
    check(sessions.has(key) || sessions.size < maxSessions,'Session limit');
    const current=sessions.get(key) ?? start(story);
    check(current.history.length < 1+maxTurns*2,'Turn limit');
    const {draft,messages,ids}=prepare(story,current,input);
    const controller=new AbortController();
    const task={controller};
    const stopped=new Promise(resolve=>{ task.finish=resolve; });
    pending=task;
    task.timer=setTimeout(()=>{ if(pending===task) cancel('timeout'); },timeoutMs);
    try {
      const call=Promise.resolve().then(async()=>{
        if(controller.signal.aborted) return {status:'cancelled'};
        const reply=await request({messages,signal:controller.signal});
        return {status:'ok',reply};
      });
      const result=await Promise.race([stopped,call]);
      if (result.status!=='ok') return result;
      if (pending!==task || closed || key!==selected) return {status:'cancelled'};
      draft.history.push({role:'assistant',content:text(result.reply)});
      commit(key,draft);
      return {...result,ids};
    } catch(error) {
      if(controller.signal.aborted) return {status:'cancelled'};
      throw error;
    } finally {
      clearTimeout(task.timer);
      if (pending===task) pending=null;
    }
  }
  function checkpoint() {
    ready();
    // Only durable facts; rederive variables and timers from accepted turns.
    const rows=Array.from(sessions,([key,state])=>row(key,state));
    const data=JSON.stringify({version:1,revision,selected,rows});
    check(data.length<=maxSnapshot,'Snapshot too large');
    return data;
  }
  if (resume!==undefined) {
    check(typeof resume==='string' && resume.length<=maxSnapshot,'Invalid snapshot');
    const saved=JSON.parse(resume);
    fields(saved,['version','revision','selected','rows']);
    check(saved.version===1 && saved.revision===revision &&
      (saved.selected===null || catalog.has(saved.selected)) &&
      Array.isArray(saved.rows) && saved.rows.length<=maxSessions,'Incompatible snapshot');
    for(const row of saved.rows) {
      check(Array.isArray(row) && row.length===2,'Malformed session');
      const [key,turns]=row;
      check(catalog.has(key) && !sessions.has(key) && Array.isArray(turns) &&
        turns.length && turns.length%2===0 && turns.length<=maxTurns*2,'Invalid session');
      const story=catalog.get(key);
      let state=start(story);
      for(let i=0;i<turns.length;i+=2) {
        state=prepare(story,state,turns[i]).draft;
        state.history.push({role:'assistant',content:text(turns[i+1])});
      }
      commit(key,state);
    }
    selected=saved.selected;
  }
  return {
    select,view,send,checkpoint,cancel:()=>cancel(),
    stats:()=>({sessions:sessions.size,busy:!!pending,closed}),
    forget(){
      ready();
      total-=sizes.get(selected) ?? 0;
      sizes.delete(selected);
      sessions.delete(selected);
      cancel();
    },
    close(){
      closed=true; selected=null; catalog.clear(); sessions.clear();
      sizes.clear(); total=0; cancel();
    }
  };
}

// All material is fictional. Responses are canned branches, never model output.
const scenes = [
  ['灯塔','陆汀','十年后的来电','十年前失踪的守塔人。','涨潮时，废弃值班室里的电话响了。\n\n“先别挂。你去窗边看看，灯塔还亮着吗？”\n\n你认出了陆汀的声音。电话旁还贴着十年前那张寻人启事，照片上的他穿着守塔人的制服。','亮','对岸也能看见灯。','“那你别回头。灯底下站着的那个，不是我。”','“听得见就好。我只有一枚硬币，咱们长话短说。”'],
  ['灯塔','陆汀','婚礼前夜','替你掌舵的旧相识。','“去哪个岛？”\n\n陆汀解开缆绳，把你那双拎在手里的婚鞋接了过去。\n\n“想好了再答。你爸刚给我打过电话，说谁敢带你走，他就打断谁的腿。”','怕','船长怕疼。','“怕。所以你往里坐点，我打算开快些。”','“行。先说好，船票不收钱，得拿你那块喜糖换。”'],
  ['邮局','闻遥','退回的情书','替人保管秘密的邮差。','那封没贴邮票的情书，在抽屉里躺了整整七年。\n\n闻遥却拿着它敲开了你的门。\n\n“收件人搬家了。”他指着信封上自己的名字，“麻烦你，当面念一遍。”','念','信封背面也有字。','“等一下。先念背面那行小字。我想知道，你说的永远，到哪一天算数？”','“那我先念我的吧。”他从口袋里又掏出一封。'],
  ['末班车','江迟','最后一站','总在终点站等车的人。','司机熄了火，车里只剩你和最后一排的江迟。\n\n他往旁边挪了一个座位。\n\n“你也发现了？这辆车，每次开到这里，窗外都会下同一场雪。”','雪','雪中留有脚印。','“你看那两行脚印。我们上一次下车，走到一半就跑回来了。”','“这趟我数过了，是第九次。前八次，都是你先跟我说话。”']
];
const stories=scenes.map(([card,name,opening,description,greeting,key,content])=>({
  card,name,opening,description,user:'旅人',persona:'独自抵达海岸的旅人。',greeting,
  preset:[{role:'system',content:'以{{char}}的身份回应{{user}}。'},'worldInfoBefore','charDescription','personaDescription','worldInfoAfter','chatHistory'],
  entries:[{id:'hint',order:10,position:'after',key:[key],content,sticky:3}]
}));
function mock({messages,signal}) {
  const scene=scenes.find(s=>messages.some(m=>m.role==='assistant' && m.content===s[4]));
  if(!scene) throw Error('Unknown sample');
  const count=messages.filter(m=>m.role==='user').length;
  const hit=messages.some(m=>m.role==='system' && m.content===scene[6]);
  const reply=count===1 ? scene[hit?7:8] : count===2 ?
    '“你说的那句「'+Array.from(messages.at(-1).content).slice(0,18).join('')+'」，我会记住的。”' :
    '（这段离线样例只写了两轮对白。）';
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve(reply);},750);
    function abort(){ clearTimeout(timer);reject(Error('Cancelled')); }
    if(signal.aborted) abort();
    else signal.addEventListener('abort',abort,{once:true});
  });
}

// Read declarative comments only. No script evaluation or host setters.
const controls=/<!---?\s*(lore|exclude)\s*[:：]\s*([0-9０-９,，、;；\s]+?)\s*-?-->/gi;
function numericId(value){
  if(!['number','string'].includes(typeof value)||!/^\d+$/.test(value))return null;
  return Number.isSafeInteger(+value)?String(+value):null;
}
function greetingRules(openings,slot){
  const managed=new Set(),include=new Set(),exclude=new Set();
  for(const opening of openings){
    for(const [,kind,values] of opening.body.matchAll(controls)){
      const lore=kind.toLowerCase()==='lore';
      for(const digits of values.normalize('NFKC').match(/\d+/g)??[]){
        const id=numericId(digits);
        if(id===null)continue;
        if(lore)managed.add(id);
        if(opening.slot===slot)(lore?include:exclude).add(id);
      }
    }
  }
  return {managed,include,exclude,active:!!(managed.size||exclude.size)};
}
function hasBook(book){
  return !!book?.entries&&typeof book.entries==='object'&&Object.keys(book.entries).length>0;
}
function bookRows(book){
  const indexed=Array.isArray(book.entries);
  return Object.entries(book.entries).flatMap(([key,e])=>{
    if(!e||typeof e!=='object')return [];
    const ids=[e.id,e.uid].filter(v=>v!=null).map(numericId);
    const explicit=ids.length?ids.every(v=>v===ids[0])?ids[0]:null:indexed?null:numericId(key);
    return [{key,entry:e,uid:explicit,converted:explicit??(!ids.length&&indexed?numericId(key):null)}];
  });
}
function uniqueIndex(rows,field){
  const map=new Map();
  for(const row of rows){
    const id=row[field];
    if(id!==null)map.set(id,map.has(id)?null:row);
  }
  return map;
}
const plainContent=e=>typeof e.content==='string'?e.content.replace(/\r\n?/g,'\n'):'';
function resolveLore(card,slot,linked,manual=new Map()){
  const embedded=card.trial?.book,link=card.trial?.link;
  const internal=hasBook(embedded);
  const book=internal?embedded:linked;
  if(!hasBook(book))return {rows:[],internal:false,warning:''};
  const rules=greetingRules(card.openings,slot);
  const rows=bookRows(book);
  const primary=internal&&link;
  const source=rules.active&&primary&&hasBook(linked)?uniqueIndex(bookRows(linked),'converted'):null;
  const field=source?'converted':'uid';
  const byId=uniqueIndex(rows,field);
  const matched=new Set();
  for(const id of new Set([...rules.managed,...rules.exclude])){
    const row=byId.get(id);
    if(!row)continue;
    if(primary){
      const original=source?.get(id)?.entry;
      // An array index alone is never evidence of identity across books.
      if(!original||!plainContent(original)||plainContent(original)!==plainContent(row.entry)||
        (embedded.name&&embedded.name!==link)||
        (linked.name&&linked.name!==link)||
        (linked.originalData?.name&&linked.originalData.name!==embedded.name))continue;
    }
    matched.add(id);
  }
  const warning=matched.size<new Set([...rules.managed,...rules.exclude]).size?
    '部分 UID 无法确认与主世界书的对应关系，已保留原状态，可手动调整。':'';
  for(const row of rows){
    const e=row.entry,id=row[field];
    row.original=e.enabled!==false&&!e.disable;
    row.auto=row.original;
    if(matched.has(id)){
      if(rules.managed.has(id))row.auto=rules.include.has(id);
      if(rules.exclude.has(id))row.auto=false;
    }
    row.token=JSON.stringify([row.key,row.uid]);
    row.changed=manual.has(row.token);
    row.enabled=manual.get(row.token)??row.auto;
  }
  return {internal,warning,rows,name:book.name||link||'未命名世界书',
    book:{...book,entries:rows.map(r=>({...r.entry,enabled:r.enabled,disable:!r.enabled}))}};
}

// Assemble text locally. No host macro calls, script execution or shared variables.
const coreSlots=['worldInfoBefore','charDescription','worldInfoAfter','personaDescription','chatHistory'];
const promptRoles=['system','user','assistant'];
function samplingOptions(p={}){
  const values={};
  for(const [key,alias] of Object.entries({temperature:'temp_openai',top_p:'top_p_openai',top_k:'top_k_openai',
    presence_penalty:'pres_pen_openai',frequency_penalty:'freq_pen_openai',min_p:'min_p_openai',top_a:'top_a_openai',repetition_penalty:'repetition_penalty_openai'})){
    const n=p?.[key]??p?.[alias];
    if(Number.isFinite(n))values[key]=n;
  }
  if(['min','low','medium','high','max'].includes(p?.reasoning_effort))values.reasoning_effort=p.reasoning_effort;
  if(typeof p?.show_thoughts==='boolean')values.include_reasoning=p.show_thoughts;
  return values;
}

function presetText(source,ctx,label){
  const {values,vars,warn}=ctx;
  if(typeof source!=='string')return '';
  if(/<%|<script\b/i.test(source)){warn(label+' · 脚本模板未执行，已跳过');return '';}
  // Parse the template itself, never evaluate syntax introduced by a name or history.
  function expand(original,token){
    const [op,key,...rest]=token.trim().split('::'),cmd=op.trim().toLowerCase();
    if(cmd==='trim'||cmd==='noop'||cmd.startsWith('//'))return '';
    let result;
    const store=cmd.endsWith('globalvar')?ctx.globals:vars;
    if(Object.hasOwn(values,cmd))result=String(values[cmd]??'');
    else if((cmd==='setvar'||cmd==='setglobalvar')&&key?.trim()&&rest.length){
      store.set(key.trim(),rest.join('::'));return '';
    }else if((cmd==='getvar'||cmd==='getglobalvar')&&key?.trim()){
      if(!store.has(key.trim()))warn(label+' · 未定义的试吃变量 '+key.trim().slice(0,60));
      result=store.get(key.trim())??'';
    }else{
      warn(label+' · 未展开 '+cmd.slice(0,40)+'，保留原标记');
      return original;
    }
    ctx.expanded+=result.length;
    if(ctx.expanded>2000000)throw Error('preset-size');
    return result;
  }
  const stack=[''];
  let start=0;
  for(const hit of source.matchAll(/\{\{|\}\}/g)){
    stack[stack.length-1]+=source.slice(start,hit.index);
    start=hit.index+2;
    if(hit[0]==='{{'){
      if(stack.length>32)throw Error('preset-size');
      stack.push('');
    }else if(stack.length>1){
      const token=stack.pop();
      stack[stack.length-1]+=expand('{{'+token+'}}',token);
    }else stack[0]+='}}';
  }
  if(stack.length>1)warn(label+' · 宏未闭合');
  return stack.join('{{')+source.slice(start);
}

function composePreset(preset,story,history,world,slots,type,data){
  const prompts=Array.isArray(preset?.prompts)?preset.prompts:[];
  const orders=Array.isArray(preset?.prompt_order)?preset.prompt_order:[];
  const order=orders.find(o=>String(o?.character_id)==='100001')?.order
    ??orders.find(o=>String(o?.character_id)==='100000')?.order
    ??orders.find(o=>o?.character_id==null)?.order;
  const warnings=new Set(),warn=s=>warnings.add(s);
  const audit={enabled:0,used:0,skipped:0,rows:[],warnings:[]};
  const definitions=new Map(prompts.filter(Boolean).map(p=>[p.identifier,p]));
  const plan=Array.isArray(order)?order:orders.length?[]:prompts;
  if(orders.length&&!Array.isArray(order))warn('没有通用条目顺序，使用基础模板');
  const known=new Set(plan.map(e=>e?.identifier));
  const pieces=[],depth=[],messages=[];
  const values={char:story.name,user:story.user,persona:story.persona,description:story.description,
    lastmessage:history.at(-1).content,lastusermessage:history.at(-1).content,
    lastcharmessage:history.at(-2)?.content??'',lastmessageid:String(history.length-1),newline:'\n',space:' '};
  const ctx={values,vars:new Map(),globals:new Map(),expanded:0,warn};
  if(known.has('charPersonality')||known.has('scenario')){
    const fields=[['charDescription',data.description],['charPersonality',data.personality],['scenario',data.scenario]];
    if(fields.some(([,s])=>typeof s==='string')){
      const main=[];
      for(const [id,source] of fields){
        const text=known.has(id)&&!plan.some(e=>e?.identifier===id&&e.enabled!==false)?'':presetText(source,ctx,id);
        if(id==='charDescription'||!known.has(id))main.push(text);
        else slots.set(id,text);
      }
      slots.set('charDescription',main.filter(Boolean).join('\n'));
      values.description=slots.get('charDescription');values.personality=slots.get('charPersonality')??'';
      values.scenario=slots.get('scenario')??'';
    }
  }
  if(plan.some(e=>e?.identifier==='dialogueExamples'&&e.enabled!==false))slots.set('dialogueExamples',presetText(data.examples,ctx,'对话示例'));
  const used=new Set();
  for(const entry of plan){
    if(!entry||entry.enabled===false)continue;
    const id=entry.identifier,p=plan===prompts?entry:definitions.get(id);
    const label=String(p?.name||id||'未命名条目').slice(0,100);
    audit.enabled++;
    const skip=(reason,limited=true)=>{
      audit.skipped++;audit.rows.push(label+' · '+reason);
      if(limited)warn(label+' · '+reason);
    };
    if(Array.isArray(p?.injection_trigger)&&p.injection_trigger.length&&!p.injection_trigger.includes(type)){
      skip('本次生成类型不匹配',false);continue;
    }
    const slot=slots.has(id)||id==='chatHistory';
    if(slot&&used.has(id)){skip('重复占位');continue;}
    if(!slot&&(!p||p.marker)){skip(!p?'缺少条目定义':'暂不支持此占位');continue;}
    if(slot)used.add(id);
    if(id==='chatHistory'){pieces.push(id);audit.used++;audit.rows.push(label+' · 对话');continue;}
    const role=p?.role||'system';
    if(!promptRoles.includes(role)){skip('未知消息身份');continue;}
    const content=slot?slots.get(id):presetText(p.content,ctx,label);
    if(!content?.trim()){
      skip(slot?'本轮无内容':'无正文或仅设置变量',false);continue;
    }
    const item={role,content};
    let note=role;
    if(Number(p?.injection_position)===1){
      const d=Number(p.injection_depth??4),priority=Number(p.injection_order??100);
      if(!Number.isSafeInteger(d)||d<0||!Number.isFinite(priority)){skip('深度或优先级无效');continue;}
      depth.push({...item,d,priority});
      note+=' · 深度 '+d;
    }else pieces.push(item);
    audit.used++;audit.rows.push(label+' · '+note);
  }
  // Sparse presets still need the basic character and dialogue inputs.
  for(const id of coreSlots){
    if(used.has(id))continue;
    if(known.has(id)&&id!=='chatHistory')continue;
    if(known.has(id))warn('对话已关闭，试吃仍需附带本段对话');
    const pos=pieces.indexOf('chatHistory');
    if(id==='chatHistory')pieces.push(id);
    else if(slots.get(id))pieces.splice(pos<0?pieces.length:pos,0,{role:'system',content:slots.get(id)});
  }
  for(const entry of world.inserts)depth.push({d:history.length-entry.at,priority:100,role:entry.role,content:entry.content});
  depth.sort((a,b)=>b.d-a.d||a.priority-b.priority||promptRoles.indexOf(b.role)-promptRoles.indexOf(a.role));
  let cursor=0;
  for(const piece of pieces){
    if(piece!=='chatHistory'){messages.push(piece);continue;}
    for(let i=0;i<=history.length;i++){
      while(cursor<depth.length&&depth[cursor].d>=history.length-i){
        const {role,content}=depth[cursor++];messages.push({role,content});
      }
      if(history[i])messages.push(history[i]);
    }
  }
  audit.warnings=[...warnings];
  return {messages,audit};
}





function selectBook(card,files){
  const link=card.trial?.link;
  if(typeof link!=='string'||!link.trim())return;
  return Array.from(files).find(f=>f.name===link+'.json');
}
function simple(value,name,user){
  if(typeof value!=='string'||value.length>32000||/<%|\{\{(?!char\}\}|user\}\})|@@|<script/i.test(value))return '';
  return preview(value,name,user).value;
}
function firstTurn(card,slot,input,external,config={}){
  const user=config.person?.name||'你';
  const raw=card.openings.find(o=>o.slot===slot)?.body;
  const greeting=preview(raw,card.name,user);
  if(!greeting.value)throw Error('opening');
  const data=card.trial??{};
  const lore=config.lore??resolveLore(external?{...card,trial:{...data,book:undefined}}:card,slot,external);
  const book=lore.book;
  const pool=book?.entries;
  const list=pool && typeof pool==='object'?Object.values(pool):[];
  const entries=[];
  let skipped=0, remaining=120000;
  for(const [i,e] of list.entries()){
    if(!e || e.disable || e.enabled===false)continue;
    const x=e.extensions??{};
    const position=x.position??e.position;
    const atDepth=x.depth??e.depth??4;
    const role=['system','user','assistant'][x.role??e.role??0];
    const filter=e.characterFilter??x.character_filter;
    const key=e.constant?[]:(e.keys??e.key);
    const secondary=e.selective?(e.secondary_keys??e.keysecondary??[]):[];
    const logic=x.selectiveLogic??e.selectiveLogic??0;
    const delay=x.delay??e.delay??0;
    const depth=x.scan_depth??e.scanDepth??2;
    const usable=a=>Array.isArray(a)&&a.length<=64&&a.every(k=>typeof k==='string'&&k.trim()&&k.length<512&&!/^\s*\/|\{\{/.test(k));
    const content=simple(e.content,card.name,user);
    if(!content || entries.length>=256 || content.length>remaining ||
       ![0,1,4,'before_char','after_char',undefined].includes(position) ||
       (position===4 && (!Number.isSafeInteger(atDepth)||atDepth<0||!role)) ||
       !usable(key)||!usable(secondary)||(!key.length&&!e.constant)||![0,1,2,3].includes(logic)||
       !Number.isSafeInteger(delay)||delay<0||delay>10000||!Number.isInteger(depth)||depth<1||
       x.group||e.group||filter?.names?.length||filter?.tags?.length||filter?.length||e.vectorized||x.vectorized||
       (x.probability??e.probability??100)!==100||x.case_sensitive||e.caseSensitive||
       x.match_whole_words||e.matchWholeWords||x.delay_until_recursion||e.delayUntilRecursion||
       (x.triggers??e.triggers)?.length||Object.entries({...x,...e}).some(([k,v])=>/^match(?:_|[A-Z])/.test(k)&&v===true)){
      skipped++;continue;
    }
    remaining-=content.length;
    entries.push({id:String(i),content,key,secondary,logic,delay,depth:Math.min(2,depth),
      order:Number.isSafeInteger(e.insertion_order??e.order)?e.insertion_order??e.order:100,
      constant:!!e.constant,atDepth,role,position:position===4?'depth':position===0||position==='before_char'?'before':'after',
      initialOnly:!!(x.exclude_recursion??e.excludeRecursion),
      noRecurse:!!(x.prevent_recursion??e.preventRecursion)});
  }
  const description=simple(data.profile,card.name,user);
  const story={name:card.name,user,description:description||card.name||'角色',persona:simple(config.person?.body,card.name,user)||user,
    greeting:greeting.value,entries};
  const state=start(story);
  if(config.history?.length)state.history.push(...config.history.map(({role,content})=>({role,content})));
  const {draft,world,slots}=trialParts(story,state,input);
  const ids=world.ids;
  const {messages,audit}=composePreset(config.preset,story,draft.history,world,slots,config.roll?'swipe':'normal',data);
  const request={connection:config.connection,model:config.connection?.model,messages};
  Object.assign(request,samplingOptions(config.preset));
  const limit=Number(Object.hasOwn(config,"limit")?config.limit:config.preset?.openai_max_tokens??config.preset?.max_tokens);
  request.max_tokens=Number.isSafeInteger(limit)&&limit>0?limit:undefined;
  const ceiling=Math.min(...[config.connection?.maxOutput,config.connection?.contextWindow].map(Number).filter(n=>Number.isSafeInteger(n)&&n>0));
  if(Number.isSafeInteger(ceiling)&&ceiling>0&&request.max_tokens>ceiling)request.max_tokens=ceiling;
  return {messages,request,summary:{audit,user,api:config.connection?.name,preset:config.presetName,
    model:request.model,temperature:request.temperature,systemCount:messages.filter(m=>m.role==='system').length,hits:ids.length,skipped,warning:lore.warning,source:book?(lore.internal?'内嵌书':'关联书'):data.link?'未选关联书':'无内嵌书',
    limited:!!audit.warnings.length||!!skipped||!description||greeting.limited}};
}







const identity=(value,file)=>stable(value.uid)?'i:'+value.uid:'f:'+file.name;
// One file per visit, only opaque indices retained in the navigation stack.
function libraryFeed(files,publish,random=Math.random,host=null){
  const deck=Array.from(files).filter(file=>/\.png$/i.test(file.name));
  if(!deck.length&&!host) throw Error('No PNG');
  for(let i=deck.length-1;i>0;i--){
    const j=Math.floor(random()*(i+1));
    [deck[i],deck[j]]=[deck[j],deck[i]];
  }
  const trail=[],nextSlot=new Map(),notes=new Map(),lastSeen=new Map();
  const known=new Map(deck.map((f,id)=>[f.name,id]));
  let activeIds=deck.map((_,id)=>id),activeSet=new Set(activeIds),lastRandom;
  function refresh(){
    if(!host?.list)return;
    const present=new Set(),added=[];
    for(const file of host.list()){
      if(!/\.png$/i.test(file.name)||present.has(file.name))continue;
      present.add(file.name);
      let id=known.get(file.name);
      if(id===undefined||(stable(deck[id].uid)&&stable(file.uid)&&stable(deck[id].uid)!==stable(file.uid))){
        id=deck.length;deck.push(file);known.set(file.name,id);
      }else deck[id]=file;
      if(!activeSet.has(id))added.push(id);
    }
    activeIds=activeIds.filter(id=>present.has(deck[id].name)&&known.get(deck[id].name)===id);
    for(let i=added.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[added[i],added[j]]=[added[j],added[i]];}
    activeIds.push(...added);activeSet=new Set(activeIds);
  }
  const keyFor=(id,o)=>id+':'+(o?.slot??-1)+(host?':'+(o?.ref??''):'');
  const hasBack=()=>trail.slice(0,cursor).some(item=>activeSet.has(item.id));
  function catalog(query=''){
    refresh();
    const norm=v=>String(v??'').normalize('NFKC').toLocaleLowerCase();
    const words=norm(query).trim().split(/\s+/).filter(Boolean);
    return activeIds.map(id=>({id,filename:deck[id].name,title:deck[id].title||deck[id].name.replace(/\.png$/i,''),character:deck[id].character||''}))
      .filter(row=>words.every(q=>norm([row.title,row.character,row.filename].join(' ')).includes(q)));
  }
  let cursor=-1, task, card, closed=false,books=[];
  const overrides=new Map();
  let pending,linked=null,revision=0;
  function invalidate(){revision++;pending=null;linked=null;}
  function active(){
    if(!card||closed)return;
    const item=trail[cursor],opening=card.openings[item.index]??{slot:-1};
    const key=JSON.stringify([item.id,opening.slot,opening.ref,card.trial?.book?.name,card.trial?.link]);
    return {target:card,opening,key,stamp:revision};
  }
  async function loadPrimary(target){
    const file=selectBook(target,books);
    if(file?.size>16*1024*1024)throw Error('size');
    if(!file)return target.trial?.link?host?.book(target.trial.link):undefined;
    const result=JSON.parse(await file.text());
    if(!result?.entries||typeof result.entries!=='object')throw Error('book');
    return result;
  }
  async function readLore(snapshot){
    if(!snapshot)return;
    const {target,opening,key,stamp}=snapshot;
    const embedded=hasBook(target.trial?.book);
    let source;
    if(!embedded||target.trial?.link&&greetingRules(target.openings,opening.slot).active){
      try{const work=pending??=loadPrimary(target);source=await work;if(work===pending)linked=source;}
      catch(e){if(stamp===revision)pending=null;if(!embedded)throw e;}
    }
    if(closed||stamp!==revision)return;
    const plan=resolveLore(target,opening.slot,source,overrides.get(key));
    function change(token,value){
      if(closed||stamp!==revision||!plan.internal)return false;
      if(token===undefined)overrides.delete(key);
      else{
        const row=plan.rows.find(r=>r.token===token);
        if(!row||typeof value!=='boolean')return false;
        const edits=overrides.get(key)??new Map();
        if(value===row.auto)edits.delete(token);else edits.set(token,value);
        if(edits.size)overrides.set(key,edits);else overrides.delete(key);
      }
      return true;
    }
    return {...plan,change};
  }
  function display(){
    const item=trail[cursor];
    const opening=card.openings[item.index];
    const key=keyFor(item.id,opening);
    if(opening)lastSeen.set(item.id,key);
    const {value,limited}=preview(opening?.body,card.name);
    publish({raw:opening?.body,rules:card.rules,profile:card.trial?.profile,ref:opening?.ref,cardKey:identity(card,deck[item.id]),filename:deck[item.id].name,file:host?card.file:(card.image?deck[item.id]:null), name:card.name || '未命名角色',
      id:item.id,number:Math.max(1,activeIds.indexOf(item.id)+1),total:activeIds.length,canBack:hasBack(),
      count:card.openings.length,index:item.index,slot:opening?.slot,key,
      body:value || (opening?'此开场依赖特殊格式，暂时无法预览。':'没有可读取的开场白。'),
      limited,draft:notes.get(key)??''});
  }
  async function move(delta,side=0,target=null){
    if(closed) return;
    if(side){
      if(!card || card.openings.length<2) return;
      const item=trail[cursor],size=card.openings.length;
      revision++;
      item.index=(item.index+side+size)%size;
      if(item.ref)item.ref=card.openings[item.index].ref;
      nextSlot.set(item.id,(item.index+1)%size);
      display();
      return;
    }
    refresh();
    if(target){
      if(!activeSet.has(target.id))return false;
      trail.splice(cursor+1);trail.push(target);cursor=trail.length-1;
    }else if(delta<0){
      let at=cursor-1;while(at>=0&&!activeSet.has(trail[at].id))at--;
      if(at<0)return;cursor=at;
    }else if(delta>0){
      let at=cursor+1;while(at<trail.length&&!activeSet.has(trail[at].id))at++;
      if(at<trail.length)cursor=at;
      else{
        if(!activeIds.length){invalidate();task?.abort();card=null;publish({name:'卡库暂时为空',total:0,number:0,canBack:false,count:0});return;}
        let pos=(activeIds.indexOf(lastRandom)+1)%activeIds.length;
        if(activeIds.length>1&&activeIds[pos]===trail[cursor]?.id)pos=(pos+1)%activeIds.length;
        const id=activeIds[pos];lastRandom=id;
        trail.splice(cursor+1);trail.push({id});cursor=trail.length-1;
      }
    }else return;
    if(trail.length>256){trail.shift();cursor--;}
    const item=trail[cursor];
    invalidate();task?.abort();
    card=null;
    const controller=task=new AbortController();
    publish({loading:true,canBack:hasBack()});
    try{
      const value=host?await host.read(deck[item.id],controller.signal):await readCard(deck[item.id],controller.signal,true);
      if(controller.signal.aborted) return;
      if(value.openings.length){
        // Hash unmodified text before preview and rendering.
        for(const o of value.openings){
          o.ref=await openingRef(o).catch(()=>'');
          if(controller.signal.aborted)return;
        }
      }
      card=value;
    }catch{
      if(controller.signal.aborted) return;
      card={name:'无法读取这张卡',openings:[],image:false};
    }
    if(item.check){
      const check=item.check;delete item.check;
      if(!card.trial||check!==identity(card,deck[item.id])){
        item.invalid=true;card={name:'内容已变化',openings:[],image:false};display();return false;
      }
    }
    if(item.ref){
      item.invalid=false;
      const hits=card.openings.filter(o=>o.ref===item.ref);
      if(hits.length!==1||identity(card,deck[item.id])!==item.cardKey){
        item.invalid=true;
        card={name:'收藏已失效',openings:[],image:false};
      }else item.index=card.openings.indexOf(hits[0]);
    }
    const size=card.openings.length;
    if(size&&item.search){
      const seen=lastSeen.get(item.id),preferred=item.preferred??[];
      const choices=[...(preferred.includes(seen)?[seen]:[]),...preferred,seen].filter(Boolean);
      for(const key of choices){const at=card.openings.findIndex(o=>keyFor(item.id,o)===key);if(at>=0){item.index=at;break;}}
      delete item.search;delete item.preferred;
    }
    if(size && (item.index===undefined || item.index>=size)){
      item.index=(nextSlot.get(item.id)??Math.floor(random()*size))%size;
      nextSlot.set(item.id,(item.index+1)%size);
    }
    display();return !item.invalid;
  }
  return {move,catalog,exact(id,target,preferred){return move(1,0,{id,ref:target.ref,cardKey:target.cardKey,check:target.cardKey,search:!target.ref,preferred});},select(id,preferred=[]){return move(1,0,{id,search:true,preferred});},locate(entry){
    refresh();
    const matches=activeIds.filter(id=>{const f=deck[id];return entry.cardKey.startsWith('i:')&&stable(f.uid)?
      'i:'+f.uid===entry.cardKey:f.name===entry.filename;});
    if(matches.length!==1)return false;
    return move(1,0,{id:matches[0],ref:entry.ref,cardKey:entry.cardKey});
  },jump(id,index){return move(1,0,{id,index});},
    books(files){invalidate();books=Array.from(files);},
    async lore(){
      const snapshot=active();
      if(!snapshot||!hasBook(snapshot.target.trial?.book))return null;
      return readLore(snapshot);
    },
    async taste(input,config,full=false){
      const snapshot=active();
      if(!snapshot||snapshot.opening.slot<0)throw Error('opening');
      const lore=await readLore(snapshot);
      if(!lore||snapshot.stamp!==revision||closed)return;
      const turn=firstTurn(snapshot.target,snapshot.opening.slot,input,undefined,{...config,lore});
      return full?turn:turn.summary;
    },write(key,value){
    if(closed) return;
    if(!value) notes.delete(key);
    else notes.set(key,value.slice(0,500));
  },stats(){return {notes,overrides,card,linked};},
  clearLinked(){pending=null;linked=null;},
  clearSessions(){notes.clear();overrides.clear();},
  close(){
    closed=true;invalidate();overrides.clear();task?.abort();card=null;books=[];deck.length=0;trail.length=0;
    notes.clear();nextSlot.clear();lastSeen.clear();known.clear();activeIds=[];activeSet.clear();
  }};
}





const hosted=typeof encounterHost!=='undefined'?encounterHost:null;
const $=id=>(hosted?.root??document).getElementById(id);
const options={stories,request:mock,revision:'coast-1'};
let engine=createEngine(options);
const cards=[...new Set(stories.map(s=>s.card))];
const lines=cards.map(card=>stories.filter(s=>s.card===card));
const choices=cards.map(()=>0), drafts=new Map();
let index=0, epoch=0, swipeSequence=0;
const current=()=>lines[index][choices[index]];
let library,localKey,imageUrl,activeFile;
function releaseImage(){
  $('portrait').removeAttribute('src');
  $('art').removeAttribute('src');
  if(imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl=null;activeFile=null;
  delete $('art').dataset.plate;
}
function showLocal(item){
  if(hosted){rememberView();releaseDecorations();cancelLive('已切换故事');}
  epoch++;
  reportText='';localKey=item.key;
  $('back').disabled=!item.canBack;
  $('art').alt='';
  if(!item.file || item.file!==activeFile){
    releaseImage();
    if(item.file){
      activeFile=item.file;
      imageUrl=URL.createObjectURL(item.file);
      $('art').src=imageUrl;
    }
  }
  $('title').textContent=item.loading?'读取中…':item.name;
  $('counter').textContent=item.loading?'':item.total?item.number+' / '+item.total:'';
  $('person').textContent=item.loading?'':'角色';
  $('line').textContent=item.count?'开场 '+(item.index+1)+' / '+item.count+(item.count>1?' →':''):'';
  $('line').disabled=!(item.count>1);
  $('line').title=item.slot===undefined?'':item.slot===0?'主开场':'备选 '+item.slot;
  $('log').textContent=item.body??'';
  $('log').scrollTop=0;
  $('reply').value=item.draft??'';
  $('reply').disabled=!item.count;
  $('reply').placeholder='试写第一句，不会发送…';
  $('send').disabled=!item.count;
  $('send').textContent='试算';
  $('hint').textContent=storageProblem?'本地存储不可用 · 不发送':'仅在本页试算首轮 · 不发送';
  $('info').textContent=item.loading?'':item.limited?'纯文节选 · 划图换卡':'划图换卡 · 左右换开场';
  updateScroll();
  syncSkin(item);
  if(hosted){refreshLive(false);restoreView();checkBudget();}
}
function exitLocal(){
  if(hosted)return hosted.close();
  resetReading();
  clearLocalMarks();
  library.close();library=null;localKey=null;
  releaseImage();
  document.body.classList.remove('library');
  $('mode').textContent='离线试刷 · 模拟回复';
  reportText='';$('hint').textContent='刷新即清空 · 每段两轮样例';
  $('restore').hidden=false;
  $('books').hidden=true;
  $('back').disabled=false;
  $('line').title='';
  $('pick').textContent='选本地卡';
  draw();
}
$('pick').onclick=()=>{
  if(hosted)return requestExit();
  if(!library) return $('files').click();
  if(confirm('退出本地卡库并清空本页的本地草稿？')) exitLocal();
};
$('files').onchange=()=>{
  if(!$('files').files.length) return;
  try{library=libraryFeed($('files').files,showLocal);}
  catch{$('info').textContent='请选择 PNG 卡';return;}
  finally{$('files').value='';}
  epoch++;engine.cancel();
  document.body.classList.add('library');
  $('mode').textContent='本地卡库 · 只读';
  $('pick').textContent='退出卡库';
  $('books').hidden=false;
  $('books').textContent='选世界书';
  $('restore').hidden=true;
  library.move(1);
};
$('books').onclick=()=>$('bookFiles').click();
$('bookFiles').onchange=()=>{
  if(library && $('bookFiles').files.length){
    epoch++;
    library.books($('bookFiles').files);
    $('books').textContent='换世界书';
    $('hint').textContent='只匹配同名关联书 · 点试算';
  }
  $('bookFiles').value='';
};
function draw(note=''){
  const {name,opening,greeting,state,busy}=engine.view();
  const plate=stories.indexOf(current());
  if($('art').dataset.plate!==String(plate)){
    $('art').src=plates[plate];
    $('art').dataset.plate=plate;
    $('art').alt=['灯塔与海鸥','离岸的帆船','退回的信','雪中的末班车'][plate];
  }
  $('person').textContent=name;
  $('title').textContent=opening;
  $('counter').textContent='0'+(index+1)+' / 0'+cards.length;
  $('line').disabled=lines[index].length===1;
  $('line').textContent='开场 '+(choices[index]+1)+' / '+lines[index].length+(lines[index].length>1?'  →':'');
  $('log').replaceChildren();
  for(const m of state?.history??[{role:'assistant',content:greeting}]){
    const p=document.createElement('p');
    p.className=m.role;
    p.textContent=m.content;
    $('log').append(p);
  }
  $('log').scrollTop=state ? $('log').scrollHeight : 0;
  updateScroll();
  const ended=state?.history.length>=5;
  $('reply').value=drafts.get(current())??'';
  $('reply').disabled=busy || ended;
  $('reply').placeholder=ended?'本段样例结束，换个故事吧':'试着回一句…';
  $('send').disabled=!!ended;
  $('send').textContent=busy?'取消':'发送';
  $('info').textContent=note || (busy?'模拟回复中，划走即取消':'上下换故事 · 左右换开场');
  $('restore').disabled=busy;
  syncSkin();
}
function updateScroll(){
  const log=$('log');
  log.style.touchAction=log.scrollHeight>log.clientHeight?'pan-y':'none';
}
const logObserver=new ResizeObserver(updateScroll);
logObserver.observe($('log'));
function move(delta,other=0){
  if(!hosted)resetReading();
  const animate=feedSkin(skin)&&(delta||other);
  if(library){const request=++swipeSequence,initialKey=localKey,initialSkin=skin;const result=library.move(delta,other);if(animate)Promise.resolve(result).then(()=>{if(request===swipeSequence&&skin===initialSkin&&localKey&&localKey!==initialKey&&!bodyClasses.contains('reading')&&!bodyClasses.contains('fullCard')&&!bodyClasses.contains('composing'))animateSwipe(other*11,delta*14);}).catch(()=>{});return result;}
  if(other && lines[index].length===1) return;
  epoch++;
  index=(index+delta+cards.length)%cards.length;
  choices[index]=(choices[index]+other+lines[index].length)%lines[index].length;
  engine.select(current().card,current().opening);
  draw();
  if(animate)animateSwipe(other*11,delta*14);
}
$('next').onclick=()=>move(1);
$('back').onclick=()=>move(-1);
$('line').onclick=()=>move(0,1);
$('reply').oninput=()=>{
  if(library){
    epoch++;reportText='';library.write(localKey,$('reply').value);
    $('hint').textContent=hosted?liveHint():'仅在本页试算首轮 · 不发送';
  }else drafts.set(current(),$('reply').value);
};
$('restore').onclick=()=>{
  try{
    const copy=createEngine({...options,resume:engine.checkpoint()});
    engine.close();engine=copy;epoch++;
    draw('引擎已重启，已恢复 '+engine.stats().sessions+' 段对话');
  }catch{draw('恢复失败，保留原对话');}
};
$('composer').onsubmit=async event=>{
  event.preventDefault();
  if(hosted&&event.submitter!==$('send')){if(event.isTrusted&&(!liveJob||event.submitter===$('liveSend')))sendLive();return;}
  if(library){
    library.write(localKey,$('reply').value);
    const stamp=++epoch;reportText='';
    const input=$('reply').value;
    $('reply').blur();
    if(!input.trim()){$('hint').textContent='先试写一句，再看世界书触发';return;}
    try{
      const config=trialConfig();
      if(hosted)config.history=liveHistory();
      const result=await library.taste(input,config,!!hosted);
      const report=hosted?result?.summary:result;
      if(stamp!==epoch||!report)return;
      reportText=[...(report.warning?[report.warning]:[]),'User · '+report.user,'API · '+report.api+' / '+(report.model||'未指定模型'),'预设 · '+report.preset,
        '预设条目 · 启用 '+report.audit.enabled+' · 组装 '+report.audit.used+' · 未插入 '+report.audit.skipped,
        '系统消息 · '+report.systemCount+' 条'+(report.temperature!=null?' · 温度 '+report.temperature:''),
        report.source+' · 命中 '+report.hits+' · 跳过 '+report.skipped,'本地组装，不发送'].join('\n');
      if(hosted){reportText={summary:reportText,messages:result.messages,audit:report.audit};checkBudget();}
      $('hint').textContent=report.source+' · 命中 '+report.hits+' · 跳过 '+report.skipped+(report.warning?' · 映射待确认':report.limited?' · 部分还原':'')+' · 详情 ›';
    }catch(e){if(stamp===epoch)$('hint').textContent=e.message==='selection'?'固定选择已失效，请重新选择':'无法试算，已保留草稿';}
    return;
  }
  if(engine.stats().busy){epoch++;engine.cancel();draw('已取消，草稿还在');return;}
  if($('send').disabled) return;
  const input=$('reply').value.trim();
  if(!input) return;
  const stamp=++epoch;
  try{
    const turn=engine.send(input);
    draw();
    const result=await turn;
    if(stamp!==epoch) return;
    if(result.status==='ok'){
      drafts.delete(current());
      draw(result.ids.length?'世界书线索生效 · 模拟回复':'模拟回复 · 已留在本页');
    }else draw('未完成，可重试');
  }catch{if(stamp===epoch)draw('本轮未提交，草稿还在');}
};
let touch;
$('story').addEventListener('pointerdown',e=>{
  if(e.composedPath().some(n=>n.matches?.('summary,button,video,input,a')))return;
  if(e.target.closest('button') || !e.isPrimary || $('sheet').open) return;
  if(e.target.closest('input,textarea')||!client.getSelection()?.isCollapsed)return;
  touch={start:Date.now(),id:e.pointerId,x:e.clientX,y:e.clientY,log:$('log').contains(e.target)};
  $('story').setPointerCapture(e.pointerId);
});
$('story').addEventListener('pointermove',e=>{
  if(touch?.id!==e.pointerId||!feedSkin(skin)||bodyClasses.contains('fullCard'))return;
  const dx=e.clientX-touch.x,dy=e.clientY-touch.y;
  let label='';
  if(!bodyClasses.contains('reading')&&Math.abs(dy)>26&&Math.abs(dy)>Math.abs(dx)*1.3)label=dy<0?'↑ 下一张':'↓ 上一张';
  else if(Math.abs(dx)>26&&Math.abs(dx)>Math.abs(dy)*1.3)label=dx<0?'← 下个开场':'→ 上个开场';
  const hint=$('gestureHint');if(hint.textContent!==label)hint.textContent=label;hint.hidden=!label;
});
const cancelTouch=()=>{touch=null;$('gestureHint').hidden=true;};
$('story').addEventListener('pointercancel',cancelTouch);
$('story').addEventListener('lostpointercapture',cancelTouch);
$('story').addEventListener('pointerup',e=>{
  if(touch?.id!==e.pointerId) return;
  const dx=e.clientX-touch.x,dy=e.clientY-touch.y;
  const onLog=touch.log,held=Date.now()-touch.start>600;
  touch=null;
  $('gestureHint').hidden=true;
  if(bodyClasses.contains('fullCard')){if(Math.hypot(dx,dy)<10)tapStory(onLog);return;}
  if(held||(!client.getSelection()?.isCollapsed&&Math.hypot(dx,dy)>=10))return;
  if(!bodyClasses.contains('reading')&&Math.abs(dy)>42 && Math.abs(dy)>Math.abs(dx)*1.3) move(-Math.sign(dy));
  else if(Math.abs(dx)>42 && Math.abs(dx)>Math.abs(dy)*1.3) move(0,-Math.sign(dx));
  else if(Math.hypot(dx,dy)<10 && bodyClasses.contains('feed')) tapStory(onLog);
});
if(!hosted)window.addEventListener('pagehide',event=>{
  epoch++;
  if(library)exitLocal();
  likes.clear();if(event.persisted){engine.cancel();draw();}
  else {engine.close();drafts.clear();}
});

// Only the reader's own records are written. No host setters or credentials.
const client=hosted?.host??window;
const getContext=()=>hosted?.context?.()??{};
const localProfile={id:'default',name:'你',body:''};
const prefs={api:'',preset:'',user:'default',people:[],connections:[],skin:'feed'};
const person=()=>prefs.people.find(p=>p.id===prefs.user)??localProfile;
const uuid=()=>Array.from(client.crypto.getRandomValues(new Uint32Array(4)),i=>i.toString(16).padStart(8,'0')).join('');
let db,disposed=false,reportText='',storageProblem=false;
function warnStorage(){
  storageProblem=true;
  $('hint').textContent='本地存储不可用 · 更改仅本次有效';
}
function saveLocal(){persistReader(prefs,saves).catch(warnStorage);}
function persistReader(settings,collection,change=null){
  return new Promise((resolve,reject)=>{
  const grouped=new Map();
  for(const value of collection?.values()??[]){
    const {cardKey,filename,title,ref,line}=value;
    if(!grouped.has(cardKey))grouped.set(cardKey,{cardKey,filename,title,lines:[]});
    grouped.get(cardKey).lines.push([ref,line]);
  }
    const tx=db.transaction('reader','readwrite');
    const store=tx.objectStore('reader');
    let stale=false;
    tx.onabort=()=>reject(Error(stale?'stale':'storage'));
    tx.oncomplete=()=>{
      if(change&&!disposed){privateNotes=change.records;privateTags=change.tags??privateTags;noteVersion=change.version+1;syncPen();}
      resolve();
    };
    if(change){
      const check=store.get('private-notes-v1');
      check.onsuccess=()=>{
        if((check.result?.version??0)!==change.version){stale=true;tx.abort();return;}
        try{store.put({version:change.version+1,records:change.records,tags:change.tags??privateTags},'private-notes-v1');}
        catch{tx.abort();}
      };
    }
    if(settings)store.put({prefs:settings,groups:[...grouped.values()]},'v1');
  });
}
const bookmarkKey=(cardKey,ref)=>JSON.stringify([cardKey,ref]);
async function restoreLocal(){
  try{
    const scope=hosted?'host:'+String(getContext().userHandle??getContext().currentUser?.handle??'local'):'offline';
    db=await new Promise((resolve,reject)=>{
      const request=client.indexedDB.open('encounter:'+scope,1);
      request.onupgradeneeded=()=>request.result.createObjectStore('reader');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=request.onblocked=reject;
    });
    if(disposed){db.close();return;}
    db.onversionchange=()=>{db.close();db=null;warnStorage();};
    const state=await new Promise((resolve,reject)=>{
      const read=db.transaction('reader').objectStore('reader').get('v1');
      read.onsuccess=()=>resolve(read.result);read.onerror=reject;
    });
    if(hosted&&!disposed)await loadPrivateNotes();
    if(!state||disposed)return;
    Object.assign(prefs,state.prefs);
    for(const {cardKey,filename,title,lines} of state.groups)
      for(const [ref,line] of lines)saves.set(bookmarkKey(cardKey,ref),{cardKey,filename,title,ref,line});
  }catch{warnStorage();}
}
function apiProfiles(ctx){
  return (ctx.extensionSettings?.connectionManager?.profiles??[]).map(p=>({
    id:'host:'+p.id,name:p.name,model:p.model,api:p.api,preset:p.preset,maxOutput:p.max_output_tokens,contextWindow:p.openai_max_context,output:p.max_tokens??p.openai_max_tokens
  }));
}
function currentConnection(ctx){
  const cm=ctx.extensionSettings?.connectionManager;
  const active=apiProfiles(ctx).find(p=>p.id==='host:'+cm?.selectedProfile);
  const chat=ctx.mainApi==='openai';
  const api=chat?ctx.chatCompletionSettings?.chat_completion_source:ctx.mainApi;
  let model;
  try{model=chat?ctx.getChatCompletionModel?.():ctx.textCompletionSettings?.model;}catch{}
  return {maxOutput:ctx.chatCompletionSettings?.max_output_tokens,contextWindow:ctx.chatCompletionSettings?.openai_max_context,id:active?.id,api:api||active?.api,name:active?.name||api||'未连接',model:model||(api==='custom'&&ctx.chatCompletionSettings?.custom_model)||active?.model};
}
function readPresets(ctx,api=ctx.mainApi){
  try{
    const manager=ctx.getPresetManager?.(api);
    return {manager,names:manager?.getAllPresets?.()??[],current:manager?.getSelectedPresetName?.()??''};
  }catch{return {names:[],current:''};}
}
function trialConfig(){
  const ctx=getContext();
  const connection=prefs.api?[...prefs.connections,...apiProfiles(ctx)].find(c=>c.id===prefs.api):currentConnection(ctx);
  const {manager,current,names}=readPresets(ctx,prefs.preset?prefs.family:ctx.mainApi);
  const presetName=prefs.preset||current;
  if(!connection||prefs.preset&&!names.includes(prefs.preset))throw Error('selection');
  const preset=prefs.preset?manager.getCompletionPresetByName?.(presetName):
    (ctx.mainApi==='openai'?ctx.chatCompletionSettings:null)??manager?.getCompletionPresetByName?.(current);
  if(prefs.preset&&(!preset||typeof preset!=='object'))throw Error('selection');
  return {connection,preset,limit:prefs.limits?.[prefs.api]??outputTokens(ctx,connection),presetName:presetName||'基础模板',person:person()};
}
function changeSettings(){

  epoch++;reportText='';saveLocal();renderPerson();
  if(hosted){$('hint').textContent=liveHint();return;}
  if(library)$('hint').textContent=storageProblem?'存储不可用 · 仅本次有效':'仅在本页试算首轮 · 不发送';
}
function avatar(node,p){
  node.replaceChildren();
  const icon=document.createElement('span');icon.className='avatar';
  icon.textContent=Array.from(p.name||'你')[0];
  if(p.image&&/^(?:data:image\/(?:jpeg|png|webp);base64,|\/User%20Avatars\/[^/]+$)/i.test(p.image)){
    const img=client.document.createElement('img');img.alt='';img.loading='lazy';img.onerror=()=>img.remove();
    img.src=p.image;icon.append(img);
  }
  node.append(icon);
}
function renderPerson(){
  avatar($('userMenu'),person());
  $('userMenu').title='切换 User · '+personLabel(person());
}
function settingMenu(){mainMenu();}
function connectionsMenu(kind){
  const api=kind==='api',ctx=getContext(),selected=prefs[kind];
  const items=api?[...prefs.connections,...apiProfiles(ctx)]:readPresets(ctx).names.map(name=>({name,id:name}));
  const current=api?currentConnection(ctx).name:readPresets(ctx).current;
  const select=id=>{prefs[kind]=id;if(!api)prefs.family=ctx.mainApi;changeSettings();settingMenu();};
  sheet(api?'API 连接':'预设',[
    ...(api?[['最大回复长度 · '+(prefs.limits?.[prefs.api]??'沿用连接'),outputSettings]]:[]),
    [(selected?'':'✓ ')+'沿用酒馆 · '+(current||'暂无'),()=>select('')],
    ...items.map(p=>[(selected===p.id?'✓ ':'')+p.name+(p.model?' · '+p.model:''),()=>select(p.id)]),
    ...(api?[['＋ 新建试吃连接',()=>editRecord(true)],...prefs.connections.map(c=>['编辑连接 · '+c.name,()=>editRecord(true,c)])]:[])
  ],'发送时读取跟随项。点选名称即可固定。'+(selected&&!items.some(p=>p.id===selected)?' 原选择已失效。':''));
  if(api&&hosted)mountProbe($('items'),()=>{
    const ctx=getContext(),selected=prefs.api;
    const c=selected?[...prefs.connections,...apiProfiles(ctx)].find(v=>v.id===selected):currentConnection(ctx);
    if(!c)throw Error('selection');
    return liveRoute(ctx,selected,c);
  });
}
function personLabel(p){
  const value=String(p.name||'').trim().replace(/\s+/gu,' ');
  return value.length>80?Array.from(value.slice(0,82)).slice(0,40).join('')+'…':value;
}
function peopleMenu(){
  const people=[localProfile,...prefs.people];
  sheet('选择 User',[
    ...people.map(p=>[personLabel(p),()=>{prefs.user=p.id;changeSettings();}]),
    ...(hosted?[['从酒馆导入',importPeople]]:[]),['＋ 新建人设',personDetails({},peopleMenu)],
    ...prefs.people.map(p=>['编辑 · '+personLabel(p),personDetails(p,peopleMenu)])
  ]);
  showPeople(people);
}
function personDetails(p,back){
  return (top,button)=>{
    const index=Array.from($('items').querySelectorAll('button')).indexOf(button);
    editRecord(false,p,()=>{
      back();
      $('items').querySelectorAll('button')[index]?.focus({preventScroll:true});
      $('sheet').scrollTop=top;
    });
  };
}
function showPeople(people){
  const buttons=$('items').querySelectorAll('button');
  people.forEach((p,i)=>{
    const b=buttons[i];avatar(b,p);b.className='personRow';
    const text=document.createElement('span');text.className='personName';
    const label=document.createElement('span');label.className='personLabel';label.textContent=personLabel(p);text.append(label);
    if(p.note||p.name.length>80){
      const note=document.createElement('small');note.textContent=p.note||'名称较长，点开核对';text.append(note);
    }
    b.append(text);
    if(person().id===p.id)b.setAttribute('aria-current','true');
  });
}
function importPeople(){
  const source=getContext().powerUserSettings;
  const people=Object.entries(source?.personas??{}).map(([file,name])=>({
    sourceAvatar:file,name:name||file,note:source.persona_descriptions?.[file]?.title||source.persona_descriptions?.[file]?.note||'',body:source.persona_descriptions?.[file]?.description??'',
    image:/^[^/\\]+[.](png|webp|jpe?g|gif)$/i.test(file)?'/User%20Avatars/'+encodeURIComponent(file):''
  }));
  sheet('导入人设',people.map(p=>[personLabel(p),personDetails(p,importPeople)]),people.length?'保存后使用独立副本。':'酒馆未提供可读的人设。');
  showPeople(people);
}
async function imageCopy(src){
  const img=client.document.createElement('img');img.src=src;await img.decode();
  const canvas=document.createElement('canvas');canvas.width=canvas.height=96;
  const size=Math.min(img.naturalWidth,img.naturalHeight);
  canvas.getContext('2d').drawImage(img,(img.naturalWidth-size)/2,(img.naturalHeight-size)/2,size,size,0,0,96,96);
  return canvas.toDataURL('image/jpeg',.86);
}
function editRecord(api,record={},back=peopleMenu){
  sheet(api?'试吃连接':'试吃人设',[],api?(hosted?'兼容 OpenAI。密钥仅本次打开有效，不写入酒馆或本地配置。':'离线页只支持试算。请在酒馆实战版中填写密钥。'):'仅编辑本地副本。头像可选。');
  const area=$('items');
  if(!api){
    const up=document.createElement('button');up.type='button';up.id='backPeople';up.textContent='‹ 返回人设选择列表';
    up.onclick=back;area.prepend(up);
    if(record.name?.length>80||/[\r\n]/.test(record.name??'')){
      const details=document.createElement('details'),summary=document.createElement('summary'),original=document.createElement('p');
      summary.textContent='名称较长，查看原文并核对名称和正文';
      original.textContent=record.name;original.style.whiteSpace='pre-wrap';
      details.append(summary,original);area.append(details);
    }
    if(record.note){
      const full=document.createElement('p');full.textContent='备注 · '+record.note;area.append(full);
    }
  }
  const field=(title,value='',tag='input')=>{
    const label=document.createElement('label'),el=document.createElement(tag);
    label.textContent=title;el.value=value;el.autocomplete='off';label.append(el);area.append(label);return el;
  };
  const name=field('名称',record.name);name.maxLength=80;
  const body=api?field('基础地址',record.endpoint):field('人设正文',record.body,'textarea');
  const note=api?null:field('备注',record.note,'textarea');
  if(note)note.className='personaNote';
  const extra=api?field('模型',record.model):field('选择头像');
  const keyField=api&&hosted?field('API 密钥'):null;
  const output=api?field('连接默认回复长度（可留空）',record.output):null;
  if(output){output.inputMode='numeric';output.placeholder='由服务决定';}
  if(keyField){
    keyField.type='password';keyField.id='connectionKey';keyField.autocomplete='new-password';
    keyField.spellcheck=false;keyField.autocapitalize='none';
    body.placeholder='https://example.com/v1';body.autocapitalize='none';extra.autocapitalize='none';
    const hint=()=>{keyField.placeholder='粘贴密钥，不含 Bearer 前缀';try{
      const route=liveRoute({},record.id||'draft',{endpoint:body.value.trim(),model:'preview'});
      if(tokenFor(route))keyField.placeholder='已配置 · 留空沿用';
    }catch{}};
    body.oninput=hint;hint();
    $('sheet').addEventListener('close',()=>{keyField.value='';},{once:true});
  }
  if(!api){extra.type='file';extra.accept='image/png,image/jpeg,image/webp';}
  const error=document.createElement('p'),save=document.createElement('button');
  error.role='alert';save.textContent='保存并使用';save.className='primary';
  area.append(error,save);
  const timeout=keyField?field('请求超时 (秒)',record.timeout??300):null;
  if(keyField){
    timeout.type='number';timeout.min='1';timeout.max='2147483';timeout.inputMode='numeric';
    connectionEditor(area,record,{name,body,extra,keyField,output,timeout,save,error});
  }
  save.onclick=async()=>{
    const value={id:record.id||uuid(),name:name.value.trim()};
    if(!value.name){error.textContent='请填写名称';return;}
    if(api){
      try{
        const url=new URL(body.value.trim());
        if(url.username||url.password||url.search||url.hash||!['http:','https:'].includes(url.protocol)||!extra.value.trim())throw Error();
        if(output.value.trim()){
          value.output=Number(output.value);
          if(!Number.isSafeInteger(value.output)||value.output<=0){error.textContent='回复长度请填写正整数';return;}
        }
        Object.assign(value,{endpoint:url.href,model:extra.value.trim(),api:'openai'});
        if(keyField){
          value.timeout=Number(timeout.value);
          if(!Number.isSafeInteger(value.timeout)||value.timeout<1||value.timeout>2147483){error.textContent='超时请填 1 至 2147483 秒的整数';return;}
          const route=liveRoute({},value.id,value);
          saveToken(route,keyField.value);keyField.value='';
        }
      }catch{error.textContent='请填写模型名和 HTTPS 基础地址（本机回环可用 HTTP），不含账号、参数或片段。';return;}
    }else{
      if(record.sourceAvatar)value.sourceAvatar=record.sourceAvatar;
      value.body=body.value;value.note=note.value;
      if(value.body.length>32000){error.textContent='正文超过 32000 字，暂无法试算';return;}
      const file=extra.files[0],url=file?URL.createObjectURL(file):record.image;
      save.disabled=true;
      try{if(url)value.image=await imageCopy(url);}
      catch{if(file){error.textContent='头像读取失败，请换一张';return;}}
      finally{if(file)URL.revokeObjectURL(url);save.disabled=false;}
      if(disposed||!save.isConnected||!$('sheet').open)return;
    }
    const list=api?prefs.connections:prefs.people;
    const index=list.findIndex(v=>v.id===value.id);
    if(index<0)list.push(value);else list[index]=value;
    if(keyField)probe?.abort();
    prefs[api?'api':'user']=value.id;changeSettings();$('sheet').close();
  };
}

function outputSettings(){
  const connection=chosenConnection();
  const current=prefs.limits?.[prefs.api]??'';
  const inherited=outputTokens(getContext(),connection);
  sheet('最大回复长度',[
    ['沿用连接 · '+(inherited||'由服务决定'),()=>setLimit(null)]
  ],'单位是 tokens。实际长度还取决于模型和剩余上下文，长回复可能增加费用。');
  const label=document.createElement('label'),input=document.createElement('input'),button=document.createElement('button');
  label.textContent='自定义最大回复长度';input.inputMode='numeric';input.value=current;input.placeholder='例如 30000';
  input.id='responseLimit';label.append(input);button.textContent='使用自定义长度';
  button.onclick=()=>{
    const n=Number(input.value);
    if(!Number.isSafeInteger(n)||n<=0){input.setCustomValidity('请填写正整数');input.reportValidity();return;}
    setLimit(n);
  };
  input.oninput=()=>input.setCustomValidity('');
  $('items').append(label,button);
  function setLimit(value){
    prefs.limits??={};prefs.limits[prefs.api]=value;changeSettings();connectionsMenu('api');
  }
}
function chosenConnection(){
  const ctx=getContext();
  return prefs.api?[...prefs.connections,...apiProfiles(ctx)].find(c=>c.id===prefs.api):currentConnection(ctx);
}
function outputTokens(ctx,connection){
  const preset=connection?.preset;
  let fixed;
  try{if(preset)fixed=ctx.getPresetManager?.('openai')?.getCompletionPresetByName?.(preset);}catch{}
  const value=Number(connection?.output??fixed?.openai_max_tokens??fixed?.max_tokens??(prefs.api?null:ctx.chatCompletionSettings?.openai_max_tokens));
  return Number.isSafeInteger(value)&&value>0?value:null;
}
function trialDetails(){
  if(!reportText)return;
  const {summary,messages,audit}=reportText;
  sheet('本轮试算',[],summary??reportText);
  if(!messages)return;
  if(audit?.rows.length||audit?.warnings.length){
    const trace=document.createElement('details'),head=document.createElement('summary');
    head.textContent='查看预设条目'+(audit.warnings.length?' · '+audit.warnings.length+' 项提示':'');
    trace.append(head);trace.ontoggle=()=>{
      if(!trace.open||trace.childElementCount>1)return;
      const body=document.createElement('p');
      body.textContent=[...audit.warnings.map(w=>'注意 · '+w),...audit.rows].join('\n');
      trace.append(body);
    };
    $('items').append(trace);
  }
  const details=document.createElement('details'),title=document.createElement('summary');
  title.textContent='查看组装消息 · '+messages.length+' 条';details.append(title);
  details.ontoggle=()=>{
    if(!details.open||details.childElementCount>1)return;
    const body=document.createElement('p');body.textContent=messages.map(m=>m.role+'\n'+m.content).join('\n\n');
    details.append(body);
  };
  $('items').append(details);
}
function moreFeatures(){
  const options=[['查找角色卡',()=>findCard()],['选择开场',findOpening],['内嵌世界书',openLore],['喜欢的开场',()=>marked(likes,'喜欢')],['收藏的开场',()=>marked(saves,'收藏')]];
  if(hosted)options.push(...liveOptions(),['关于卡片美化',()=>sheet('卡片美化',[],'能显示部分气泡、状态栏和排版。图片和视频点了才会访问外站。试吃不运行脚本，也不更新 MVU 变量。')]);
  if(reportText)options.push(['本轮试算详情',trialDetails]);
  sheet('其他功能',options,'喜欢和试吃仅本次有效，收藏保留在此浏览器。');
}
function mainMenu(){
  const conn=chosenConnection(),presets=readPresets(getContext());
  const mode=key=>prefs[key]?'固定':'沿用';
  const options=[
    ['API 设置 · '+mode('api')+' · '+(conn?.name||'连接失效')+(conn?.model?' / '+conn.model:''),()=>connectionsMenu('api')],
    ['预设设置 · '+mode('preset')+' · '+(prefs.preset||presets.current||'基础模板'),()=>connectionsMenu('preset')],
    ['User 人设 · '+personLabel(person()),peopleMenu],
    ['美化皮肤',()=>{mainMenu();$('items').querySelector('[data-skin][aria-current=true]').focus();}],
    ['其他功能',moreFeatures]
  ];
  if(hosted)options.push(['品尝手记',()=>diary()],['导入新卡时填写备注 · '+(prefs.importNotes?'开':'关'),toggleImportNotes],['存储与清理',storageMenu],['暂时收起',hosted.minimize],['退出酒果',requestExit]);
  else if(library)options.push(['选择关联世界书',()=>$('books').click()],['退出本地卡库',()=>$('pick').click()]);
  else options.push(['选择本地 PNG 角色卡',()=>$('pick').click()],['测试引擎重启恢复',()=>$('restore').click()]);
  sheet('酒果',options);
  const box=document.createElement('div');box.className='skinGrid';
  for(const [key,label] of Object.entries(skinNames)){
    const b=document.createElement('button');b.dataset.skin=key;b.textContent=label.split(' · ')[0];b.title=label;
    b.setAttribute('aria-current',String(key===skin));b.onclick=()=>chooseSkin(key);box.append(b);
  }
  $('items').children[3].after(box);
  if(hosted)mountCloud();
}

// Chat completions only. This module never calls Generate or changes the host's selection.
function endpoint(value){
  let url;
  try{url=new URL(value);}catch{throw Error('endpoint');}
  if(url.username||url.password||url.search||url.hash||
    !(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)))throw Error('endpoint');
  return url;
}
// Native settings are passed to the host, never fetched as direct URLs.
// SillyTavern openai.js only forwards reverse_proxy for these sources.
const proxySources=new Set(['claude','openai','mistralai','makersuite','vertexai','deepseek','xai','zai','moonshot']);
function hostAddress(value,kind){
  const raw=String(value??'').trim();
  let parsed;
  try{parsed=new URL(raw);}catch{throw Error(kind);}
  if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password)throw Error(kind);
  return raw;
}
function liveRoute(ctx,selection,connection){
  const model=connection?.model;
  if(typeof model!=='string'||!model.trim())throw Error('model');
  if(selection&&!selection.startsWith('host:')){
    const url=endpoint(connection.endpoint);
    url.pathname=url.pathname.replace(/\/+$/,'');
    if(!url.pathname.endsWith('/chat/completions'))url.pathname=url.pathname.replace(/\/$/,'')+'/chat/completions';
    return {kind:'direct',id:selection,url:url.href,label:'独立连接 · '+url.origin,model};
  }
  if(selection){
    const profile=ctx.extensionSettings?.connectionManager?.profiles?.find(p=>'host:'+p.id===selection);
    const service=ctx.ConnectionManagerRequestService;
    const mapping=ctx.CONNECT_API_MAP?.[profile?.api];
    if(!profile||!service?.sendRequest||mapping?.selected!=='openai'||!mapping.source)throw Error('profile');
    const url=mapping.source==='custom'?hostAddress(profile['api-url'],'profile-url'):'';
    return {kind:'profile',id:profile.id,source:mapping.source,model,url,
      label:[profile.name,mapping.source,url&&new URL(url).origin,profile.proxy].filter(Boolean).join(' · ')};
  }
  const settings=ctx.chatCompletionSettings;
  if(ctx.mainApi!=='openai'||!settings?.chat_completion_source)throw Error('chat');
  const source=settings.chat_completion_source;
  const url=source==='custom'?hostAddress(settings.custom_url,'custom-url'):'';
  const proxy=proxySources.has(source)&&String(settings.reverse_proxy??'').trim()?hostAddress(settings.reverse_proxy,'proxy-url'):'';
  return {kind:'current',source,model,url,proxy,label:['沿用酒馆',source,url&&new URL(url).origin,proxy&&'代理 '+new URL(proxy).origin].filter(Boolean).join(' · ')};
}
function completed(value,meta,reported,enabled,settings={}){
  if(typeof value!=='string'||!value.trim())throw Error('empty');
  const blocks=[],auto=settings.auto_parse!==false;
  let body=value;
  const custom=auto&&typeof settings.prefix==='string'&&settings.prefix&&typeof settings.suffix==='string'&&settings.suffix;
  // Only consume complete leading pairs. A quoted example in the story is still dialogue.
  for(let n=0;n<32;n++){
    const start=body.search(/\S/);
    if(start<0)break;
    const head=body.slice(start);
    let prefix,suffix;
    if(custom&&head.startsWith(settings.prefix)){prefix=settings.prefix;suffix=settings.suffix;}
    else{
      const tag=head.match(/^<(think|thinking)\b[^>]*>/i);
      if(!tag)break;
      prefix=tag[0];suffix=new RegExp('</'+tag[1]+'\\s*>','i').exec(head)?.[0];
    }
    if(!suffix)break;
    const end=head.indexOf(suffix,prefix.length);
    if(end<0)break;
    const content=head.slice(prefix.length,end).trim();
    if(content)blocks.push(content);
    body=body.slice(0,start)+head.slice(end+suffix.length);
  }
  if(!body.trim())throw Error('empty');
  if(meta&&enabled!==false){
    const separate=typeof reported==='string'?reported.trim():'';
    const inline=!auto&&blocks.length>0;
    meta.raw=value;meta.inline=inline;
    if(inline)meta.inlineNotes=[...new Set(blocks)].join('\n\n');
    meta.notes=[...new Set([
      ...(separate&&!blocks.includes(separate)?[separate]:[]),...(inline?[]:blocks)
    ])].join('\n\n');
  }
  return body;
}
function presetPayload(request,route){
  const result={};
  const keys=['top_p','frequency_penalty','presence_penalty'];
  if(route.kind!=='direct'){
    keys.push('include_reasoning');
    if(route.source!=='openai')keys.push('top_k','min_p','top_a','repetition_penalty');
  }
  for(const k of keys)if(typeof request[k]==='boolean'||Number.isFinite(request[k]))result[k]=request[k];
  if(request.reasoning_effort){
    const effort=request.reasoning_effort;
    result.reasoning_effort=route.kind==='direct'||route.source==='openai'?({min:'low',max:'high'}[effort]??effort):effort;
  }
  return result;
}
async function readCompletion(response){
  if(!response.ok)throw Error('http '+response.status);
  let json;
  try{json=await response.json();}catch{throw Error('not-json');}
  if(json?.error)throw Error('provider',{cause:json.error});
  return json;
}
async function dispatchTurn(client,ctx,route,request,signal,token='',meta=null){
  if(signal.aborted)throw signal.reason??new DOMException('Cancelled','AbortError');
  const {model,messages,temperature,max_tokens}=request;
  if(route.model!==model||!model||!messages?.length)throw Error('selection');
  const options=presetPayload(request,route);
  const payload={model,messages,temperature,max_tokens,stream:false,...options};
  const parsing=ctx.powerUserSettings?.reasoning??{};
  const extract=message=>{
    const body=completed(message?.content,meta,message?.reasoning_content??message?.reasoning??message?.extra?.reasoning,request.include_reasoning,parsing);
    const duration=message?.reasoning_duration??message?.extra?.reasoning_duration;
    if(meta&&request.include_reasoning!==false&&Number.isFinite(duration)&&duration>0)meta.duration=duration;
    return body;
  };
  if(route.kind==='direct'){
    const headers={'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    let response;
    try{response=await client.fetch(endpoint(route.url).href,{
      method:'POST',headers,body:JSON.stringify(payload),credentials:'omit',redirect:'error',
      referrerPolicy:'no-referrer',cache:'no-store',signal
    });}catch(e){if(signal.aborted)throw e;throw Error('direct-network');}
    const reply=await readCompletion(response);
    return extract(reply.choices?.[0]?.message);
  }
  if(route.kind==='profile'){
    const reply=await ctx.ConnectionManagerRequestService.sendRequest(route.id,messages,max_tokens,
      {stream:false,signal,extractData:true,includePreset:false,includeInstruct:false},
      {model,temperature,stream:false,...options});
    return extract(reply);
  }
  if(route.kind!=='current')throw Error('selection');
  const settings=ctx.chatCompletionSettings;
  payload.chat_completion_source=route.source;
  payload.use_sysprompt=true;
  if(route.source==='custom'){
    payload.custom_url=route.url;
    for(const k of ['custom_prompt_post_processing','custom_include_body','custom_exclude_body','custom_include_headers']){
      if(settings[k])payload[k]=settings[k];
    }
  }
  if(route.proxy){
    payload.reverse_proxy=route.proxy;
    payload.proxy_password=settings.proxy_password;
  }
  for(const k of ['vertexai_region','zai_endpoint','siliconflow_endpoint','minimax_endpoint']){
    if(settings[k])payload[k]=settings[k];
  }
  if(ctx.ChatCompletionService?.sendRequest){
    const reply=await ctx.ChatCompletionService.sendRequest(payload,true,signal);
    return extract(reply);
  }
  if(!ctx.getRequestHeaders)throw Error('chat');
  const reply=await readCompletion(await client.fetch('/api/backends/chat-completions/generate',{
    method:'POST',headers:ctx.getRequestHeaders(),body:JSON.stringify(payload),
    signal,redirect:'error',cache:'no-store'
  }));
  if(reply.choices?.[0]?.message)return extract(reply.choices[0].message);
  const parts=reply.candidates?.[0]?.content?.parts??reply.content;
  if(!Array.isArray(parts))throw Error('empty');
  const thought=p=>p.thought||p.type==='thinking';
  return completed(parts.filter(p=>!thought(p)).map(p=>p.text).join(''),meta,
    parts.filter(thought).map(p=>p.text??p.thinking).join('\n'),request.include_reasoning,parsing);
}

// New archives only. Never borrow the current chat or write character files.
const archives=new Map();
let saving=false;
function targetFor(ctx,item){
  const index=ctx.characters.findIndex(c=>c?.avatar===item.filename);
  if(index<0||ctx.characters.filter(c=>c?.avatar===item.filename).length!==1)throw Error('找不到对应角色');
  const actor=ctx.characters[index];
  if(!actor.shallow){
    const data=normalizeCard(actor,false);
    if(data.name!==item.name||!data.openings.some(o=>o.slot===item.slot&&o.body===item.raw))throw Error('角色或开场已更新，请重新刷到这张卡');
  }
  return {index,actor};
}
function binding(ctx,p){
  if(p.id==='default')return null;
  const power=ctx.powerUserSettings??{};
  const matches=Object.keys(power.personas??{}).filter(id=>power.personas[id]===p.name&&
    (power.persona_descriptions?.[id]?.description??'')===p.body);
  if(matches.includes(p.sourceAvatar))return p.sourceAvatar;
  return matches.length===1?matches[0]:null;
}
function projection(ctx,item,p,history,id){
  const avatar=binding(ctx,p);
  const user=p.id==='default'?ctx.name1||p.name:p.name;
  const meta={integrity:id,encounter:{slot:item.slot,user}};
  if(avatar)meta.persona=avatar;
  const greeting=item.raw.replace(/\{\{(user|char)\}\}/gi,(_,n)=>n.toLowerCase()==='user'?(history[0]?.author||user):item.name);
  const messages=[{role:'assistant',content:greeting},...history];
  return [{chat_metadata:meta,user_name:user,character_name:item.name,create_date:new Date().toISOString()},...messages.map((m,i)=>({
    name:m.role==='user'?m.author||user:item.name,is_user:m.role==='user',is_system:false,
    send_date:new Date(Date.now()+i).toISOString(),mes:m.content,extra:m.role==='assistant'&&i?{
      ...(m.notes||m.inlineNotes?{reasoning:[m.notes,m.inlineNotes].filter(Boolean).join('\n\n')}:{}),
      ...(m.duration?{reasoning_duration:m.duration}:{})}:{}
  }))];
}
function matchesChat(data,chat){
  return Array.isArray(data)&&data.length===chat.length&&data[0]?.chat_metadata?.integrity===chat[0].chat_metadata.integrity&&
    data[0].chat_metadata.persona===chat[0].chat_metadata.persona&&
    chat.slice(1).every((m,i)=>data[i+1]?.mes===m.mes&&data[i+1]?.name===m.name&&data[i+1]?.is_user===m.is_user);
}
async function newArchive(item,p,history,key){
  const ctx=getContext();
  const {actor,index}=targetFor(ctx,item);
  if(actor.shallow){
    if(!ctx.unshallowCharacter)throw Error('无法核对角色');
    await ctx.unshallowCharacter(index);
    if(targetFor(getContext(),item).actor.shallow)throw Error('无法核对开场');
  }
  const base={avatar_url:item.filename,ch_name:item.name};
  const check=()=>{
    if(disposed||localItem!==item||person()!==p)throw Error('当前故事已变化，操作停止');
    targetFor(getContext(),item);
  };
  const call=async(path,body,stage)=>{
    check();
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
    try{
      const res=await client.fetch('/api/chats/'+path,{method:'POST',headers:ctx.getRequestHeaders(),
        body:JSON.stringify({...base,...body}),cache:'no-store',redirect:'error',signal:controller.signal});
      if(!res.ok)throw Error('HTTP '+res.status);
      if(path==='save')return;
      const data=await res.json();
      if(Array.isArray(data))return data;
      if(data&&typeof data==='object'&&!Object.keys(data).length)return [];
      throw Error('格式不符');
    }catch(e){
      const why=controller.signal.aborted?'等待超时':/^HTTP \d+$/.test(e.message)?e.message:
        e.message==='格式不符'||e.name==='SyntaxError'?'返回格式不符':'酒馆连接中断';
      throw Error(stage+'失败（'+why+'）');
    }finally{clearTimeout(timer);}
  };
  const record=archives.get(key)??{name:'酒果-'+uuid(),id:uuid()};
  archives.set(key,record);
  const file_name=record.name,chat=projection(ctx,item,p,history,record.id);
  if(!record.header)record.header=chat[0];
  else chat[0]=record.header;
  // TauriTavern rejects a missing file unless the lookup opts in.
  let existing=await call('get',{file_name,allow_not_found:true},'查找存档');
  if(!existing.length){
    if(record.saved||record.ack)throw Error('已收到保存回执，但暂未读到原档，请稍后再核对');
    let writeError;
    try{await call('save',{file_name,chat,force:false},'写入存档');record.ack=true;}
    catch(e){writeError=e;}
    try{existing=await call('get',{file_name,allow_not_found:true},'回读存档');}
    catch(e){throw Error([writeError?.message,e.message].filter(Boolean).join('，'));}
    if(!existing.length)throw writeError??Error('写入后未找到存档，请稍后再核对');
  }
  if(!matchesChat(existing,chat)){
    if(existing[0]?.chat_metadata?.integrity!==record.id)throw Error('存档标识不匹配，已停止以保护原档');
    if(existing.length!==chat.length)throw Error('回读消息数量与试吃不符，未覆盖');
    throw Error('回读正文、署名或人设不匹配，未覆盖');
  }
  record.saved=true;check();
  return record;
}
async function enterArchive(item,record){
  let ctx=getContext();
  const {index}=targetFor(ctx,item);
  if(ctx.characters[index].shallow){
    if(!ctx.unshallowCharacter)throw Error('请先在酒馆加载该角色');
    await ctx.unshallowCharacter(index);
  }
  ctx=getContext();
  const {actor,index:id}=targetFor(ctx,item);
  if(disposed||actor.shallow||ctx.groupId!=null||ctx.isGenerating||client.document.querySelector('#send_textarea')?.value?.trim()||
    client.document.querySelector('#mes_stop')?.getClientRects().length)throw Error('请先结束酒馆生成、退出群聊或保存原输入草稿');
  const same=String(ctx.characterId)===String(id);
  const previous=actor.chat,oldIntegrity=ctx.chatMetadata?.integrity;
  // openCharacterChat also edits the character in ST. Use the in-memory selector instead.
  actor.chat=record.name;
  try{
    if(same)await ctx.reloadCurrentChat();
    else await ctx.selectCharacterById(id,{switchMenu:false});
    const after=getContext();
    if(String(after.characterId)!==String(id)||after.characters[id]?.avatar!==item.filename||
      after.chatMetadata?.integrity!==record.id)throw Error('未确认打开新聊天');
  }catch(e){
    const now=getContext();
    // Never point a partially loaded chat at an older file.
    if(actor.chat===record.name&&(String(now.characterId)!==String(id)||
      (same&&oldIntegrity&&now.chatMetadata?.integrity===oldIntegrity)))actor.chat=previous;
    throw e;
  }
}
function transfer(mode){
  if(saving||liveJob)return;
  const item=localItem,p=person(),ctx=getContext(),start=mode==='start',open=mode!=='save';
  const history=start?[]:liveHistory();
  const key=JSON.stringify([sessionKey(),history.length?history.map(m=>m.version):[p.id,p.name,ctx.name1]]);
  const linked=binding(ctx,p);
  sheet(open?'回酒馆接着聊':'另存试吃记录',[],[
    item.name+' · 开场 '+(item.index+1)+' · '+(start?'仅开场':history.length/2+' 轮'),
    linked?'使用酒馆人设 '+p.name:p.id==='default'?'使用酒馆当前人设。':'试吃人设没有匹配的酒馆副本。保留发言署名，后续使用酒馆人设，请自行切换。',
    '单独建档，重复操作会核对同一份存档。不带试吃世界书开关和变量。'+(open?'打开后酒馆插件可能自动运行。':'保存后留在酒果。')
  ].join('\n'));
  const confirm=document.createElement('button');confirm.type='button';confirm.className='primary';
  confirm.id='commitArchive';confirm.textContent=open?'确认回酒馆':'确认另存';
  const status=document.createElement('p');status.role='status';$('items').append(confirm,status);
  confirm.onclick=async e=>{
    if(!e.isTrusted||saving||disposed||item!==localItem)return;
    saving=true;confirm.disabled=true;$('dismiss').disabled=true;
    status.textContent='正在核对存档…';
    let saved;
    try{
      saved=await newArchive(item,p,history,key);
      if(open)await enterArchive(item,saved);
      $('sheet').close();
      if(open)hosted.minimize();else sheet('已保存',[],saved.name+' · 已核对 '+(history.length+1)+' 条消息');
    }catch(e){
      const name=archives.get(key)?.name;
      const detail=/^(查找存档|写入存档|回读|写入后|已收到|存档标识|角色或开场|当前故事|找不到对应|无法核对|请先|未确认打开)/.test(e.message)?e.message:'宿主接口未能完成操作';
      status.textContent=(saved?'已保存，未确认打开。':'试吃已保留。')+detail+(name?' · '+name:'');
      confirm.textContent='重新核对并继续';
    }finally{saving=false;confirm.disabled=false;$('dismiss').disabled=false;}
  };
}
async function copyReply(){
  const body=liveHistory().at(-1)?.content;
  if(!body)return;
  try{await client.navigator.clipboard.writeText(body);sheet('已复制回复',[],'已复制完整原文。');}
  catch{
    sheet('手动复制',[],'请长按选中的原文复制。');
    const field=document.createElement('textarea');field.readOnly=true;field.value=body;field.setAttribute('aria-label','完整回复正文');
    $('items').append(field);field.select();
  }
}
function transferOptions(){
  const ctx=getContext(),history=liveHistory();
  const available=!!(localItem?.count&&!liveJob&&!saving&&ctx.getRequestHeaders&&
    ctx.characters?.some(c=>c?.avatar===localItem.filename&&(!c.shallow||ctx.unshallowCharacter)));
  const same=ctx.characters?.[ctx.characterId]?.avatar===localItem?.filename;
  const enter=available&&(same?ctx.reloadCurrentChat:ctx.selectCharacterById)&&ctx.groupId==null&&!ctx.isGenerating&&
    !client.document.querySelector('#send_textarea')?.value?.trim()&&!client.document.querySelector('#mes_stop')?.getClientRects().length;
  return [
    ['回酒馆接着聊',enter&&history.length?()=>transfer('continue'):null],
    ['仅保存为聊天存档',available&&history.length?()=>transfer('save'):null],
    ['从开场白重新开始',enter?()=>transfer('start'):null],
    ['复制回复正文',history.length?copyReply:null]
  ];
}

// Only static display, with regex work isolated from the reading thread.
let renderer=null,cacheRules=null,decorBytes=0;
const previews=new Map();
function dropPreviews(){previews.clear();decorBytes=0;cacheRules=null;}
function retainPreview(key,value){
  if(!key||value.limited||value.text.length>32768)return;
  const size=2*(key.length+value.text.length);
  if(size>131072)return;
  if(previews.has(key)){
    decorBytes-=previews.get(key).size;previews.delete(key);
  }
  while(previews.size>=12||decorBytes+size>262144){
    const oldest=previews.keys().next().value;
    decorBytes-=previews.get(oldest).size;previews.delete(oldest);
  }
  previews.set(key,{value,size});decorBytes+=size;
}
function releaseDecorations(){
  renderer?.();renderer=null;
  for(const node of $('log').querySelectorAll('.decoration')){
    for(const video of node.shadowRoot?.querySelectorAll('video')??[]){video.pause();video.removeAttribute('src');video.load();}
  }
}
function displayRules(){
  const ctx=getContext(),settings=ctx.extensionSettings;
  if(settings?.disabledExtensions?.includes('regex'))return [];
  const list=v=>Array.isArray(v)?v:[];
  const rules=[...list(settings?.regex)];
  if(!settings||list(settings.character_allowed_regex).includes(localItem?.filename))rules.push(...list(localItem?.rules));
  const api=prefs.preset?prefs.family:ctx.mainApi;
  const {manager,current}=readPresets(ctx,api),name=prefs.preset||current;
  if(name&&list(settings?.preset_allowed_regex?.[api]).includes(name)){
    try{
      const preset=manager?.getCompletionPresetByName?.(name);
      const live=!prefs.preset&&api==='openai'?ctx.chatCompletionSettings:null;
      const scripts=live?.extensions?.regex_scripts??preset?.extensions?.regex_scripts??
        (name===current&&api===ctx.mainApi?manager?.readPresetExtensionField?.({path:'regex_scripts'}):null);
      rules.push(...list(scripts));
    }catch{/* Unavailable preset extensions are skipped. */}
  }
  return rules;
}
function regexWorker(){
  self.onmessage=({data:{texts,rules,depths,placements}})=>{
    const out=texts.map((original,i)=>{
      let text=original,limited=false;
      for(const rule of rules){
        if(!rule.placement.includes(placements[i]))continue;
        if(rule.minDepth>depths[i]||(rule.maxDepth!=null&&rule.maxDepth>=0&&rule.maxDepth<depths[i]))continue;
        try{
          const source=rule.findRegex,slash=source.lastIndexOf('/');
          const regex=source.startsWith('/')&&slash>0?new RegExp(source.slice(1,slash),source.slice(slash+1)):new RegExp(source);
          const replacement=rule.replaceString.replace(/\{\{match\}\}/gi,'$$&');
          let count=0,size=0;
          const next=text.replace(regex,(...args)=>{
            if(++count>1000)throw Error();
            const groups=typeof args.at(-1)==='object'?args.at(-1):{};
            let expanded=0;
            const result=replacement.replace(/\$(\$|&|\d{1,2}|<[^>]+>)/g,(_,key)=>{
              const part=key==='$'?'$':key==='&'?args[0]:key.startsWith('<')?groups[key.slice(1,-1)]??'':
                Number(key)<args.length-(typeof args.at(-1)==='object'?3:2)?args[Number(key)]??'':'';
              let trimmed=part;
              for(const s of rule.trimStrings)if(s)trimmed=trimmed.replaceAll(s,'');
              if((expanded+=trimmed.length)>500000)throw Error();
              return trimmed;
            });
            if((size+=result.length)>500000)throw Error();
            return result;
          });
          if(next.length<=500000)text=next;else limited=true;
        }catch{limited=true;}
      }
      return {text,limited};
    });
    self.postMessage(out);
  };
}
function safeDeclarations(style){
  const output=[];
  for(const name of style){
    if(!/^(?:color|background(?:-color|-image)?|font(?:-size|-weight|-family|-style)?|line-height|letter-spacing|text-align|text-shadow|white-space|overflow-wrap|border(?:-[a-z-]+)?|box-shadow|padding(?:-\w+)?|margin(?:-\w+)?|width|max-width|display|flex(?:-\w+)?|gap|justify-content|align-items|grid-template-columns|opacity)$/.test(name))continue;
    const value=style.getPropertyValue(name);
    if(/[\\@{};<>]|url\s*\(|image-set|image\s*\(|paint\s*\(|var\s*\(|attr\s*\(|element\s*\(|\/\*/i.test(value))continue;
    if(name==='display'&&value==='none')continue;
    output.push(name+':'+value);
  }
  return output.join(';');
}
function present(node,source,limited){
  const doc=client.document;
  const template=doc.createElement('template');
  template.innerHTML=source.replace(/^\s*\x60\x60\x60(?:html|css)?\s*$/gmi,'');
  const wrapper=doc.createElement('span');wrapper.className='decoration';
  const root=wrapper.attachShadow({mode:'open'});
  const styles=doc.createElement('style');
  styles.textContent=':host{display:block;contain:content;overflow-wrap:anywhere}*{box-sizing:border-box;max-width:100%}div,section,article,table,details{white-space:normal}summary,button{cursor:pointer;min-height:40px}button{background:transparent;border:1px solid currentColor;border-radius:8px;color:inherit;font:inherit}pre{white-space:pre-wrap}';
  root.append(styles);
  let count=0,styleBudget=64000;
  const build=(parent,output,depth=0)=>{
    if(depth>32)throw Error();
    for(const el of parent.childNodes){
      if(++count>3000)throw Error();
      if(el.nodeType===3){output.append(el.nodeValue);continue;}
      if(el.nodeType!==1)continue;
      const tag=el.localName;
      if(el.hidden||el.style?.display==='none'||el.style?.visibility==='hidden'||/^(script|iframe|object|embed|link|meta|svg|math|template|form|input|textarea|noscript|updatevariable|initvar|title)$/.test(tag)){
        limited=true;continue;
      }
      if(tag==='style'){
        if((styleBudget-=el.textContent.length)<0||!client.CSSStyleSheet){limited=true;continue;}
        const sheet=new client.CSSStyleSheet();sheet.replaceSync(el.textContent);
        for(const rule of sheet.cssRules){
          const selector=rule.selectorText;
          if(selector&&selector.length<250&&/^[\w\s.#,>+-]+$/.test(selector))styles.textContent+=selector+'{'+safeDeclarations(rule.style)+'}';
        }
        continue;
      }
      if(tag==='img'||tag==='video'){
        try{
          const url=new URL(el.getAttribute('src')||el.querySelector('source')?.getAttribute('src'));
          if(url.protocol!=='https:'||url.username||url.password)throw Error();
          const load=doc.createElement('button');load.type='button';
          load.textContent=(tag==='video'?'加载视频':'加载图片')+' · '+url.hostname;
          load.onclick=e=>{
            if(!e.isTrusted)return;
            const media=doc.createElement(tag);media.referrerPolicy='no-referrer';
            if(tag==='video'){media.controls=true;media.playsInline=true;media.preload='metadata';}
            else media.alt=el.getAttribute('alt')||'配图';
            media.onerror=()=>media.replaceWith('媒体未能加载');
            media.src=url.href;load.replaceWith(media);
          };
          output.append(load);
        }catch{limited=true;}
        continue;
      }
      if(!/^(div|section|article|header|footer|main|aside|span|p|h[1-6]|strong|b|i|em|small|del|hr|br|ul|ol|li|details|summary|blockquote|pre|code|table|thead|tbody|tr|td|th|ruby|rt|mark|s|u|time)$/.test(tag)){
        build(el,output,depth+1);continue;
      }
      const child=doc.createElement(tag);
      child.className=el.className;child.id=el.id;
      if(tag==='details')child.open=el.open;
      child.style.cssText=safeDeclarations(el.style);build(el,child,depth+1);output.append(child);
    }
  };
  build(template.content,root);
  if(!Array.from(root.childNodes).slice(1).some(n=>n.textContent.trim())){if(limited)node.append(' 部分美化暂不支持。');return;}
  node.replaceChildren(wrapper);
  if(limited)node.append('部分美化暂不支持，不影响继续试吃。');
}
function decorate(entries,rules){
  const active=rules.filter(r=>r&&!r.disabled&&(!r.promptOnly||r.markdownOnly)&&Array.isArray(r.placement)&&
    typeof r.findRegex==='string'&&r.findRegex.length<=4096&&typeof r.replaceString==='string'&&r.replaceString.length<=100000)
    .slice(0,128).map(({findRegex,replaceString,minDepth,maxDepth,placement,trimStrings})=>({
      findRegex,replaceString,minDepth,maxDepth,placement,trimStrings:Array.isArray(trimStrings)?trimStrings.filter(s=>typeof s==='string').slice(0,32):[]
    }));
  const signature=JSON.stringify(active);
  if(cacheRules!==signature){dropPreviews();cacheRules=signature;}
  const targets=entries.filter(({raw,placement=2})=>raw&&raw.length<500000&&(active.some(r=>r.placement.includes(placement))||placement!==1&&/<[a-z]/i.test(raw)));
  if(!targets.length)return;
  const texts=targets.map(({raw})=>raw.replace(/\{\{char\}\}/gi,()=>localItem.name).replace(/\{\{user\}\}/gi,()=>person().name));
  const apply=results=>{
    results.forEach(({text,limited},i)=>{
      const {node}=targets[i];if(!node.isConnected)return;
      try{
        if(targets[i].placement===1&&text===texts[i])return;
        if(/<[a-z]/i.test(text)||text!==texts[i]){
          present(node,text,limited);
          const outer=node.closest('.modelNotes'),shadow=node.querySelector('.decoration')?.shadowRoot;
          if(outer&&shadow?.querySelector('details'))outer.replaceWith(node);
        }
        else if(limited)node.append(' 部分美化暂不支持。');
      }catch{node.append(' 部分美化暂不支持，不影响继续试吃。');}
    });
    updateScroll();if(replyAnchor)locateReply();else restoreAfterDecoration?.();restoreAfterDecoration=null;
  };
  if(!active.length){apply(texts.map(text=>({text})));return;}
  const keys=texts.map((text,i)=>text.length<=32768?(targets[i].placement??2)+':'+targets[i].depth+':'+text:null);
  const results=keys.map(k=>previews.get(k)?.value);
  const missing=[];
  results.forEach((v,i)=>{if(!v)missing.push(i);else retainPreview(keys[i],v);});
  if(!missing.length){apply(results);return;}
  let worker,url,timer;
  const dispose=()=>{clearTimeout(timer);worker?.terminate();if(url)client.URL.revokeObjectURL(url);};
  renderer=dispose;
  const fallback=()=>{if(renderer===dispose){dispose();renderer=null;apply(texts.map(text=>({text,limited:true})));}};
  try{
    url=client.URL.createObjectURL(new Blob(['('+regexWorker.toString()+')()'],{type:'text/javascript'}));
    worker=new client.Worker(url);
    worker.onerror=fallback;
    worker.onmessage=e=>{if(renderer===dispose){dispose();renderer=null;e.data.forEach((v,j)=>{const i=missing[j];results[i]=v;if(cacheRules===signature)retainPreview(keys[i],v);});apply(results);}};
    timer=setTimeout(fallback,900);worker.postMessage({texts:missing.map(i=>texts[i]),depths:missing.map(i=>targets[i].depth),placements:missing.map(i=>targets[i].placement??2),rules:active});
  }catch{fallback();}
}

// Only the hosted profile and reader backup touch these records.
let privateNotes=[],privateTags=[],noteVersion=0,noteReadFailed=false;
const noteDrafts=new Map(),pendingNotes=new Set(),verifiedFiles=new Map();
async function loadPrivateNotes(){
  try{
    const data=await new Promise((resolve,reject)=>{
      const r=db.transaction('reader').objectStore('reader').get('private-notes-v1');
      r.onsuccess=()=>resolve(r.result);r.onerror=reject;
    });
    if(disposed)return;
    privateNotes=validateNotes(data?.records??[]);privateTags=validateNotes(data?.tags??[]);
    verifiedFiles.clear();pendingNotes.clear();
    noteVersion=data?.version??0;noteReadFailed=false;
  }catch{noteReadFailed=true;}
}
function noteStats(){
  if(noteReadFailed)return '私人备注暂时无法读取，原数据未更改。';
  const files=hosted.list();
  const present=new Set(files.map(f=>f.name));
  const missing=privateNotes.filter(n=>pendingNotes.has(n.id)||
    (!(n.cardKey.startsWith('f:')&&present.has(verifiedFiles.get(n.id)))&&notePending(n,files))).length;
  return '私人备注 · '+privateNotes.length+' 条 · '+pretty(bytes(privateNotes))+(missing?' · '+missing+' 条待重新关联':'');
}
function noteAddress(target){
  if(target.cardKey.startsWith('i:')&&!target.scoped)return JSON.stringify([target.cardKey,target.ref]);
  return JSON.stringify([target.cardKey,target.filename,target.profile,target.story,target.ref]);
}
function noteStamp(record){
  return new Date(record.modified).toLocaleString('zh-CN',{hour12:false});
}
function noteContextActive(item,element){
  return !disposed&&localItem===item&&$('sheet').open&&$('sheet').dataset.view==='privateNote'&&element.isConnected;
}
async function showNoteProfile(feedback=''){
  const item=localItem;
  if(!item||item.loading)return;
  sheet(item.name,[['内嵌世界书',openLore]]);
  $('sheet').dataset.view='privateNote';
  const area=$('items'),box=document.createElement('section'),profile=document.createElement('p');
  box.className='privateNotes';box.setAttribute('aria-label','私人备注');
  profile.textContent=item.profile||'此角色没有填写人设。';area.prepend(box);area.append(profile);
  const card=library.stats().card;
  if(!card?.trial||!item.cardKey)return;
  const status=document.createElement('div');status.role='status';status.className='memoStatus';box.append(status);
  status.textContent='正在核对备注…';
  const files=hosted.list();
  const identity=await noteIdentity(item,card,files);
  if(!noteContextActive(item,box))return;
  const slots=[['角色备注',null],['开场 '+(item.index+1)+' / '+item.count+' 备注',item.ref||'']];
  let missing=0;
  for(const n of privateNotes){
    if(n.filename!==item.filename&&n.cardKey!==item.cardKey&&!sameNoteCard(n,identity,identity.files))continue;
    if(notePending(n,files,identity)){pendingNotes.add(n.id);missing++;}
    else {pendingNotes.delete(n.id);verifiedFiles.set(n.id,item.filename);}
  }
  for(const [label,ref] of slots){
    if(ref!==null&&!item.count)continue;
    const target=noteTarget(identity,ref);
    const {record,blocked}=resolveNote(privateNotes,target,identity.files);
    const b=document.createElement('button');b.type='button';b.className='memoRow';
    b.id=ref===null?'cardMemo':'openingMemo';
    const name=document.createElement('strong'),state=document.createElement('span');
    name.textContent=label;
    const draft=target&&noteDrafts.get(noteAddress(target));
    state.textContent=blocked?'无法唯一定位':draft?'有草稿':record?'已保存':'写一条';
    b.append(name,state);b.disabled=blocked||noteReadFailed;
    if(!b.disabled)b.onclick=()=>editPrivateNote(item,identity,target,record);
    box.append(b);
  }
  if(!noteReadFailed){
    for(const ref of [null,item.ref||'']){
      const target=noteTarget(identity,ref);
      if(!target)continue;
      const {blocked,record}=resolveNote(privateTags,target,identity.files);
      const b=tool((ref?'开场 '+(item.index+1):'角色')+'私人标签'+(record?' · '+record.text.slice(0,48):''),()=>editFlavorTags(item,target,record));
      b.disabled=!!blocked;box.append(b);
    }
  }
  status.textContent=noteReadFailed?'备注读取失败，请重新打开酒果。':
    [feedback||'私人备注 · 仅本机可见，不发给模型',missing?missing+' 条待重新关联，内容已保留。':'',
      item.count&&!item.ref?'无法识别开场，请通过 HTTPS 或本机地址打开。':''].filter(Boolean).join('\n');
}
function editPrivateNote(item,identity,target,record,mode='profile',back=null){
  const detached=mode==='journal';
  if(disposed||!detached&&item!==localItem)return;
  const active=()=>detached?!disposed&&wrap.isConnected&&$('sheet').open:noteContextActive(item,wrap);
  const finish=message=>back?back(message):mode==='quick'?$('sheet').close():showNoteProfile(message);
  const card=target.ref===null,key=noteAddress(target),draft=noteDrafts.get(key);
  const title=detached?item.label:card?'角色备注':'开场 '+(item.index+1)+' / '+item.count+' 备注';
  const original=record?.text??'',version=noteVersion;
  sheet(title,[]);
  $('sheet').dataset.view='privateNote';
  const area=$('items'),wrap=document.createElement('section');wrap.className='privateNotes';
  const context=document.createElement('p'),input=document.createElement('textarea'),status=document.createElement('div');
  context.textContent=item.name+' · '+item.filename+(card?'':'\n'+(item.body||'').trim().slice(0,68));
  input.id='memoText';input.setAttribute('aria-label',title);
  input.placeholder=card?'人物特点、想玩的梗，或是当初吸引你的地方……':'这段故事有什么值得记住的？';
  input.value=draft?.text??original;input.spellcheck=false;input.autocomplete='off';
  status.className='memoStatus';status.role='status';
  const stamp=record?'最近修改 · '+noteStamp(record):'仅保存在本机';
  const controls=document.createElement('div');controls.className='memoActions';
  function button(label,id,action){
    const b=document.createElement('button');b.type='button';b.textContent=label;b.id=id;b.onclick=action;
    return b;
  }
  const save=button('保存','memoSave',()=>commit(false));save.className='primary';
  const cancel=button('取消','memoCancel',()=>{noteDrafts.delete(key);finish();});
  const remove=button('删除这条备注','memoDelete',()=>{
    status.textContent='确认删除这条备注？删除后无法撤销。';
    input.readOnly=true;remove.hidden=true;
    const back=button('返回编辑','memoBack',()=>{
      controls.replaceChildren(cancel,save);input.readOnly=false;remove.hidden=false;changed();
    });
    const confirm=button('确认删除','memoConfirm',()=>{
      controls.replaceChildren(cancel,save);remove.hidden=false;commit(true);
    });
    controls.replaceChildren(back,confirm);back.focus();
  });
  if(!detached&&item.count){
    const tabs=document.createElement('div');tabs.className='memoActions';
    for(const ref of [null,item.ref||'']){
      const dest=noteTarget(identity,ref),match=resolveNote(privateNotes,dest,identity.files);
      const b=button(ref===null?'角色备注':'开场 '+(item.index+1)+' 的备注',ref===null?'memoCardTab':'memoStoryTab',
        ()=>editPrivateNote(item,identity,dest,match.record,mode));
      b.disabled=!!match.blocked;b.setAttribute('aria-pressed',String(ref===target.ref));tabs.append(b);
    }
    wrap.append(tabs);
  }
  controls.append(cancel,save);wrap.append(context,input,status,controls);
  if(record)wrap.append(remove);
  area.append(wrap);
  function changed(){
    const dirty=input.value!==original;
    if(dirty)noteDrafts.set(key,{text:input.value});else noteDrafts.delete(key);
    status.textContent=(dirty?'草稿未保存 · ':'')+stamp;
    save.disabled=!dirty||!input.value.trim();
  }
  input.oninput=changed;changed();
  let savingNote=false;
  async function commit(deleting){
    if(savingNote||!active()||(!deleting&&(!input.value.trim()||input.value===original)))return;
    const file=hosted.list().find(f=>f.name===item.filename);
    if(!detached&&(!file||target.cardKey.startsWith('i:')&&file.uid!=null&&'i:'+file.uid!==target.cardKey)){
      status.textContent='角色卡已变化，未写入。草稿仍在本次会话。';return;
    }
    savingNote=true;for(const tab of wrap.querySelectorAll('[aria-pressed]'))tab.disabled=true;
    input.readOnly=true;save.disabled=cancel.disabled=remove.disabled=true;
    status.textContent=deleting?'正在删除…':'正在保存…';
    const records=deleting?privateNotes.filter(n=>n.id!==record.id):
      editNote(privateNotes,target,record,input.value,uuid(),Date.now());
    try{
      await persistReader(null,null,{version,records});
      noteDrafts.delete(key);
      if(record){pendingNotes.delete(record.id);verifiedFiles.delete(record.id);}
      if(active())finish(deleting?'这条备注已删除。':'备注已保存。');
    }catch(e){
      if(e.message==='stale')await loadPrivateNotes();
      if(!active())return;
      for(const tab of wrap.querySelectorAll('[aria-pressed]'))tab.disabled=!noteTarget(identity,tab.id==='memoCardTab'?null:item.ref||'');
      savingNote=false;input.readOnly=false;save.disabled=cancel.disabled=remove.disabled=false;
      if(e.message==='stale'){
        save.disabled=remove.disabled=true;
        status.textContent='别处已修改，请关闭后重新查看。草稿已保留。';
      }else status.textContent=deleting?'删除失败，原备注仍在。':'保存失败，输入已保留。请检查存储空间后重试。';
    }
  }
}

async function toggleImportNotes(){
  const next=!prefs.importNotes;
  if(!hosted.journal.set(next))return sheet('未能开启',[],'当前宿主不支持导入提醒，仍可用角色名旁的笔。');
  prefs.importNotes=next;
  try{await persistReader(prefs,saves);if(!disposed)mainMenu();}
  catch{prefs.importNotes=!next;hosted.journal.set(!next);if(!disposed)sheet('设置未保存',[],'请检查本机存储空间。');}
}
async function syncPen(){
  const item=localItem,card=library?.stats().card;
  if(!item?.cardKey||!card?.trial)return;
  let pen=$('memoPen');
  if(!pen){
    pen=document.createElement('button');pen.type='button';pen.id='memoPen';
    pen.innerHTML='<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4M4 16l4 4"/></svg>';
    $('title').append(pen);
  }
  pen.disabled=true;pen.setAttribute('aria-label','随手记');
  const identity=await noteIdentity(item,card,hosted.list());
  if(disposed||item!==localItem||!pen.isConnected)return;
  const targets=[noteTarget(identity),noteTarget(identity,item.ref||'')];
  const values=targets.map(t=>resolveNote(privateNotes,t,identity.files));
  const marked=values.some(v=>v.record);
  pen.classList.toggle('written',marked);pen.setAttribute('aria-label',marked?'随手记，已有备注':'随手记');
  pen.disabled=false;
  pen.onclick=e=>{
    e.stopPropagation();
    if(noteReadFailed||values.every(v=>v.blocked))return showNoteProfile();
    const i=values[0].blocked||(!values[1].blocked&&!values[0].record&&values[1].record)?1:0;
    editPrivateNote(item,identity,targets[i],values[i].record,'quick');
  };
}

const diaryState={query:'',top:0,limit:16};
let panelTask;
function stopPanelTask(){panelTask?.abort();panelTask=null;}
function beginPanelTask(){
  stopPanelTask();panelTask=new AbortController();return panelTask.signal;
}
function el(tag,text,cls){
  const n=document.createElement(tag);
  if(text!=null)n.textContent=text;
  if(cls)n.className=cls;
  return n;
}
function tool(text,action){
  const b=el('button',text);b.type='button';b.onclick=action;return b;
}
function thumb(file){
  const img=el('img');img.alt='';img.loading='lazy';img.width=36;img.height=44;
  img.onerror=()=>img.replaceWith(el('span',Array.from(file.title)[0],'diaryAvatar'));img.src=hosted.thumbnail(file.name);return img;
}
function fileForNote(n,files){
  const uid=n.cardKey.startsWith('i:')&&!n.scoped?files.filter(f=>'i:'+f.uid===n.cardKey):[];
  if(uid.length===1)return uid[0];
  return files.find(f=>f.name===n.filename)??files.find(f=>f.name===verifiedFiles.get(n.id));
}
async function locateNote(n,signal,files=hosted.list()){
  const file=fileForNote(n,files);
  if(!file)return null;
  const {identity,card}=await hosted.inspectFile(file,signal,files);
  const target=noteTarget(identity,n.ref);
  if(!target||resolveNote(privateNotes,target,identity.files).record?.id!==n.id)return null;
  return {file,target,index:identity.refs.indexOf(n.ref),name:card.name||file.title};
}
async function jumpResult(target){
  const row=library.catalog('').find(r=>r.filename===target.filename);
  if(!row)return false;
  $('sheet').close();
  const preferred=[...trials.entries()].filter(([key,h])=>key.startsWith(row.id+':')&&h.length).map(([key])=>key).reverse();
  const ok=await library.exact(row.id,target,preferred);
  if(ok===false&&!disposed)sheet('内容已变化',[],'无法核对这张卡或开场，请刷新后再试。');
  return ok;
}
async function bindNote(n){
  const item=localItem,card=library.stats().card,version=noteVersion;
  if(!item?.cardKey||!card?.trial)return diary('请先刷到要关联的角色卡。');
  const signal=beginPanelTask();
  const identity=await noteIdentity(item,card,hosted.list());
  if(signal.aborted||item!==localItem)return;
  const target=noteTarget(identity,n.ref===null?null:item.ref||'');
  const match=resolveNote(privateNotes,target,identity.files);
  if(match.blocked||match.record)return diary('目标无法唯一识别或已有备注，请选择其他目标。');
  const label=item.name+' · '+item.filename+(n.ref===null?' · 角色备注':' · 开场 '+(item.index+1)+'\n'+item.body.slice(0,100));
  const confirm=tool('确认关联到这里',async()=>{
      confirm.disabled=true;
      const signal=beginPanelTask();
      try{
        const fresh=await hosted.inspectFile({name:item.filename},signal);
        const dest=noteTarget(fresh.identity,target.ref);
        if(signal.aborted||disposed)return;
        if(item!==localItem||!dest||noteAddress(dest)!==noteAddress(target)||version!==noteVersion)throw Error();
        const records=privateNotes.map(r=>r.id===n.id?{...r,...dest,modified:Date.now()}:r);
        await persistReader(null,null,{version,records:validateNotes(records)});
        pendingNotes.delete(n.id);verifiedFiles.delete(n.id);
        const draft=noteDrafts.get(noteAddress(n));
        if(draft){noteDrafts.delete(noteAddress(n));noteDrafts.set(noteAddress(dest),draft);}
        if(!disposed&&!signal.aborted)diary('关联已更新。');
      }catch{if(!signal.aborted&&!disposed)diary('关联失败，原备注已保留。请重新核对目标。');}
  });
  sheet('确认重新关联？',[['取消',()=>diary()]],label+'\n\n'+n.text);
  $('items').append(confirm);
}
function diary(message=''){
  sheet('品尝手记',[]);$('sheet').dataset.view='diary';
  const area=$('items'),q=el('input'),status=el('div',message,'memoStatus'),list=el('div'),more=tool('显示更多',()=>{diaryState.limit+=16;render();});
  q.id='diaryQuery';q.type='search';q.placeholder='搜索私人备注';q.setAttribute('aria-label',q.placeholder);q.value=diaryState.query;
  area.append(q,status,list,more);
  const remember=()=>{diaryState.top=$('sheet').scrollTop;};
  async function render(){
    const signal=beginPanelTask(),files=hosted.list(),term=q.value.trim().toLowerCase();
    const notes=privateNotes.filter(n=>n.text.toLowerCase().includes(term)).sort((a,b)=>b.modified-a.modified);
    list.replaceChildren();more.hidden=notes.length<=diaryState.limit;
    status.textContent=message||(notes.length?notes.length+' 条 · 最近修改在前':term?'没有匹配的备注':'在角色名旁点笔，记下心动的地方。');
    const tasks=[];
    for(const n of notes.slice(0,diaryState.limit)){
      const row=el('article',null,'diaryRow'),head=el('div'),label=el('strong',n.filename),date=el('small',noteStamp(n));
      const body=el('div',n.text.slice(0,180),'diaryText'),actions=el('div',null,'journalActions');
      head.append(label);row.append(head,date,body);
      if(n.text.length>180){
        const expand=tool('展开全文',()=>{
          const open=expand.textContent==='展开全文';
          body.textContent=open?n.text:n.text.slice(0,180);expand.textContent=open?'收起全文':'展开全文';
        });row.append(expand);
      }
      let info=null;
      const open=tool('回到故事',async()=>{
        remember();open.disabled=true;
        try{
          const fresh=await locateNote(n,signal);
          if(signal.aborted)return;
          if(fresh){await jumpResult(fresh.target);return;}
        }catch{}
        if(!signal.aborted)diary('卡或开场已变化，请重新核对。');
      });
      open.disabled=true;
      const edit=tool('编辑 / 删除',()=>{
        remember();
        const item={name:info?.name||'待重新关联',filename:info?.file.name||n.filename,label:n.ref===null?'角色备注':info?'开场 '+(info.index+1)+' 备注':'开场备注'};
        const {id,text,modified,...target}=n;
        editPrivateNote(item,null,target,n,'journal',msg=>diary(msg));
      });
      const bind=tool('关联当前'+(n.ref?'开场':'角色'),()=>{remember();bindNote(n);});bind.hidden=true;
      actions.append(open,edit,bind);row.append(actions);list.append(row);
      tasks.push(async()=>{
        try{info=await locateNote(n,signal,files);}catch{}
        if(signal.aborted)return;
        const kind=n.ref===null?'角色备注':info?'开场 '+(info.index+1):'开场备注';
        label.textContent=(info?.name||n.filename)+' · '+kind+(info?'':' · 待重新关联');
        if(info){head.prepend(thumb(info.file));date.textContent=info.file.name+' · '+noteStamp(n);open.disabled=false;verifiedFiles.set(n.id,info.file.name);pendingNotes.delete(n.id);}
        else{bind.hidden=false;pendingNotes.add(n.id);}
      });
    }
    $('sheet').scrollTop=diaryState.top;
    for(const run of tasks){if(signal.aborted)return;await run();}
  }
  q.oninput=()=>{message='';diaryState.query=q.value;diaryState.top=0;diaryState.limit=16;render();};
  render();
}

// The saved recipe excludes keys. Only an explicit refresh requests the model catalog.
function connectionEditor(area,record,fields){
  const {name,body,extra,keyField,output,timeout,save,error}=fields;
  const panel=$('sheet'),form=el('section',null,'connectionEditor');
  const source=el('select'),choices=el('select');
  const addOption=(select,value,title)=>{const o=el('option',title);o.value=value;select.append(o);};
  addOption(source,'direct','独立 API');addOption(source,'host','酒馆连接列表');
  addOption(choices,'','新建配置');
  for(const c of prefs.connections)addOption(choices,c.id,c.name);
  choices.value=record.id||'';
  const row=(title,control,...tools)=>{
    const label=el('div',null,'connectionRow');control.setAttribute('aria-label',title);
    label.append(el('span',title),control,...tools);form.append(label);return label;
  };
  area.replaceChildren(form);
  let pending,ids=[],confirming=false;
  const result=el('div',null,'memoStatus'),list=el('div',null,'modelChoices');
  result.role='status';list.hidden=true;
  function cancel(){
    pending?.abort();pending=null;ids=[];list.hidden=true;list.replaceChildren();result.textContent='';
    refresh.disabled=false;
  }
  function leave(){
    cancel();keyField.value='';probe?.abort();panel.removeEventListener('close',closed);
  }
  function closed(){if(!panel.open||!form.isConnected)leave();}
  panel.addEventListener('close',closed);
  function change(id){
    const next=prefs.connections.find(c=>c.id===id);
    leave();editRecord(true,next);
  }
  source.onchange=()=>{leave();connectionsMenu('api');};
  choices.onchange=()=>change(choices.value);
  const add=tool('＋',()=>change('')),remove=tool('删除',async()=>{
    if(!confirming){confirming=true;remove.textContent='确认';error.textContent='再点确认将删除此独立连接和本次密钥。';return;}
    const next={...prefs,connections:prefs.connections.filter(c=>c.id!==record.id),limits:{...prefs.limits}};
    delete next.limits[record.id];
    if(next.api===record.id)next.api='';
    remove.disabled=true;
    try{
      await persistReader(next,saves);
      if(disposed)return;
      apiKeys.delete(record.id);Object.assign(prefs,next);renderPerson();
      if(form.isConnected&&panel.open){leave();connectionsMenu('api');}
    }catch{error.textContent='删除失败，原配置已保留。';remove.disabled=false;}
  });
  add.setAttribute('aria-label','新建连接');remove.disabled=!record.id;
  row('API 来源',source);
  name.placeholder='新建配置';choices.setAttribute('aria-label','连接配置');
  const combo=row('配置预设',name,choices,add,remove);combo.classList.add('configLine');
  row('URL',body);row('Key',keyField);
  const refresh=tool('↻',loadModels);refresh.id='refreshModels';refresh.setAttribute('aria-label','刷新模型列表');
  row('模型',extra,refresh);form.append(list,result);
  row('超时 (秒)',timeout);row('回复上限',output);
  form.append(error,save);
  body.addEventListener('input',cancel);keyField.addEventListener('input',cancel);
  function show(all=false){
    list.replaceChildren();
    const term=all?'':extra.value.trim().toLowerCase();
    const found=ids.filter(id=>id.toLowerCase().includes(term));
    list.hidden=!ids.length;
    if(!ids.length)return;
    result.textContent='匹配 '+found.length+' / '+ids.length+' 个模型';
    let shown=0;
    function append(){
      for(const id of found.slice(shown,shown+30)){
        list.append(tool(id,()=>{extra.value=id;list.hidden=true;result.textContent='已选择模型';}));
      }
      shown+=30;
      if(shown<found.length){const more=tool('显示更多',()=>{more.remove();append();});list.append(more);}
    }
    append();
  }
  extra.addEventListener('input',()=>show());
  extra.addEventListener('focus',()=>show(true));
  async function loadModels(){
    if(probe)return;
    cancel();
    const job=pending=new AbortController();
    refresh.disabled=true;result.textContent='正在获取模型列表…';
    try{
      const route=liveRoute({},record.id||'draft',{endpoint:body.value.trim(),model:'lookup'});
      const url=new URL(route.url);url.pathname=url.pathname.replace(/\/chat\/completions$/,'/models');
      const token=keyField.value.trim().replace(/^Bearer\s+/i,'')||tokenFor(route);
      const response=await client.fetch(url.href,{method:'GET',signal:job.signal,headers:token?{Authorization:'Bearer '+token}:{},
        credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store'});
      if(!response.ok)throw Error('HTTP '+response.status);
      const data=await response.json().catch(()=>{throw Error('not-json');});
      if(job!==pending||!form.isConnected||!panel.open)return;
      ids=[...new Set((Array.isArray(data?.data)?data.data:[]).map(m=>m?.id).filter(v=>typeof v==='string'&&v.trim()&&!/[\r\n]/.test(v)))];
      if(ids.length)show(true);else result.textContent='没有可选模型，请手动填写完整 ID。';
    }catch(e){
      if(job===pending)result.textContent='获取模型失败 · '+sendError(e instanceof TypeError?Error('direct-network'):e);
    }finally{if(job===pending){pending=null;refresh.disabled=false;}}
  }
}

const repo=/^[\w-]+\/[\w-][\w.-]*$/.test(releaseConfig.repository)?releaseConfig.repository:'';
let updateRequest,latestRelease;
const updatePrefs={auto:false,last:0,ignore:'',later:0};
function newer(version){
  if(!/^\d+\.\d+\.\d+$/.test(version))return false;
  const base=releaseConfig.version.split('.').map(Number);
  for(const [i,v] of version.split('.').map(Number).entries())if(v!==base[i])return v>base[i];
  return false;
}
function saveUpdates(){
  try{
    const tx=db.transaction('reader','readwrite');
    tx.objectStore('reader').put({...updatePrefs},'update-settings');
    tx.onabort=()=>{if(!disposed)warnStorage();};
  }catch{warnStorage();}
}
function initUpdates(){
  if(!repo||!db)return;
  const r=db.transaction('reader').objectStore('reader').get('update-settings');
  r.onsuccess=()=>{
    if(disposed)return;
    const value=r.result;
    if(value)Object.assign(updatePrefs,value);
    if(newer(updatePrefs.available??''))latestRelease={version:updatePrefs.available,notes:'请重新检查以读取更新说明。'};
    cloudDot();
    if(updatePrefs.auto&&Date.now()-updatePrefs.last>=86400000)checkUpdates(false);
  };
}
function cloudDot(){
  $('cloudUpdate')?.classList.toggle('available',!!latestRelease&&updatePrefs.ignore!==latestRelease.version&&Date.now()>=updatePrefs.later);
}
function mountCloud(){
  const button=tool('酒果 v'+releaseConfig.version,()=>repo?checkUpdates(true):updatePanel());
  button.id='cloudUpdate';button.setAttribute('aria-label','检查更新 · 酒果 v'+releaseConfig.version);
  button.insertAdjacentHTML('beforeend','<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M7 18H6a4.5 4.5 0 0 1-.3-9 6.5 6.5 0 0 1 12.6 1 4 4 0 0 1-.3 8h-1M12 21V11m-4 4 4-4 4 4"/></svg>');
  $('items').append(button);cloudDot();
}
function updatePanel(status=''){
  const actions=[];
  if(repo){
    actions.push(['每日自动检查 · '+(updatePrefs.auto?'开':'关'),()=>{
      updatePrefs.auto=!updatePrefs.auto;saveUpdates();updatePanel();
    }]);
    if(latestRelease){
      const {version,notes,asset}=latestRelease;
      actions.push([asset?'下载当前渠道更新':'打开 Release',()=>{
        const path='https://github.com/'+repo+'/releases/';
        client.open(asset?path+'download/v'+version+'/'+asset:path+'tag/v'+version,'_blank','noopener,noreferrer');
        updatePanel('下载后请手动更新，保留原有数据。');
      }],['稍后提醒',()=>{updatePrefs.later=Date.now()+86400000;saveUpdates();mainMenu();}],
      ['忽略此版本',()=>{updatePrefs.ignore=version;saveUpdates();mainMenu();}]);
      status+='\n酒果 v'+releaseConfig.version+' → v'+version+'\n'+notes;
    }
  }else status='尚未配置公开更新仓库。当前版本不会联网检查。';
  actions.push(['返回设置',mainMenu]);
  sheet('酒果 v'+releaseConfig.version,actions,status);$('sheet').dataset.view='update';
}
async function checkUpdates(manual){
  if(!repo||disposed)return;
  if(manual)updatePanel('正在检查更新…');
  if(updateRequest)return;
  const job=updateRequest=new AbortController(),timer=setTimeout(()=>job.abort(),12000);
  updatePrefs.last=Date.now();saveUpdates();
  let result='检查失败，请稍后重试。';
  try{
    const r=await client.fetch('https://api.github.com/repos/'+repo+'/releases/latest',{
      credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:job.signal});
    if(!r.ok)throw Error();
    const data=await r.json(),version=String(data.tag_name??'').replace(/^v/,'');
    if(!/^\d+\.\d+\.\d+$/.test(version)||data.draft||data.prerelease)throw Error();
    const file='Jiuguo-v'+version+(owner===host?'-extension.zip':'-helper.json');
    latestRelease=newer(version)?{version,notes:String(data.body||'暂无更新说明').slice(0,5000),
      asset:data.assets?.some(a=>a.name===file)?file:''}:null;
    updatePrefs.available=latestRelease?.version??'';saveUpdates();
    result=latestRelease?'发现新版本':'已是最新版本。';
  }catch{}finally{clearTimeout(timer);updateRequest=null;}
  if(disposed)return;
  cloudDot();
  if($('sheet').open&&$('sheet').dataset.view==='update')updatePanel(result);
}


const flavorRanges={names:'卡名与文件名',author:'作者标签和备注',summary:'简介',profile:'角色设定（可能剧透）',titles:'开场标题和副标题',body:'开场正文',notes:'私人备注',tags:'私人标签',related:'也找近义梗'};
const families=[['和离','协议离婚','协议离异'],['破镜重圆','旧情复燃','前任复合','复合'],['久别重逢','多年后重逢','久别再会'],['先婚后爱','婚后恋爱'],['契约婚姻','协议结婚'],['青梅竹马','两小无猜'],['双向暗恋','互相暗恋']];
const lower=s=>s.toLowerCase();
function flavorTerms(query,related){
  const words=[...new Set(lower(query.trim()).split(/\s+/u).filter(Boolean))];
  return words.filter(w=>w!=='-').map(w=>{
    const exclude=w.startsWith('-'),term=exclude?w.slice(1):w;
    const group=related&&families.find(a=>a.includes(term));
    return {term,exclude,variants:[term,...(group||[]).filter(v=>v!==term)]};
  });
}
function findPhrase(fields,term,blocked){
  for(const word of term.variants){
    for(const f of fields){
      const alias=word!==term.term;
      if((alias||f.tag)&&(blocked.has(term.term)||blocked.has(word))&&!f.manual)continue;
      let index=f.norm.indexOf(word);
      while(index!==-1){
        const negative=/(?:并非|不是|没有|不含|不走|拒绝|无|非|不|没)\s*(?:真的|想要|会|想|再)?\s*$/u.test(f.norm.slice(Math.max(0,index-10),index));
        if(!negative||!alias&&!f.tag&&!term.exclude){
          const start=Math.max(0,index-24),end=index+Math.min(word.length,50);
          return {label:f.label,alias,negative,index,word:f.text.slice(index,end),before:(start?'…':'')+f.text.slice(start,index),
            after:f.text.slice(end,end+36)+(f.text.length>end+36?'…':''),manual:f.manual};
        }
        index=f.norm.indexOf(word,index+word.length);
      }
    }
  }
}
function field(list,label,text,tag=false,manual=false){
  if(typeof text==='string'&&text.trim())list.push({label,text,norm:lower(text),tag,manual});
}
function flavorMatches(snapshot,ranges,terms,notes,tags){
  const {file,identity,card,data:d}=snapshot,ext=d.extensions??{};
  const common=[],matches=[],required=terms.filter(t=>!t.exclude),excluded=terms.filter(t=>t.exclude);
  if(!required.length)return [];
  if(ranges.names)field(common,'名称',[file.title,file.name,card.name].join(' '));
  if(ranges.author){
    field(common,'作者标签',Array.isArray(d.tags)?d.tags.join(' '):d.tags,true);
    field(common,'作者备注',d.creator_notes??d.creatorcomment);
  }
  if(ranges.summary)for(const s of [d.summary,d.intro,d.introduction,d.synopsis,ext.summary,ext.intro,ext.synopsis])field(common,'简介',s);
  if(ranges.profile){
    field(common,'角色描述',d.description);field(common,'性格',d.personality);field(common,'故事背景',d.scenario);
  }
  function personal(list,ref){
    const target=noteTarget(identity,ref);
    const read=items=>resolveNote(items,target,identity.files).record?.text;
    if(ranges.notes)field(list,ref===null?'私人角色备注':'私人开场备注',read(notes));
    const omit=new Set();
    if(ranges.tags){
      for(const tag of (read(tags)||'').split(/[\s,，、]+/u)){
        if(tag.startsWith('-'))omit.add(lower(tag.slice(1)));
        else field(list,'私人标签',tag,true,true);
      }
    }
    return omit;
  }
  const omit=personal(common,null);
  common.sort((a,b)=>Number(b.manual)-Number(a.manual));
  function score(index,local,blocked){
    const fields=[...local,...common].sort((a,b)=>Number(b.manual)-Number(a.manual));
    if(excluded.some(t=>findPhrase(fields,t,blocked)))return;
    let score=0,hits=0;const parts=[];
    for(const term of required){
      const here=findPhrase(local,term,blocked),shared=findPhrase(common,term,blocked);
      if(!here&&!shared)return;
      const choice=shared?.manual&&!here?.manual?shared:here&&(!here.alias||!shared||shared.alias)?here:shared;
      if(here)hits++;
      score+=(choice.manual?5:0)+(choice.alias?0:3)-(choice.negative?6:0);
      if(parts.length<5)parts.push(choice);
    }
    if(index!==null&&!hits)return;
    const ref=index===null?null:identity.refs[index];
    const target=noteTarget(identity,ref);
    matches.push({name:card.name||file.title,filename:file.name,index,target,parts,score:score+hits*4});
  }
  score(null,[],omit);
  for(const [i,o] of card.openings.entries()){
    const local=[],slot=o.slot,blocked=new Set([...omit,...personal(local,o.ref)]);
    if(ranges.titles){
      for(const obj of [d,ext]){
        for(const key of ['opening_titles','greeting_titles','opening_subtitles','greeting_subtitles','greeting_metadata']){
          const value=obj[key]?.[slot];field(local,key.includes('subtitle')?'开场副标题':'开场标题',value?.title??value);field(local,'开场副标题',value?.subtitle);
        }
      }
      const first=o.body.match(/^\s*(?:#{1,5}\s+|【|标题[：:]|<h[1-4]>)([^\n】<]{1,120})/iu);
      if(first)field(local,'开场标题',first[1]);
    }
    if(ranges.body)field(local,'开场正文',o.body);
    if(local.length)score(i,local,blocked);
  }
  return matches.sort((a,b)=>b.score-a.score);
}

const flavorSettings={names:true,author:true,summary:true,profile:false,titles:true,body:true,notes:true,tags:true,related:false};
let lastFlavorQuery='';
function editFlavorTags(item,target,record){
  const version=noteVersion,key='tags:'+noteAddress(target);
  sheet((target.ref?'开场 '+(item.index+1):'角色')+'私人标签',[],item.name+' · 空格分隔，减号可纠正标签。例如「和离 -复合」。清空保存即删除。只影响标签与近义匹配，原文仍可搜。');
  $('sheet').dataset.view='privateNote';
  const input=el('textarea'),status=el('div',null,'memoStatus');
  input.id='privateLabels';input.setAttribute('aria-label','私人标签');input.rows=3;
  input.value=noteDrafts.get(key)?.text??record?.text??'';
  input.oninput=()=>noteDrafts.set(key,{text:input.value});
  const save=tool('保存标签',async()=>{
    if(!noteContextActive(item,input))return;
    const value=input.value.trim();
    if(!value&&!record){noteDrafts.delete(key);showNoteProfile();return;}
    save.disabled=true;input.readOnly=true;
    try{
      const tags=value?editNote(privateTags,target,record,value,uuid(),Date.now()):privateTags.filter(n=>n.id!==record.id);
      await persistReader(null,null,{version,records:privateNotes,tags});
      noteDrafts.delete(key);
      if(noteContextActive(item,input))showNoteProfile('私人标签已更新。');
    }catch(e){
      if(e.message==='stale')await loadPrivateNotes();
      status.textContent=e.message==='stale'?'别处已修改，请关闭后重新查看。':'保存失败，请重试。';save.disabled=false;input.readOnly=false;
    }
  });
  $('items').append(input,status,save,tool('取消',()=>{noteDrafts.delete(key);showNoteProfile();}));
}
function flavorSearch(initial){
  sheet('找剧情',[]);$('sheet').dataset.view='flavor';
  const area=$('items'),q=el('input'),scope=el('details',null,'flavorOptions'),grid=el('div',null,'flavorGrid');
  q.type='search';q.id='flavorQuery';q.placeholder='和离 重逢 -失忆';q.value=initial||lastFlavorQuery;q.setAttribute('aria-label','剧情关键词');
  const summary=el('summary','搜索范围 · 默认跳过角色设定');
  const scopeTitle=()=>{summary.textContent='搜索范围 · '+(flavorSettings.profile?'包含角色设定':'跳过角色设定')+' ▾';};
  scopeTitle();scope.append(summary,grid);
  for(const [key,name] of Object.entries(flavorRanges)){
    const label=el('label'),box=el('input');box.type='checkbox';box.checked=flavorSettings[key];box.id='range-'+key;
    box.onchange=()=>{flavorSettings[key]=box.checked;scopeTitle();reset();};
    label.append(box,name);grid.append(label);
  }
  const status=el('div',null,'memoStatus'),list=el('div'),actions=el('div',null,'journalActions');
  status.role='status';status.id='flavorProgress';
  const start=tool('开始搜索',()=>run('new')),pause=tool('暂停',null),
    refresh=tool('刷新变更',()=>run('refresh')),more=tool('显示更多',()=>{limit+=20;paint();});
  const next=tool('继续下一批',()=>run('next'));
  actions.append(start,pause,refresh);
  area.append(q,scope,el('small','空格表示同时包含，减号排除。每条开场单独匹配。'),actions,status,list,more,next,tool('返回按名称找卡',()=>findCard('')));
  let paged=false,queue=[],scanned=new Map(),results=[],running=false,total=0,limit=20,terms=[],failed=new Set(),overflow=null,sourceVersion;
  const cap=180;
  function reset(){
    stopPanelTask();running=false;paged=false;queue=[];results=[];scanned.clear();failed.clear();total=0;limit=20;overflow=null;
    list.replaceChildren();progress();
  }
  function progress(){
    const partial=!!queue.length||!!overflow;
    pause.textContent=running?'暂停':'继续搜索';
    pause.onclick=running?()=>{stopPanelTask();running=false;progress();}:()=>run('resume');
    start.disabled=running;refresh.hidden=running||!total;next.hidden=running||!overflow;pause.hidden=!!overflow||!partial;
    more.hidden=results.length<=limit;
    status.textContent=total?(running?'搜索中':overflow?'本批已满':partial?'已暂停':'扫描结束')+' · '+scanned.size+' / '+total+' 张 · 本批 '+results.length+' 条'+(failed.size?' · '+failed.size+' 张未能读取':''):'点开始搜索后才读取卡片内容。';
  }
  async function jump(hit,b){
    stopPanelTask();running=false;progress();
    const signal=beginPanelTask();b.disabled=true;
    try{
      const files=hosted.list(),file=files.find(f=>f.name===hit.filename);
      if(!file)throw Error();
      const snapshot=await hosted.inspectFile(file,signal,files);
      const match=flavorMatches(snapshot,flavorSettings,terms,privateNotes,privateTags)
        .find(x=>x.target&&noteAddress(x.target)===noteAddress(hit.target));
      if(signal.aborted)return;
      if(!match)throw Error();
      await jumpResult(match.target);
    }catch{if(!signal.aborted)status.textContent='这条内容已变化，请刷新变更后重试。';}
    finally{b.disabled=false;}
  }
  function paint(){
    results.sort((a,b)=>b.score-a.score);
    list.replaceChildren();
    for(const hit of results.slice(0,limit)){
      const b=tool('',()=>jump(hit,b));b.className='storyHit';b.disabled=!hit.target;
      b.append(el('strong',hit.name+' · '+(hit.index===null?'角色':'开场 '+(hit.index+1))),el('small',hit.filename+(hit.target?'':' · 无法唯一定位')));
      const excerpts=new Map();
      for(const part of hit.parts){
        const text=part.before+part.word+part.after;
        const label=part.label+(part.alias?'（近义）':part.negative?'（否定原文）':'');
        const key=JSON.stringify([label,text]);
        if(!excerpts.has(key))excerpts.set(key,{text,label,spans:[]});
        excerpts.get(key).spans.push([part.before.length,part.word.length]);
      }
      for(const {text,label,spans} of excerpts.values()){
        const p=el('div');p.append(el('small',label+' '));
        let pos=0;
        for(const [start,length] of spans.sort((a,b)=>a[0]-b[0])){
          if(start<pos)continue;
          p.append(text.slice(pos,start),el('mark',text.slice(start,start+length)));pos=start+length;
        }
        p.append(text.slice(pos));b.append(p);
      }
      list.append(b);
    }
    progress();
  }
  async function run(mode){
    if(running)return;
    if(mode==='new'||mode==='refresh'&&paged){reset();mode='new';}
    lastFlavorQuery=q.value;
    terms=flavorTerms(q.value,flavorSettings.related);
    if(!terms.some(t=>!t.exclude)){status.textContent='请至少输入一个要找的词。';return;}
    const files=hosted.list(),raw=new Map(Array.from(getContext().characters??[]).filter(Boolean).map(c=>[c.avatar,c]));
    const stamp=f=>{
      const c=raw.get(f.name),value=c?.date_last_edit??c?.modified??c?.mtime;
      return value==null?null:JSON.stringify([value,f.title,f.uid]);
    };
    if(sourceVersion!==noteVersion){reset();mode='new';}
    sourceVersion=noteVersion;
    if(mode==='new'||mode==='refresh'||mode==='resume'){
      const same=new Set(files.filter(f=>scanned.has(f.name)&&!failed.has(f.name)&&
        (mode==='resume'||stamp(f)!=null)&&stamp(f)===scanned.get(f.name)).map(f=>f.name));
      queue=files.filter(f=>!same.has(f.name));scanned=new Map([...scanned].filter(([k])=>same.has(k)));
      results=results.filter(h=>same.has(h.filename));failed.clear();overflow=null;total=files.length;
    }else{paged=true;results=[];limit=20;}
    const signal=beginPanelTask();running=true;paint();
    let last=performance.now(),updated=last;
    while((queue.length||overflow)&&results.length<cap){
      const file=overflow?.file??queue[0],offset=overflow?.offset??0;
      try{
        const snapshot=await hosted.inspectFile(file,signal,files,raw.get(file.name));
        if(signal.aborted)return;
        const hits=flavorMatches(snapshot,flavorSettings,terms,privateNotes,privateTags);
        const batch=hits.slice(offset,offset+cap-results.length);results.push(...batch);
        if(offset+batch.length<hits.length){overflow={file,offset:offset+batch.length};break;}
      }catch{if(signal.aborted)return;failed.add(file.name);}
      scanned.set(file.name,stamp(file));queue.shift();overflow=null;
      if(performance.now()-last>14||scanned.size%8===0){
        if(performance.now()-updated>220){paint();updated=performance.now();}else progress();
        await new Promise(resolve=>setTimeout(resolve,12));
        if(signal.aborted)return;
        last=performance.now();
      }
    }
    if(signal.aborted)return;
    if(queue.length&&!overflow&&results.length>=cap)overflow={file:queue[0],offset:0};
    running=false;paint();
  }
  q.oninput=reset;q.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)run('new');};
  reset();
}

// Inventory references owned by this reader only. No origin-wide clear or deletion of host files.
const bytes=value=>value==null?0:new Blob([JSON.stringify(value,(_,v)=>v instanceof Map?[...v]:v)]).size;
const pretty=n=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(2)+' MB';
let nextCheck=0,remindAfter=0;
function cachedSize(){
  const linked=library.stats().linked;
  return linked?bytes(linked):0;
}
function releaseCache(kind){
  const before=cachedSize()+decorBytes;nextCheck=0;
  if(kind!=='preview')library.clearLinked();
  if(kind!=='book')dropPreviews();
  return before-cachedSize()-decorBytes;
}
function cleanCache(kind){
  try{storageMenu('已移除缓存约 '+pretty(releaseCache(kind))+'。');}
  catch{sheet('清理未完成',[['返回详情',()=>storageMenu()]],'无法核对缓存，已保留试吃和长期数据。');}
}
async function checkBudget(){
  if(disposed||liveJob||!localItem?.count||hosted.floating.suspended||Date.now()<nextCheck||(!library.stats().linked&&!decorBytes))return;
  nextCheck=Date.now()+30000;
  const item=localItem;
  let available;
  try{
    const space=await client.navigator.storage?.estimate?.();
    if(Number.isFinite(space?.quota)&&space.quota>0&&Number.isFinite(space.usage))available=Math.max(0,space.quota-space.usage);
  }catch{}
  if(disposed||localItem!==item)return;
  const size=cachedSize()+decorBytes,cap=Math.min(4194304,available==null?4194304:available*.05);
  if(!size||size<=cap)return;
  if(size>8388608){library.clearLinked();dropPreviews();$('hint').textContent='已自动释放约 '+pretty(size)+' 缓存 · '+liveHint();return;}
  if(liveJob||$('sheet').open||hosted.floating.suspended||Date.now()<remindAfter){library.clearLinked();return;}
  remindAfter=Date.now()+1800000;
  sheet('可清理的缓存较多',[['清理缓存',cleanCache],['查看详情',()=>storageMenu()],['稍后提醒',()=>{}]],
    '酒果可清理约 '+pretty(size)+(available==null?'':'，站点可用空间估计 '+pretty(available))+'。不会删除试吃。');
}
function counts(){
  const {notes,overrides}=library.stats();
  const rounds=[...trials.values()].flat().filter(m=>m.role==='assistant');
  return {sessions:new Set([...trials.keys(),...failed.keys(),...notes.keys(),...(liveJob?[liveJob.key]:[])]).size,rounds:rounds.length,
    variants:rounds.reduce((n,m)=>n+m.variants.length,0),drafts:notes.size,failed:failed.size,overrides:overrides.size,views:views.size};
}
function confirmClear(){
  const c=counts();
  sheet('清除全部临时试吃',[['确认清除 '+c.sessions+' 段试吃',()=>{
    if(liveJob||saving)return;
    trials.clear();dropPreviews();failed.clear();views.clear();library.clearSessions();reportText='';epoch++;
    $('reply').value='';resetReading();refreshLive(false);storageMenu('临时试吃已清除。');
  }],['取消',()=>storageMenu()]],
  c.rounds+' 轮，含 '+c.variants+' 条候选、'+c.failed+' 条失败记录、'+c.drafts+' 份草稿、'+c.overrides+' 组世界书调整和 '+c.views+' 处阅读记录。无法撤销。保留喜欢、收藏、配置和酒馆存档。');
}
function storageMenu(feedback=''){
  const {card,notes,overrides}=library.stats(),c=counts(),cache=cachedSize();
  const {people,connections,preset,...other}=prefs;
  const image=activeFile?.size??0;
  const text=[
    feedback,'按序列化大小估算，当前卡正在使用，换卡自动释放。',
    '图片 · 当前卡 '+pretty(image)+'，没有额外缩略图缓存',
    '卡和内嵌书 · '+pretty(bytes(card))+'（使用中）',
    '文字美化缓存 · '+pretty(decorBytes)+' 可清理',
    '关联世界书缓存 · '+pretty(cache)+' 可清理',
    '临时试吃 · '+c.sessions+' 段，'+c.rounds+' 轮，'+c.variants+' 条候选，'+c.drafts+' 份草稿 · '+pretty(bytes([trials,failed,notes,overrides,views,likes,archives,reportText])),
    noteStats(),'私人标签 · '+privateTags.length+' 组 · '+pretty(bytes(privateTags)),
    '收藏 · '+saves.size+' 个 · '+pretty(bytes(saves)),
    'User（含头像） · '+people.length+' 个 · '+pretty(bytes(people)),
    '独立 API · '+connections.length+' 个 · '+pretty(bytes(connections)),
    '预设选择 · '+pretty(bytes(preset))+'（不复制酒馆预设）',
    '偏好 · '+pretty(bytes(other)),
    '备份含私人备注、私人标签、人设和连接地址，请妥善保管。不含密钥、试吃和酒馆文件。'
  ].filter(Boolean);
  sheet('存储与清理',[
    ['一键清理可再生缓存',cache||decorBytes?()=>cleanCache():null],
    ['仅清理文字美化缓存',decorBytes?()=>cleanCache('preview'):null],
    ['仅清理关联世界书缓存',cache?()=>cleanCache('book'):null],
    ['清除临时试吃',!liveJob&&!saving&&(c.sessions||c.overrides||c.views)?confirmClear:null],
    ['导出收藏与设置（含私人备注）',noteReadFailed?null:exportReader],['从备份恢复',noteReadFailed?null:importReader],
    ['忘记临时密钥',apiKeys.size?()=>{forgetLiveKey();storageMenu('密钥已清除。');}:null]
  ],text.join('\n'));
  $('items').firstChild.style.maxHeight='none';
}
function exportReader(){
  const url=client.URL.createObjectURL(new Blob([JSON.stringify({format:'encounter-1',prefs,marks:[...saves.values()],privateNotes,privateTags})],{type:'application/json'}));
  const a=client.document.createElement('a');a.href=url;a.download='酒果-收藏和设置.json';
  client.document.body.append(a);a.click();a.remove();client.setTimeout(()=>client.URL.revokeObjectURL(url),1000);
}
function validatedReader(raw){
  const {format,prefs:p,marks}=raw;
  const check=ok=>{if(!ok)throw Error('format');};
  const string=v=>typeof v==='string';
  const id=v=>string(v)&&/^[a-f0-9]{32}$/.test(v);
  const count=v=>Number.isSafeInteger(v)&&v>0;
  check(format==='encounter-1'&&Array.isArray(marks)&&Array.isArray(p.people)&&Array.isArray(p.connections));
  check([p.api,p.preset,p.user].every(string)&&Object.hasOwn(skinNames,p.skin));
  const people=p.people.map(({id:key,name,body,note='',image,sourceAvatar})=>{
    check(id(key)&&[name,body,note].every(string)&&body.length<=32000);
    check(!image||string(image)&&/^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(image));
    check(!sourceAvatar||string(sourceAvatar)&&!/[\\/]/.test(sourceAvatar));
    return {id:key,name,body,note,image,sourceAvatar};
  });
  const connections=p.connections.map(({id:key,name,model,endpoint:address,output,timeout=300})=>{
    check(count(timeout)&&timeout<=2147483&&id(key)&&[name,model,address].every(string)&&(output==null||count(output)));
    return {id:key,name,model,endpoint:endpoint(address).href,api:'openai',output,timeout};
  });
  const limits=Object.fromEntries(Object.entries(p.limits??{}).filter(([k,v])=>(!k||id(k)||k.startsWith('host:'))&&(v===null||count(v))));
  check(p.family==null||string(p.family));
  const list=new Map();
  for(const {cardKey,filename,title,ref,line} of marks){
    check([cardKey,filename,title,ref].every(string)&&Number.isSafeInteger(line)&&line>=0);
    list.set(bookmarkKey(cardKey,ref),{cardKey,filename,title,ref,line});
  }
  return {tags:validateNotes(raw.privateTags===undefined?[]:raw.privateTags),notes:validateNotes(raw.privateNotes===undefined?[]:raw.privateNotes),value:{people,connections,limits,importNotes:p.importNotes===true,skin:p.skin,family:p.family,api:p.api,preset:p.preset,user:p.user},list};
}
function importReader(){
  sheet('选择酒果备份',[],'只导入自己信任的备份。恢复会替换本机收藏和设置，私人备注单独合并。独立连接需重新输入密钥。');
  const file=document.createElement('input');file.type='file';file.accept='.json,application/json';$('items').append(file);
  file.onchange=async()=>{
    if(!file.files.length)return;
    try{
      const {value,list,notes,tags}=validatedReader(JSON.parse(await file.files[0].text()));
      if(disposed||!file.isConnected||!$('sheet').open)return;
      const version=noteVersion;
      const plan=mergeNotes(privateNotes,notes),tagPlan=mergeNotes(privateTags,tags);
      const conflicts=plan.conflicts+tagPlan.conflicts;
      const restore=async replace=>{
        try{
          const records=replace?mergeNotes(privateNotes,notes,true).records:plan.records;
          const mergedTags=replace?mergeNotes(privateTags,tags,true).records:tagPlan.records;
          await persistReader(value,list,notes.length||tags.length?{version,records,tags:mergedTags}:null);
          if(disposed)return;
          pendingNotes.clear();verifiedFiles.clear();
          forgetLiveKey();Object.assign(prefs,value);hosted.journal.set(prefs.importNotes);saves.clear();list.forEach((v,k)=>saves.set(k,v));
          renderPerson();syncMarks();chooseSkin(prefs.skin);storageMenu('已恢复收藏和设置。保留 '+privateNotes.length+' 条私人备注。');
        }catch(e){if(!disposed)storageMenu(e.message==='stale'?'备注已在其他窗口更新，未恢复。请重新打开酒果。':'恢复失败，原数据未更改。请检查存储空间。');}
      };
      const actions=conflicts?[
        ['保留本机冲突备注和标签并恢复',()=>restore(false)],
        ['用备份替换冲突备注和标签…',()=>sheet('确认覆盖 '+conflicts+' 条本机备注或标签？',[
          ['确认覆盖并恢复',()=>restore(true)],['取消',()=>storageMenu()]
        ],'被替换的备注和标签无法撤销。')]
      ]:[['确认恢复',()=>restore(false)]];
      sheet('确认替换收藏和设置',[...actions,['取消',()=>storageMenu()]],
        '将恢复 '+list.size+' 个收藏、'+value.people.length+' 个 User、'+value.connections.length+' 个连接。请核对 API 地址后再发消息。\n'+
        '私人标签新增 '+tagPlan.added+' 组，冲突 '+tagPlan.conflicts+' 组。\n'+(notes.length?'私人备注新增 '+plan.added+' 条，内容冲突 '+plan.conflicts+' 条。其他本机备注保留。':'备份不含私人备注，保留本机全部备注。'));
    }catch{if(!disposed&&file.isConnected&&$('sheet').open)storageMenu('备份格式无效，原数据未更改。');}
  };
}

// Host bundle only. Drafts, approvals, turns and optional direct credentials live in memory.
const trials=new Map();
let liveJob=null,approved=false,probe=null;
const views=new Map(),failed=new Map();
let viewFrame=0;
let visibleTurns=6,restoreAfterDecoration=null;
function rememberView(){
  if(!localItem?.count||hosted.floating.suspended)return;
  const reading=bodyClasses.contains('reading'),prev=views.get(sessionKey());
  const log=$('log');
  const view={...prev,reading,visibleTurns};
  if(reading||!prev||log.scrollTop>0){
    view.top=log.scrollTop;
    const y=log.getBoundingClientRect().top;
    const nodes=Array.from(log.children);
    view.row=nodes.findIndex(n=>n.getBoundingClientRect().bottom>y);
    const r=nodes[view.row]?.getBoundingClientRect();
    view.offset=r&&r.height?(y-r.top)/r.height:0;
    view.width=log.clientWidth;view.skin=skin;
  }
  views.set(sessionKey(),view);
}
function restoreView(expanding=false){
  client.cancelAnimationFrame(viewFrame);
  const saved=views.get(sessionKey());
  if(!saved||!localItem?.count)return;
  const reading=expanding||saved.reading;
  bodyClasses.toggle('reading',reading);
  $('expand').textContent=reading?'收起全文':'展开全文';
  $('expand').setAttribute('aria-expanded',String(reading));
  if(reading||skin==='night'){
    const apply=()=>{
      if(disposed||hosted.floating.suspended||saved!==views.get(sessionKey()))return;
      const log=$('log'),r=log.children[saved.row]?.getBoundingClientRect();
      if(r&&(saved.width!==log.clientWidth||skin!==saved.skin)){
        log.scrollTop+=r.top-log.getBoundingClientRect().top+saved.offset*r.height;
      }else log.scrollTop=saved.top??0;
    };
    apply();viewFrame=client.requestAnimationFrame(apply);
    if(renderer)restoreAfterDecoration=apply;
  }
}
const apiKeys=new Map();
const sessionKey=()=>localKey;
const liveHistory=()=>trials.get(sessionKey())??[];
const liveHint=()=>liveJob?'正在等待回复 · 可取消':(liveHistory().length?'已回复 '+liveHistory().length/2+' 轮':'发送调用模型')+' · 试算不发送';
function forgetLiveKey(){apiKeys.clear();}
function tokenFor(route){
  const saved=apiKeys.get(route.id);
  return route.kind==='direct'&&saved?.url===route.url?saved.value:'';
}
function saveToken(route,input){
  if(route.kind!=='direct')return;
  const value=input.trim().replace(/^Bearer\s+/i,'').trim();
  if(!value&&tokenFor(route))return;
  apiKeys.delete(route.id);
  if(value)apiKeys.set(route.id,{url:route.url,value});
}
function installLive(){
  $('sheet').addEventListener('close',()=>{if(!$('sheet').open&&!disposed){$('items').replaceChildren();checkBudget();}});
  $('sheet').addEventListener('cancel',e=>{if(saving)e.preventDefault();});
  hosted.floating.beforeHide=()=>{releaseReplyAnchor();clearMotion();for(const n of $('log').querySelectorAll('.decoration'))n.shadowRoot?.querySelectorAll('video').forEach(v=>v.pause());};
  hosted.floating.onResult=()=>{if(liveHistory().length||failed.has(sessionKey()))locateReply();};
  const dry=$('send');
  dry.setAttribute('form','composer');
  dry.setAttribute('aria-label','仅本地试算，不发送');
  $('hint').after(dry);
  const view=document.createElement('button');view.type='button';view.id='viewReplies';view.hidden=true;
  view.textContent='到最新';view.onclick=locateReply;$('hint').before(view);
  $('log').addEventListener('pointerdown',releaseReplyAnchor);
  $('log').addEventListener('wheel',releaseReplyAnchor,{passive:true});
  const live=document.createElement('button');live.type='submit';live.id='liveSend';live.textContent='发送';
  $('composer').append(live);
  bodyClasses.add('onlineTrial');
}
function busyLive(){
  const busy=!!liveJob;
  $('reply').readOnly=busy&&!liveJob.sent;
  $('send').disabled=busy||!localItem?.count;
  $('liveSend').disabled=!localItem?.count;
  $('liveSend').textContent=busy?'取消':'发送';
  $('liveSend').setAttribute('aria-label',busy?'取消模型请求':'发送给模型');
  $('composer').setAttribute('aria-busy',String(busy));
}
function cancelLive(reason){
  const job=liveJob;
  if(!job)return;
  liveJob=null;clearTimeout(job.timer);job.controller.abort();
  if($('sheet').dataset.view==='approval'){
    $('sheet').close();$('items').replaceChildren();
  }
  if(job.sent&&!disposed){
    const message=reason||'已取消';
    failed.set(job.key,{input:job.input,roll:job.roll,error:message});
    if(job.key===sessionKey()&&!disposed){
      if(!job.roll&&!$('reply').value){$('reply').value=job.input;library.write(job.key,job.input);}
      refreshLive();
    }
  }
  busyLive();
  if(reason)$('hint').textContent=reason;
}
function shutdownLive(){
  disposed=true;client.cancelAnimationFrame(viewFrame);releaseDecorations();dropPreviews();archives.clear();releaseReplyAnchor();probe?.abort();cancelLive();trials.clear();views.clear();failed.clear();forgetLiveKey();
}
let replyAnchor=null;
function releaseReplyAnchor(){
  restoreAfterDecoration=null;client.cancelAnimationFrame(viewFrame);
  if(!replyAnchor)return;
  replyAnchor.observer.disconnect();client.clearTimeout(replyAnchor.timer);
  client.cancelAnimationFrame(replyAnchor.frame);replyAnchor=null;
}
function locateReply(){
  releaseReplyAnchor();
  const log=$('log'),last=log.lastElementChild;
  client.cancelAnimationFrame(viewFrame);
  if((!liveHistory().length&&!liveJob?.sent&&!failed.has(sessionKey()))||!last||disposed||hosted.floating.suspended)return;
  if(!bodyClasses.contains('reading')){
    bodyClasses.add('reading');$('expand').textContent='收起全文';$('expand').setAttribute('aria-expanded','true');
  }
  const align=()=>{
    if(!last.isConnected||log.lastElementChild!==last||!bodyClasses.contains('reading'))return;
    const target=last.classList.contains('pending')&&last.previousElementSibling?.classList.contains('user')?last.previousElementSibling:last;
    const start=target.getBoundingClientRect().top-log.getBoundingClientRect().top;
    log.scrollTop+=start-12;
  };
  const anchor=replyAnchor={observer:new client.ResizeObserver(align)};
  anchor.observer.observe(log);
  anchor.frame=client.requestAnimationFrame(align);
  anchor.timer=client.setTimeout(releaseReplyAnchor,900);
  align();
}
function refreshLive(jump=true){
  busyLive();
  $('reply').placeholder='回复一句…';
  $('hint').textContent=liveHint();
  const history=liveHistory(),log=$('log');
  releaseDecorations();
  const start=document.createElement('span');start.textContent=localItem?.body??'';log.replaceChildren(start);
  const targets=[{node:start,raw:localItem?.raw,depth:history.length}];
  releaseReplyAnchor();$('viewReplies').hidden=!history.length;
  if(!jump)visibleTurns=views.get(sessionKey())?.visibleTurns??6;
  const first=Math.max(0,history.length-visibleTurns*2);
  if(first){
    const more=document.createElement('button');more.className='olderTurns';more.textContent='展开前面的对话 · 还有 '+first/2+' 轮';
    more.onclick=()=>{
      rememberView();const saved=views.get(sessionKey());saved.visibleTurns+=6;
      refreshLive(false);log.scrollTop+=log.children[1].getBoundingClientRect().top-log.getBoundingClientRect().top;
    };
    log.append(more);
  }
  for(let i=first;i<history.length;i++){
    if(liveJob?.sent&&liveJob.roll&&i===history.length-1)break;
    const message=history[i];
    const p=document.createElement('p');
    if(message.role==='assistant')p.dataset.speaker=localItem.name+' · 第 '+((i+1)/2)+' 轮回复';
    p.className=message.role;const body=document.createElement('span');body.textContent=message.content;p.append(body);log.append(p);
    if(message.role==='assistant'){
      const raw=message.inline?message.raw:message.content;
      targets.push({node:body,raw,depth:history.length-1-i,inline:message.inline});
    }else targets.push({node:body,raw:message.content,placement:1,depth:history.length-1-i});
    if(message.role==='assistant'){
      if(!message.notes&&!message.inline&&message.duration&&getContext().powerUserSettings?.reasoning?.show_hidden){
        const hidden=document.createElement('small');hidden.textContent='思考耗时 '+(message.duration/1000).toFixed(1)+' 秒';p.prepend(hidden);
      }
      if(message.notes){
        const details=document.createElement('details'),label=document.createElement('summary');
        label.textContent='思考过程';details.className='modelNotes';details.append(label);
        const text=document.createElement('span');text.textContent=message.notes;
        details.open=!!getContext().powerUserSettings?.reasoning?.auto_expand;
        details.append(text);p.prepend(details);
        targets.push({node:text,raw:message.notes,placement:6,depth:history.length-1-i});
      }
      const tools=document.createElement('span');tools.className='rollTools';
      const command=(label,go)=>{
        const b=document.createElement('button');b.type='button';b.textContent=label;
        b.onclick=()=>{if(!liveJob&&liveHistory()===history)go();};tools.append(b);
      };
      if(message.variants.length>1){
        const change=n=>{
          message.selected=(message.selected+n+message.variants.length)%message.variants.length;
          Object.assign(message,message.variants[message.selected]);refreshLive();
        };
        command('‹ 上条',()=>change(-1));tools.append((message.selected+1)+' / '+message.variants.length);command('下条 ›',()=>change(1));
      }
      if(i===history.length-1)command('重新生成',()=>sendLive(true));
      if(tools.childNodes.length)p.append(tools);
    }
  }
  const pending=liveJob?.sent?liveJob:failed.get(sessionKey());
  if(pending){
    if(!pending.roll){
      const mine=document.createElement('p');mine.className='user';mine.textContent=pending.input;log.append(mine);
      if(pending.sent&&!reduceMotion())mine.animate?.([{opacity:.3,transform:'translateY(5px)'},{opacity:1,transform:'none'}],{duration:160});
    }
    const row=document.createElement('div');row.className='pending';row.role='status';
    row.textContent=pending.sent?localItem.name+(pending.roll?' 正在重新生成…':' 正在回复…'):pending.error;
    if(!pending.sent){
      const retry=document.createElement('button');retry.textContent='重试';retry.onclick=()=>sendLive(pending.roll,pending.input);row.append(retry);
      if(!pending.roll){
        const edit=document.createElement('button');edit.textContent='编辑重发';edit.onclick=()=>{
          if($('reply').value&&$('reply').value!==pending.input){
            sheet('编辑重发',[['用这条消息替换草稿',()=>fillFailed(pending.input)]],'输入框里有新草稿。');return;
          }
          fillFailed(pending.input);
        };row.append(edit);
      }
    }
    log.append(row);$('viewReplies').hidden=false;
  }
  if(jump&&(history.length||pending))locateReply();else log.scrollTop=0;
  updateScroll();decorate(targets,displayRules());
}
function fillFailed(value){
  $('reply').value=value;library.write(localKey,value);bodyClasses.add('composing');$('reply').focus();
}
function liveOptions(){
  const options=[];
  options.push(['重新试吃当前开场',liveHistory().length&&!liveJob&&(()=>sheet('重新试吃',[
    ['清空这段试吃',()=>{cancelLive();trials.delete(sessionKey());failed.delete(sessionKey());views.delete(sessionKey());reportText='';refreshLive();}]
  ],'清空当前开场 '+liveHistory().length/2+' 轮及其候选，不改动酒馆存档。'))]);
  options.push(['忘记所有临时 API 密钥',apiKeys.size?forgetLiveKey:null]);
  return options;
}
function sendError(error){
  const reason=String(error?.message??'');
  const labels={
    selection:'连接或预设已变化，请重新选择',chat:'请在酒馆选择聊天补全 API',
    profile:'当前连接档案不支持独立聊天补全',model:'没有可用模型，请检查 API 设置',
    'custom-url':'酒馆当前自定义地址缺失或无效，检查自定义 API 基础地址',
    'proxy-url':'当前通道的酒馆反代地址无效，检查反向代理设置',
    'profile-url':'固定档案缺少自定义地址，请改为沿用酒馆或补全档案',
    'direct-network':'独立直连失败，检查网络和跨域权限，或改用酒馆连接',
    'not-json':'服务未返回 JSON，检查基础地址和接口路径',
    endpoint:'独立连接请用 HTTPS 或本机回环地址',empty:'未收到可显示的回复',
    'preset-size':'预设宏展开过长，请检查预设',opening:'该开场无法安全转成纯文本',size:'上下文过长，请缩短人设或重新试吃',
    provider:'服务商返回错误，请检查模型与密钥'
  };
  if(labels[reason]&&reason!=='provider')return labels[reason];
  // Never echo a provider message, since it can contain headers or prompts.
  const parts=[];
  for(let e=error;e&&parts.length<4;e=e.cause)parts.push(String(e.message??e));
  const problem=parts.join(' ');
  const status=problem.match(/\b(400|401|402|403|404|408|413|422|429|5\d\d)\b/)?.[1];
  if(status===401)return 'HTTP 401 · 请在 API 设置中检查密钥';
  if(status)return 'HTTP '+status+' · '+({401:'检查 API 密钥',403:'检查模型权限',404:'检查接口路径与模型名',429:'额度不足或请求过快',413:'上下文过长'}[status]||'服务返回错误');
  if(/unauthorized|invalid.api.key|incorrect.api.key|authentication/i.test(problem))return '鉴权失败，请检查当前连接的密钥';
  if(/context.length|too many tokens/i.test(problem))return '上下文过长，请减少世界书或预设内容';
  if(/model.*(not found|does not exist)/i.test(problem))return '模型不可用，请核对模型 ID';
  return labels[reason]||'发送失败 · 请检查 API、网络或跨域权限';
}
function approveTurn(job,route,turn,signature){
  const {summary}=turn;
  sheet('确认试吃配置',[],[
    'API · '+route.label+' / '+route.model,
    '预设 · '+summary.preset,
    'User · '+summary.user,
    '世界书 · '+summary.source+' · 命中 '+summary.hits+' 条'
  ].join('\n'));
  const panel=$('sheet'),area=$('items');
  panel.dataset.view='approval';
  const ok=document.createElement('button');ok.type='button';ok.id='confirmLive';ok.className='primary';ok.textContent='确认发送';
  const back=document.createElement('button');back.type='button';back.textContent='返回编辑';
  const closed=()=>{
    if(panel.open)return;
    panel.removeEventListener('close',closed);
    if(panel.dataset.view==='approval'){area.replaceChildren();delete panel.dataset.view;}
    if(liveJob===job&&job.waiting)cancelLive('未发送 · 草稿已保留');
  };
  panel.addEventListener('close',closed);
  back.onclick=()=>panel.close();
  ok.onclick=e=>{
    if(!e.isTrusted||liveJob!==job||!job.waiting)return;
    job.waiting=false;
    panel.removeEventListener('close',closed);panel.close();area.replaceChildren();
    delete panel.dataset.view;
    runLive(job,turn,signature);
  };
  area.append(ok,back);
}
function signatureFor(route){
  const config=trialConfig();
  return JSON.stringify([sessionKey(),prefs.api,prefs.preset,config.presetName,config.limit,route]);
}
function failLive(job,error){
  if(liveJob!==job)return;
  hosted.floating.notify('发送失败');
  cancelLive(sendError(error)+(job.sent?'':' · 草稿已保留'));
}
function timeoutLive(job,ms=900000){
  job.timer=setTimeout(()=>{if(job===liveJob){hosted.floating.notify('已超时');cancelLive('请求超时 · 未重试，草稿已保留');}},ms);
}
async function sendLive(roll=false,retry){
  if(probe){$('hint').textContent='请先结束连接测试';return;}
  if(liveJob){if(Date.now()-liveJob.started>=120)cancelLive('已取消 · 草稿已保留');return;}
  const input=retry??(roll?liveHistory().at(-2)?.content:$('reply').value);
  if(!input?.trim()){$('hint').textContent='先写一句再发送';return;}
  if(!localItem?.count||disposed)return;
  library.write(localKey,$('reply').value);$('reply').blur();
  const job=liveJob={started:Date.now(),controller:new AbortController(),key:sessionKey(),input,roll,retry,author:person().id==='default'?getContext().name1||person().name:person().name};
  ++epoch;reportText='';busyLive();timeoutLive(job);
  $('hint').textContent='正在组装消息…';
  try{
    const history=roll?liveHistory().slice(0,-2):liveHistory();
    const config=trialConfig(),route=liveRoute(getContext(),prefs.api,config.connection);
    const signature=signatureFor(route);
    const turn=await library.taste(input,{...config,history,roll},true);
    if(job!==liveJob)return;
    if(!turn)throw Error('selection');

    clearTimeout(job.timer);
    if(!approved){
      if(hosted.floating.suspended){hosted.floating.notify('待确认');cancelLive('请再次发送并确认 · 草稿已保留');return;}
      job.waiting=true;$('hint').textContent='等待确认 · 尚未发送';
      approveTurn(job,route,turn,signature);
    }else await runLive(job,turn,signature);
  }catch(e){failLive(job,e);}
}
async function runLive(job,turn,signature){
  try{
    if(job!==liveJob||disposed)return;
    const ctx=getContext(),route=liveRoute(ctx,prefs.api,trialConfig().connection);
    if(signature!==signatureFor(route)||(!job.roll&&!job.retry&&job.input!==$('reply').value))throw Error('selection');
    approved=true;job.sent=true;failed.delete(job.key);
    if(!job.roll&&$('reply').value===job.input){library.write(job.key,'');$('reply').value='';}
    bodyClasses.add('composing');refreshLive();timeoutLive(job,route.kind==='direct'?(prefs.connections.find(c=>c.id===route.id)?.timeout??300)*1000:900000);
    $('hint').textContent=liveHint();
    const meta={};
    const reply=await dispatchTurn(client,ctx,route,turn.request,job.controller.signal,
      tokenFor(route),meta);
    if(liveJob!==job||disposed||job.key!==sessionKey())return;
    const history=liveHistory();
    const version=uuid(),variants=[...(job.roll?history.at(-1).variants:[]),{content:reply,version,...meta}];
    trials.set(job.key,[...(job.roll?history.slice(0,-2):history),job.roll?history.at(-2):{role:'user',content:job.input,author:job.author,version:uuid()},
      {role:'assistant',content:reply,version,...meta,variants,selected:variants.length-1}]);
    clearTimeout(job.timer);liveJob=null;

    refreshLive();hosted.floating.notify('有回复');
    $('hint').textContent='已回复 '+liveHistory().length/2+' 轮 · 仅本次有效';checkBudget();
  }catch(e){failLive(job,e);}
}

function mountProbe(area,resolve,field=null){
  const button=document.createElement('button'),result=document.createElement('p');
  button.type='button';button.id='probeApi';result.id='probeResult';result.role='status';
  const idle=field?'测试此连接 · 会调用模型':'测试已选连接 · 会调用模型';
  button.textContent=idle;
  result.textContent='仅发送「请只回复 OK」，不含角色、人设或聊天。可能计费。';
  area.append(button,result);
  if(!field)area.querySelector('p')?.after(button,result);
  button.onclick=async e=>{
    if(!e.isTrusted||disposed)return;
    if(liveJob){result.textContent='请先结束正在进行的试吃请求。';return;}
    if(probe){probe.abort();return;}
    const panel=$('sheet'),controller=probe=new AbortController();
    let timedOut=false;
    const stop=()=>{if(!panel.open||!button.isConnected)controller.abort();};
    panel.addEventListener('close',stop);
    const timer=setTimeout(()=>{timedOut=true;controller.abort();},45000);
    button.textContent='取消连接测试';button.setAttribute('aria-busy','true');
    const inputs=Array.from(area.querySelectorAll('input'));
    for(const el of inputs)el.readOnly=true;
    const save=area.querySelector('.primary');if(save)save.disabled=true;
    try{
      const route=resolve();
      const key=field?.value.trim().replace(/^Bearer\s+/i,'')||tokenFor(route);
      result.textContent='测试中 · '+route.label+' / '+route.model;
      await dispatchTurn(client,getContext(),route,{model:route.model,max_tokens:64,
        messages:[{role:'user',content:'请只回复 OK'}]},controller.signal,key);
      result.textContent='连接成功 · 已收到 '+route.model+' 的回复';
    }catch(error){
      result.textContent=controller.signal.aborted?'测试已取消':sendError(error);
    }finally{
      clearTimeout(timer);
      if(controller.signal.aborted)result.textContent=timedOut?'测试超时，未自动重试':'测试已取消';
      panel.removeEventListener('close',stop);
      if(probe===controller)probe=null;
      button.textContent=idle;button.removeAttribute('aria-busy');
      for(const el of inputs)el.readOnly=false;
      if(save)save.disabled=false;
    }
  };
}

const likes=new Map(), saves=new Map();
let localItem=null, lastTap=0, skin='feed';
let tapTimer, motion, markMotion;
const skinNames={feed:'短视频 · 抖音版',night:'纯文字 · 夜读版',film:'银幕留声 · 胶片版',archive:'来信档案 · 复古版'};
const feedSkin=value=>['feed','night','film','archive'].includes(value);
const reduceMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function animateSwipe(dx,dy){
  motion?.cancel();
  if(reduceMotion()||(!dx&&!dy))return;
  const art=$('art');const target=art.getBoundingClientRect().height>0?art:$('scenic');
  if(!target.animate)return;
  motion=target.animate([{transform:'translate('+dx+'px,'+dy+'px)',opacity:.78},{transform:'translate(0,0)',opacity:1}],{duration:165,easing:'cubic-bezier(.2,.8,.25,1)'});
}
function clearMotion(){motion?.cancel();markMotion?.cancel();$('gestureHint').hidden=true;}
function syncRail(item){
  const rail=$('openingRail');const count=library?item?.count:lines[index].length;const at=library?item?.index:choices[index];
  rail.replaceChildren();rail.hidden=!count||count===1;
  if(rail.hidden)return;
  const total=Math.min(count,5);const start=Math.max(0,Math.min((at??0)-2,count-total));
  for(let i=start;i<start+total;i++){
    const b=document.createElement('button');b.type='button';b.textContent=String(i+1).padStart(2,'0');b.setAttribute('aria-label','切换至开场 '+(i+1));b.setAttribute('aria-current',String(i===at));b.onclick=()=>{if(i!==at)move(0,i-at);};rail.append(b);
  }
  if(count>5){const all=document.createElement('button');all.type='button';all.className='railAll';all.textContent='… '+count;all.setAttribute('aria-label','选择全部开场');all.onclick=findOpening;rail.append(all);}
}
const bodyClasses=(hosted?.body??document.body).classList;
const markId=()=>library?localKey:'sample:'+stories.indexOf(current());
function clearLocalMarks(){
  for(const k of likes.keys())if(!k.startsWith('sample:'))likes.delete(k);
  localItem=null;
  $('sheet').close();
  $('items').replaceChildren();
  $('portrait').removeAttribute('src');
}
function bookmark(){
  return library?localItem?.ref?{cardKey:localItem.cardKey,filename:localItem.filename,title:localItem.name,
    ref:localItem.ref,line:localItem.index}:null:
    {cardKey:'sample:'+current().card,ref:current().opening,title:current().name,line:choices[index]};
}
function syncMarks(){
  const v=bookmark();
  $('heart').setAttribute('aria-pressed',likes.has(markId()));
  $('star').setAttribute('aria-pressed',!!v&&saves.has(bookmarkKey(v.cardKey,v.ref)));
}
function mark(list){
  const v=bookmark();
  if(library&&!localItem?.count)return;
  if(list===saves&&!v){sheet('无法收藏',[],'当前环境无法生成开场摘要。请使用安全上下文或 localhost。');return;}
  const id=list===saves?bookmarkKey(v.cardKey,v.ref):markId();
  if(list.has(id))list.delete(id);
  else if(list===saves)list.set(id,v);
  else list.set(id,{title:library?localItem.name:current().name,id:library?localItem.id:index,
    line:library?localItem.index:choices[index],local:!!library});
  if(list===saves){saveLocal();if(storageProblem)sheet('收藏仅本次有效',[],'本地存储不可用。');}
  syncMarks();
  if(list.has(id)&&!reduceMotion()){
    markMotion?.cancel();const icon=$(list===likes?'heart':'star').querySelector('svg');
    markMotion=icon.animate?.([{transform:'scale(.7) rotate(-12deg)'},{transform:'scale(1.36) rotate(9deg)',offset:.5},{transform:'scale(1)'}],{duration:340,easing:'ease-out'});
    if(list===likes){
      const pop=icon.cloneNode(true);pop.classList.add('burst');pop.setAttribute('aria-hidden','true');
      $('story').append(pop);
      const a=pop.animate([{opacity:0,transform:'scale(.3) rotate(-20deg)'},{opacity:1,transform:'scale(1.1) rotate(8deg)',offset:.38},{opacity:0,transform:'translateY(-28px) scale(.92)'}],{duration:530});
      a.onfinish=a.oncancel=()=>pop.remove();
    }
  }
}
function resetReading(){
  if(hosted)releaseReplyAnchor();
  lastTap=0;
  clearTimeout(tapTimer);
  clearMotion();
  bodyClasses.remove('reading','composing','fullCard');
  $('expand').textContent='展开全文';
  $('expand').setAttribute('aria-expanded','false');
  $('reply').blur();
}
function syncSkin(item){
  localItem=item;
  if(item){
    resetReading();
    if(['lore','privateNote'].includes($('sheet').dataset.view)){
      $('sheet').close();$('items').replaceChildren();
    }
  }
  $('story').dataset.plate=$('art').dataset.plate??'';
  if($('art').hasAttribute('src'))$('portrait').src=$('art').src;
  else $('portrait').removeAttribute('src');
  $('prevFeed').disabled=$('back').disabled;
  $('plus').disabled=$('talk').disabled=$('send').disabled;
  if(feedSkin(skin)&&engine.stats().busy)bodyClasses.add('composing');
  if(hosted)syncPen();
  syncRail(item);
  syncMarks();
}
function chooseSkin(value){
  if(hosted){rememberView();releaseReplyAnchor();bodyClasses.remove('composing','fullCard');$('reply').blur();}else resetReading();
  swipeSequence++;
  skin=Object.hasOwn(skinNames,value)?value:'feed';value=skin;
  if(prefs.skin!==skin){prefs.skin=skin;saveLocal();}
  bodyClasses.toggle('feed',feedSkin(value));
  for(const k of ['night','film','archive'])bodyClasses.toggle(k,value===k);
  $('theme').textContent=({night:'夜读',paper:'文艺',feed:'短视频',film:'胶片',archive:'档案'})[value]+' ▾';
  $('sheet').close();
  if(hosted)restoreView();else $('log').scrollTop=library||!engine.view()?.state?0:$('log').scrollHeight;
  updateScroll();
}
function sheet(title,options,description=''){
  clearTimeout(tapTimer);lastTap=0;
  if(hosted)stopPanelTask();
  delete $('sheet').dataset.view;
  $('sheet').scrollTop=0;
  $('caption').textContent=title;
  const area=$('items');
  area.replaceChildren();
  if(description){
    const p=document.createElement('p');p.textContent=description;area.append(p);
  }
  for(const [label,go] of options){
    const b=document.createElement('button');
    b.textContent=label;b.disabled=!go;
    b.onclick=()=>{const top=$('sheet').scrollTop;$('sheet').close();go(top,b);};
    area.append(b);
  }
  if(!$('sheet').open)$('sheet').showModal();
}
function styles(){mainMenu();}
function marked(list,name){
  const options=[];
  for(const [key,entry] of list){
    if(list===likes){
      if(entry.local!==!!library||entry.id!==(library?localItem?.id:index))continue;
      options.push([entry.title+' · 开场 '+(entry.line+1),()=>{
        if(library)move(0,entry.line-localItem.index);
        else {choices[index]=entry.line;move(0);}
      }]);
      continue;
    }
    if(entry.cardKey.startsWith('sample:')===!!library)continue;
    const here=library&&entry.cardKey===localItem?.cardKey&&entry.ref===localItem?.ref;
    options.push([(entry.invalid?'已失效 · ':'')+entry.title+' · 开场 '+((here?localItem.index:entry.line)+1),async()=>{
      if(!library){
        index=cards.indexOf(entry.cardKey.slice(7));
        choices[index]=lines[index].findIndex(v=>v.opening===entry.ref);move(0);return;
      }
      const ok=await library.locate(entry);
      if(ok===undefined||disposed)return;
      entry.invalid=!ok;
      if(!ok)sheet('收藏已失效',[['移除此收藏',()=>{saves.delete(key);saveLocal();syncMarks();}]],'未找到唯一匹配的角色或开场，没有跳转到其他开场。');
    }]);
  }
  sheet(name,options,list===likes?'仅显示本卡喜欢的开场，关闭酒果后清空。':(options.length?'保存在当前浏览器，按原文定位。序号为收藏时的位置。':'还没有收藏，点星标记下开场。'));
}
function findOpening(){
  const count=library?localItem?.count:lines[index].length;
  const at=library?localItem?.index:choices[index];
  const options=Array.from({length:count||0},(_,i)=>{
    const label=library?'开场 '+(i+1):lines[index][i].opening;
    return [(i===at?'✓ ':'')+label,()=>{if(i!==at)move(0,i-at);}];
  });
  sheet('选择开场',options,count?'左右滑动也可以切换。':'暂无可用开场');
  if(count>1){
    const q=document.createElement('input');
    q.placeholder='输入开场序号';
    q.inputMode='numeric';
    q.oninput=()=>{for(const b of $('items').querySelectorAll('button'))b.hidden=!b.textContent.includes(q.value.trim());};
    $('items').prepend(q);
  }
}
function findCard(initial=''){
  sheet('查找角色卡',[],'按卡名、角色名或文件名查找，选中后可继续上下刷卡。');
  $('sheet').dataset.view='cardSearch';
  const area=$('items'),q=document.createElement('input'),status=document.createElement('p'),results=document.createElement('div'),more=document.createElement('button'),reload=document.createElement('button');
  q.id='cardQuery';q.type='search';q.placeholder='输入名称或文件名';q.setAttribute('aria-label','查找角色卡');q.value=initial;
  status.id='cardSearchStatus';status.setAttribute('role','status');results.id='cardSearchResults';more.textContent='显示更多';reload.textContent='刷新卡库';
  area.append(q,status,results,more,reload);
  let rows=[],shown=0;
  const normalize=v=>String(v??'').normalize('NFKC').toLocaleLowerCase();
  function query(){
    const value=q.value.trim();
    rows=library?library.catalog(value):cards.map((card,id)=>({id,title:lines[id][0].name,character:lines[id][0].name,filename:card}))
      .filter(r=>normalize([r.title,r.character,r.filename].join(' ')).includes(normalize(value)));
    shown=0;results.replaceChildren();render();
  }
  function render(){
    const batch=rows.slice(shown,shown+24);
    for(const row of batch){
      const b=document.createElement('button');b.type='button';b.className='cardSearchRow';b.dataset.cardId=String(row.id);
      if(hosted){
        const img=document.createElement('img');img.alt='';img.loading='lazy';img.decoding='async';
        img.width=40;img.height=48;img.onerror=()=>img.removeAttribute('src');
        img.src=hosted.thumbnail(row.filename);b.append(img);
      }
      const label=document.createElement('span'),head=document.createElement('strong'),detail=document.createElement('small');
      head.textContent=row.title;
      detail.textContent=[row.character&&row.character!==row.title?row.character:'',row.filename].filter(Boolean).join(' / ');
      label.append(head,detail);b.append(label);
      b.onclick=async()=>{
        if(!library){$('sheet').close();index=row.id;move(0);return;}
        if(!library.catalog('').some(r=>r.id===row.id)){query();status.textContent='卡库已更新，这张卡已下架。';return;}
        const preferred=hosted?[...trials.entries()].filter(([key,history])=>key.startsWith(row.id+':')&&history.length).map(([key])=>key).reverse():[];
        $('sheet').close();await library.select(row.id,preferred);
      };
      results.append(b);
    }
    shown+=batch.length;more.hidden=shown>=rows.length;status.textContent=rows.length?'找到 '+rows.length+' 张，已显示 '+shown+' 张':'暂无匹配角色卡';
  }
  if(hosted)q.after(tool('按剧情、开场或备注搜索',()=>flavorSearch(q.value)));
  q.oninput=query;reload.onclick=query;more.onclick=render;query();
}
function requestExit(){
  if(!hosted)return;
  sheet('退出酒果', [['确认退出',hosted.close]],'退出会清空本次试吃和未保存的草稿。已保存的私人备注、收藏和设置会保留。');
}
function tapStory(onLog){
  if(bodyClasses.contains('fullCard')){bodyClasses.remove('fullCard');return;}

  const now=Date.now();
  clearTimeout(tapTimer);
  if(now-lastTap<310){
    if(!likes.has(markId()))mark(likes);
    lastTap=0;
    return;
  }
  if(onLog&&!bodyClasses.contains('reading')&&!bodyClasses.contains('composing'))tapTimer=setTimeout(()=>$('expand').click(),310);
  lastTap=now;
}
$('theme').onclick=$('menu').onclick=styles;
$('mine').onclick=()=>sheet('我的酒果',[
  ['喜欢的开场',()=>marked(likes,'喜欢')],['收藏的开场',()=>marked(saves,'收藏')],
  ['查找角色卡',()=>findCard()],['切换界面与卡库',styles]
],'喜欢仅本次有效，收藏保存在本机。');
$('share').onclick=()=>sheet('转发与更多',[
  ...(hosted?transferOptions():['回酒馆接着聊','仅保存为聊天存档','从开场白重新开始','复制回复正文'].map(label=>[label,null])),
  ['查看完整卡面',library&&imageUrl?()=>bodyClasses.add('fullCard'):null],
  ...(hosted?liveOptions():[]),
  ['内嵌世界书',openLore],['选择其他开场',findOpening],['切换到夜读',()=>chooseSkin('night')],
  ['界面与卡库',styles]
],hosted?'未试吃时，点「从开场白重新开始」可直接进入酒馆。':library?'仅做本地试算，不发送任何消息。':'虚构样例 · 每段两轮模拟回复。');
$('returnCard').onclick=()=>bodyClasses.remove('fullCard');
$('dismiss').onclick=()=>$('sheet').close();
$('heart').onclick=()=>mark(likes);
$('star').onclick=()=>mark(saves);
$('likedTab').onclick=()=>marked(likes,'喜欢');
$('savedTab').onclick=()=>marked(saves,'收藏');
$('search').onclick=()=>findCard();
$('face').onclick=()=>hosted?showNoteProfile():sheet(library?localItem.name:current().name,[['内嵌世界书',openLore]],(library?localItem.profile:current().description)||'此角色没有填写人设。');
$('userMenu').onclick=peopleMenu;
$('hint').onclick=trialDetails;
$('disc').onclick=()=>chooseSkin('night');
$('plus').onclick=()=>{if(!$('talk').disabled)$('talk').click();};
$('prevFeed').onclick=()=>move(-1);
$('nextFeed').onclick=$('recommend').onclick=()=>move(1);
$('home').onclick=()=>{resetReading();$('log').scrollTop=0;};
$('collapse').onclick=()=>{bodyClasses.remove('composing');$('reply').blur();};
$('expand').onclick=()=>{
  if(hosted){if(bodyClasses.contains('reading'))rememberView();releaseReplyAnchor();}
  const show=bodyClasses.toggle('reading');
  $('expand').textContent=show?'收起全文':'展开全文';
  $('expand').setAttribute('aria-expanded',String(show));
  $('gestureHint').hidden=true;
  $('log').scrollTop=show||library||!engine.view()?.state?0:$('log').scrollHeight;
  if(hosted&&show)restoreView(true);
};
$('talk').onclick=()=>{
  const compose=bodyClasses.toggle('composing');
  if(compose){$('reply').focus();}else $('reply').blur();
};
(hosted?.root??window).addEventListener('keydown',e=>{
  if($('sheet').open||e.target.tagName==='INPUT'||e.altKey||e.ctrlKey||e.metaKey)return;
  if(bodyClasses.contains('fullCard')){if(e.key==='Escape'){e.preventDefault();resetReading();}return;}
  if(!client.getSelection()?.isCollapsed)return;
  if(bodyClasses.contains('reading') && ['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();return;}
  if(bodyClasses.contains('reading') && ['ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();
    $('log').scrollBy(0,e.key==='ArrowDown'?90:-90);
    return;
  }
  if(e.key==='ArrowDown'){e.preventDefault();move(1);}
  if(e.key==='ArrowUp'){e.preventDefault();move(-1);}
  if(e.key==='ArrowLeft'){e.preventDefault();move(0,-1);}
  if(e.key==='ArrowRight'){e.preventDefault();move(0,1);}
  if(e.key==='Escape')resetReading();
});
if(hosted){
  bodyClasses.add('library');
  $('mode').textContent='临时试吃';
  installLive();
  $('sheet').addEventListener('close',()=>{
    if(!$('sheet').open){
      stopPanelTask();
      if(['diary','flavor','privateNote'].includes($('sheet').dataset.view))$('items').replaceChildren();
    }
  });
  hosted.refreshNotes=async()=>{await loadPrivateNotes();if(!disposed)syncPen();};
  $('pick').textContent='关闭';
  $('restore').hidden=true;

  $('home').textContent='退出';
  $('home').onclick=requestExit;hosted.requestClose=requestExit;
  library=libraryFeed(hosted.files,showLocal,Math.random,hosted);
  hosted.dispose=()=>{
    updateRequest?.abort();stopPanelTask();noteDrafts.clear();privateNotes=[];privateTags=[];shutdownLive();disposed=true;db?.close();epoch++;clearTimeout(tapTimer);clearMotion();logObserver.disconnect();
    library.close();releaseImage();engine.close();drafts.clear();
    likes.clear();saves.clear();localItem=null;
  };

}
restoreLocal().then(()=>{
  if(disposed)return;
  if(hosted)hosted.journal.set(!!prefs.importNotes);
  renderPerson();
  const value=hosted?prefs.skin:(location.hash.slice(1)||prefs.skin);
  chooseSkin(value);
  if(hosted){library.move(1);initUpdates();}else move(0);
});
async function openLore(){
  const item=localItem;
  const title=(item?.name??current().name)+' · 内嵌世界书';
  sheet(title,[],'读取中…');$('sheet').dataset.view='lore';
  const area=$('items'),pendingView=area.firstChild;
  const plan=await library?.lore();
  if(disposed||item!==localItem||!$('sheet').open||pendingView!==area.firstChild)return;
  if(!plan?.internal||!plan.rows.length){
    pendingView.textContent='本卡没有可读取的内嵌世界书条目。';
    return;
  }
  pendingView.textContent=plan.name+(item.count?' · 开场 '+(item.index+1)+'\n仅影响本次试吃。启用后仍需满足触发条件。':' · 无有效开场，仅供查看。')+(plan.warning?'\n'+plan.warning:'');
  const reset=document.createElement('button');
  reset.type='button';reset.textContent='恢复默认';reset.id='resetLore';
  const status=document.createElement('span');status.role='status';
  reset.hidden=status.hidden=!item.count;
  area.append(reset,status);
  const boxes=[];
  function update(){

    epoch++;reportText='';
    $('hint').textContent=hosted?'世界书已更新 · '+liveHint():'世界书已更新 · 仅在本页试算首轮 · 不发送';
    status.textContent='本开场已手调 '+boxes.filter(b=>b.input.checked!==b.row.auto).length+' 条';
  }
  for(const row of plan.rows){
    const e=row.entry;
    const line=document.createElement('div');line.className='loreRow';
    const details=document.createElement('details'),summary=document.createElement('summary');
    const name=e.comment||e.name||e.title||'条目 '+(row.uid??row.key);
    summary.textContent=String(name);
    details.append(summary);
    details.ontoggle=()=>{
      if(!details.open||details.childElementCount>1)return;
      const p=document.createElement('p');p.textContent=e.content||'（空正文）';details.append(p);
    };
    const label=document.createElement('label'),input=document.createElement('input');
    input.type='checkbox';input.checked=row.enabled;input.disabled=!item.count;
    input.setAttribute('aria-label','启用 '+name);
    input.onchange=()=>{if(plan.change(row.token,input.checked))update();};
    label.append(input,'启用');
    line.append(label,details);area.append(line);
    boxes.push({input,row});
  }
  reset.onclick=()=>{
    if(!plan.change())return;
    for(const {input,row} of boxes)input.checked=row.auto;
    update();
  };
  status.textContent='本开场已手调 '+plan.rows.filter(r=>r.changed).length+' 条';
}

  }
})();
