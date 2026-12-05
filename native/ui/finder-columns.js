'use strict';
function clearFinderColumns(){
  const bin=el('showDeleted');
  if(bin.closest('.finder-parent'))el('folders').append(bin);
  document.querySelectorAll('.finder-parent').forEach(column=>column.remove());
}
function placeWorkspaceTrash(){
  const folders=el('folders'),bin=el('showDeleted');
  const first=el('vault').classList.contains('compact-workspace')?folders:
    folders.parentElement.querySelector('.finder-parent:not(.gesture-preview)') || folders;
  if(bin.parentElement!==first)first.append(bin);
}
function observeWorkspaceWidth(){
  const vault=el('vault');
  new ResizeObserver(([entry])=>{
    const width=entry.contentRect.width;
    if(!width)return;
    const compact=width<760;
    if(vault.classList.contains('compact-workspace')===compact)return;
    vault.classList.toggle('compact-workspace',compact);
    placeWorkspaceTrash();
    if(!compact)revealFinderColumn(el('editor').hidden?el('folders'):el('detail'));
  }).observe(vault);
}
function revealFinderColumn(column){
  if(el('vault').classList.contains('compact-workspace'))return;
  const strip=column.parentElement,view=strip.getBoundingClientRect(),box=column.getBoundingClientRect();
  const delta=box.left<view.left?box.left-view.left:Math.max(0,box.right-view.right);
  if(delta)strip.scrollBy({left:delta,behavior:'instant'});
}
function renderFinderParents(children,entries){
  const path=ancestors(folder).reverse();
  const levels=trashSelected || el('search').value.trim()?[]:path.slice(0,-1);
  const panes=el('folders').parentElement;
  const previous=Array.from(panes.querySelectorAll('.finder-parent'));
  const oldPath=previous.map(column=>column.dataset.level).join('/');
  const fragment=document.createDocumentFragment();
  for(const [i,id] of levels.entries()){
    const panel=document.createElement('section');panel.className='finder-parent';panel.dataset.level=id;
    const title=document.createElement('h2');
    title.textContent=id==='root'?el('workspaceTitle').textContent:folderIndex.get(id).name;
    bindFolderDrop(panel,id);
    const list=document.createElement('nav');list.setAttribute('aria-label',title.textContent);
    for(const f of children.get(id)||[]){
      const button=row(f.name,()=>openFolderLevel(f.id),f.id===path[i+1]);
      makeDraggable(button,{kind:'folder',id:f.id,from:id});bindFolderDrop(button,f.id);
      button.prepend(itemIcon('folder'));list.append(button);
    }
    for(const entry of (entries[id] || []).sort((a,b)=>a.title.localeCompare(b.title))){
      const button=row(entry.title,async()=>{
        await openFolderLevel(id);
        const match=Array.from(el('rows').children).find(b=>b.dataset.entry===entry.id);
        if(match)await match.onclick();
      },false);
      makeDraggable(button,{kind:'entry',id:entry.id,from:id});
      button.prepend(itemIcon('entry'));list.append(button);
    }
    panel.append(title,list);fragment.append(panel);
  }
  const bin=el('showDeleted');
  if(bin.closest('.finder-parent'))el('folders').append(bin);
  previous.forEach(panel=>panel.remove());el('folders').before(fragment);
  placeWorkspaceTrash();
  if(oldPath!==levels.join('/'))revealFinderColumn(el('editor').hidden?el('folders'):el('detail'));
}
document.addEventListener('keydown',event=>{
  if(window.KeyKeep || event.metaKey || event.ctrlKey || event.altKey)return;
  const button=event.target.closest('.finder-parent nav button,#tree .tree-name,#rows [data-entry]');
  if(!button)return;
  const panel=button.closest('.finder-parent,#folders');
  const buttons=Array.from(panel.querySelectorAll('nav button')).filter(b=>b.getClientRects().length);
  if(event.key==='ArrowRight'){
    if(button.dataset.entry){button.click();}
    else{
      Promise.resolve(button.onclick()).then(()=>{
        const first=el('tree').querySelector('.tree-name') || el('rows').querySelector('[data-entry]') || el('folders').querySelector('.level-back');
        first?.focus();
      });
    }
  }
  else if(event.key==='ArrowLeft'){
    const parent=panel.previousElementSibling;
    if(parent?.matches('.finder-parent'))parent.querySelector('[aria-current=true]')?.focus();
    else return;
  }else if(event.key==='ArrowDown' || event.key==='ArrowUp'){
    const idx=buttons.indexOf(button)+(event.key==='ArrowDown'?1:-1);
    buttons[Math.max(0,Math.min(buttons.length-1,idx))]?.focus();
  }else return;
  event.preventDefault();
});
