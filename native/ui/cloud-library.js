'use strict';
(()=>{
  const by=id=>document.getElementById(id);
  const native=(action,args={})=>call('cloudLibrary',{action,...(action!=='status' && state?.context?{context:state.context}:{}),...args});
  const make=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
  const button=(text,fn)=>{const b=make('button',text);b.type='button';b.onclick=()=>task(fn);return b;};
  const date=t=>t?new Date(t*1000).toLocaleString('ru',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'';
  let state,enabled=false,working=false,onlineItems=null,lastError='',tick,createFrom=null;
  let flags=new Set(),expanded=new Set(),names={},reports=new Map(), cloudSelection=new Set();
  let sequence=Promise.resolve(),due=Infinity;
  function serial(fn){const next=sequence.then(fn);sequence=next.catch(()=>{});return next;}
  async function task(fn){try{return await serial(fn);}catch(e){notice(e.message);if(!by('generalDialog').open)by('message').textContent=e.message;}}
  const notice=text=>{by('accountMessage').textContent=text;};
  function changed(){
    const ids=Object.keys(state?.files||{});
    by('cloudApply').hidden=ids.length===flags.size && ids.every(id=>flags.has(id)) &&
      by('cloudFolder').value.replace(/^\/+|\/+$/g,'')===state?.folder && !Object.keys(names).length;
  }
  function status(id){
    const file=state.files[id],recent=reports.get(id)||file?.report;
    if(!file)return ['','Только локально'];
    if(recent?.status==='pending')return ['warn','◷ Сохранено на устройстве'];
    if(recent?.status==='synced' || !recent && file.last)return ['ok','✓ '+date(file.last||Date.now()/1000)];
    const labels={busy:['busy','↻ Обмен'],deleted:['warn','Файл удалён с Диска'],collision:['warn','Совпадение имени'],conflict:['warn','Нужно сверить изменения'],merged:['busy','Ожидает отправки']};
    if(recent?.error?.includes('сети'))return ['warn','◷ Сохранено на устройстве · Ожидает сети'];
    if(recent?.error)return ['error',recent.error];
    return labels[recent?.status]||['warn','◷ Ожидает обмена'];
  }
  function paint(){
    const list=by('cloudLocal');list.replaceChildren();
    for(const row of state.items){
      const id=row.id,f=state.files[id],report=reports.get(id)||f?.report;
      const line=make('div','');line.className='cloud-line';line.dataset.vaultId=id;
      const label=make('label',''),check=document.createElement('input');check.type='checkbox';check.checked=flags.has(id);
      check.onchange=()=>{if(check.checked)flags.add(id);else flags.delete(id);changed();};
      label.append(check,document.createTextNode(row.name));line.append(label);
      const [tone,text]=status(id),badge=make('span',text);badge.className='cloud-status';badge.dataset.tone=tone;line.append(badge);
      const disclosure=button(expanded.has(id)?'⌃':'⌄',()=>{if(expanded.has(id))expanded.delete(id);else expanded.add(id);paint();});
      disclosure.setAttribute('aria-label','Сведения о '+row.name);line.append(disclosure);list.append(line);
      if(report?.error?.includes('Требуется вход'))line.append(button('Войти заново',async()=>{await call('accountConnect');notice('Завершите вход в браузере');}));
      if(!expanded.has(id))continue;
      const details=make('div','');details.className='cloud-detail';list.append(details);
      if(window.KeyKeep)details.append(button('Открыть на устройстве',()=>call('cloudOpenLocal',{id})));
      else details.append(button(row.file,()=>native('reveal',{id})));
      if(!f){
        if(row.managedByDisk)details.append(button('Создать отдельную локальную копию…',async()=>{
          const copy=await native('localCopy',{id});if(!copy.id)return;
          flags.delete(id);flags.add(copy.id);await load(false);changed();
        }));
        continue;
      }
      const folder=f.folder??state.folder;
      const cloudPath='/'+[folder,f.name].filter(Boolean).join('/');
      details.append(window.KeyKeep?make('p',cloudPath):button(cloudPath+' ↗',()=>native('web',{folder:state.folder,name:f.name})));
      if(f.last)details.append(make('p','Последний обмен · '+date(f.last)));
      if(report?.status==='deleted')details.append(button('Вернуть на Диск',()=>syncOne(id,'republish')),button('Остановить синхронизацию',async()=>{flags.delete(id);await apply();}));
      if(report?.status==='collision'){
        details.append(make('p','На устройстве · '+date(report.localModified)+' · На Диске · '+new Date(report.remoteModified).toLocaleString('ru')));
        const name=document.createElement('input');name.value=f.name.replace(/\.kdbx$/i,' (2).kdbx');details.append(name,button('Сохранить под другим именем',async()=>{names[id]=name.value;await apply();}),button('Открыть облачную копию',()=>restore(f.name,null,false,folder)));
      }
      if(report?.status==='conflict'){
        if(!report.conflicts)details.append(make('p','Разблокируйте базу для сравнения.'));
        else {
          const items={};
          for(const c of report.conflicts){
            const label=make('label',c.name+(c.fields?.length?' · '+c.fields.join(', '):'')),select=document.createElement('select');
            select.append(new Option('Выберите версию',''),new Option(c.localExists?'На устройстве':'Удалить','local'),new Option(c.remoteExists?'На Диске':'Удалить','remote'));
            select.onchange=()=>{items[c.id]=select.value;};label.append(select);details.append(label);
          }
          details.append(button('Применить выбор',()=>{if(report.conflicts.some(c=>!items[c.id]))throw Error('Выберите версию для каждой записи');return syncOne(id,'sync',{version:report.version,items});}));
        }
      }
      details.append(button('Повторить обмен',()=>syncOne(id)),button('Создать копию',async()=>{
        await native('backup',{id});await load(false);notice('Резервная копия сохранена');
      }),button('Резервные копии'+(f.backup?' · '+date(f.backup):''),async()=>{
        const versions=await native('versions',{name:f.name,sourceFolder:folder});
        const box=make('div','');for(const v of versions.items.slice().sort((a,b)=>b.name.localeCompare(a.name)))box.append(button(v.name.slice(0,19).replace('_',' '),()=>restore(f.name,v.name,false,folder)));
        if(!box.childElementCount)box.textContent='Пока нет копий';details.append(box);
      }));
    }
    if(!state.items.length)list.textContent='На устройстве пока нет хранилищ';
    const latest=Math.max(0,...Object.values(state.files).map(f=>f.backup||0));
    by('cloudLastBackup').textContent=date(latest);
    changed();updateBadge();
  }
  window.updateCloudBadge=()=>updateBadge();
  function updateBadge(){
    const b=by('cloudBadge'),id=window.KeyKeep?state?.active:(typeof activeVaultId==='undefined'?'':activeVaultId);
    b.hidden=!state?.files[id] || !enabled;
    if(!b.hidden){const [tone,text]=status(id);b.title='Яндекс Диск · '+text;b.dataset.tone=tone;b.textContent=['warn','error'].includes(tone)?'☁ '+text:'☁';}
  }
  function mobileAccount(connected){
    if(!window.KeyKeep)return;
    by('androidCloudGate').hidden=connected;
    for(const id of ['mobileDiskSettings','mobileDisconnect'])by(id).hidden=!connected;
    by('androidCloudOpen').textContent=connected?'Яндекс Диск':'Подключить Яндекс Диск';
  }
  let scanGeneration=0, scanning=false, scanPercent=null;
  let localItems=[], opening=false;
  let previousScan=null,newFiles=null;
  function renderMobileLibrary(){
    if(!window.KeyKeep)return;
    const box=by('mobileVaultRows'), fragment=document.createDocumentFragment();
    const bound=new Set(), rows=[];
    const pathOf=(folder,name)=>'/'+[folder,name].filter(Boolean).join('/');
    for(const item of localItems){
      const binding=enabled && state?.files[item.id];
      const path=binding && pathOf(binding.folder??state.folder,binding.name);
      if(path)bound.add(path);
      rows.push({id:item.id,name:item.name,opened:item.opened,detail:path?'Яндекс Диск · '+path:'На устройстве'});
    }
    let available=0;
    if(enabled)for(const item of onlineItems||[]){
      const path=pathOf(item.folder,item.name);
      if(bound.has(path))continue;
      available++;rows.push({name:item.name,folder:item.folder,detail:'Яндекс Диск · '+path});
    }
    rows.sort((a,b)=>(b.opened||0)-(a.opened||0)||a.name.localeCompare(b.name,'ru')||a.detail.localeCompare(b.detail,'ru'));
    let group='';
    rows.forEach((item,index)=>{
      const heading=item.opened && index<3?'Недавние':'Все хранилища';
      if(group!==heading){fragment.append(make('h2',heading));group=heading;}
      const row=button('',async()=>{
        if(opening)return;
        opening=true;box.setAttribute('aria-busy','true');
        try{
          const id=item.id || (await native('attach',{name:item.name,sourceFolder:item.folder})).id;
          await call('cloudOpenLocal',{id});
        }finally{opening=false;box.removeAttribute('aria-busy');}
      });
      row.className='mobile-vault-row';
      const icon=make('span',item.id?'▣':'☁');icon.className='vault-source';icon.setAttribute('aria-hidden','true');
      const title=make('span','');mobileVaultTitle(title,item.name);const unlocked=item.id && item.id===by('mobileLibrary').dataset.openVault;
      title.append(make('small',(unlocked?'Открыто · ':'')+item.detail));
      row.append(icon,title);fragment.append(row);
    });
    box.replaceChildren(fragment);
    const status=by('mobileScanStatus');
    const searching=enabled && !lastError && (scanning || onlineItems===null);
    status.classList.toggle('searching',searching);
    status.hidden=!enabled && rows.length>0;
    status.disabled=!enabled || searching;
    status.title=status.disabled?'':'Повторить поиск на Яндекс Диске';
    const label=status.querySelector('span');
    if(lastError)label.textContent=lastError+' · Повторить';
    else if(searching)label.textContent=scanPercent===null?'Подсчёт файлов на Диске…':'Поиск хранилищ на Диске…';
    else if(enabled && newFiles===0)label.textContent='Поиск завершён. Новых хранилищ нет.';
    else if(enabled)label.textContent=available?'Поиск завершён · доступно на Диске: '+available:'Поиск завершён. Новых хранилищ нет.';
    else label.textContent='Пока нет хранилищ';
    status.querySelector('small').textContent=!enabled || lastError || scanPercent===null?'':scanPercent+' %';
  }
  window.refreshMobileCatalog=async()=>{
    localItems=await call('localCatalog');renderMobileLibrary();
  };
  function remoteRows(){
    if(window.KeyKeep){renderMobileLibrary();return;}
    const box=by('cloudRemote');box.replaceChildren();
    if(onlineItems===null){box.textContent=lastError||'Загрузка…';if(lastError)box.append(button('Повторить',remoteList));return;}
    if(!onlineItems.length && (scanning||lastError)){box.textContent=lastError||'Ищем файлы KDBX на Диске…';if(lastError)box.append(button('Повторить',remoteList));return;}
    if(!onlineItems.length){box.textContent=window.KeyKeep?'На Яндекс Диске не найдено файлов KDBX':'В папке пока нет хранилищ';return;}
    const pathOf=item=>[item.folder??state.folder,item.name].filter(Boolean).join('/');
    const bound=new Set(Object.values(state.files).map(pathOf));
    const download=button(window.KeyKeep?'Подключить выбранные':'Синхронизировать на этом устройстве',async()=>{
      for(const item of onlineItems){const path=pathOf(item);if(cloudSelection.has(path)){await restore(item.name,null,true,item.folder);cloudSelection.delete(path);}}remoteRows();
    });
    download.hidden=!cloudSelection.size;
    for(const item of onlineItems){
      const path=pathOf(item);
      const label=make('label','');label.className='check';const check=document.createElement('input');check.type='checkbox';check.disabled=bound.has(path);check.checked=check.disabled || cloudSelection.has(path);
      check.onchange=()=>{if(check.checked)cloudSelection.add(path);else cloudSelection.delete(path);download.hidden=!cloudSelection.size;};
      const caption=make('span',item.name);if(window.KeyKeep)caption.append(make('small','/'+(item.folder||'')));
      label.append(check,caption);box.append(label);
    }
    box.append(download);
    if(scanning)box.append(make('small','Поиск в остальных папках…'));
    if(lastError)box.append(make('p',lastError),button('Повторить',remoteList));
  }
  async function remoteList(){
    const generation=++scanGeneration;
    lastError='';scanPercent=null;scanning=Boolean(window.KeyKeep);cloudSelection.clear();remoteRows();
    if(!window.KeyKeep){
      try{onlineItems=(await native('list')).items;}catch(e){lastError=e.message;}
      remoteRows();return;
    }
    const found=new Map();
    const add=items=>{
      for(const item of items)found.set(item.folder+'/'+item.name,item);
      onlineItems=[...found.values()];remoteRows();
    };
    scanning=true;
    try{
      const root=await native('rootFiles');
      if(generation!==scanGeneration)return;
      add(root.items.map(item=>({...item,folder:''})));
      const configured=await native('list');
      if(generation!==scanGeneration)return;
      add(configured.items.map(item=>({...item,folder:state.folder})));
      let offset=0, totalPages=0, pagesRead=0;
      do{
        const page=await native('discover',{offset});
        if(generation!==scanGeneration)return;
        if(page.count>0)pagesRead++;
        if(offset===0 && page.next){
          // Disk's flat listing has no total. Probe only the first file of a page.
          const pageSize=page.next;
          const hasPage=async index=>(await native('discoverProbe',{offset:index*pageSize})).count>0;
          let low=0,high=1;
          while(await hasPage(high)){
            if(generation!==scanGeneration)return;
            low=high;high*=2;
          }
          while(high-low>1){
            if(generation!==scanGeneration)return;
            const mid=Math.floor((high+low)/2);
            if(await hasPage(mid))low=mid;else high=mid;
          }
          totalPages=high;
          if(generation!==scanGeneration)return;
        }
        if(totalPages)scanPercent=Math.min(99,Math.floor(100*pagesRead/totalPages));
        add(page.items);
        offset=page.next;
      }while(offset!=null);
    }catch(e){if(generation===scanGeneration)lastError=e.message;}
    if(generation!==scanGeneration)return;
    if(!lastError){
      newFiles=previousScan?.context===state.context?[...found.keys()].filter(path=>!previousScan.paths.has(path)).length:null;
      previousScan={context:state.context,paths:new Set(found.keys())};
    }
    scanning=false;scanPercent=lastError?null:100;remoteRows();
  }
  async function load(reset){
    const next=await native('status');if(state?.context!==next.context)reports.clear();state=next;
    if(reset){flags=new Set(Object.keys(state.files));names={};by('cloudFolder').value='/'+state.folder;}
    paint();
  }
  async function confirmFolder(folder){
    const panel=by('cloudConfirm');
    panel.querySelector('p').textContent='Синхронизировать выбранные хранилища в /'+folder+'?';
    panel.returnValue='';panel.showModal();
    return new Promise(resolve=>panel.addEventListener('close',()=>resolve(panel.returnValue==='yes'),{once:true}));
  }
  async function apply(){
    const folder=by('cloudFolder').value.trim().replace(/^\/+|\/+$/g,'');
    const extra=[...flags].filter(id=>!state.files[id] && state.items.find(i=>i.id===id)?.managedByDisk);
    if(extra.length){extra.forEach(id=>expanded.add(id));paint();throw Error('Файл уже синхронизирует клиент Диска. Можно оставить текущий способ или создать отдельную локальную копию.');}
    if(folder!==state.folder && flags.size && !await confirmFolder(folder))return;
    const aliases=Object.fromEntries([...flags].filter(id=>state.files[id]).map(id=>[id,state.files[id].name]));
    await native('apply',{ids:[...flags],names:{...aliases,...names},folder});
    reports.clear();await load(true);await batch();await remoteList();
  }
  async function restore(name,version,bind,sourceFolder){
    if(window.KeyKeep && bind){
      await native('attach',{name,sourceFolder});await load(true);notice('Хранилище подключено к исходному файлу на Диске');return;
    }
    const restored=await native('restore',{name,sourceFolder,...(version?{version}:{})});
    if(restored.cancelled)return;
    await load(true);
    if(bind){
      const aliases=Object.fromEntries(Object.entries(state.files).map(([id,f])=>[id,f.name]));
      if(Object.values(state.files).some(f=>f.name===name && (f.folder??state.folder)===(sourceFolder??state.folder))){notice('Копия открыта отдельно. Этот файл уже синхронизируется.');return;}
      await native('apply',{ids:[...flags,restored.id],names:{...aliases,[restored.id]:name},sourceFolders:sourceFolder===undefined?{}:{[restored.id]:sourceFolder},folder:state.folder});
      await load(true);await syncOne(restored.id);
    }
    if(!window.KeyKeep)await refreshCatalog();
    notice('Локальная копия сохранена. Для открытия потребуется пароль и, если задан, ключевой файл.');
  }
  async function syncOne(id,action='sync',choices){
    reports.set(id,{status:'busy'});if(by('generalDialog').open)paint();
    try{
      const result=await native(action,{id,choices});reports.set(id,result);
      if(result.locked && (window.KeyKeep || id===activeVaultId)){await reset();notice('База обновлена. Введите пароль и при необходимости выберите ключевой файл.');}
      if(result.changed && !by('vault').hidden && (window.KeyKeep || id===activeVaultId)){
        const prior=current;await refresh();
        if(prior?.id && prior===current && !entryModified()){
          try{edit(await call('get',{id:prior.id}));}catch{current=null;by('editor').hidden=true;}
        }
      }
      if(result.status==='merged')return await syncOne(id);
    }catch(e){reports.set(id,{error:e.message});}
    state=await native('status');if(by('generalDialog').open)paint();else updateBadge();
  }
  async function batch(){
    if(!enabled || working)return;
    working=true;
    try{
      state=await native('status');
      for(const id of Object.keys(state.files))await syncOne(id);
    }finally{working=false;}
  }
  function schedule(delay=30000){
    if(!enabled || due<=Date.now()+delay)return;
    due=Date.now()+delay;clearTimeout(tick);
    tick=setTimeout(async()=>{due=Infinity;try{await serial(batch);}catch(e){notice(e.message);}finally{schedule();}},delay);
  }
  window.scheduleCloud=(delay,edited=false)=>{
    if(edited && state){
      const id=window.KeyKeep?state.active:activeVaultId;
      if(state.files[id])reports.set(id,{status:'pending'});
      updateBadge();
    }
    schedule(delay);
  };
  window.cloudDisplay=async account=>{
    ++scanGeneration;scanning=false;onlineItems=null;lastError='';by('cloudRemote').replaceChildren();
    by('cloudBackups').open=false;by('cloudArchives').replaceChildren();cloudSelection.clear();
    enabled=account.connected;mobileAccount(enabled);by('cloudIdentity').dataset.connected=enabled;
    by('cloudIdentity').textContent=enabled?'● Подключён'+(account.login?' · '+account.login:''):'Синхронизация хранилищ и резервные копии';
    by('accountConnect').hidden=enabled;by('cloudMenu').hidden=by('cloudControls').hidden=!enabled;
    notice(account.message||'');
    if(enabled){
      if(!account.login){
        try{const who=await native('identity');by('cloudIdentity').textContent='● Подключён · '+who.login;}
        catch(e){notice(e.message+' · Войти заново можно в меню аккаунта.');}
      }
      await load(true);if(window.KeyKeep){localItems=state.items;remoteList();}else await remoteList();schedule();
    }else{clearTimeout(tick);due=Infinity;state=null;reports.clear();by('cloudBadge').hidden=true;renderMobileLibrary();}
  };
  window.cloudAccountChanged=(message='')=>task(async()=>{await window.cloudDisplay(await call('accountStatus'));if(message)notice(message);});
  window.cloudReturned=()=>task(async()=>{
    const result=await call('consumeCloudReturn');
    if(result.returned){
      if(window.KeyKeep && result.message){by('message').textContent=result.message;return;}
      if(window.KeyKeep){await window.cloudDisplay(await call('accountStatus'));return;}
      if(!by('generalDialog').open)by('generalDialog').showModal();
      by('diskTab').click();
      if(result.message)notice(result.message);
    }
  });
  window.addEventListener('DOMContentLoaded',()=>{
    const open=async()=>{if(!by('generalDialog').open)by('generalDialog').showModal();await by('diskTab').onclick();};
    by('cloudBadge').onclick=async()=>{
      const id=window.KeyKeep?state?.active:activeVaultId;
      if(id)expanded.add(id);
      await open();
      task(()=>{
        const row=[...by('cloudLocal').children].find(item=>item.dataset.vaultId===id);
        row?.scrollIntoView({block:'nearest'});row?.querySelector('input')?.focus({preventScroll:true});
      });
    };by('vaultCloudSettings').onclick=()=>{if(window.KeyKeep){by('security').close();by('androidCloudOpen').click();}else open();};
    if(window.KeyKeep){
      const pane=by('accountPane'),controls=by('cloudControls');
      const extra=make('details',''),summary=make('summary','Настройки синхронизации');
      extra.className='cloud-options';extra.append(summary);
      extra.append(by('cloudFolder').closest('label'),by('cloudBrowse'),by('cloudDirectory'),by('cloudLoad'),by('cloudCreate'),by('cloudBackups'));
      controls.append(extra);
      by('cloudRemote').previousElementSibling.hidden=true;
      by('cloudRemote').hidden=true;
      by('generalDialog').classList.add('mobile-disk');
      by('generalTitle').textContent='Яндекс Диск';
      by('generalClose').textContent='Назад';
      pane.querySelector('.disk-heading h3').hidden=true;
      pane.querySelector('.disk-heading').insertBefore(by('cloudIdentity'),by('cloudMenu'));
      const homeMenu=by('mobileAccountMenu');
      homeMenu.addEventListener('click',event=>{if(event.target.closest('button'))homeMenu.open=false;});
      document.addEventListener('pointerdown',e=>{if(!homeMenu.contains(e.target))homeMenu.open=false;});
      by('mobileDiskSettings').onclick=open;
      by('mobileDisconnect').onclick=()=>by('accountDisconnect').click();
      by('mobileLibraryBack').onclick=()=>reset();
      by('mobileAddFile').onclick=()=>task(()=>call('openDocument'));
      by('mobileScanStatus').onclick=()=>{if(enabled && !scanning)remoteList();};
      const createChoice=by('mobileCreateChoice');
      by('mobileCreateFile').onclick=()=>{
        by('mobileCreateOnDisk').textContent=enabled?'На Яндекс Диске':'Подключить Яндекс Диск';
        createChoice.returnValue='';createChoice.showModal();
      };
      createChoice.addEventListener('close',()=>{
        const where=createChoice.returnValue;
        if(where==='local')task(()=>call('createDocument'));
        if(where==='disk')task(async()=>{
          if(!(await call('accountStatus')).connected){await call('accountConnect');return;}
          const current=await native('status');
          await call('createDocument',{cloudFolder:current.folder,cloudContext:current.context});
        });
      });
      const menu=by('cloudMenu'), actions=make('div','');
      actions.className='account-actions';
      by('cloudRenew').hidden=true;
      actions.append(by('accountDisconnect'));menu.append(actions);
      actions.addEventListener('click',()=>{menu.open=false;});
      document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target))menu.open=false;});
      by('generalDialog').addEventListener('close',()=>{menu.open=false;});
      by('generalDialog').addEventListener('cancel',event=>{if(menu.open){event.preventDefault();menu.open=false;menu.querySelector('summary').focus();}});
      for(const id of ['androidCloudGate','androidCloudOpen']){
        const trigger=by(id);trigger.hidden=false;
        trigger.onclick=async()=>{
          trigger.disabled=true;
          try{
            if(id==='androidCloudOpen' && (await call('accountStatus')).connected){await open();return;}
            await call('accountConnect');
          }catch(error){by('message').textContent=error.message;}
          finally{trigger.disabled=false;}
        };
      }
      for(const id of ['fillTab','mcpTab','metalTab','lockTab','usageSettingsTab','vaultPreferences'])by(id).hidden=true;
      by('diskTab').onclick=()=>window.cloudAccountChanged();
      by('generalClose').onclick=()=>by('generalDialog').close();
    }
    window.cloudReturned();
    by('cloudFolder').oninput=changed;
    async function browse(parent=''){
      const pane=by('cloudDirectory');
      const data=await native('folders',{parent});pane.hidden=false;pane.replaceChildren();
      pane.append(make('p','/'+parent));
      if(parent)pane.append(button('‹ Назад',()=>browse(parent.split('/').slice(0,-1).join('/'))));
      for(const dir of data.items)pane.append(button(dir.name+' ›',()=>browse([parent,dir.name].filter(Boolean).join('/'))));
      if(parent)pane.append(button('Выбрать эту папку',()=>{by('cloudFolder').value='/'+parent;pane.hidden=true;changed();}));
      pane.append(button('Закрыть',()=>{pane.hidden=true;}));
    }
    by('cloudBrowse').onclick=()=>task(()=>browse());
    async function archives(){
      const box=by('cloudArchives'),tools=by('cloudBackupTools');tools.replaceChildren();box.replaceChildren();
      const ids=Object.keys(state.files),select=document.createElement('select');
      for(const id of ids)select.append(new Option(state.files[id].name,id));
      if(ids.length){
        if(ids.length>1)tools.append(select);
        tools.append(button('Создать копию',async()=>{await native('backup',{id:select.value});await load(false);await archives();}));
      }
      const data=await native('archives');
      for(const {name} of data.items.filter(i=>/\.kdbx$/i.test(i.name))){
        const group=document.createElement('details'),summary=make('summary',name);
        group.append(summary);box.append(group);
        group.ontoggle=()=>{if(group.open && group.childElementCount===1)task(async()=>{
          const versions=await native('versions',{name});
          for(const v of versions.items.sort((a,b)=>b.name.localeCompare(a.name)))group.append(button(v.name.slice(0,19).replace('_',' '),()=>restore(name,v.name,false)));
        });};
      }
      if(!box.childElementCount)box.textContent='Пока нет резервных копий';
    }
    by('cloudBackups').ontoggle=()=>{if(by('cloudBackups').open)task(archives);};
    by('cloudApply').onclick=()=>task(apply);
    by('cloudLoad').onclick=()=>task(remoteList);
    by('accountConnect').onclick=by('cloudRenew').onclick=()=>task(async()=>{const a=await call('accountConnect');notice(a.message||'Завершите вход в браузере');});
    by('accountDisconnect').onclick=()=>task(async()=>{await window.cloudDisplay(await call('accountDisconnect'));});
    by('cloudCreate').onclick=()=>task(async()=>{
      const folder=by('cloudFolder').value,context=state.context;
      by('generalDialog').close();
      if(window.KeyKeep){await call('createDocument',{cloudFolder:folder,cloudContext:context});return;}
      const created=await changeVault('vaultNew',{initial:!selectedVault});
      createFrom=created?.active?{id:created.active,folder,context}:null;
    });
    task(async()=>{const account=await call('accountStatus');enabled=account.connected;mobileAccount(enabled);if(enabled){state=await native('status');updateBadge();if(window.KeyKeep){localItems=state.items;remoteList();}schedule();}});
  });
  window.cloudCreated=()=>task(async()=>{
    const previous=window.KeyKeep?await call('cloudCreatedBinding'):createFrom;
    createFrom=null;
    if(!previous?.id)return;
    await load(true);
    const item=state.items.find(i=>i.id===previous.id);
    if(!item || state.context!==previous.context)return;
    flags.add(item.id);by('cloudFolder').value=previous.folder;await apply();
  });
})();
