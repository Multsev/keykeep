'use strict';
let browserRender=0;
function showBrowserBinding(item){
  browserRender++;
  const pane=el('browserSession');
  const previous=pane.dataset.entry;
  pane.dataset.entry=item.id || '';
  if(previous!==pane.dataset.entry)pane.open=false;
  pane.hidden=!item.id || !/^https?:\/\//i.test(item.website || '');
  if(previous!==pane.dataset.entry)el('browserSummary').textContent='';
  if(!pane.hidden)loadBrowserBinding().catch(e=>{el('browserLive').textContent=e.message;});
}
async function loadBrowserBinding(){
  const id=current?.id, render=++browserRender;
  if(!id || el('vault').hidden || el('editor').hidden || el('browserSession').hidden)return;
  const state=await call('browserStatus',{id});
  if(current?.id!==id || browserRender!==render)return;
  el('browserMcp').checked=state.mcp;
  el('browserErase').hidden=!state.profile.startsWith('keep:');
  el('browserSummary').textContent=state.profile?'✓ Профиль сохранён · '+state.name:'';
  el('browserLive').textContent=state.status;

}
function installBrowserBindings(){
  if(window.KeyKeep)return;
  el('browserSession').ontoggle=()=>loadBrowserBinding().catch(e=>{el('browserLive').textContent=e.message;});
  on('browserMcp','change',async()=>{
    await call('browserBind',{id:current.id,mcp:el('browserMcp').checked});
    await loadBrowserBinding();
  });
  on('browserErase','click',()=>{
    const id=current.id;
    requestDeletion('Очистить профиль KeyKeep?','Будут удалены данные входа этого профиля на Mac.',async()=>{
      await call('browserEraseManaged',{id,confirmed:true});await loadBrowserBinding();
    });
  });
}
