'use strict';
(()=>{
  let gesture=null, settling=null;
  function route(x,y){
    const target=document.elementFromPoint(x,y);
    if(!target || document.querySelector(':popover-open') || target.closest('.motion-sample'))return;
    const dialogs=document.querySelectorAll('dialog[open]');
    if(dialogs.length){
      const panel=el('generalDialog');
      if(dialogs.length===1 && panel.open && panel.contains(target))
        return {panel,back:()=>el('generalClose').click()};
      return;
    }
    const vault=el('vault');
    if(vault.hidden || !vault.contains(target) || !vault.classList.contains('compact-workspace'))return;
    if(document.body.dataset.screen==='detail' && !el('editor').hidden)
      return {panel:el('detail'),back:()=>el('backToList').click()};
    const panel=el('folders');
    if(!panel.contains(target) || x-panel.getBoundingClientRect().left>32)return;
    if(trashSelected)return {panel,back:async()=>{
      const saved=beforeTrash;
      if(saved)el('search').value=saved.query;
      await openFolderLevel(folder,atFolderHome);
      panel.querySelector('.folder-scroll').scrollTop=saved?.offset || 0;
    }};
    if(folder==='root' && atFolderHome)return;
    const child=folder,parent=folderIndex.get(child)?.parentId || 'root';
    return {panel,back:async()=>{
      const offset=folderOffsets.get(parent)||0;
      await openFolderLevel(parent,parent==='root');
      const row=Array.from(el('tree').children).find(line=>line.dataset.folder===child);
      row?.querySelector('button')?.focus({preventScroll:true});
      panel.querySelector('.folder-scroll').scrollTop=offset;
    }};
  }
  function reset(){
    settling?.cancel();settling=null;
    if(gesture)gesture.panel.style.removeProperty('translate');
    gesture=null;
  }
  window.addEventListener('blur',reset);
  window.keykeepSwipe=(phase,x,y)=>{
    if(phase==='begin'){
      reset();
      const destination=route(x,y);
      if(destination)gesture={...destination,vault:activeVaultId,screen:document.body.dataset.screen,folder,trash:trashSelected};
      return;
    }
    if(!gesture)return;
    const {panel,back}=gesture;
    if(gesture.vault!==activeVaultId || !panel.getClientRects().length ||
       gesture.screen!==document.body.dataset.screen || gesture.folder!==folder || gesture.trash!==trashSelected){reset();return;}
    const threshold=Math.min(110,panel.clientWidth*.22);
    const distance=Math.max(0,Math.min(x,threshold*1.5));
    const duration=metal.duration();
    if(phase==='move'){
      if(duration)panel.style.translate=distance+'px 0';
      return;
    }
    const commit=phase==='end' && x>=threshold;
    const start=panel.style.translate || '0px 0';
    reset();
    const finish=()=>{if(commit)Promise.resolve(back()).catch(error=>{el('message').textContent=error.message;});};
    if(duration && distance){
      settling=panel.animate([{translate:start},{translate:commit?Math.round(distance+18)+'px 0':'0px 0'}],
        {duration:Math.min(duration,120),easing:'ease-out'});
      settling.onfinish=()=>{settling=null;if(panel.getClientRects().length)finish();};
    }else finish();
  };
})();
