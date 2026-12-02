'use strict';
let activeContextMenu=null, contextTrigger=null;
function closeCatalogMenu(restoreFocus=false){
  if(!activeContextMenu)return;
  if(contextTrigger?.getAttribute('aria-controls')===activeContextMenu.id)contextTrigger?.setAttribute('aria-expanded','false');
  activeContextMenu.hidePopover();
  activeContextMenu.hidden=true;
  activeContextMenu=null;
  if(restoreFocus && contextTrigger?.isConnected)contextTrigger.focus();
  contextTrigger?.classList.remove('context-target');
  contextTrigger=null;
}
function showContextMenu(menu,event){
  closeCatalogMenu();
  contextTrigger=event.anchor || event.target.closest('[data-trash-id],.tree-line,.vault-row,[data-entry],[data-draft-folder],#showDeleted') || event.target.closest('button');
  contextTrigger?.classList.add('context-target');
  activeContextMenu=menu;
  menu.hidden=false;
  menu.showPopover();
  menu.style.left=Math.max(0,Math.min(event.clientX,innerWidth-menu.offsetWidth))+'px';
  menu.style.top=Math.max(0,Math.min(event.clientY,innerHeight-menu.offsetHeight))+'px';
  menu.querySelector('button:not([hidden])').focus();
}
function toggleCatalogDropdown(menu,button){
  if(activeContextMenu===menu && contextTrigger===button){closeCatalogMenu(true);return;}
  const box=button.getBoundingClientRect();
  showContextMenu(menu,{anchor:button,clientX:box.left,clientY:box.bottom+3});
  if(box.bottom+3+menu.offsetHeight>innerHeight && box.top>=menu.offsetHeight+3)
    menu.style.top=(box.top-menu.offsetHeight-3)+'px';
  button.setAttribute('aria-expanded','true');
}
document.addEventListener('pointerdown',e=>{
  if(activeContextMenu && !activeContextMenu.contains(e.target) && !(contextTrigger?.getAttribute('aria-controls')===activeContextMenu.id && contextTrigger.contains(e.target)))closeCatalogMenu();
},true);
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && activeContextMenu){
    e.preventDefault();e.stopPropagation();closeCatalogMenu(true);
  }
},true);
function openCatalogMenu(event,vault,trash){
  event.preventDefault();
  event.stopPropagation();
  if(catalogBusy)return;
  const menu=el('catalogMenu');
  closeCatalogMenu();
  el('menuBackup').hidden=!vault;
  el('menuBackup').onclick=()=>{closeCatalogMenu();changeVault('vaultBackup',{id:vault.id});};
  el('menuHealth').hidden=!vault || vault.id!==activeVaultId || el('vault').hidden;
  el('menuHealth').onclick=()=>{closeCatalogMenu();showVaultReport('health').catch(e=>el('message').textContent=e.message);};
  el('menuCreate').hidden=Boolean(vault);
  el('menuRename').hidden=el('menuDelete').hidden=!vault;
  el('menuCreate').onclick=()=>{closeCatalogMenu();el('catalogAdd').click();};
  el('menuDelete').onclick=()=>{closeCatalogMenu();trash.click();};
  el('menuRename').onclick=()=>{
    closeCatalogMenu();
    promptRename('Переименовать хранилище',vault.name,async name=>{
      await call('vaultRename',{id:vault.id,name});await refreshCatalog();
    });
  };
  showContextMenu(menu,event);
}
function promptRename(title,original,save){
    el('renameVaultTitle').textContent=title;
    closeCatalogMenu();
    const dialog=el('vaultRename'), input=el('vaultDisplayName');
    el('renameVaultError').textContent='';
    input.value=original;
    el('renameVaultForm').onsubmit=async e=>{
      e.preventDefault();
      const name=input.value.trim();
      if(!name){el('renameVaultError').textContent='Введите название';input.focus();return;}
      try{
        await save(name);dialog.close();
      }catch(error){el('renameVaultError').textContent=error.message;}
    };
    dialog.showModal();input.select();
}
document.getElementById('vaultCatalog').oncontextmenu=e=>{
  if(!e.target.closest('button,dialog,[popover]'))openCatalogMenu(e,null,null);
};
document.getElementById('renameCancel').onclick=()=>el('vaultRename').close();
for(const menu of [document.getElementById('catalogMenu'),document.getElementById('folderMenu'),document.getElementById('vaultAddChoice'),document.getElementById('vaultRemoveMenu')])menu.onkeydown=e=>{
  if(!['ArrowDown','ArrowUp'].includes(e.key))return;
  const buttons=Array.from(e.currentTarget.querySelectorAll('button:not([hidden])'));
  const index=buttons.indexOf(document.activeElement);
  buttons[(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length].focus();
  e.preventDefault();
};
