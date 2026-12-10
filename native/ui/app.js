'use strict';
const el = id => document.getElementById(id);
// Android 9 ships with a WebView that predates Element.replaceChildren.
function setChildren(element, ...children) {
  element.textContent = '';
  element.append(...children);
}
const keys = ['title','username','password','website','note'];
let beforeTrash=null;
let trashSelected=false, atFolderHome=true;
let exists = false, folder = 'root', current = null, listing = 0;
let requestId = 0;
let undoToken=null, undoTimer;
const androidReplies = new Map();
window.keykeepReply = (id, body) => {
  const resolve = androidReplies.get(id);
  androidReplies.delete(id);
  if (resolve) resolve(body);
};
function androidRequest(request) {
  return new Promise(resolve => {
    const id = ++requestId;
    androidReplies.set(id, resolve);
    window.KeyKeep.send(id, request);
  });
}
async function call(op, args = {}) {
  const request = JSON.stringify({op,...args,...(window.KeyKeep?{}:{vaultContext:activeVaultId})});
  const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.vault;
  const reply = bridge ? await bridge.postMessage(request) : await androidRequest(request);
  const result = JSON.parse(reply);
  if (result.error) throw new Error(result.error);
  if(['save','addFolder','editFolder','deleteFolder','deleteEntry','restoreDeleted','renameEntry','restoreRevision','gesture','undoGesture','moveItem'].includes(op))window.scheduleCloud?.(700,true);
  return result.value;
}
function on(id, event, fn) {
  el(id).addEventListener(event, async e => {
    e.preventDefault();
    el('message').textContent = '';
    const loginAction=window.KeyKeep && ['access','bioUnlock','unlockKeyfile'].includes(id);
    if(loginAction)setLoginFeedback('');
    try { await fn(e); } catch (error) {
      if(loginAction && !el('gate').hidden && !el('access').hidden)setLoginFeedback(error.message);
      else (vaultSettingsVisible() ? el('settingsMessage') : el('message')).textContent=error.message;
    }
  });
}
function clearListSelection(){
  const selection=window.getSelection();
  if(!selection || selection.isCollapsed)return;
  const inList=node=>(node?.nodeType===Node.ELEMENT_NODE?node:node?.parentElement)?.closest('#rows,#tree,#draftRow,#deletedList,#catalogRows');
  if(inList(selection.anchorNode) || inList(selection.focusNode))selection.removeAllRanges();
}
document.addEventListener('pointerdown',e=>{
  if(!window.KeyKeep && !e.target.closest?.('input,textarea,[contenteditable=true]'))clearListSelection();
});
document.addEventListener('keydown',e=>{
  if(!window.KeyKeep && e.key==='Escape' && !e.target.closest?.('input,textarea,[contenteditable=true]'))clearListSelection();
});
let mobileRestoring=false;
const mobileOffsets=new Map();
let mobilePreviewRequest=0;
let mobilePendingEntry=null;
function expandMobileRecord(expanded){
  el('vault').classList.toggle('record-expanded',expanded);
  el('mobileCardBack').setAttribute('aria-label',expanded?'Показать карточку и список':'К списку записей');
}
function mobileScroll(name) {
  if(name==='folders')return el('tree');
  return name==='entries' && !trashSelected?el('rows'):el(name);
}
function mobileLocation(){
  if(!window.KeyKeep || mobileRestoring || el('vault').hidden)return;
  const page=document.body.dataset.screen;
  if(!['folders','detail','entries'].includes(page))return;
  call('rememberLocation',{location:{page,folder,home:atFolderHome,id:current?.id||'',query:el('search').value,
    trash:trashSelected,scroll:mobileScroll(page).scrollTop}}).catch(()=>{});
}
function screen(name) {
  if(window.KeyKeep){mobilePreviewRequest++;mobilePendingEntry=null;if(name!=='detail')expandMobileRecord(false);}
  document.body.dataset.screen=name;
  if(window.KeyKeep){updateMobileHeading();mobileLocation();}
}
if(window.KeyKeep)document.addEventListener('scroll',event=>{
  const page=document.body.dataset.screen;
  if(!page || el('vault').hidden || event.target!==mobileScroll(page))return;
  if(page==='entries')mobileOffsets.set(folder+'|'+el('search').value,event.target.scrollTop);
  mobileLocation();
},true);
let pendingAutoUnlock=false, fingerprintFailures=0, biometricLoginAvailable=false;
let loginFileState=null;
function renderLoginFile(){
  if(window.KeyKeep)return;
  const state=loginFileState;
  const methods=el('loginMethods');
  const manual=!el('pin').disabled;
  methods.hidden=!state || (!manual && !state.missing);
  el('pickLoginFile').textContent=state?.missing?'Выбрать ключевой файл…':state?.name || 'Выбрать ключевой файл…';
  el('clearLoginFile').hidden=!state?.name;
  el('pin').required=!state?.name;
  if(state?.fileOnly && manual){
    el('loginPinLabel').hidden=!methods.open;
    el('enter').textContent='Открыть';
    el('useLoginPin').textContent='С Touch ID';
  }
  if(state?.fileOnly && !manual)el('useLoginPin').textContent='По ключевому файлу';
}
async function changeLoginFile(op){
  const id=activeVaultId;
  const state=await call(op);
  if(id!==activeVaultId)return;
  loginFileState=state;
  if(state.missing)el('loginMethods').open=true;
  showLoginPin(true);
  el('message').textContent=state.missing?'Ключевой файл недоступен. Подключите носитель или выберите файл.':'';
}
on('pickLoginFile','click',()=>changeLoginFile('pickLoginFile'));
on('clearLoginFile','click',()=>changeLoginFile('clearLoginFile'));
el('loginMethods').addEventListener('toggle',renderLoginFile);
function mobileVaultTitle(target,name){
  const suffix=name.match(/\.kdbx$/i);
  target.textContent=suffix?name.slice(0,-suffix[0].length):name;
  if(suffix){const ext=document.createElement('span');ext.className='vault-extension';ext.textContent=suffix[0];target.append(ext);}
}
function displayKeyfile(name){
  const button=el('unlockKeyfile');
  button.classList.toggle('has-file',Boolean(name));
  const text=name?'Ключевой файл: '+name+'. Выбрать другой':'Выбрать ключевой файл';
  button.title=text;button.setAttribute('aria-label',text);
}
function setLoginFeedback(text){
  const feedback=el('mobileLoginError');
  if(!feedback)return;
  const messages={
    'Проверьте пароль и ключевой файл KeePass':'Проверьте пароль или ключевой файл.',
    'Не удалось сохранить или прочитать KDBX. Проверьте доступ и внешние изменения файла.':'Проверьте доступ к файлу базы.',
    'Не удалось выполнить операцию. Проверьте настройки защиты устройства.':'Проверьте настройки защиты устройства.'
  };
  feedback.textContent=messages[text]||text;
  if(!text)el('pin').removeAttribute('aria-invalid');
  else if(/пароль|PIN/i.test(text))el('pin').setAttribute('aria-invalid','true');
}
for(const id of ['pin','repeat']){
  el(id).addEventListener('input',()=>setLoginFeedback(''));
  el(id).addEventListener('invalid',event=>{
    if(!window.KeyKeep || !el('mobileLoginError') || !event.target.validity.valueMissing)return;
    event.preventDefault();
    const title=el('loginSecretTitle').textContent;
    setLoginFeedback(id==='repeat'?'Повторите PIN.':title.includes('PIN')?'Введите PIN.':'Введите пароль.');
    event.target.focus();
  });
}
function setLoginPasswordVisible(visible){
  const input=el('pin'), type=visible?'text':'password';
  if(input.type===type)return;
  const start=input.selectionStart,end=input.selectionEnd;
  input.type=type;
  input.setSelectionRange(start,end);
  el('toggleLoginPassword').setAttribute('aria-label',visible?'Скрыть пароль':'Показать пароль');
}
el('toggleLoginPassword').addEventListener('pointerdown',event=>{
  if(document.activeElement===el('pin'))event.preventDefault();
});
on('toggleLoginPassword','click',()=>setLoginPasswordVisible(el('pin').type==='password'));
document.addEventListener('visibilitychange',()=>{if(document.hidden)setLoginPasswordVisible(false);});
function showLoginPin(show){
  setLoginPasswordVisible(false);
  el('loginPinLabel').hidden=!show;
  el('pin').disabled=!show;
  el('enter').hidden=!show;
  if(window.KeyKeep){
    el('useLoginPin').hidden=show;
  }else{
    el('bioUnlock').hidden=show;
    el('useLoginPin').hidden=!biometricLoginAvailable;
    const password=el('loginSecretTitle').textContent==='Пароль хранилища';
    el('useLoginPin').textContent=show?'С Touch ID':password?'По паролю':'По PIN';
    if(!show)el('pin').value='';
    updateStartupAction();
  }
  renderLoginFile();
  if(!window.KeyKeep)el(show?(el('loginPinLabel').hidden?'enter':'pin'):'bioUnlock').focus();
}
on('useLoginPin','click',()=>{
  pendingAutoUnlock=false;
  el('message').textContent='';
  showLoginPin(window.KeyKeep || el('pin').disabled);
});
function maybePromptFingerprint(){
  if(!pendingAutoUnlock || el('generalDialog').open || document.hidden || (!window.KeyKeep && !document.hasFocus()) || el('gate').hidden)return;
  pendingAutoUnlock=false;
  el('bioUnlock').click();
}
window.addEventListener('focus',maybePromptFingerprint);
document.addEventListener('visibilitychange',maybePromptFingerprint);
async function reset(promptOnOpen=false) {
  setLoginPasswordVisible(false);setLoginFeedback('');
  if(window.KeyKeep){cancelMobileSelection();el('mobileCreateMenu').open=false;el('vaultOverflow').open=false;}
  if(window.KeyKeep)expandMobileRecord(false);
  beforeTrash=null;
  el('vaultDestination').hidden=true;metal.stop();resetTreeTools();
  for(const id of ['healthDialog','generatorOptions','attachmentPreview'])el(id).close();
  setChildren(el('reportRows'));
  hideUndo();
  if(window.clearMcp)window.clearMcp();
  pendingAutoUnlock=false;fingerprintFailures=0;biometricLoginAvailable=false;
  loginFileState=null;el('loginMethods').open=false;el('loginMethods').hidden=true;el('touchOffer').hidden=true;
  closeSettings();
  el('generalDialog').close();el('folderCreateDialog').close();
  clearUsage();clearEntryExtras();el('entryPath').textContent='';
  el('folderDialog').close();
  el('confirmDeletion').close();
  closeCatalogMenu();
  el('vaultRename').close();
  el('recoveryDialog').close();
  selectTrash(false);
  el('eraseDialog').close();

  ++listing;
  document.querySelectorAll('form').forEach(f => f.reset());
  updateSiteButton();
  el('search').value = ''; el('message').textContent = '';
  setChildren(el('tree')); setChildren(el('rows')); current = null; folder = 'root'; atFolderHome=true;
  el('editor').hidden = true; el('vault').hidden = true; el('gate').hidden = false;
  document.body.classList.remove('metal-sealed');
  el('createPinHint').hidden=true;
  el('access').hidden=true;
  const status=await call('status');
  exists=status.exists;
  if(window.KeyKeep){
    document.body.classList.add('android-ui');
    el('mobileBrand').hidden=false;
    const home=!status.showSelected;
    el('mobileLibrary').hidden=!home;el('mobileLibraryBack').hidden=home;
    el('gate').classList.toggle('library-home',home);
    (home?el('mobileLibrary').querySelector('.vault-stack'):el('gate')).prepend(el('mobileBrand'));
    if(home){
      const heading=el('mobileLibrary').querySelector('.library-heading');
      if(!el('libraryPageTitle')){
        const title=document.createElement('strong');title.id='libraryPageTitle';title.textContent='Мои хранилища';heading.prepend(title);
      }
      el('mobileLibrary').dataset.openVault=status.open?(status.activeId||''):'';
      window.refreshMobileCatalog?.();return;
    }
    el('toggleLoginPassword').hidden=false;
    mobileVaultTitle(el('activeVaultName'),status.documentName || 'KeyKeep');
    if(exists && status.open){await showEntries();return;}
    if(!el('mobilePasswordRow')){
      const wrapper=document.createElement('div');wrapper.id='mobilePasswordRow';
      el('loginPinLabel').before(wrapper);wrapper.append(el('loginPinLabel'),el('unlockKeyfile'));
      const slot=document.createElement('div');slot.id='mobileLoginFeedback';
      const error=document.createElement('span');error.id='mobileLoginError';error.setAttribute('role','alert');
      slot.append(error,el('createPinHint'));wrapper.after(slot);
      el('pin').setAttribute('aria-describedby','mobileLoginError createPinHint');
    }
    el('access').classList.toggle('mobile-empty',!exists && !status.documentName);
  }
  el('unlockKeyfile').hidden=!window.KeyKeep || status.format!=='kdbx' || !exists;
  if(!el('unlockKeyfile').hidden)displayKeyfile((await call('fileStatus')).keyfile);
  el('exchange').hidden=status.format==='kdbx';
  el('loginSecretTitle').textContent=(status.format==='kdbx' || status.passwordLogin && exists)?'Пароль хранилища':'Мастер-PIN';
  if(!window.KeyKeep)await refreshCatalog();
  if(!window.KeyKeep){
    if(!selectedVault){setDrawer(true);el('emptyCreate').focus();return;}
    if(status.open){await showEntries();return;}
    setDrawer(true);
  }
  el('access').hidden=false;
  el('startupDbName').textContent=el('startupKeyName').textContent='';
  el('startupPassword').required=false;
  el('repeatLabel').hidden = exists; el('startupExchange').hidden = exists;
  el('startupExchange').open=false; updateStartupAction();
  if(!exists) await refreshStartupFiles();
  if(window.KeyKeep && status.format==='kdbx')el('startupExchange').hidden=true;
  if(!window.KeyKeep && status.format==='kdbx' && exists){
    loginFileState=await call('loginFileStatus');
    if(loginFileState.missing){
      el('loginMethods').open=true;
      el('message').textContent='Ключевой файл недоступен. Подключите носитель или выберите файл.';
    }
  }
  const bio = await biometricStatus();
  el('setupFingerprintLabel').hidden = !window.KeyKeep || !bio.available || bio.enabled;
  el('setupFingerprint').disabled=Boolean(bio.enabled);
  el('setupFingerprint').checked=Boolean(bio.enabled || (bio.available && bio.offerChecked!==false));
  el('fingerprintChoiceText').textContent=bio.enabled?'Вход по отпечатку включён':'Включить вход по отпечатку';
  biometricLoginAvailable=Boolean(exists && bio.available && bio.enabled && !loginFileState?.missing);
  el('bioUnlock').hidden=!biometricLoginAvailable;
  el('bioUnlock').textContent=window.KeyKeep?'Войти по отпечатку':'Войти с Touch ID';
  showLoginPin(el('bioUnlock').hidden);
  if(macImport())updateStartupAction();
  pendingAutoUnlock=promptOnOpen && !el('bioUnlock').hidden && bio.autoPrompt && (window.KeyKeep || !await call('vaultIncoming'));
  if(window.KeyKeep && el('access').classList.contains('mobile-empty'))el('pin').blur();
  maybePromptFingerprint();
}
let selectedVault, activeVaultId, rememberWorkspace=false, catalogBusy=false;
const workspaces=new Map();
function captureWorkspace(){
  let editor=null;
  if(current && !el('editor').hidden){
    editor={...current,customFields:collectFields(),folderId:window.KeyKeep && current.id?el('entryFolder').value:current.folderId};
    for(const key of keys)editor[key]=el(key).value;
  }
  rememberDraft();return {drafts:[...draftMap],folder,atFolderHome,trash:trashSelected,query:el('search').value,editor,screen:document.body.dataset.screen};
}
function setDrawer(open){
  if(!open)closeCatalogMenu();
  document.body.classList.toggle('drawer-open',open);
  el('toggleCatalog').setAttribute('aria-expanded',String(open));
  el('vaultCatalog').inert=!open;
}
window.updateVaultLocation=async()=>{
  if(window.KeyKeep || !selectedVault)return;
  const id=activeVaultId,info=await call('vaultLocation');
  if(id!==activeVaultId)return;
  el('vaultPath').textContent=info.path;el('revealVaultFile').title=info.path;el('revealVaultFile').setAttribute('aria-label','Открыть папку файла '+info.path);el('locateVault').hidden=!info.missing;
};
window.addEventListener('focus',()=>window.updateVaultLocation().catch(()=>{}));
on('vaultDestination','click',async()=>{if(await call('vaultDestination'))await refreshCatalog();});
on('locateVault','click',async()=>{await call('vaultRelink');await window.updateVaultLocation();});
on('revealVaultFile','click',()=>call('vaultRevealFile'));
el('toggleCatalog').onclick=()=>setDrawer(!document.body.classList.contains('drawer-open'));
async function refreshCatalog(){
  const data=await call('vaultCatalog');
  installWorkspaceTools();
  document.body.classList.add('mac-vaults');
  el('vaultCatalog').hidden=false;
  activeVaultId=data.active;rememberWorkspace=data.remembered;
  el('workspaceBar').hidden=el('vaultLocation').hidden=false;
  el('vaultPath').textContent=data.file;
  el('revealVaultFile').title=data.file;
  el('revealVaultFile').setAttribute('aria-label','Открыть папку файла '+data.file);
  selectedVault=data.items.find(v=>v.id===data.active);
  el('access').hidden=!selectedVault;
  el('emptyCreate').hidden=Boolean(selectedVault);
  el('vaultLocation').hidden=!selectedVault;
  el('catalogAdd').hidden=false;
  await window.updateVaultLocation();
  el('activeVaultName').textContent=selectedVault?.name || '';
  el('workspaceTitle').textContent=el('activeVaultName').textContent;
  if(selectedVault)for(const id of ['workspaceTitle','activeVaultName'])el(id).prepend(itemIcon('vault'));
  setChildren(el('catalogRows'),...data.items.map(v=>{
    const select=actionButton(v.name,()=>{
      if(data.active===v.id){if(!el('gate').hidden)el('pin').focus();return;}
      return changeVault('vaultSelect',{id:v.id});
    });
    select.prepend(itemIcon('vault'));select.title=v.file || v.name;
    select.setAttribute('aria-current',String(data.active===v.id));
    const row=document.createElement('div');
    row.className='vault-row';
    row.append(select);
    if(selectedVault || v.id!==data.active){
      const trash=el('vaultTrashButton').content.firstElementChild.cloneNode(true);
      trash.title='Удалить хранилище «'+v.name+'»';
      trash.setAttribute('aria-label',trash.title);
      trash.onclick=()=>{
        const menu=el('vaultRemoveMenu');
        menu.setAttribute('aria-label',trash.title);
        const remove=listOnly=>{
          closeCatalogMenu(true);
          changeVault('vaultTrash',{id:v.id,confirmed:true,listOnly});
        };
        el('trashDetach').onclick=()=>remove(true);
        el('trashConfirm').onclick=()=>remove(false);
        toggleCatalogDropdown(menu,trash);
      };
      row.append(trash);
      row.oncontextmenu=e=>openCatalogMenu(e,v,trash);
    }
    return row;
  }));
}
async function changeVault(op,args){
  if(catalogBusy)return;
  catalogBusy=true;
  el('vaultCatalog').inert=true;
  el('catalogMessage').textContent='';
  try{
    pendingAutoUnlock=false;
    if(diskBusy)throw Error('Дождитесь завершения синхронизации');
    const origin=activeVaultId;
    const workspace=rememberWorkspace && op!=='vaultTrash'?captureWorkspace():null;
    const switched=await call(op,args);
    if(switched.cancelled){if(args.incoming && !el('gate').hidden){pendingAutoUnlock=!el('bioUnlock').hidden && (await biometricStatus()).autoPrompt;maybePromptFingerprint();}return;}
    if(op==='vaultTrash' && args.id!==origin){
      workspaces.delete(args.id);
      await refreshCatalog();
      return;
    }
    if(workspace)workspaces.set(origin,workspace);else workspaces.delete(origin);
    activeVaultId=switched.active;window.updateCloudBadge?.();
    await reset(true);
    return switched;
  }catch(e){el(document.body.classList.contains('drawer-open')?'catalogMessage':'message').textContent=e.message;}
  finally{catalogBusy=false;queueMicrotask(()=>window.receiveVaultFiles?.());el('vaultCatalog').inert=!document.body.classList.contains('drawer-open');if(!el('gate').hidden)el('pin').focus();}
}
const addChoice=el('vaultAddChoice');
el('catalogAdd').onclick=el('emptyCreate').onclick=e=>{
  toggleCatalogDropdown(addChoice,e.currentTarget);
};
for(const [id,op] of [['createBlank','vaultNew'],['addFromFile','vaultAddFile']]){
  el(id).onclick=()=>{
    closeCatalogMenu(true);
    changeVault(op,{initial:!selectedVault});
  };
}
el('recoveryClose').onclick=()=>el('recoveryDialog').close();
on('catalogRecover','click',async()=>{
  const dialog=el('recoveryDialog'), message=el('recoveryMessage');
  const items=await call('trashList');
  message.textContent=items.length?'':'Нет хранилищ для восстановления';
  setChildren(el('recoveryList'),...items.map(item=>{
    const button=actionButton(item.name,async()=>{
      button.disabled=true;
      try{
        const id=await call('trashRestore',{id:item.id});
        dialog.close();
        if(!selectedVault)await changeVault('vaultSelect',{id});
        else await refreshCatalog();
      }catch(error){message.textContent=error.message;}
      finally{button.disabled=false;}
    });
    button.title=item.path;
    button.setAttribute('aria-label','Восстановить «'+item.name+'»');
    return button;
  }));
  dialog.showModal();
});
// Inline vector shapes inherit the row color in both macOS appearances.
function itemIcon(kind){
  const paths={
    note:'M4 2h12v16H4ZM7 7h6M7 10h6M7 13h4',
    clip:'M6 11l6-6a2 2 0 0 1 3 3l-8 8a4 4 0 0 1-6-6l8-8',
    clock:'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0ZM10 5v5l3 2',
    usage:'M3 16V9m5 7V4m5 12v-5m4 5V7',
    edit:'M3 13.5 13 3.5l3.5 3.5-10 10L3 18ZM11.5 5l3.5 3.5',
    done:'M3 10l4.5 4.5L17 5',
    plus:'M10 3v14M3 10h14',
    trash:'M3 5h14M7 5V3h6v2M5 5l1 12h8l1-12',
    vault:'M4 3h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM7 7.5h.01M7 12.5h.01M14 10a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 0 1 4.6 0Z',
    folder:'M2 6V4.5q0-1 1-1h5l2 2h7q1 0 1 1V15q0 1-1 1H3q-1 0-1-1Z',
    entry:'M10 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM9 9.5l7 7 1.5-1.5m-4-1 2-2'
  };
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('class','item-icon');svg.setAttribute('viewBox','0 0 20 20');
  svg.setAttribute('aria-hidden','true');svg.setAttribute('focusable','false');
  path.setAttribute('d',paths[kind]);svg.append(path);return svg;
}
function row(label, action, selected) {
  const b = document.createElement('button'); b.textContent = label; b.title = label;
  b.setAttribute('aria-current',String(selected));
  b.onclick = () => Promise.resolve(action()).catch(e => {el('message').textContent = e.message;});
  return b;
}
async function refresh() {
  const revision = ++listing;
  const query=el('search').value.trim();
  const data = await call('list',{folder,query,directOnly:true,finderColumns:!window.KeyKeep && !trashSelected});
  const deleted=trashSelected?await call('listDeleted'):null;
  if (revision !== listing) return;
  el('folderActions').hidden=trashSelected || !window.KeyKeep || folder==='root';
  if(window.KeyKeep)el('mobileSubfolder').hidden=trashSelected || Boolean(query);
  folderIndex=new Map(data.folders.map(f=>[f.id,f]));
  if(window.KeyKeep)updateMobileHeading();
  if(!folderIndex.has(folder)){folder='root';atFolderHome=true;return refresh();}
  const tree = [];
  const options = [];
  const children = new Map();
  for(const f of data.folders){
    if(f.id==='root')continue;
    if(!children.has(f.parentId))children.set(f.parentId,[]);
    children.get(f.parentId).push(f);
  }
  const home=folder==='root' && atFolderHome && !query;
  const paths=new Map();
  function append(f, depth, parentPath) {
    const root=f.id==='root';
    const path=root?'':parentPath?parentPath+' › '+f.name:f.name;
    if(query)paths.set(f.id,path);
    options.push(new Option(root?'Без папки':'　'.repeat(depth)+f.name,f.id));
    const subfolders=children.get(f.id) || [];
    if(window.KeyKeep && (root?data.entryCounts.root:f.parentId==='root')){
      const button=row(root?'Без папки':'　'.repeat(depth)+f.name,()=>openFolderLevel(f.id),!trashSelected && folder===f.id && (!root || !atFolderHome));
      const count=document.createElement('small');
      count.textContent='Папок: '+subfolders.length+' · Записей: '+(data.entryCounts[f.id] || 0);
      button.dataset.folder=f.id;button.prepend(itemIcon('folder'));button.append(count);tree.push(button);
    }
    subfolders.sort((a,b)=>a.name.localeCompare(b.name,'ru')).forEach(c=>append(c,root?0:depth+1,path));
  }
  append(data.folders.find(f=>f.id==='root'),0);
  el('add').title='Создать запись в «'+(folder==='root'?'Без папки':folderIndex.get(folder).name)+'»';
  el('add').setAttribute('aria-label',el('add').title);
  const selectedFolder = el('entryFolder').value;
  setChildren(el('entryFolder'), ...options);
  el('entryFolder').value = selectedFolder || folder;
  updateEntryPath();
  if(window.KeyKeep){
    setChildren(el('tree'), ...tree);
    const n=data.entryCounts.root||0;
    const count=(value,words)=>value+' '+words[new Intl.PluralRules('ru').select(value)];
    el('mobileRootRecords').textContent=n?count(n,{one:'запись',few:'записи',many:'записей'})+' на верхнем уровне':'На верхнем уровне пока нет записей';
    const folders=children.get('root')?.length||0;
    el('mobileRootFolders').textContent=folders?count(folders,{one:'папка',few:'папки',many:'папок'}):'Добавьте запись или папку через «+»';
  }
  else renderFolderLevel(children,data.entryCounts);
  if(!window.KeyKeep)renderFinderParents(children,data.columns || {});
  if(trashSelected){renderDeleted(deleted,query);return;}
  const entries=home?[]:data.entries;
  el('vault').classList.toggle('searching',Boolean(query));
  el('entriesEmpty').textContent=home && (children.has('root') || data.entryCounts.root)?'Выберите папку':query?'Ничего не найдено':'Пока нет записей';
  el('entriesEmpty').hidden=Boolean(entries.length) || (!window.KeyKeep && !query && (children.get(folder)?.length || home && data.entryCounts.root));
  setChildren(el('rows'), ...entries.map(e=>{
    const b=row(e.title,async()=>{
      const request=window.KeyKeep?++mobilePreviewRequest:0;
      const switching=current?.id!==e.id;
      const expand=window.KeyKeep && (Boolean(query) || mobilePendingEntry===e.id || (!switching && document.body.dataset.screen==='detail'));
      if(window.KeyKeep){
        if(expand && !switching && document.body.dataset.screen==='detail'){expandMobileRecord(true);return;}
        mobilePendingEntry=e.id;
      }
      rememberDraft();
      let item;
      try{item=await call('get',{id:e.id});}
      finally{if(window.KeyKeep && request===mobilePreviewRequest)mobilePendingEntry=null;}
      if(window.KeyKeep && request!==mobilePreviewRequest)return;
      if(el('vault').hidden || document.body.classList.contains('metal-sealed'))return;
      edit(item);
      if(window.KeyKeep){
        expandMobileRecord(expand);
        for(const node of el('rows').querySelectorAll('[data-entry]'))node.classList.toggle('previewed',node===b);
        if(el('search')===document.activeElement)el('search').blur();
      }else await refresh();
      if(switching && current?.id===e.id){
        metal.fade(el('editor'));metal.fade(metal.find('data-entry',e.id));
      }
    },!window.KeyKeep && current && current.id===e.id);
    b.classList.toggle('metal-match',Boolean(query));b.dataset.folder=e.folderId;b.dataset.entry=e.id;
    if(!window.KeyKeep)makeDraggable(b,{kind:'entry',id:e.id,from:e.folderId});
    if(window.KeyKeep && current?.id===e.id && document.body.dataset.screen==='detail')b.classList.add('previewed');
    const title=document.createElement('span');title.className='list-title';title.textContent=e.title;setChildren(b,itemIcon('entry'),title);
    if(e.expires)appendExpiry(b,e.expires);
    const sub=document.createElement('small');sub.textContent=query?[paths.get(e.folderId),e.username].filter(Boolean).join(' · '):e.username;sub.title=sub.textContent;b.append(sub);return b;
  }));
  if(window.KeyKeep && !query && !home && folder!=='root'){
    const subfolders=children.get(folder)||[];
    el('rows').prepend(...subfolders.map(f=>{
      const button=row(f.name,()=>openFolderLevel(f.id),false);
      button.dataset.folder=f.id;button.prepend(itemIcon('folder'));return button;
    }));
    if(subfolders.length)el('entriesEmpty').hidden=true;
  }
  if(window.KeyKeep)el('entriesTitle').textContent=query?'Результаты поиска':folderIndex.get(folder)?.name || 'Записи';
  if(!window.KeyKeep){
    paintDraft();
    const total=entries.length+el('draftRow').childElementCount+(query?0:el('tree').childElementCount);
    const word={one:'элемент',few:'элемента',many:'элементов'};
    el('sidebarCount').textContent=total?total+' '+word[new Intl.PluralRules('ru').select(total)]:'';
  }
}
function updateEntryPath(){
  if(!current){el('entryPath').textContent='';return;}
  const id=window.KeyKeep && current.id?el('entryFolder').value:current.folderId;
  const nodes=[];
  for(const key of ancestors(id).reverse().filter(key=>key!=='root')){
    const link=actionButton(folderIndex.get(key).name,async()=>{
      el('search').value='';await openFolderLevel(key);
    });
    nodes.push(link,document.createTextNode(' › '));
  }
  const name=el('title').value.trim() || 'Новая запись';
  if(window.KeyKeep)nodes.push(document.createTextNode(name));
  else {nodes.pop();el('cardName').textContent=name;}
  setChildren(el('entryPath'),...nodes);
}
el('title').addEventListener('input',updateEntryPath);
el('entryFolder').addEventListener('change',updateEntryPath);
function entryModified(){
  if(!current || el('editor').hidden)return false;
  return !current.id || Object.keys(current.attachmentChanges||{}).length>0 || keys.some(k=>el(k).value!==(current[k]||'')) ||
    el('entryFolder').value!==current.folderId || JSON.stringify(collectFields().map(f=>[f.name,f.type,f.value]))!==JSON.stringify((current.customFields||[]).map(f=>[f.name,f.type,f.value]));
}
function edit(item={id:'',folderId:folder,customFields:[]}) {
  el('entryFolderLabel').hidden=!window.KeyKeep || !item.id;
  el('deleteEntry').hidden=!window.KeyKeep || !item.id;
  if(!window.KeyKeep)el('saveRecord').textContent=item.id?'Сохранить':'Создать запись';
  el('saveRecord').hidden=!window.KeyKeep && Boolean(item.id);
  el('savedFields').textContent='';
  for(const key of ['username','password'])el(key).required=!item.id || Boolean((item[key]||'').trim());
  if(!item.id || current?.id!==item.id || el('editor').hidden)selectEntryTab(el('recordTab'));
  renderEntryExtras(item);
  el('entryFolder').value=item.folderId;
  current=item;for(const k of keys) el(k).value=item[k]||'';
  updateSiteButton();updateEntryPath();
  el('editor').hidden=false;
  if(!window.KeyKeep){
    el('website').setCustomValidity('');updateConnectionRequirements();
    setupCard(item);showBrowserBinding(item);
    setCardEditing(!item.id);revealFinderColumn(el('detail'));
  }
  if(window.KeyKeep)mobileEditing(!item.id);
  screen('detail');if (!item.id) el('title').focus();
}
function macImport(){return !window.KeyKeep && !exists && Boolean(el('startupDbName').textContent);}
function updateStartupAction(){
  if(macImport()){
    const needsLocal=!el('startupPassword').value && Boolean(el('startupKeyName').textContent);
    el('loginPinLabel').hidden=el('repeatLabel').hidden=!needsLocal;
    el('pin').disabled=!needsLocal;
    el('startupPassword').required=!el('startupKeyName').textContent;
    el('enter').textContent='Импортировать и открыть';
    return;
  }
  el('startupPassword').required=false;
  el('enter').textContent=exists?(!window.KeyKeep && biometricLoginAvailable?'Войти':'Открыть'):el('startupExchange').open?'Импортировать и открыть':'Создать хранилище';
}
async function refreshStartupFiles(){
  if(el('gate').hidden)return;
  if(exists){if(window.KeyKeep && !el('unlockKeyfile').hidden)displayKeyfile((await call('fileStatus')).keyfile);return;}
  const files=await call('fileStatus');
  el('startupDbName').textContent=files.database;
  el('startupKeyName').textContent=files.keyfile;
  if(!window.KeyKeep){
    el('startupClear').hidden=Boolean(files.database);
    el('vaultDestination').hidden=!files.database;
    el('startupExchange').hidden=!files.database;
    el('startupExchange').open=Boolean(files.database);
  }else if(files.database || files.keyfile)el('startupExchange').open=true;
  updateStartupAction();
}
on('unlockKeyfile','click',()=>call('pickKeyfile'));
el('startupPassword').addEventListener('input',updateStartupAction);
el('startupExchange').addEventListener('toggle',()=>{
  if(macImport() && !el('gate').hidden)el('startupExchange').open=true;
  updateStartupAction();
});
for(const [id,op] of [['startupDb','pickDatabase'],['startupKey','pickKeyfile'],['startupClear','clearExchange']]){
  on(id,'click',async()=>{await call(op);await refreshStartupFiles();});
}
async function showEntries(){
  setLoginPasswordVisible(false);
  mobileRestoring=Boolean(window.KeyKeep);
  el('vaultDestination').hidden=true;el('gate').hidden=true;el('vault').hidden=false;screen('folders');
  let previous;
  if(!window.KeyKeep){
    setDrawer(false);await refreshCatalog();
    previous=workspaces.get(activeVaultId);workspaces.delete(activeVaultId);
    if(previous){draftMap=new Map(previous.drafts);folder=previous.folder;atFolderHome=previous.atFolderHome;selectTrash(Boolean(previous.trash));el('search').value=previous.query;}
    setSearchOpen(Boolean(el('search').value));
  }
  await refresh();
  if(!window.KeyKeep){
    try{if(await call('mcpPreference'))await call('mcpStart');await renderMcp();}
    catch(error){el('mcpFeedback').textContent=error.message;}
  }
  if(window.KeyKeep){
    try{
      el('mobileClipboard').value=String(await call('clipboardLifetime'));
      const loc=await call('readLocation');
      if(loc && folderIndex.has(loc.folder)){
        folder=loc.folder;atFolderHome=loc.home;selectTrash(loc.trash);el('search').value=loc.query;await refresh();
        if(loc.page==='detail' && loc.id){
          try{edit(await call('get',{id:loc.id}));}catch{screen('entries');}
        }else screen(loc.page==='folders'?'folders':'entries');
        mobileScroll(document.body.dataset.screen).scrollTop=loc.scroll;
      }
    }finally{mobileRestoring=false;}
    await window.completeMobileAttachment();
  }
  if(previous){if(previous.editor)edit(previous.editor);screen(previous.screen);}
  if(!window.KeyKeep)await call('resumeQuickFill');
  metal.fade(el('vault'));window.scheduleCloud?.(750);window.receiveVaultFiles?.();
}
async function finishLogin(){
  el('access').reset();
  await showEntries();
}
on('setupFingerprint','change',()=>call('setBioOffer',{checked:el('setupFingerprint').checked}));
on('access','submit',async()=>{
  pendingAutoUnlock=false;
  const importing=macImport();
  if(el('pin').disabled && !importing){
    if(!window.KeyKeep && biometricLoginAvailable && !el('bioUnlock').hidden)el('bioUnlock').click();
    return;
  }
  const databasePassword=el('startupPassword').value;
  const sharedPassword=importing && Boolean(databasePassword);
  const pin=sharedPassword?databasePassword:el('pin').value;
  if (!exists && !sharedPassword && el('repeat').value!==pin) throw new Error('PIN не совпадает');
  if(!exists && el('startupExchange').open && !el('startupDbName').textContent)throw Error('Выберите файл KDBX');
  if(!window.KeyKeep && !selectedVault)return;
  let imported;
  if(importing || (!exists && el('startupExchange').open)){
    if(el('enter').disabled)return;
    el('enter').disabled=true;
    try{imported=await call('createFromFile',{pin,password:databasePassword});}
    finally{el('enter').disabled=false;}

  }else{
    try{await call(exists?'unlock':'create',{pin});}
    catch(error){
      if(!window.KeyKeep && exists && error.message==='Проверьте пароль и ключевой файл KeePass'){
        throw Error(loginFileState?.name?'Не удалось открыть базу. Проверьте ключевой файл и пароль.':'Не удалось открыть базу. Проверьте пароль.');
      }
      throw error;
    }
    if(!exists)await call('clearExchange');
  }
  let enrollmentError;
  if(!el('setupFingerprintLabel').hidden && !el('setupFingerprint').disabled && el('setupFingerprint').checked){
    try{await call('bioEnable');}
    catch(error){enrollmentError=error;}
  }
  const newlyCreated=!exists || Boolean(imported);
  await finishLogin();
  if(!window.KeyKeep){
    const id=activeVaultId;
    const state=await biometricStatus();
    if(id===activeVaultId && !el('vault').hidden)el('touchOffer').hidden=!state.available || state.enabled || state.offered;
  }
  if(newlyCreated)await window.cloudCreated?.();
  if(imported)el('message').textContent='Импорт завершён. Записей: '+imported.entries+', папок: '+imported.folders;
  if(enrollmentError)el('message').textContent=enrollmentError.message;
});
on('skipTouchOffer','click',async()=>{
  el('touchOffer').hidden=true;
  await call('dismissTouchOffer');
});
on('enableTouchOffer','click',async()=>{
  el('enableTouchOffer').disabled=true;
  const id=activeVaultId;
  try{
    await call('bioEnable');
    if(id===activeVaultId){el('touchOffer').hidden=true;await call('dismissTouchOffer');}
  }finally{el('enableTouchOffer').disabled=false;}
});
let bioState = {}, hideTimer;
async function biometricStatus() {
  try { return await call('bioStatus'); }
  catch { return {available:false,enabled:false}; }
}
async function renderBio() {
  bioState=await biometricStatus();
  el('bioInfo').textContent=bioState.enabled ? 'Вход включён. После смены PIN включите его повторно.' : bioState.available ? 'Подтвердите включение отпечатком.' : 'Отпечаток недоступен. Проверьте настройки устройства.';
  el('autoPromptLabel').hidden=!bioState.enabled;
  el('autoPrompt').checked=Boolean(bioState.enabled && bioState.autoPrompt);
  el('bioToggle').disabled=!bioState.available && !bioState.enabled;
  el('bioToggle').textContent=bioState.enabled?'Отключить':'Включить';
}
function updatePinHint(input,hint,creating){
  const length=Array.from(input.value).length;
  hint.hidden=!creating || length===0 || length>=6;
}
el('pin').addEventListener('input',()=>updatePinHint(el('pin'),el('createPinHint'),!exists));
el('newPin').addEventListener('input',()=>updatePinHint(el('newPin'),el('changePinHint'),true));
function clearSettings() {
  el('changePinHint').hidden=true;
  clearTimeout(hideTimer);
  for(const id of ['oldPin','newPin','confirmPin','dbPassword']) el(id).value='';
  el('confirmImport').checked=false;
  el('settingsMessage').textContent=el('revealed').textContent='';
}
function vaultSettingsVisible(){
  if(window.KeyKeep)return el('security').open;
  return el('generalDialog').open && el('vaultSettingsPane')?.hidden===false;
}
function closeSettings() {
  if(el('security').open)el('security').close();
  clearSettings();
}
el('security').addEventListener('close',clearSettings);
on('settings','click',async()=>{if(!window.KeyKeep)return window.openVaultSettings();clearSettings();el('security').showModal();await renderBio();await renderFiles();await renderMcp();});
on('dismiss','click',closeSettings);
on('showPin','click',async()=>{
  if(el('revealed').textContent){el('revealed').textContent='';return;}
  const pin=await call('showPin');
  if(!vaultSettingsVisible())return;
  el('revealed').textContent=pin;
  clearTimeout(hideTimer);
  hideTimer=setTimeout(()=>el('revealed').textContent='',10000);
});
on('change','submit',async()=>{
  if(el('newPin').value!==el('confirmPin').value)throw Error('Новые PIN не совпадают');
  await call('changePin',{currentPin:el('oldPin').value,newPin:el('newPin').value});
  clearSettings();await renderBio();el('settingsMessage').textContent='PIN изменён';
});
el('autoPrompt').addEventListener('change',async()=>{
  try{await call('setBioAutoPrompt',{enabled:el('autoPrompt').checked});}
  catch(error){el('settingsMessage').textContent=error.message;}
  await renderBio();
});
on('bioToggle','click',async()=>{
  if(bioState.enabled)await call('bioDisable',{currentPin:el('oldPin').value});
  else await call('bioEnable');
  el('oldPin').value='';await renderBio();
});
on('bioUnlock','click',async()=>{
  pendingAutoUnlock=false;
  el('bioUnlock').disabled=true;el('useLoginPin').disabled=true;
  const vault=activeVaultId;
  try{
    const result=await call('bioUnlock');
    if(vault!==activeVaultId || result==='cancelled')return;
    if(result==='mismatch'){
      if(++fingerprintFailures>=3)throw new Error(el('loginSecretTitle').textContent==='Пароль хранилища'?'Отпечаток не распознан. Введите пароль.':'Отпечаток не распознан. Введите PIN.');
      if(window.KeyKeep)setLoginFeedback('Приложите палец ещё раз.');
      else el('message').textContent='Попробуйте приложить палец ещё раз.';
      return;
    }
  }catch(error){if(vault!==activeVaultId)return;showLoginPin(true);throw error;}
  finally{el('bioUnlock').disabled=false;el('useLoginPin').disabled=false;}
  await finishLogin();
});
on('newFolder','submit',async()=>{
  const parent=el('folderCreateDialog').open?folderCreateParent:folder;
  rememberDraft();folder=await call('addFolder',{name:el('folderName').value,parent});selectTrash(false);
  atFolderHome=false;el('folderCreateDialog').close();el('newFolder').reset();current=null;el('editor').hidden=true;screen('entries');await refresh();
});
on('add','click',()=>openDraft(folder));
function entryValues(){
  const values={folderId:window.KeyKeep && current.id?el('entryFolder').value:current.folderId,customFields:collectFields()};
  for(const key of keys)values[key]=el(key).value;
  for(const [key,format] of [['username',formatLogin],['website',formatWebsite],['title',text=>text.trim()],['note',text=>text.trim()]]){
    if(!current.id || current[key]!==values[key])values[key]=format(values[key]);
  }
  return values;
}
const pendingSaves=new WeakMap();
function autoSaveEntry(){
  const record=current, vault=activeVaultId;
  if(window.KeyKeep || !record?.id || el('editor').hidden)return;
  if(!el('editor').checkValidity()){el('savedFields').textContent='Проверьте поля';return;}
  const values=entryValues(), staged=Object.entries(record.attachmentChanges||{});
  const names={title:'Название',username:'Логин',password:'Пароль',website:'Сайт',note:'Заметки',customFields:'Дополнительные поля'};
  const save=async()=>{
    if(vault!==activeVaultId)return;
    const fieldsEqual=(a,b)=>a.length===b.length && a.every((f,i)=>['name','value','type'].every(k=>f[k]===b[i][k]));
    const changed=Object.keys(names).filter(key=>key==='customFields'? !fieldsEqual(values[key],record[key]||[]):values[key]!==record[key]);
    const edits=staged.filter(([name,file])=>record.attachmentChanges?.[name]===file);
    if(!changed.length && !edits.length)return;
    const attachments=edits.length?Object.fromEntries(edits):undefined;
    const saved=await call('save',{returnEntry:true,id:record.id,values,attachmentChanges:attachments,expectedUpdated:record.updatedAt,time:new Date().toISOString()});
    if(vault!==activeVaultId)return;
    delete record.attachments;
    Object.assign(record,saved);
    for(const [name,file] of edits){
      if(record.attachmentChanges?.[name]===file)delete record.attachmentChanges[name];
    }
    if(!Object.keys(record.attachmentChanges||{}).length)delete record.attachmentChanges;
    if(current!==record)return;
    renderHistory(record);
    el('savedFields').textContent='Сохранено: '+[...changed.map(k=>names[k]),...(attachments?['Вложения']:[])].join(', ');
    if(edits.length)renderAttachments(record);
    if(changed.includes('website'))showBrowserBinding(record);
    updateEntryPath();
    if(el('search').value || changed.some(key=>['title','username','customFields'].includes(key)))await refresh();
  };
  const pending=(pendingSaves.get(record)||Promise.resolve()).then(save).catch(error=>{
    if(current===record)el('savedFields').textContent='Не сохранено: '+error.message;
  });
  pendingSaves.set(record,pending);
}
let fieldSaveTimer;
el('editor').addEventListener('input',e=>{
  if(window.KeyKeep || !current?.id || e.isComposing || e.target.closest('#browserSession'))return;
  const record=current;
  el('savedFields').textContent='Изменено';
  clearTimeout(fieldSaveTimer);
  fieldSaveTimer=setTimeout(()=>{if(record===current)autoSaveEntry();},1000);
});
el('editor').addEventListener('change',e=>{
  if(!e.target.closest('#browserSession'))autoSaveEntry();
});
on('editor','submit',async()=>{
  if(!window.KeyKeep && current?.id){autoSaveEntry();return;}
  const values=entryValues();
  const record=current;
  const request={id:record.id,values,attachmentChanges:record.attachmentChanges,time:new Date().toISOString(),expectedUpdated:record.updatedAt};
  const vault=activeVaultId;
  async function saveRecord(expectedUpdated){
    const result=await call('save',{...request,expectedUpdated,returnEntry:!window.KeyKeep});
    return window.KeyKeep?await call('get',{id:result}):result;
  }
  let saved;
  try{saved=await saveRecord(request.expectedUpdated);}catch(error){
    if(error.message!=='Запись изменилась во время редактирования')throw error;
    const latest=await call('get',{id:record.id});
    requestDeletion('Запись изменилась на другом устройстве','Сохранить ваши правки? Предыдущая версия останется в истории.',async()=>{
      if(activeVaultId!==vault || current!==record)return;
      const updated=await saveRecord(latest.updatedAt);
      if(activeVaultId===vault && current===record){edit(updated);await refresh();}
    },'Сохранить');return;
  }
  if(activeVaultId!==vault || current!==record)return;
  if(!record.id)draftMap.delete(record.folderId);
  edit(saved);await refresh();window.receiveVaultFiles?.();
});
for(const id of ['website','note'])el(id).addEventListener('input',updateSiteButton);
on('openWebsite','click',async()=>{
  if(!window.KeyKeep && current?.id && el('website').value){
    const raw=el('website').value;
    if(validConnection(raw)){await launchConnection(raw);return;}
  }
  const url=entryWebsite();
  if(url){await call('openWebsite',{url,id:current?.id});if(!window.KeyKeep)await loadBrowserBinding();}
});
on('revealPassword','click',()=>showEntryPassword(el('password').type==='password'));
el('password').addEventListener('focus',finishPasswordReveal);
el('password').addEventListener('input',finishPasswordReveal);
function mobileEditing(editing){
  el('vault').classList.toggle('mobile-editing',editing);
  el('mobileEdit').hidden=editing;
  el('saveRecord').hidden=!editing;
  for(const input of el('editor').querySelectorAll('.copy-field input,.copy-field textarea'))setCopyMode(input,!editing);
  for(const name of el('customList').querySelectorAll('fieldset > input'))name.readOnly=!editing;
  for(const node of el('customList').querySelectorAll('select,.field-actions button:first-of-type'))node.hidden=!editing;
  for(const id of ['generate','expiryField','entryFolderLabel'])el(id).hidden=!editing;
}
function updateMobileHeading(){
  const page=document.body.dataset.screen;
  const vaultName=el('activeVaultName').textContent||'Хранилище';
  el('mobileVaultHeading').textContent=page==='detail'?(current?.title||'Новая запись'):
    page==='entries'?(trashSelected?'Корзина':el('search').value.trim()?'Результаты поиска':folderIndex.get(folder)?.name||vaultName):vaultName;
  const trail=el('mobileFolderTrail');
  if(!trail || !['entries','folders','detail'].includes(page))return;
  const searching=Boolean(el('search').value.trim());
  const parts=[{id:'root',name:'Корень хранилища'}];
  if(trashSelected || searching)parts.push({name:trashSelected?'Корзина':'Результаты поиска'});
  else if(page!=='folders'){
    for(const id of ancestors(folder).reverse().filter(id=>id!=='root'))parts.push({id,name:folderIndex.get(id).name});
    if(folder==='root')parts.push({name:'Без папки'});
  }
  const list=el(trashSelected?'deletedList':page==='folders'?'tree':'rows');
  list.before(trail);
  trail.replaceChildren();
  parts.forEach((part,i)=>{
    if(i){
      const separator=document.createElement('span');separator.textContent='›';separator.setAttribute('aria-hidden','true');trail.append(separator);
    }
    const last=i===parts.length-1;
    const node=last?document.createElement('strong'):actionButton(part.name,async()=>{
      cancelMobileSelection();el('search').value='';
      if(part.id==='root')el('mobileFolderHome').click();
      else await openFolderLevel(part.id);
    });
    node.textContent=part.name;
    if(last)node.setAttribute('aria-current','location');
    trail.append(node);
  });
  trail.scrollLeft=trail.scrollWidth;
}
function installMobileCard(tools,panel){
  const tabs=el('editor').querySelector('.entry-tabs');
  const notes=el('noteBlock');
  notes.hidden=true;notes.setAttribute('role','tabpanel');notes.setAttribute('aria-labelledby','mobileNotesTab');
  el('recordPanel').after(notes);
  const noteTab=document.createElement('button');noteTab.type='button';noteTab.id='mobileNotesTab';
  noteTab.setAttribute('role','tab');noteTab.setAttribute('aria-controls','noteBlock');
  noteTab.setAttribute('aria-selected','false');noteTab.tabIndex=-1;
  el('recordTab').after(noteTab);
  const glyphs=[
    ['recordTab','Запись','entry'],['mobileNotesTab','Заметки','note'],['filesTab','Вложения','clip'],
    ['revisionsTab','История','clock'],['usageTab','Использование','usage']
  ];
  for(const [id,label,kind] of glyphs){
    const tab=el(id),counter=tab.querySelector('small'),caption=document.createElement('span');
    caption.textContent=label;tab.replaceChildren(itemIcon(kind),caption);
    if(counter){counter.hidden=true;tab.append(counter);}
  }
  tools.append(tabs);
  const edit=el('mobileEdit'),save=el('saveRecord');
  el('mobileVaultHeading').before(el('mobileCardBack'));
  el('vaultOverflow').before(edit,save);
  save.setAttribute('form','editor');
  panel.append(el('deleteEntry'));el('deleteEntry').textContent='Переместить запись в корзину';
  el('addField').textContent='＋ Добавить поле';
  const hint=document.createElement('p');hint.id='mobileEmptyFields';hint.textContent='Дополнительных полей пока нет';
  el('addField').before(hint);
  const eye=el('revealPassword');eye.classList.add('card-icon');eye.replaceChildren(el('toggleLoginPassword').querySelector('svg').cloneNode(true));
  el('password').closest('.field-line').append(eye);setPasswordLabel(false);
  el('note').placeholder='Напишите заметку';el('note').addEventListener('input',()=>{if(el('saveRecord').hidden)mobileEditing(true);});
}
function installMobileVaultTools(){
  const menu=el('vaultOverflow'),panel=menu.querySelector('div');
  panel.append(el('showDeleted'),el('androidCloudOpen'),el('settings'),el('lock'));
  menu.hidden=el('mobileVaultHeading').hidden=el('mobileVaultTools').hidden=false;
  menu.before(el('back'),el('mobileVaultHeading'));
  el('back').textContent='‹';el('back').setAttribute('aria-label','Назад');
  panel.addEventListener('click',event=>{if(event.target.closest('button'))menu.open=false;});
  document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target))menu.open=false;});
  const summary=document.createElement('div');summary.id='mobileRootSummary';
  summary.innerHTML='<strong id="mobileRootRecords"></strong><small id="mobileRootFolders"></small>';
  summary.prepend(itemIcon('vault'));el('folders').querySelector('.folder-scroll').prepend(summary);
  const trail=document.createElement('nav');trail.id='mobileFolderTrail';trail.setAttribute('aria-label','Путь к папке');el('tree').before(trail);
  const browse=el('mobileBrowseTools');
  el('mobileVaultTools').append(el('search'));el('search').placeholder='Поиск записей';
  const strip=browse.querySelector('.thumb-actions');
  const create=document.createElement('details');create.id='mobileCreateMenu';
  create.innerHTML='<summary aria-label="Создать" title="Создать">＋</summary><div class="account-actions"></div>';
  strip.append(create);
  const choices=create.querySelector('div');
  choices.append(el('mobileSubfolder'),el('add'));
  el('mobileSubfolder').replaceChildren(itemIcon('folder'),'Новая папка');
  el('add').replaceChildren(itemIcon('entry'),'Новая запись');
  choices.onclick=()=>{create.open=false;};
  document.addEventListener('pointerdown',e=>{if(!create.contains(e.target))create.open=false;});
  const tools=el('mobileRecordTools');
  const detailBack=actionButton('‹',()=>el('back').click());detailBack.id='mobileCardBack';detailBack.setAttribute('aria-label','К списку записей');tools.append(detailBack);
  installMobileCard(tools,panel);
  el('detail').after(tools);
  const remove=actionButton('В корзину',()=>{if(current?.id)confirmEntryRemoval(current.id,current.title);});
  remove.id='mobileTrashSelected';remove.title='Переместить выбранную запись в корзину';
  remove.setAttribute('aria-label',remove.title);remove.replaceChildren(itemIcon('trash'));strip.append(remove);
  for(const [id,label,icon] of [
    ['mobileFolderHome','К папкам','folder'],['mobileEdit','Изменить запись','edit'],
    ['saveRecord','Сохранить запись','done']
  ]){
    const button=el(id);button.replaceChildren(itemIcon(icon));button.setAttribute('aria-label',label);button.title=label;
  }
  el('folderName').placeholder='Название папки';el('folderName').setAttribute('aria-label','Название папки');
  el('newFolder').querySelector('button').textContent='Создать';
  el('mobileBrowseTools').querySelector('.thumb-actions').prepend(el('back'));
  panel.prepend(el('folderActions'));
  installMobileSelection(strip);
  on('mobileFolderHome','click',async()=>{
    el('search').value='';selectTrash(false);current=null;el('editor').hidden=true;
    folder='root';atFolderHome=true;screen('folders');await refresh();
  });
}
if(window.KeyKeep){
  const subfolder=actionButton('Подпапка…',()=>{
    folderCreateParent=folder;
    el('folderCreateBody').append(el('newFolder'));el('folderName').value='';
    el('folderCreateDialog').showModal();el('folderName').focus();
  });
  subfolder.id='mobileSubfolder';subfolder.hidden=true;el('folderActions').before(subfolder);
  installMobileVaultTools();
  el('folderCreateCancel').onclick=()=>el('folderCreateDialog').close();
  el('folderCreateDialog').addEventListener('close',()=>el('folderCreateSlot').append(el('newFolder')));
  el('mobileClipboardSetting').hidden=false;
  on('mobileClipboard','change',()=>call('clipboardLifetime',{seconds:Number(el('mobileClipboard').value)}));
  for(const field of keys.filter(field=>field!=='note'))bindCopyField(el(field),field,()=>field==='password');
  el('copyPassword').hidden=el('copyUsername').hidden=true;
  on('mobileEdit','click',()=>mobileEditing(true));
}
window.completeMobileAttachment=async()=>{
  if(el('vault').hidden)return;
  try{
    const id=await call('finishAttachment');
    if(id){edit(await call('get',{id}));selectEntryTab(el('filesTab'));await refresh();}
  }catch(error){el('message').textContent=error.message;}
};
on('attachFile','click',attachFile);
on('expiryField','click',()=>{
  const field=Array.from(el('customList').children).find(row=>row.querySelector('input').value==='Действует до') || appendField({name:'Действует до',value:'',type:'text'});
  el('custom').open=true;const input=field.querySelectorAll('input')[1];input.focus();
});
on('addField','click',()=>{
  if(window.KeyKeep){selectEntryTab(el('recordTab'));mobileEditing(true);el('custom').open=true;}
  const field=appendField({name:'',value:'',type:'text'});
  if(window.KeyKeep)field.querySelector('input').focus();
});
on('generate','click',async()=>{const password=await call('generate',generatorPreferences());finishPasswordReveal();el('password').value=password;autoSaveEntry();});
on('lock','click',async()=>{
  document.body.classList.add('metal-sealed');metal.stop();workspaces.delete(activeVaultId);
  try{await call('lock');await reset();}
  catch(error){await reset();throw error;}
});
on('search','input',async()=>{
  screen(window.KeyKeep && !el('search').value && atFolderHome?'folders':'entries');
  await refresh();
});
on('back','click',async()=>{
  if(document.body.dataset.screen==='detail'){
    const leave=()=>{
      if(window.KeyKeep && el('vault').classList.contains('record-expanded') && current?.id){
        if(!el('saveRecord').hidden)edit(current);
        expandMobileRecord(false);return;
      }
      screen('entries');if(window.KeyKeep)mobileScroll('entries').scrollTop=mobileOffsets.get(folder+'|'+el('search').value)||0;
    };
    if(window.KeyKeep && !el('saveRecord').hidden && entryModified()){
      requestDeletion('Выйти без сохранения?','Изменения в карточке ещё не сохранены.',leave,'Выйти');
    }else leave();
    return;
  }
  if(window.KeyKeep && el('search').value){el('search').value='';screen(atFolderHome?'folders':'entries');await refresh();return;}
  const parent=folderIndex.get(folder)?.parentId;
  if(window.KeyKeep && !trashSelected && parent && parent!=='root'){await openFolderLevel(parent);return;}
  selectTrash(false);folder='root';atFolderHome=true;screen('folders');await refresh();
});
document.addEventListener('keydown',e=>{
  if(el('vault').hidden)return;
  if(e.metaKey && ['n','f'].includes(e.key)){e.preventDefault();if(document.querySelector('dialog[open]'))return;if(e.key==='n')el('add').click();else if(window.KeyKeep)el('search').focus();else setSearchOpen(true);}
  const catalogRow=e.target.closest('.vault-row');
  if(catalogRow && ['ArrowUp','ArrowDown'].includes(e.key)){
    e.preventDefault();
    const next=e.key==='ArrowUp'?catalogRow.previousElementSibling:catalogRow.nextElementSibling;
    next?.querySelector('button').focus();
    return;
  }
  const line=e.target.closest('.tree-line');
  if(line && e.target.matches('button') && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){
    e.preventDefault();
    const buttons=Array.from(el('tree').querySelectorAll('button'));
    if(e.key==='ArrowLeft')el('tree').querySelector('.level-back')?.click();
    else if(e.key==='ArrowRight')line.querySelector('.tree-name').click();
    else buttons[buttons.indexOf(e.target)+(e.key==='ArrowUp'?-1:1)]?.focus();
    return;
  }
  const b=e.target.closest('nav button');
  if(b && ['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();const next=e.key==='ArrowUp'?b.previousElementSibling:b.nextElementSibling;if(next)next.focus();}
});
let receivingFiles=false,filesReady=false;
window.receiveVaultFiles=async()=>{
  if(window.KeyKeep || !filesReady || !activeVaultId || receivingFiles || catalogBusy || diskBusy || document.querySelector('dialog[open]'))return;
  receivingFiles=true;
  try{
    if(entryModified() && !el('vault').hidden && await call('vaultIncoming')){
      el('message').textContent='Сохраните или закройте карточку, чтобы открыть выбранный файл.';return;
    }
    while(!catalogBusy && !diskBusy && (el('gate').hidden || !el('startupExchange').open) && await call('vaultIncoming'))await changeVault('vaultAddFile',{incoming:true,initial:!selectedVault});}
  finally{receivingFiles=false;}
};
if(!window.KeyKeep){
  document.addEventListener('close',()=>setTimeout(window.receiveVaultFiles,0),true);
}
(window.KeyKeep?reset(true):call('loginPagePrompt').then(reset)).then(()=>{filesReady=true;return window.receiveVaultFiles();}).catch(()=>{el('message').textContent='Не удалось открыть локальное хранилище';});

let mobileHomeSince=0;
window.keykeepBack = () => {
  const dialog=document.querySelector('dialog[open]');
  if(window.KeyKeep && el('mobileCreateMenu').open){el('mobileCreateMenu').open=false;return true;}
  if(window.KeyKeep && !dialog && cancelMobileSelection())return true;
  if(window.KeyKeep && el('vaultOverflow').open){el('vaultOverflow').open=false;return true;}
  if(window.KeyKeep && dialog && dialog!==el('security')){dialog.close();return true;}
  if (el('security').open) { closeSettings(); return true; }
  if(window.KeyKeep && el('mobileAccountMenu').open){el('mobileAccountMenu').open=false;return true;}
  if(window.KeyKeep && !el('gate').hidden && !el('mobileLibraryBack').hidden){reset();return true;}
  if(window.KeyKeep && !el('vault').hidden && document.body.dataset.screen==='folders'){
    mobileHomeSince=performance.now();reset().catch(gestureError);return true;
  }
  if(window.KeyKeep && !el('gate').hidden && !el('mobileLibrary').hidden){
    if(mobileHomeSince && performance.now()-mobileHomeSince<800)return true;
    return 'home';
  }
  if (el('vault').hidden || document.body.dataset.screen === 'folders') return false;
  el('back').click(); return true;
};

async function renderFiles() {
  const state = await call('fileStatus');
  el('dbName').textContent=state.database;
  el('keyName').textContent=state.keyfile;
  el('importDb').disabled=!state.database;
  if(state.database || state.keyfile || state.feedback)el('exchange').open=true;
  if(state.feedback)el('settingsMessage').textContent=state.feedback;
}
for(const [id,op] of [['pickDb','pickDatabase'],['pickKey','pickKeyfile'],['clearFiles','clearExchange']]){
  on(id,'click',async()=>{await call(op);await renderFiles();});
}
on('importDb','click',async()=>{
  if(!el('confirmImport').checked)throw Error('Подтвердите замену локальных записей');
  await call('readDatabase',{password:el('dbPassword').value,confirmed:true});
  hideUndo();
  current=null;folder='root';el('search').value='';el('editor').reset();el('editor').hidden=true;
  clearSettings();await renderFiles();await refresh();
  el('settingsMessage').textContent='База импортирована. Прежнее хранилище сохранено в зашифрованном снимке.';
});
on('exportDb','click',async()=>{
  if(!el('dbPassword').value)throw Error('Укажите пароль для экспорта');
  await call('writeDatabase',{password:el('dbPassword').value,version:Number(el('exportVersion').value)});
  el('dbPassword').value='';await renderFiles();
  if(!window.KeyKeep)el('settingsMessage').textContent='Файл KDBX сохранён';
});

let deletion = null;
function requestDeletion(title, description, operation, action="Удалить") {
  el('acceptDelete').textContent=action;
  deletion = operation;
  el('deleteTitle').textContent = title;
  el('deleteDescription').textContent = description;
  el('confirmDeletion').showModal();
  el('cancelDelete').focus();
}
el('confirmDeletion').addEventListener('close',()=>{deletion=null;});
on('cancelDelete','click',()=>el('confirmDeletion').close());
on('acceptDelete','click',async()=>{
  const operation=deletion;
  el('confirmDeletion').close();
  closeCatalogMenu();
  if(operation)await operation();
});
on('folderActions','click',async()=>{
  const info=await call('folderInfo',{id:folder});
  el('editFolderName').value=info.folder.name;
  setChildren(el('editParent'), ...info.choices.map(f=>new Option(f.name,f.id)));
  el('editParent').value=info.folder.parentId;
  el('folderDialog').showModal();
});
on('closeFolder','click',()=>el('folderDialog').close());
on('folderForm','submit',async()=>{
  await call('editFolder',{id:folder,name:el('editFolderName').value,parent:el('editParent').value});
  el('folderDialog').close();await refresh();
});
on('deleteFolder','click',()=>confirmFolderRemoval(folder));
async function confirmFolderRemoval(id){
  const info=await call('folderInfo',{id});
  requestDeletion('Удалить папку «'+info.folder.name+'»?', 'Подпапок: '+(info.folders-1)+' · Записей: '+info.entries,async()=>{
    await call('deleteFolder',{id,confirmed:true});
    for(const key of draftMap.keys())if(ancestors(key).includes(id))draftMap.delete(key);
    if(current && ancestors(current.folderId).includes(id)){current=null;el('editor').hidden=true;}
    if(ancestors(folder).includes(id)){folder=info.folder.parentId;atFolderHome=folder==='root';screen(window.KeyKeep && !atFolderHome?'entries':'folders');}
    el('folderDialog').close();await refresh();
  });
}
function hideUndo(){
  clearTimeout(undoTimer);undoToken=null;el('undoNotice').hidden=true;
}
on('undoDelete','click',async()=>{
  const token=undoToken;
  if(!token)return;
  await call('undoDelete',{token});
  if(token===undoToken)hideUndo();
  await refresh();
});
on('deleteEntry','click',()=>confirmEntryRemoval(current.id,current.title));
function confirmEntryRemoval(id,title){
  requestDeletion('Удалить запись «'+title+'»?', 'Запись вместе с историей переместится в корзину хранилища.',async()=>{
    const token=await call('deleteEntry',{id,confirmed:true});
    hideUndo();undoToken=token;el('undoNotice').hidden=false;
    undoTimer=setTimeout(()=>{
      if(undoToken!==token)return;
      hideUndo();call('forgetDelete',{token}).catch(()=>{});
    },30000);
    if(current?.id===id){current=null;clearEntryExtras();el('editor').reset();el('editor').hidden=true;screen('entries');}
    await refresh();
  });
}

on('eraseVault','click',()=>{el('eraseDialog').showModal();el('cancelErase').focus();});
on('cancelErase','click',()=>el('eraseDialog').close());
el('eraseDialog').addEventListener('close',()=>{
  el('erasePin').value='';el('eraseMessage').textContent='';
});
on('eraseForm','submit',async()=>{
  el('confirmErase').disabled=true;
  try{await call('eraseVault',{currentPin:el('erasePin').value,confirmed:true});await reset();}
  catch(error){el('eraseMessage').textContent=error.message;}
  finally{el('confirmErase').disabled=false;}
});

function selectTrash(selected){
  trashSelected=selected;
  el('entriesTitle').textContent=selected?'Корзина':'Записи';
  el('showDeleted').setAttribute('aria-current',String(selected));
  el('vault').classList.toggle('view-trash',selected);
  el('deletedList').hidden=!selected;
  el('deletedList').replaceChildren();
  el('add').disabled=selected;
  if(el('toolbarNewFolder'))el('toolbarNewFolder').disabled=selected;
}
function renderDeleted(items,query){
  const matches=items.filter(item=>[...item.path,item.name].join(' › ').toLowerCase().includes(query.toLowerCase()));
  setChildren(el('deletedList'),...matches.map(item=>{
    const line=document.createElement('div'),label=document.createElement('div'),path=document.createElement('small');
    label.dataset.kind=item.kind;label.textContent=item.name;label.prepend(itemIcon(item.kind));
    path.textContent=item.path.join(' › ');label.append(path);
    const button=actionButton('Восстановить',async()=>{
      button.disabled=true;
      try{await call('restoreDeleted',{id:item.id});await refresh();}
      finally{button.disabled=false;}
    });
    button.setAttribute('aria-label','Восстановить «'+item.name+'»');
    line.dataset.trashId=item.id;line.className='deleted-row';line.append(label,button);return line;
  }));
  el('entriesEmpty').hidden=matches.length>0;
  el('entriesEmpty').textContent=items.length?'Ничего не найдено':'Корзина пуста';
}
on('showDeleted','click',async()=>{
  if(!window.KeyKeep && !trashSelected)beforeTrash={query:el('search').value,offset:el('folders').querySelector('.folder-scroll').scrollTop};
  rememberDraft();current=null;el('editor').hidden=true;clearEntryExtras();el('editor').reset();
  el('search').value='';selectTrash(!trashSelected);screen('entries');await refresh();
});

installEntryTabs();
installBrowserBindings();
