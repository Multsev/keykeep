'use strict';
let folderCreateParent='root';
function setSearchOpen(open){
  const input=el('search');
  input.hidden=!open;
  el('searchToggle').setAttribute('aria-expanded',String(open));
  if(open){screen('entries');input.focus();}
}
function installWorkspaceTools(){
  if(el('macTools').childElementCount)return;
  const icons={
    add:['Новая запись','<path d="M10 3v14M3 10h14"/>'],
    lock:['Заблокировать','<rect x="4" y="9" width="12" height="9" rx="2"/><path d="M6.5 9V6a3.5 3.5 0 0 1 7 0v3"/>']
  };
  for(const [id,[name,path]] of Object.entries(icons)){
    const button=el(id);
    button.title=name;button.setAttribute('aria-label',name);button.classList.add('tool-icon');
    button.innerHTML='<svg viewBox="0 0 20 20" aria-hidden="true">'+path+'</svg>';
  }
  const newFolder=actionButton('Создать папку',()=>{
    folderCreateParent=folder;el('folderCreateAction').click();
  });
  newFolder.id='toolbarNewFolder';newFolder.className='tool-icon';newFolder.title='Создать папку';newFolder.setAttribute('aria-label',newFolder.title);
  newFolder.replaceChildren(itemIcon('folder'));
  const searchButton=el('searchToggle');
  searchButton.hidden=false;
  searchButton.setAttribute('aria-controls','search');
  searchButton.onclick=()=>setSearchOpen(true);
  el('macTools').append(searchButton,el('search'),el('add'),newFolder,el('lock'));
  setSearchOpen(false);
  el('settings').hidden=true;
  const folders=el('folders'),scroll=folders.querySelector('.folder-scroll');
  const crumbs=document.createElement('nav');crumbs.id='folderBreadcrumbs';
  crumbs.setAttribute('aria-label','Путь к папке');folders.querySelector('h2').after(crumbs);
  scroll.append(el('entries'));
  const count=document.createElement('small');count.id='sidebarCount';scroll.append(count);
  const empty=itemIcon('entry');empty.id='workspaceEmblem';el('detail').append(empty);
  const back=actionButton('‹ К списку',()=>screen('entries'));
  observeWorkspaceWidth();
  back.id='backToList';el('detail').prepend(back);
  el('mcpPane').insertBefore(el('mcpSettings').querySelector('.exchange-body'),el('mcpFeedback'));
  el('mcpSettings').hidden=true;
  const actions=document.createElement('div');
  actions.className='field-actions';
  el('mcpToggle').before(actions);
  actions.append(el('mcpToggle'),el('mcpCopy'));
  el('mcpCopy').textContent='Скопировать команду для Codex';
  el('securityHeading').textContent='Настройки хранилища';
  el('folderCreateBody').append(el('newFolder'));
  el('folderName').placeholder='Название папки';
  el('newFolder').querySelector('button').textContent='Создать';
  el('search').onkeydown=e=>{
    if(e.key==='Escape'){
      e.preventDefault();e.stopPropagation();
      el('search').value='';el('search').dispatchEvent(new Event('input'));
      setSearchOpen(false);searchButton.focus();
    }
  };
  call('metalPreference').then(metal.apply).catch(()=>metal.apply('standard'));
  installCardTools();installWorkspacePreferences();installGestures();
  let entryDestination,contextItem;
  function openCreationMenu(e){
    e.stopPropagation();
    if(e.target.closest('input,textarea,select,[contenteditable=true]'))return;
    const inTree=e.currentTarget===el('folders');
    const targetFolder=e.target.closest('[data-folder]')?.dataset.folder;
    const card=e.currentTarget===el('editor');
    if(card && !current?.id)return;
    const entry=e.target.closest('[data-entry]'),draft=e.target.closest('[data-draft-folder]');
    const entryId=card?current.id:entry?.dataset.entry;
    const trash=e.target.closest('[data-trash-id]'),bin=e.target.closest('#showDeleted');
    if(!inTree && trashSelected && !trash)return;
    if(e.target.closest('button') && !(targetFolder || entryId || draft || trash || bin))return;
    e.preventDefault();
    contextItem=inTree && targetFolder && targetFolder!=='root'
      ? {kind:'folder',id:targetFolder,from:folderIndex.get(targetFolder).parentId}
      : entryId?{kind:'entry',id:entryId,from:card?current.folderId:entry.dataset.folder,title:card?current.title:entry.title}:null;
    for(const [id,field] of [['contextLogin','username'],['contextPassword','password'],['contextBind',null]]){
      el(id).hidden=!entryId;
      el(id).onclick=async()=>{
        closeCatalogMenu();
        try{
          if(!field){await call('bindApplication',{id:entryId});return;}
          const item=await call('get',{id:entryId});
          await call('copyField',{text:item[field],protected:field==='password'});
        }catch(error){el('message').textContent=error.message;}
      };
    }
    const creation=!entryId && !draft && !trash && !bin;
    el('contextOpen').hidden=card || !(entry || draft || bin);
    el('contextOpen').onclick=()=>{closeCatalogMenu();(entry || draft || bin).click();};
    el('contextRestore').hidden=!trash;
    el('contextRestore').onclick=()=>{closeCatalogMenu();trash.querySelector('button').click();};
    el('contextNewEntry').hidden=!creation;
    el('folderCreateAction').hidden=!inTree || !creation;
    el('contextMove').hidden=el('contextRename').hidden=el('contextDelete').hidden=!contextItem;
    el('contextRename').textContent=entryId?'Переименовать запись…':'Переименовать папку…';
    el('contextDelete').textContent=entryId?'Удалить запись…':'Удалить папку…';
    el('folderCreateAction').textContent=contextItem?.kind==='folder'?'Создать подпапку…':'Создать папку…';
    entryDestination=inTree?(targetFolder || el('tree').dataset.level || 'root'):folder;
    folderCreateParent=entryDestination;
    showContextMenu(el('folderMenu'),e);
  }
  el('showDeleted').oncontextmenu=el('editor').oncontextmenu=el('folders').oncontextmenu=el('entries').oncontextmenu=openCreationMenu;
  el('cardMore').onclick=()=>{
    const button=el('cardMore'), box=button.getBoundingClientRect();
    if(activeContextMenu===el('folderMenu')){closeCatalogMenu(true);return;}
    button.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:box.left,clientY:box.bottom}));
    button.setAttribute('aria-expanded',String(activeContextMenu===el('folderMenu')));
  };
  on('contextNewEntry','click',async()=>{
    closeCatalogMenu();
    selectTrash(false);folder=entryDestination;
    el('search').value='';setSearchOpen(false);
    openDraft(folder);
    await refresh();
  });
  el('folderCreateAction').onclick=()=>{
    closeCatalogMenu();
    el('folderName').value='';el('folderCreateDialog').showModal();el('folderName').focus();
  };
  el('contextRename').onclick=()=>{
    const item=contextItem;closeCatalogMenu();
    if(item.kind==='folder'){renameInline(item.id);return;}
    promptRename('Переименовать запись',item.title,async name=>{
      await call('renameEntry',{id:item.id,title:name,time:new Date().toISOString()});
      if(current?.id===item.id){current.title=name;el('title').value=name;updateEntryPath();}
      await refresh();
    });
  };
  el('contextMove').onclick=()=>{closeCatalogMenu();chooseDestination(contextItem);};
  on('contextDelete','click',async()=>{closeCatalogMenu();if(contextItem.kind==='entry')confirmEntryRemoval(contextItem.id,contextItem.title);else await confirmFolderRemoval(contextItem.id);});
  el('moveCancel').onclick=()=>el('moveDialog').close();
  on('moveForm','submit',async()=>{await moveTreeItem(moveTarget,el('moveTo').value);el('moveDialog').close();});
  on('undoMove','click',async()=>{if(gestureUndo)await changeItems('undo',[],{token:gestureUndo});else if(lastMove)await moveTreeItem(lastMove,lastMove.to,true);});
  el('folderCreateCancel').onclick=()=>el('folderCreateDialog').close();
}

function installCardTools(){
  el('custom').after(el('browserSession'));
  el('cardHeading').hidden=false;
  el('cardHeading').querySelector('h2').prepend(itemIcon('entry'));
  const tabs=el('recordTab').parentElement,bar=document.createElement('div');
  bar.className='card-switcher';tabs.before(bar);bar.append(tabs);
  const more=actionButton('Ещё',()=>{});more.id='cardMore';bar.append(more);
  more.setAttribute('aria-haspopup','menu');more.setAttribute('aria-controls','folderMenu');
  more.setAttribute('aria-expanded','false');
  for(const [button,label,path] of [
    [el('recordTab'),'Запись',null],
    [el('filesTab'),'Вложения','M7 12l6-6a2 2 0 0 1 3 3l-7 7a4 4 0 0 1-6-6l8-8'],
    [el('revisionsTab'),'История','M3 10a7 7 0 1 0 2-5M3 3v5h5M10 5v5l3 2'],
    [el('usageTab'),'Использование','M2 10h4l2-6 4 12 2-6h4'],
    [more,'Ещё','M4 10h.2m5.7 0h.2m5.7 0h.2']]){
    button.firstChild.remove();button.prepend(itemIcon('entry'));
    if(path)button.firstChild.firstChild.setAttribute('d',path);
    button.setAttribute('aria-label',label);button.title=label;
  }
  const section=el('custom');
  const editFields=actionButton('Изменить',async()=>{
    section.open=true;
    await toggleEditing(section.querySelector('fieldset > input') || el('addField'));
  });
  editFields.id='editCustomFields';
  editFields.addEventListener('click',event=>event.preventDefault());
  section.querySelector('summary').append(editFields);
  el('editCard').onclick=()=>toggleEditing(el('title'));
  async function toggleEditing(focusTarget){
    selectEntryTab(el('recordTab'));
    if(el('editor').classList.contains('card-editing')){
      if(!el('editor').reportValidity())return;
      const record=current;autoSaveEntry();await pendingSaves.get(record);
      if(current!==record || el('savedFields').textContent.startsWith('Не сохранено'))return;
      setupCard(record);setCardEditing(false);
    }else{setCardEditing(true);focusTarget.focus();}
  }
  const icons={
    openWebsite:['Открыть сайт','<path d="M10 4h6v6M16 4l-8 8M7 5H4v11h11v-3"/>'],
    revealPassword:['Показать пароль','<path d="M1 10q9-13 18 0-9 13-18 0Z"/><circle cx="10" cy="10" r="2.5"/>'],
    generate:['Сгенерировать пароль','<path d="M16 7a7 7 0 1 0 1 6M16 2v5h-5"/>']
  };
  const passwordLine=el('password').parentElement,oldActions=el('generate').parentElement;
  passwordLine.append(el('revealPassword'),el('generate'));oldActions.remove();
  for(const [id,[title,path]] of Object.entries(icons)){
    const button=el(id);button.classList.add('card-icon');button.title=title;button.setAttribute('aria-label',title);
    button.innerHTML='<svg viewBox="0 0 20 20" aria-hidden="true">'+path+'</svg>';
  }
  for(const [id,label] of Object.entries({title:'Название',username:'Логин',password:'Пароль',website:'Сайт',note:'Заметки'})){
    const existing={username:'copyUsername',password:'copyPassword'}[id];
    bindCopyField(el(id),label,()=>id==='password',existing?el(existing):null);
  }
  for(const [key,button,block] of [['website','addWebsite','websiteBlock'],['note','addNote','noteBlock']]){
    el(button).onclick=()=>{el(button).hidden=true;el(block).hidden=false;el(key).focus();};
  }
  installConnectionFields();
  el('title').addEventListener('input',paintDraft);
  el('cancelDraft').onclick=()=>{draftMap.delete(current.folderId);current=null;el('editor').hidden=true;screen('entries');refresh();window.receiveVaultFiles?.();};
}

function setCardEditing(editing){
  const form=el('editor');
  form.classList.toggle('card-editing',editing);
  el('editCard').textContent=editing?'Готово':'Изменить';
  const localEdit=el('editCustomFields');
  localEdit.textContent=el('editCard').textContent;
  localEdit.setAttribute('aria-label',editing?'Завершить редактирование дополнительных полей':'Изменить дополнительные поля');
  localEdit.hidden=el('editCard').hidden=el('cardMore').hidden=!current?.id;
  for(const field of form.querySelectorAll('.copy-field > input,.copy-field > textarea'))
    setCopyMode(field,!editing);
  for(const name of el('customList').querySelectorAll('fieldset > input'))name.readOnly=!editing;
}
