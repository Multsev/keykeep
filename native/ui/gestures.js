'use strict';
const gestureItems=new WeakMap(), selectedEntries=new Map();
let selectionAnchor=null, heldItems=[], hoverNode=null, hoverTimer, armedGroup=null;
let noticeTimer,gestureUndo=null,gestureBusy=false, swipeRow=null,swipeProgress=0, wheelTime=0;
let dragScroll=0,scrollTimer,previewVersion=0;
const rowSelector='[data-gesture]';
function gestureRows(){return Array.from(document.querySelectorAll(rowSelector));}
function paintSelection(){
  for(const row of gestureRows())row.classList.toggle('group-selected',selectedEntries.has(gestureItems.get(row)?.id));
}
function resetSelection(){selectedEntries.clear();selectionAnchor=null;paintSelection();}
function gestureBatch(item){
  return item.kind==='entry' && selectedEntries.has(item.id)?Array.from(selectedEntries.values()):[item];
}
function registerGesture(row,item){
  gestureItems.set(row,item);row.dataset.gesture=item.kind;
  row.classList.toggle('group-selected',selectedEntries.has(item.id));
}
let swipePreview=null, previewTimer;
const swipeReturns=new WeakMap();
function endSwipePreview(){
  clearTimeout(previewTimer);
  if(!swipePreview)return;
  const {row,pose}=swipePreview;
  swipePreview=null;
  row.style.removeProperty('translate');row.style.removeProperty('transform');
  swipeReturns.set(row,metal.releaseSwipe(row,pose));
}
function previewSwipe(row,progress){
  if(!metal.duration() || metal.styles.swipe==='off')return;
  if(swipePreview?.row!==row){endSwipePreview();swipeReturns.get(row)?.cancel();}
  const pose=metal.swipePose(progress);
  Object.assign(row.style,pose);
  swipePreview={row,pose};
  clearTimeout(previewTimer);previewTimer=setTimeout(endSwipePreview,140);
}
function hideSwipe(){
  endSwipePreview();
  swipeRow?.classList.remove('swipe-open');swipeRow=null;swipeProgress=0;
  const actions=el('swipeActions');
  if(actions && !actions.hidden){actions.hidePopover();actions.hidden=true;}
}
function showSwipe(row){
  if(!row?.isConnected)return;
  hideSwipe();swipeRow=row;row.classList.add('swipe-open');
  const actions=el('swipeActions');
  actions.hidden=false;actions.showPopover();
  const box=row.getBoundingClientRect(),gap=4;
  actions.style.left=Math.max(0,Math.min(box.right-actions.offsetWidth,innerWidth-actions.offsetWidth))+'px';
  const below=box.bottom+gap,above=box.top-gap-actions.offsetHeight;
  const opensBelow=below+actions.offsetHeight<=innerHeight;
  actions.style.top=Math.max(0,Math.min(opensBelow?below:above,innerHeight-actions.offsetHeight))+'px';
  if(metal.styles.swipe!=='off')metal.animate(actions,[{transform:'translateY('+(opensBelow?-3:3)+'px)',opacity:.6},{transform:'none',opacity:1}],metal.duration());
}
function stopHover(){
  clearTimeout(hoverTimer);hoverNode?.classList.remove('group-target');hoverNode=null;armedGroup=null;previewVersion++;
}
function finishGestureDrag(){
  heldItems=[];stopHover();clearInterval(scrollTimer);scrollTimer=null;dragScroll=0;
  document.querySelectorAll('.gesture-preview').forEach(p=>p.remove());
}
function resetGestures(){
  clearTimeout(noticeTimer);
  hideSwipe();resetSelection();finishGestureDrag();gestureUndo=null;
}
function beginHover(node,run){
  if(node===hoverNode)return;
  stopHover();hoverNode=node;
  hoverTimer=setTimeout(()=>{if(dragItem && node.isConnected)run();},480);
}
async function previewFolder(node,id){
  const version=++previewVersion;
  const data=await call('list',{folder:id,query:'',directOnly:true});
  if(version!==previewVersion || !dragItem || !node.isConnected)return;
  const owner=node.closest('.finder-parent,#folders');
  if(!owner)return;
  while(owner.nextElementSibling?.classList.contains('gesture-preview'))owner.nextElementSibling.remove();
  const panel=document.createElement('section');panel.className='finder-parent gesture-preview';
  const title=document.createElement('h2');title.textContent=folderIndex.get(id)?.name || 'Хранилище';
  panel.append(title);bindFolderDrop(panel,id);
  const nav=document.createElement('nav');panel.append(nav);
  for(const f of data.folders.filter(f=>f.parentId===id && f.id!=='root')){
    const b=actionButton(f.name,()=>{});b.prepend(itemIcon('folder'));nav.append(b);bindFolderDrop(b,f.id);
  }
  for(const entry of data.entries){
    const b=actionButton(entry.title,()=>{});b.prepend(itemIcon('entry'));nav.append(b);
    registerGesture(b,{kind:'entry',id:entry.id,from:id});
  }
  owner.after(panel);revealFinderColumn(panel);
}
function gestureError(error){el('message').textContent=error.message;}
async function changeItems(action,items,extra={}){
  if(gestureBusy || el('vault').hidden)return;
  gestureBusy=true;const vault=activeVaultId;
  try{
    hideSwipe();const record=current;
    if(record?.id && entryModified()){
      autoSaveEntry();await pendingSaves.get(record);
      if(entryModified())throw Error('Сначала завершите редактирование записи');
    }
    if(vault!==activeVaultId || el('vault').hidden)return;
    const originals=gestureRows().filter(row=>items.some(item=>item.id===gestureItems.get(row)?.id));
    const positions=new Map(gestureRows().map(row=>[gestureItems.get(row).id,row.getBoundingClientRect().top]));
    const token=await call(action==='undo'?'undoGesture':'gesture',{action,items,...extra,time:new Date().toISOString()});
    if(vault!==activeVaultId || el('vault').hidden)return;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    if(!reduced && originals.length){
      for(const row of originals)row.animate([{opacity:1},{opacity:0,transform:'translateX(12px)'}],{duration:145});
      await new Promise(resolve=>setTimeout(resolve,145));
    }
    if(vault!==activeVaultId || el('vault').hidden)return;
    gestureUndo=token;lastMove=null;resetSelection();
    if(record?.id && current===record){
      try{
        const saved=await call('get',{id:record.id});
        if(current===record && vault===activeVaultId && !el('vault').hidden){
          if(saved.folderId===folder || el('search').value.trim())edit(saved);
          else{current=null;el('editor').hidden=true;}
        }
      }
      catch{current=null;el('editor').hidden=true;}
    }
    await refresh();
    if(vault!==activeVaultId || el('vault').hidden)return;
    const notice=el('moveNotice');
    notice.firstChild.textContent=({move:'Перемещено ',group:'Папка создана ',archive:'В архиве ',trash:'В корзине ',undo:''})[action];
    clearTimeout(noticeTimer);notice.hidden=!token;
    if(token)noticeTimer=setTimeout(()=>{if(gestureUndo===token)notice.hidden=true;},12000);
    if(!reduced)for(const row of gestureRows()){
      const before=positions.get(gestureItems.get(row).id),dy=before-row.getBoundingClientRect().top;
      if(Number.isFinite(dy) && dy && Math.abs(dy)<180)row.animate([{translate:'0 '+dy+'px'},{translate:'0 0'}],{duration:180,easing:'ease-out'});
    }
  }finally{gestureBusy=false;}
}

function installGestures(){
  const strip=el('folders').parentElement,actions=document.createElement('div');
  actions.id='swipeActions';actions.popover='manual';actions.hidden=true;
  actions.setAttribute('role','group');actions.setAttribute('aria-label','Действия');document.body.append(actions);
  for(const [label,action] of [['В архив','archive'],['В корзину','trash']]){
    actions.append(actionButton(label,()=>{
      const item=gestureItems.get(swipeRow);
      if(item)return changeItems(action,gestureBatch(item));
    }));
  }
  el('vault').append(el('moveNotice'));
  strip.addEventListener('click',e=>{
    const row=e.target.closest(rowSelector),item=gestureItems.get(row);
    if(!item)return;
    if(e.detail && e.clientX>=row.getBoundingClientRect().right-28 && !e.metaKey && !e.shiftKey){
      e.preventDefault();e.stopPropagation();showSwipe(row);return;
    }
    hideSwipe();
    if(item.kind!=='entry'){resetSelection();return;}
    if(!e.metaKey && !e.shiftKey){resetSelection();selectedEntries.set(item.id,item);selectionAnchor=item.id;return;}
    e.preventDefault();e.stopPropagation();
    const siblings=Array.from(row.parentElement.children).map(b=>gestureItems.get(b)).filter(i=>i?.kind==='entry');
    const start=siblings.findIndex(i=>i.id===selectionAnchor),end=siblings.findIndex(i=>i.id===item.id);
    if(e.shiftKey && start>=0 && end>=0){
      if(!e.metaKey)selectedEntries.clear();
      for(const i of siblings.slice(Math.min(start,end),Math.max(start,end)+1))selectedEntries.set(i.id,i);
    }else{
      if(selectedEntries.has(item.id))selectedEntries.delete(item.id);else selectedEntries.set(item.id,item);
      selectionAnchor=item.id;
    }
    paintSelection();
  },true);
  let wheelSign=0,edgeSwipe=false;
  strip.addEventListener('wheel',e=>{
    const row=e.target.closest(rowSelector),now=performance.now();
    if(e.ctrlKey)return;
    if(!wheelTime || now-wheelTime>180){
      swipeProgress=0;
      edgeSwipe=!!row && Math.abs(e.deltaX)>Math.abs(e.deltaY) &&
        (swipeRow===row || e.clientX>=row.getBoundingClientRect().right-28);
      if(swipeRow!==row)wheelSign=0;
    }
    wheelTime=now;
    if(!row || !edgeSwipe)return;
    e.preventDefault();
    if(!wheelSign)wheelSign=Math.sign(e.deltaX);
    swipeProgress+=e.deltaX*wheelSign;
    if(swipeRow!==row){
      previewSwipe(row,swipeProgress);
      if(swipeProgress>=22){showSwipe(row);swipeProgress=22;}
    }
    else if(swipeRow===row && swipeProgress<0)hideSwipe();
  },{passive:false});
  document.addEventListener('pointerdown',e=>{if(!actions.contains(e.target))hideSwipe();},true);
  window.addEventListener('resize',hideSwipe);
  document.addEventListener('scroll',e=>{if(!actions.contains(e.target))hideSwipe();},true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){
      if(actions.contains(document.activeElement)){
        const trigger=swipeRow?.querySelector('.tree-name') || swipeRow;
        hideSwipe();trigger?.focus({preventScroll:true});
      }else hideSwipe();
      resetSelection();
    }
    if(e.metaKey && !e.shiftKey && e.key.toLowerCase()==='z' && gestureUndo &&
       !el('vault').hidden && !document.querySelector('dialog[open]') &&
       !e.target.closest('input,textarea,[contenteditable=true]')){
      e.preventDefault();changeItems('undo',[],{token:gestureUndo}).catch(gestureError);
    }
    if(e.altKey && e.key==='Enter' && e.target.closest(rowSelector)){showSwipe(e.target.closest(rowSelector));actions.firstChild.focus();e.preventDefault();}
  });
  strip.addEventListener('dragover',e=>{
    if(!dragItem)return;
    const box=strip.getBoundingClientRect();
    dragScroll=e.clientX<box.left+30?-9:e.clientX>box.right-30?9:0;
    if(!scrollTimer)scrollTimer=setInterval(()=>{if(dragScroll)strip.scrollLeft+=dragScroll;},30);
    const row=e.target.closest('[data-gesture=entry]'),target=gestureItems.get(row);
    if(!target || heldItems.some(i=>i.kind!=='entry' || i.id===target.id))return;
    e.preventDefault();e.stopPropagation();e.dataTransfer.dropEffect='move';
    beginHover(row,()=>{armedGroup=row;row.classList.add('group-target');});
  },true);
  strip.addEventListener('dragleave',e=>{
    if(hoverNode?.contains(e.target) && !hoverNode.contains(e.relatedTarget))stopHover();
    if(!strip.contains(e.relatedTarget))dragScroll=0;
  });
  strip.addEventListener('drop',e=>{
    const row=e.target.closest('[data-gesture=entry]');
    if(!row || !dragItem)return;
    e.preventDefault();e.stopPropagation();
    const target=gestureItems.get(row),items=heldItems.slice(),armed=row===armedGroup;
    endDrag();
    if(armed)promptRename('Новая папка','',name=>changeItems('group',[...items,target],{to:target.from,name}));
  },true);
}
