'use strict';
let diskExpected, diskBusy=false;
function clearDiskPreview(){
  diskExpected=undefined;
  el('diskConfirm').checked=false;
  el('diskRemote').textContent=el('diskMessage').textContent='';
  el('diskPassword').value='';
  setChildren(el('diskVersion'), new Option('Текущая база',''));
}
async function renderDisk(){
  const state=await call('diskStatus');
  el('pendingUpload').hidden=!state.pendingUpload;
  el('diskAuto').textContent=state.automatic?'Выключить автообмен':'Включить автообмен';
  if(!window.KeyKeep){
    el('legacyClientLabel').hidden=true;
    el('diskEnableLabel').hidden=false;
    el('diskEnabled').checked=state.enabled;
    el('diskFolder').value=!state.shared && !state.enabled && state.folder==='KeyKeep' ? (selectedVault?.name || state.folder) : state.folder;
    el('diskFolderLabel').hidden=!state.enabled;
    el('diskActions').hidden=!state.connected;
    el('diskConnect').hidden=el('diskDisconnect').hidden=true;
    if(state.enabled && !state.connected)el('diskMessage').textContent='Подключите аккаунт в общих настройках и сохраните выбор хранилища.';
    return;
  }
  el('diskClient').value=state.client;
  el('diskFolder').value=state.folder;
  el('diskActions').hidden=el('diskDisconnect').hidden=!state.connected;
  el('diskConnect').hidden=state.connected;
}
async function awaitDisk(valid=()=>true){
  for(;;){
    if(!valid())throw Error('Обмен завершён при блокировке');
    const state=await call('diskPoll');
    if(!state.pending)return state.result;
    if(window.KeyKeep)await new Promise(resolve=>setTimeout(resolve,250));
    else await call('diskWait');
  }
}
async function diskTask(action){
  if(diskBusy)return;
  diskBusy=true;
  try{await action();}
  catch(e){if(!el('vault').hidden)el('diskMessage').textContent=e.message;}
  finally{diskBusy=false;window.receiveVaultFiles?.();}
}
window.keykeepOAuthReady=async()=>{
  if(el('vault').hidden || diskBusy)return;
  if(!await call('consumeOAuth'))return;
  await diskTask(async()=>{
    await awaitDisk();await renderDisk();
    el('settingsMessage').textContent=el('message').textContent='Яндекс Диск подключён';
  });
};
async function retryUpload(){
  await call('diskRetryUpload');await awaitDisk();
  await renderDisk();clearDiskPreview();
  el('diskMessage').textContent='Отложенная копия отправлена';
}
async function retryOnUnlock(){
  const state=await call('diskStatus');
  if(!state.connected || !state.pendingUpload || diskBusy || state.busy)return;
  await diskTask(async()=>{
    try {await retryUpload();}
    catch(e){el('message').textContent='Отправка на Диск отложена. '+e.message;}
  });
}
let autoTimer,autoGeneration=0,autoEnabled=false,autoChoices=null,conflictPending=false;
function stopAuto(){
  ++autoGeneration;clearTimeout(autoTimer);autoEnabled=false;autoChoices=null;conflictPending=false;
  el('diskConflicts').hidden=true;setChildren(el('diskConflicts'));el('diskAutoState').textContent='';
}
function scheduleAuto(delay=15000){
  clearTimeout(autoTimer);
  if(autoEnabled && !document.hidden && !el('vault').hidden && !conflictPending)autoTimer=setTimeout(runAuto,delay);
}
async function startAuto(){
  const generation=autoGeneration,status=await call('diskStatus');
  if(generation!==autoGeneration)return;
  autoEnabled=status.automatic && status.connected;
  scheduleAuto(0);
}
function showSyncConflicts(result){
  conflictPending=true;
  const box=el('diskConflicts'),versions={};setChildren(box);box.hidden=false;
  for(const item of result.conflicts){
    const label=document.createElement('label'),select=document.createElement('select');
    label.textContent=item.name;
    select.append(new Option('Выберите версию',''),new Option(item.localExists?'С этого устройства':'Удалить по локальной версии','local'),new Option(item.remoteExists?'С Яндекс Диска':'Удалить по версии на Диске','remote'));
    select.onchange=()=>{versions[item.id]=select.value;};
    label.append(select);box.append(label);
  }
  box.append(actionButton('Применить выбор',()=>{
    if(result.conflicts.some(item=>!versions[item.id]))return;
    autoChoices={remote:result.remote,local:result.local,versions};conflictPending=false;box.hidden=true;scheduleAuto(0);
  }));
  el('message').textContent='Конфликт версий. Выберите запись в настройках Яндекс Диска.';
}
async function runAuto(){
  if(!autoEnabled || document.hidden || el('vault').hidden)return;
  if(diskBusy || catalogBusy){scheduleAuto(1200);return;}
  const generation=autoGeneration;diskBusy=true;
  try{
    await call('diskAutoSync',{choices:autoChoices});autoChoices=null;
    const result=await awaitDisk(()=>generation===autoGeneration);
    if(generation!==autoGeneration)return;
    if(result.conflicts){showSyncConflicts(result);return;}
    if(result.restored){
      const item=current, dirty=entryModified();
      await refresh();
      if(item?.id && current===item && !dirty && !entryModified()){
        if(metal.find('data-entry',item.id)){
          const updated=await call('get',{id:item.id});
          if(current===item && !entryModified() && generation===autoGeneration)edit(updated);
        }
        else {current=null;el('editor').hidden=true;screen('entries');}
      }
    }
    el('diskAutoState').textContent='Синхронизировано';
  }catch(error){
    if(generation===autoGeneration)el('diskAutoState').textContent=error.message;
  }finally{
    diskBusy=false;if(generation===autoGeneration)scheduleAuto();
    window.receiveVaultFiles?.();
  }
}
window.addEventListener('focus',()=>scheduleAuto(0));
document.addEventListener('visibilitychange',()=>scheduleAuto(0));
document.addEventListener('DOMContentLoaded',()=>{
  const act=(id,fn)=>on(id,'click',()=>diskTask(fn));
  const configure=async()=>{
    const folder=el('diskFolder').value;
    if(window.KeyKeep)await call('diskConfigure',{client:el('diskClient').value,folder});
    else {
      const previous=await call('diskStatus');
      const account=await call('accountStatus');
      if(previous.connected && !previous.shared && !account.connected && el('diskEnabled').checked){
        await call('diskConfigure',{client:previous.client,folder});
      }else await call('diskBind',{enabled:el('diskEnabled').checked,folder});
    }
    clearDiskPreview();await renderDisk();stopAuto();await startAuto();
  };
  el('diskEnabled').onchange=()=>{
    el('diskFolderLabel').hidden=!el('diskEnabled').checked;
    el('diskActions').hidden=true;clearDiskPreview();
  };
  if(!window.KeyKeep)el('diskFolder').addEventListener('input',()=>{el('diskActions').hidden=true;});
  act('diskAuto',async()=>{
    const {automatic}=await call('diskStatus');
    await call('diskAutoConfigure',{enabled:!automatic,password:el('diskPassword').value});
    el('diskPassword').value='';stopAuto();await renderDisk();await startAuto();
  });
  act('diskRetry',retryUpload);
  act('diskCancelUpload',async()=>{await call('diskCancelUpload');await renderDisk();el('diskMessage').textContent='Отправка отменена';});
  act('diskSave',async()=>{await configure();el('diskMessage').textContent='Настройки сохранены';});
  act('diskConnect',async()=>{await configure();await call('diskConnect');});
  act('diskDisconnect',async()=>{await call('diskDisconnect');stopAuto();clearDiskPreview();await renderDisk();});
  act('diskList',async()=>{
    await call('diskFolders');const {items}=await awaitDisk();
    setChildren(el('diskFolderNames'), ...items.map(i=>new Option(i.name,i.name)));
    el('diskMessage').textContent='Доступно папок: '+items.length;
  });
  act('diskInspect',async()=>{
    if(window.KeyKeep)await configure();
    el('diskMessage').textContent='Чтение сведений о версиях…';
    await call('diskInspect');const {remote,conflict}=await awaitDisk();
    await call('diskVersions');const {items}=await awaitDisk();
    items.sort((a,b)=>String(b.modified).localeCompare(String(a.modified)));
    const local=(await call('diskStatus')).localModified;
    el('diskRemote').textContent='Локальная база: '+new Date(local*1000).toLocaleString('ru-RU')+'. '+(remote?'Облачная база: '+new Date(remote.modified).toLocaleString('ru-RU')+', '+remote.size+' Б.':'Облачной базы ещё нет.');
    setChildren(el('diskVersion'), new Option('Текущая база',''),...items.map(i=>new Option(i.name,i.name)));
    diskExpected=remote;el('diskMessage').textContent=conflict?'После синхронизации изменились обе версии. Выберите объединение или укажите, какую базу сохранить.':'';
  });
  for(const id of ['diskClient','diskFolder'])el(id).addEventListener('input',clearDiskPreview);
  for(const op of ['diskUpload','diskRestore','diskMerge']){
    act(op,async()=>{
      if(diskExpected===undefined)throw Error('Сначала проверьте версии');
      if(!el('diskConfirm').checked)throw Error('Подтвердите замену данных');
      if(!el('diskPassword').value)throw Error('Введите пароль базы KeePass');
      if(op!=='diskRestore' && el('diskVersion').value)throw Error('Для загрузки выберите текущую базу');
      await call(op,{expected:diskExpected,confirmed:true,password:el('diskPassword').value,version:el('diskVersion').value});
      el('diskMessage').textContent='Идёт обмен с Яндекс Диском…';
      try {await awaitDisk();} finally {if(!el('vault').hidden)await renderDisk();}
      clearDiskPreview();
      if(op!=='diskUpload'){
        hideUndo();current=null;folder='root';el('editor').reset();clearEntryExtras();
        el('editor').hidden=true;el('search').value='';await refresh();
      }
      el('diskMessage').textContent=op==='diskUpload'?'Зашифрованная база загружена':op==='diskMerge'?'Версии объединены на устройстве и на Диске':'Локальная база восстановлена';
    });
  }
});

document.addEventListener('DOMContentLoaded',()=>{
  if(window.KeyKeep)return;
  const display=state=>{
    el('accountClient').value=state.client;
    el('accountClient').disabled=state.connected;
    el('accountSave').hidden=el('accountConnect').hidden=state.connected;
    el('accountDisconnect').hidden=!state.connected;
    el('accountMessage').textContent=state.message || (state.connected?'Аккаунт подключён':'');
    el('vaultPreferences').hidden=el('vault').hidden;
  };
  window.sharedDiskChanged=async()=>{
    if(el('generalDialog').open)display(await call('accountStatus'));
    if(el('security').open && !el('vault').hidden)await renderDisk();
  };
  el('generalSettings').onclick=async()=>{
    if(document.querySelector('dialog[open]'))return;
    el('generalDialog').showModal();
    el('vaultPreferences').hidden=el('vault').hidden;
    if(!el('fillPane').hidden){await fillSettings();return;}
    if(!el('metalPane').hidden)return;
    if(!el('mcpPane').hidden){await renderMcp();return;}
    try{display(await call('accountStatus'));}catch(error){el('accountMessage').textContent=error.message;}
  };
  for(const id of ['accountSave','accountConnect','accountDisconnect']){
    el(id).onclick=async()=>{
      if(diskBusy){el('accountMessage').textContent='Дождитесь завершения обмена';return;}
      try{display(await call(id,{client:el('accountClient').value}));}catch(error){el('accountMessage').textContent=error.message;}
    };
  }
  async function fillSettings(args={}){
    try{
      const state=await call('autofillSettings',args);
      el('recordShortcut').textContent=state.shortcut==='off'?'Задать сочетание…':state.shortcut.replace('cmdOption','⌘⌥').replace('ctrlOption','⌃⌥').replace('cmdShift','⌘⇧');
      el('clipboardSeconds').value=state.clipboard;el('screenLockAll').checked=state.screenLockAll;
      el('fillStatus').textContent=(state.access?'Универсальный доступ разрешён':'Требуется универсальный доступ')+(state.shortcutError?' · Сочетание занято':'');
      el('fillAccess').hidden=state.access;
    }catch(error){el('fillStatus').textContent=error.message;}
  }
  el('fillTab').onclick=()=>{selectPane(false,false,true);fillSettings();};
  const recorder=el('recordShortcut');
  recorder.onclick=()=>{recorder.dataset.recording='yes';recorder.textContent='Нажмите сочетание…';};
  recorder.onblur=()=>{if(recorder.dataset.recording){delete recorder.dataset.recording;fillSettings();}};
  recorder.onkeydown=e=>{
    if(!recorder.dataset.recording)return;
    e.preventDefault();e.stopPropagation();
    if(e.key==='Escape'){delete recorder.dataset.recording;fillSettings();return;}
    const modifiers=[e.metaKey,e.altKey,e.ctrlKey,e.shiftKey].map(Number).join('');
    const prefix={'1100':'cmdOption','0110':'ctrlOption','1001':'cmdShift'}[modifiers];
    if(!prefix || !/^Key[A-Z]$/.test(e.code)){el('fillStatus').textContent='Выберите ⌘⌥, ⌃⌥ или ⌘⇧ и букву';return;}
    delete recorder.dataset.recording;fillSettings({shortcut:prefix+e.code.slice(-1)});
  };
  el('disableShortcut').onclick=()=>fillSettings({shortcut:'off'});
  el('clipboardSeconds').onchange=e=>fillSettings({clipboard:Number(e.target.value)});
  el('screenLockAll').onchange=e=>fillSettings({screenLockAll:e.target.checked});
  el('fillAccess').onclick=()=>fillSettings({requestAccess:true});
  el('fillForget').onclick=()=>fillSettings({forget:true});
  const selectPane=(mcp,appearance=false,fill=false)=>{
    el('fillPane').hidden=!fill;el('fillTab').setAttribute('aria-current',String(fill));
    el('metalPane').hidden=!appearance;el('metalTab').setAttribute('aria-current',String(appearance));
    el('accountPane').hidden=mcp || appearance || fill;el('mcpPane').hidden=!mcp || appearance;
    el('mcpTab').setAttribute('aria-current',String(mcp));
    el('diskTab').setAttribute('aria-current',String(!mcp && !appearance && !fill));
  };
  el('metalTab').onclick=()=>selectPane(false,true);
  el('metalIntensity').onchange=async()=>{const level=el('metalIntensity').value;metal.apply(level);await call('metalPreference',{level});};
  el('mcpTab').onclick=async()=>{selectPane(true);await renderMcp();};
  el('diskTab').onclick=async()=>{selectPane(false);try{display(await call('accountStatus'));}catch(error){el('accountMessage').textContent=error.message;}};
  el('generalClose').onclick=()=>el('generalDialog').close();
  el('vaultPreferences').onclick=()=>{el('generalDialog').close();el('settings').click();};
});
