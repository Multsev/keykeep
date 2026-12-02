'use strict';
function generatorPreferences(){
  try{return JSON.parse(localStorage.getItem('generatorOptions')) || {};}catch{return {};}
}
function daysToExpiry(date){
  if(!/^\d{4}-\d\d-\d\d$/.test(date))return NaN;
  const now=new Date(),today=Date.UTC(now.getFullYear(),now.getMonth(),now.getDate());
  return (Date.parse(date)-today)/86400000;
}
function appendExpiry(row,date){
  const days=daysToExpiry(date);
  if(!Number.isFinite(days) || days>7)return;
  const badge=document.createElement('span');badge.className='expiry-badge';
  badge.textContent=days<0?'Истёк':days===0?'Истекает сегодня':'Истекает через '+days+(days===1?' день':days<=4?' дня':' дней');
  badge.onclick=e=>{e.stopPropagation();showVaultReport('expiry').catch(error=>el('message').textContent=error.message);};
  row.append(badge);
}
async function showVaultReport(mode){
  const origin=activeVaultId,box=el('reportRows'),dialog=el('healthDialog');
  const sections=[];
  if(mode==='health'){
    const report=await call('passwordHealth');
    sections.push(['Слабые пароли',report.weak]);
    report.duplicates.forEach((rows,i)=>sections.push(['Совпадение '+(i+1),rows]));
  }else{
    const all=await call('list',{folder:'root',query:'',directOnly:false});
    sections.push(['',all.entries.filter(e=>daysToExpiry(e.expires)<=7)]);
  }
  if(origin!==activeVaultId || el('vault').hidden)return;
  el('reportTitle').textContent=mode==='health'?'Проверка паролей':'Срок действия';
  box.replaceChildren();
  for(const [heading,rows] of sections){
    if(!rows.length)continue;
    if(heading){const h=document.createElement('h3');h.textContent=heading;box.append(h);}
    for(const row of rows){
      const b=actionButton([row.title,row.username,row.expires].filter(Boolean).join(' · '),async()=>{
        dialog.close();el('search').value='';await openFolderLevel(row.folder || row.folderId);edit(await call('get',{id:row.id}));await refresh();
      });
      box.append(b);
    }
  }
  if(!box.childElementCount)box.textContent=mode==='health'?'Слабых и повторяющихся паролей не найдено':'Нет записей с близким сроком';
  dialog.showModal();
}
function installWorkspacePreferences(){
  let dateTimer;
  function atMidnight(){
    clearTimeout(dateTimer);
    const now=new Date(),next=new Date(now);next.setHours(24,0,0,100);
    dateTimer=setTimeout(()=>{if(!el('vault').hidden)refresh().catch(e=>el('message').textContent=e.message);atMidnight();},next-now);
  }
  atMidnight();
  const lockAll=async()=>{closeCatalogMenu();workspaces.clear();await call('lockAll');await reset();};
  el('lock').oncontextmenu=e=>{e.preventDefault();showContextMenu(el('lockMenu'),e);};
  el('lockAll').onclick=lockAll;
  document.addEventListener('keydown',e=>{
    if(e.metaKey && e.shiftKey && e.code==='KeyL' && !el('recordShortcut').dataset.recording){e.preventDefault();lockAll();}
  });
  const groups={lower:'genLower',upper:'genUpper',digits:'genDigits',symbols:'genSymbols'};
  el('generate').oncontextmenu=e=>{
    e.preventDefault();const p=generatorPreferences();
    el('genMode').value=p.mode || 'password';el('genLength').value=p.length || 18;
    for(const [key,id] of Object.entries(groups))el(id).checked=p[key]!==false;el('genWords').value=p.words || 6;
    el('genMode').onchange();el('generatorOptions').showModal();
  };
  el('genMode').onchange=()=>{
    const phrase=el('genMode').value==='phrase';
    for(const id of ['genLength',...Object.values(groups)])el(id).parentElement.hidden=phrase;
    el('genWords').parentElement.hidden=!phrase;
  };
  el('generatorOptions').querySelector('form').onsubmit=e=>{
    const sets=Object.fromEntries(Object.entries(groups).map(([k,id])=>[k,el(id).checked]));
    if(el('genMode').value==='password' && !Object.values(sets).some(Boolean)){e.preventDefault();el('genLower').setCustomValidity('Выберите набор символов');el('genLower').reportValidity();el('genLower').setCustomValidity('');return;}

    localStorage.setItem('generatorOptions',JSON.stringify({mode:el('genMode').value,length:Number(el('genLength').value),...sets,words:Number(el('genWords').value)}));
  };
  for(const [id,key] of [['folders','folderWidth'],['entries','entryWidth']]){
    const panel=el(id),handle=document.createElement('span');
    handle.className='column-resize';handle.title='Перетащите для изменения ширины. Двойной щелчок сбросит размер.';
    panel.append(handle);
    const apply=value=>document.documentElement.style.setProperty('--'+key,value+'px');
    const saved=Number(localStorage.getItem(key));if(saved>0)apply(saved);
    handle.onpointerdown=e=>{
      e.preventDefault();handle.setPointerCapture(e.pointerId);
      const start=e.clientX,width=panel.getBoundingClientRect().width;
      handle.onpointermove=event=>apply(Math.max(120,Math.min(innerWidth*.6,width+event.clientX-start)));
      handle.onlostpointercapture=()=>{handle.onpointermove=null;localStorage.setItem(key,parseFloat(document.documentElement.style.getPropertyValue('--'+key)));};
    };
    handle.ondblclick=()=>{document.documentElement.style.removeProperty('--'+key);localStorage.removeItem(key);};
  }
}
