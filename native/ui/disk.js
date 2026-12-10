'use strict';
let diskBusy=false;
document.addEventListener('DOMContentLoaded',()=>{
  if(window.KeyKeep)return;
  const vaultPane=el('security').querySelector('.settings-body');
  vaultPane.id='vaultSettingsPane';
  vaultPane.hidden=true;
  const heading=document.createElement('h3');
  heading.textContent='Хранилище';
  vaultPane.prepend(heading);
  el('generalDialog').querySelector('.preferences-layout').append(vaultPane);
  window.sharedDiskChanged=()=>window.cloudAccountChanged();
  el('generalSettings').onclick=async()=>{
    if(document.querySelector('dialog[open]'))return;
    el('generalDialog').showModal();
    el('vaultPreferences').hidden=el('vault').hidden;
    if(!vaultPane.hidden){
      if(!el('vault').hidden){await window.openVaultSettings();return;}
      selectPane('diskTab');
    }
    if(!el('lockPane').hidden){await lockSettings();return;}
    if(!el('usagePane').hidden){refreshVisibleUsage();return;}
    if(!el('fillPane').hidden){await fillSettings();return;}
    if(!el('metalPane').hidden)return;
    if(!el('mcpPane').hidden){await renderMcp();return;}
    try{await window.cloudAccountChanged();}catch(error){el('accountMessage').textContent=error.message;}
  };
  async function fillSettings(args={}){
    try{
      const state=await call('autofillSettings',args);
      if(!recorder.dataset.recording)recorder.textContent=state.shortcut==='off'?'Задать сочетание…':state.shortcut.replace(/ctrl/ig,'⌃').replace(/cmd/ig,'⌘').replace(/option/ig,'⌥').replace(/shift/ig,'⇧');
      el('clipboardSeconds').value=state.clipboard;
      if(!recorder.dataset.recording)el('fillStatus').textContent=state.shortcutError?'Сочетание занято':state.shortcut==='off'?'Глобальный поиск выключен':'Глобальный поиск включён';
      if(!recorder.dataset.recording && state.shortcut!=='off' && state.alternate && !state.shortcutError){
        const key=recorder.textContent;
        const alternate=key.includes('⇧')?key.replace('⇧',''):key.slice(0,-1)+'⇧'+key.slice(-1);
        el('fillStatus').textContent+=' · Заполнить текущее поле: '+alternate;
      }
      el('fillAccess').hidden=state.access;
    }catch(error){el('fillStatus').textContent=error.message;}
  }
  el('fillTab').onclick=()=>{selectPane('fillTab');fillSettings();};
  const recorder=el('recordShortcut');
  async function cancelRecording(){
    if(recorder.dataset.recording)await call('cancelShortcutRecording');
  }
  recorder.onclick=async()=>{
    if(recorder.dataset.recording){await cancelRecording();return;}
    recorder.focus();recorder.dataset.recording='yes';recorder.textContent='Нажмите сочетание…';
    const hint='Удерживайте ⌘, ⌥ или ⌃ и нажмите букву или цифру. Esc отменяет ввод.';
    el('fillStatus').textContent=hint;
    try{
      const key=await call('recordShortcut');
      delete recorder.dataset.recording;
      await fillSettings(key && key!=='invalid'?{shortcut:key}:{});
      if(key==='invalid')el('fillStatus').textContent=hint;
    }catch(error){delete recorder.dataset.recording;await fillSettings();el('fillStatus').textContent=error.message;}
  };
  recorder.onblur=cancelRecording;
  el('generalDialog').addEventListener('close',cancelRecording);
  el('disableShortcut').onclick=()=>fillSettings({shortcut:'off'});
  el('clipboardSeconds').onchange=e=>fillSettings({clipboard:Number(e.target.value)});
  async function lockSettings(args={}) {
    try {
      const state=await call('autoLockSettings',args);
      el('idleLockEnabled').checked=state.enabled;
      el('idleLockDelay').hidden=!state.enabled;
      el('idleLockMinutes').value=state.minutes;
      el('idleLockError').textContent='';
    } catch(error) { el('idleLockError').textContent=error.message; }
  }
  el('idleLockEnabled').onchange=e=>lockSettings({enabled:e.target.checked});
  el('idleLockMinutes').onchange=({target})=>{
    const minutes=target.valueAsNumber;
    if(!Number.isSafeInteger(minutes) || minutes<1){
      el('idleLockError').textContent='Введите целое число минут больше нуля';
      return;
    }
    lockSettings({minutes});
  };
  el('lockTab').onclick=()=>{selectPane('lockTab');lockSettings();};
  el('fillAccess').onclick=()=>fillSettings({requestAccess:true});
  el('fillForget').onclick=()=>fillSettings({forget:true});
  const panes={diskTab:'accountPane',mcpTab:'mcpPane',metalTab:'metalPane',fillTab:'fillPane',
    usageSettingsTab:'usagePane',lockTab:'lockPane',vaultPreferences:'vaultSettingsPane'};
  function selectPane(tab){
    el('vaultPreferences').hidden=el('vault').hidden;
    if(!vaultPane.hidden && tab!=='vaultPreferences')clearSettings();
    for(const [id,pane] of Object.entries(panes)){
      el(id).setAttribute('aria-current',String(id===tab));
      el(pane).hidden=id!==tab;
    }
  }
  el('usageSettingsTab').onclick=()=>{selectPane('usageSettingsTab');refreshVisibleUsage();};
  el('metalTab').onclick=()=>selectPane('metalTab');
  el('metalIntensity').onchange=async()=>{const level=el('metalIntensity').value;metal.apply(level);await call('metalPreference',{level});};
  el('mcpTab').onclick=async()=>{selectPane('mcpTab');await renderMcp();};
  el('diskTab').onclick=async()=>{selectPane('diskTab');try{await window.cloudAccountChanged();}catch(error){el('accountMessage').textContent=error.message;}};
  el('generalClose').onclick=()=>el('generalDialog').close();
  window.openVaultSettings=async()=>{
    if(el('vault').hidden)return;
    if(!el('generalDialog').open)el('generalDialog').showModal();
    selectPane('vaultPreferences');
    clearSettings();
    await renderBio();
    await renderFiles();
  };
  el('vaultPreferences').onclick=()=>window.openVaultSettings().catch(error=>{el('settingsMessage').textContent=error.message;});
  el('generalDialog').addEventListener('close',clearSettings);
});

document.addEventListener('DOMContentLoaded',async()=>{
  if(window.KeyKeep)return;
  const container=el('motionGroups'), selects={};
  const names={folder:'Папки',swipe:'Свайп строки',copy:'Копирование'};
  let writes=Promise.resolve();
  for(const [group,title] of Object.entries(names)){
    const section=document.createElement('section'),label=document.createElement('label');
    const select=document.createElement('select'),sample=document.createElement('button');
    selects[group]=select;select.id='motion-'+group;select.disabled=true;
    for(const [value,text] of Object.entries(metal.options[group]))select.add(new Option(text,value));
    label.htmlFor=select.id;label.textContent=title;
    sample.type='button';sample.className='motion-sample';
    sample.id='try-'+group;
    section.append(label,select,sample);container.append(section);
    let play;
    if(group==='folder'){
      let inside=false;
      sample.textContent='▱  Работа  ›';
      play=()=>{inside=!inside;sample.textContent=inside?'‹  Назад к папкам':'▱  Работа  ›';metal.enterFolder(sample,inside?1:-1);};
    }else if(group==='copy'){
      sample.classList.add('copy-field');sample.append('demo@example.org');
      const status=document.createElement('span');status.className='copy-status';status.setAttribute('role','status');sample.append(status);
      let timer;
      play=()=>{clearTimeout(timer);metal.copyFeedback(status);timer=setTimeout(()=>status.replaceChildren(),1000);};
      sample.title='Попробовать подтверждение копирования';
    }else{
      sample.textContent='↔  Смахните строку';sample.title='Смахните, потяните или нажмите для повтора';
      let start=null,progress=0,timer,skipClick=false;
      function track(value){
        progress=Math.min(22,Math.abs(value));
        sample.getAnimations().forEach(a=>a.cancel());
        if(metal.duration() && metal.styles.swipe!=='off')Object.assign(sample.style,metal.swipePose(progress));
      }
      function finish(){
        clearTimeout(timer);
        sample.style.removeProperty('translate');sample.style.removeProperty('transform');
        if(progress && metal.styles.swipe!=='off')metal.releaseSwipe(sample,metal.swipePose(progress));
        progress=0;
      }
      play=()=>{track(22);finish();};
      sample.onwheel=e=>{if(e.ctrlKey || Math.abs(e.deltaX)<=Math.abs(e.deltaY))return;e.preventDefault();track(progress+Math.abs(e.deltaX));clearTimeout(timer);timer=setTimeout(finish,100);};
      sample.onpointerdown=e=>{if(!e.isPrimary || e.button!==0)return;skipClick=false;start=e.clientX;sample.setPointerCapture(e.pointerId);};
      sample.onpointermove=e=>{if(start!==null){track(e.clientX-start);if(progress>3)skipClick=true;}};
      sample.onpointerup=sample.onpointercancel=()=>{start=null;finish();};
      sample.onclick=e=>{if(!skipClick || !e.detail)play();skipClick=false;};
    }
    if(group!=='swipe')sample.onclick=play;
    select.onchange=()=>{
      const style=select.value;
      metal.choose(group,style);play();
      writes=writes.then(()=>call('motionStyles',{group,style})).then(()=>el('motionError').textContent='').catch(()=>{el('motionError').textContent='Не удалось сохранить выбор оформления';});
    };
  }
  try{
    const saved=await call('motionStyles');
    for(const group of Object.keys(selects))metal.choose(group,saved[group]);
  }catch{el('motionError').textContent='Не удалось прочитать настройки оформления';}
  for(const [group,select] of Object.entries(selects)){select.value=metal.styles[group];select.disabled=false;}
});
