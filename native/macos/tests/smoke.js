const until = async (condition, step) => {
  if(traceProgress)await call('testStep',{step});
  for (let i=0; i<200; i++) {
    if (await condition()) return;
    if (el('message').textContent) throw Error(step + ': ' + el('message').textContent);
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw Error(step);
};
async function expectFolderHome(){
  await until(()=>!el('vault').hidden && el('tree').dataset.level==='root','top-level folders');
  if(el('rows').children.length || !el('editor').hidden || el('tree').querySelector('[aria-current=true]'))throw Error('unlock selected a folder or entry');
}
if(externalTest){
  await until(()=>!catalogBusy && exists && !el('access').hidden,'Finder document event');
  el('pin').value='fixture-password';el('enter').click();
  await expectFolderHome();el('search').value='ImportFixture';await refresh();
  if(!el('rows').textContent.includes('ImportFixture'))throw Error('missing Finder fixture');
  const path=await call('testMoveFile');
  if(!path.normalize('NFC').endsWith('Перемещённое.kdbx'))throw Error('bookmark still points to old path');
  const id=await call('save',{id:'',values:{title:'After move',username:'fixture',password:'fixture',folderId:'root'},time:new Date().toISOString()});
  await window.updateVaultLocation();
  if(el('vaultPath').textContent!==path || !(await call('get',{id})).title)throw Error('live vault relocation');
  return 'PASS Finder document, KDBX import, bookmark after rename and save in open session';
}
if(!/^\d+\.\d+\.\d+/.test(el('buildVersion').textContent) || !/^\d{4}-\d{2}-\d{2}$/.test(el('buildDate').textContent))throw Error('build metadata');
await until(()=>!el('emptyCreate').hidden && el('access').hidden,'empty vault catalog');
if(el('catalogRows').children.length || el('workspaceTitle').textContent || !el('vaultLocation').hidden)throw Error('phantom vault');
{
  await until(()=>Boolean(document.body.dataset.metal),'load launch preference');
  if(document.querySelector('.metal-launch,.metal-surface'))throw Error('decorative launch layers');

}
el('generalSettings').click();await until(()=>el('generalDialog').open,'general settings without vault');
el('accountConnect').click();await until(()=>el('accountMessage').textContent.includes('браузере'),'start global OAuth without vault');
el('mcpTab').click();await until(()=>el('mcpState').textContent==='Выключен','MCP settings without vault');
const bounds=el('generalDialog').getBoundingClientRect();
if(Math.abs(bounds.width-innerWidth)>1 || Math.abs(bounds.height-innerHeight)>1)throw Error('settings screen size');
el('mcpCatalog').querySelector('summary').click();
const catalogNames=Array.from(el('toolList').querySelectorAll('code'),node=>node.textContent);
if(!['create_vault','create_folder','update_password_entry','restore_trash_item'].every(n=>catalogNames.includes(n)) || !el('mcpCatalog').open)throw Error('locked tool catalog');
el('mcpCatalog').querySelector('summary').click();
if(el('mcpCatalog').open)throw Error('cannot collapse tool catalog');
if(!el('mcpCopy').disabled || !el('mcpCopy').getClientRects().length)throw Error('locked copy visibility');
el('mcpToggle').click();await until(()=>el('mcpState').textContent==='Ожидает открытия хранилища','MCP preference while locked');
el('generalClose').click();el('emptyCreate').click();el(startupImport?'addFromFile':'createBlank').click();
await until(()=>!catalogBusy && !el('access').hidden && (startupImport || el('activeVaultName').textContent==='Основное'),'choose folder and name first');
if(startupImport){
  await until(()=>exists && !el('access').hidden,'selected document');
  el('pin').value='incorrect';el('enter').click();
  for(let i=0;i<200 && !el('message').textContent;i++)await new Promise(r=>setTimeout(r,50));
  if(!el('message').textContent || (await call('status')).open)throw Error('wrong password opened file');
  el('pin').value='fixture-password';el('enter').click();
  await expectFolderHome();el('search').value='ImportFixture';await refresh();
  if(!el('rows').textContent.includes('ImportFixture'))throw Error('missing fixture');
  el('lock').click();
  await until(()=>!el('gate').hidden && el('enter').textContent==='Открыть','lock imported vault');
  if(!el('startupExchange').hidden)throw Error('existing vault offered startup import');
  el('pin').value='fixture-password';el('enter').click();
  await expectFolderHome();el('search').value='ImportFixture';await refresh();
  for(const compact of [false,true]){
    const bar=el('workspaceBar');
    if(compact)bar.style.width='390px';
    el('searchToggle').click();
    if(!bar.contains(el('search')) || document.activeElement!==el('search'))throw Error('toolbar search focus');
    el('search').value='ImportFixture';el('search').dispatchEvent(new Event('input'));
    await until(()=>el('rows').textContent.includes('ImportFixture'),'toolbar results');
    if(el('search').getBoundingClientRect().right>bar.getBoundingClientRect().right)throw Error('search overflow');
    el('search').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    if(!el('search').hidden || el('search').value)throw Error('search did not close');
    bar.style.removeProperty('width');
  }
  return 'WKWebView: first-run KDBX import, wrong password, retry, lock and reopen passed';
}
await until(()=>el('enter').textContent==='Создать хранилище','init');
for(const [value,weak] of [['',false],['7',true],['12345',true],['123456',false]]){
  el('pin').value=value;el('pin').dispatchEvent(new Event('input'));
  if(el('createPinHint').hidden===weak || el('pin').checkValidity()!==Boolean(value))throw Error('PIN creation hint or validity');
}
el('pin').value=el('repeat').value='7';
el('enter').click();
await until(()=>!el('vault').hidden && el('entryFolder').options.length,'create');
{
  if(el('rememberLabel') || !el('setupFingerprintLabel').hidden)throw Error('unexpected login choices');
  if(!(await call('vaultCatalog')).remembered)throw Error('session not retained');
  el('generalSettings').click();el('vaultPreferences').click();
  if(!vaultSettingsVisible() || el('security').open || !el('generalDialog').contains(el('change')))throw Error('vault settings opened outside preferences');
  el('oldPin').value='test';el('lockTab').click();
  if(vaultSettingsVisible() || el('oldPin').value || el('lockPane').hidden)throw Error('vault tab switch');
  const box=el('lockPane').getBoundingClientRect();
  const swipe=(distance,phase)=>{
    window.keykeepSwipe('begin',box.x+10,box.y+10);
    window.keykeepSwipe('move',distance,0);
    window.keykeepSwipe(phase,distance,0);
  };
  swipe(20,'end');await new Promise(resolve=>setTimeout(resolve,150));
  if(!el('generalDialog').open)throw Error('short swipe closed preferences');
  swipe(150,'cancel');await new Promise(resolve=>setTimeout(resolve,150));
  if(!el('generalDialog').open)throw Error('cancelled swipe closed preferences');
  swipe(150,'end');await until(()=>!el('generalDialog').open,'swipe back from preferences');
  const nativeCall=call;
  let response='cancelled';
  await call('lock');
  try{
    call=async(op,args)=>op==='bioStatus'?{available:true,enabled:true,autoPrompt:false}:op==='bioUnlock'?response:nativeCall(op,args);
    await reset();
    if(!el('pin').disabled || el('bioUnlock').hidden)throw Error('fingerprint must be primary');
    if(!el('setupFingerprintLabel').hidden || !el('loginPinLabel').hidden || el('useLoginPin').hidden)throw Error('redundant biometric controls');
    el('useLoginPin').click();
    if(el('bioUnlock').hidden!==true || document.activeElement!==el('pin') || el('enter').textContent!=='Войти')throw Error('PIN switch');
    el('pin').value='123';el('useLoginPin').click();
    if(el('pin').value || document.activeElement!==el('bioUnlock'))throw Error('Touch ID switch');
    let requests=0;
    const stub=call;call=async(op,args)=>{if(op==='bioUnlock')requests++;return stub(op,args);};
    el('access').requestSubmit();
    await until(()=>requests===1 && !el('bioUnlock').disabled,'primary form submission');
    async function attempt(){el('bioUnlock').click();await until(()=>!el('bioUnlock').disabled,'biometric reply');}
    await attempt();
    response='mismatch';
    for(let i=0;i<3;i++){
      if(!el('loginPinLabel').hidden || !el('pin').disabled)throw Error('premature PIN fallback');
      await attempt();
    }
    if(el('loginPinLabel').hidden || el('pin').disabled)throw Error('missing PIN fallback');
  }finally{call=nativeCall;}
  el('pin').value='7';el('enter').click();
  await until(()=>!el('vault').hidden && el('entryFolder').options.length,'PIN fallback login');
}
if(improvementsTest){
  const values={title:'Sample',username:'demo',password:'synthetic-password-long',website:'https://example.invalid',folderId:'root'};
  const save=async(id,v)=>call('save',{id,values:v,time:new Date().toISOString()});
  const group=await call('addFolder',{name:'Проверка',parent:'root'});
  values.folderId=group;
  const id=await save('',values);
  await save(id,{...values,title:'Edited'});
  await call('save',{id,values:{...values,title:'Edited'},attachmentChanges:{'demo.bin':{data:'AP8=',protected:true}},time:new Date().toISOString()});
  const before=await call('get',{id});
  if(!before.history.length || !before.attachments)throw Error('Incomplete backup fixture');
  await save('',{...values,title:'Duplicate'});
  await save('',{...values,title:'Short',password:'abc'});
  const report=await call('passwordHealth');
  if(report.weak.length!==1 || report.duplicates.length!==1 || report.duplicates[0].length!==2 || JSON.stringify(report).includes(values.password))throw Error('Health report');
  for(const query of ['логин:demo','сайт:example.invalid','папка:Проверка']){
    if((await call('list',{folder:'root',query,directOnly:true})).entries.length!==3)throw Error('Field filter '+query);
  }
  const password=await call('generate',{length:24,symbols:false});
  if(!/^[a-zA-Z0-9]{24}$/.test(password) || (await call('generate',{mode:'phrase',words:6})).split('-').length!==6)throw Error('Generator');
  const exported=await call('exportKdbx',{password:'test-export'});
  const originalId=activeVaultId;
  await call('importKdbx',{password:'test-export',data:exported,confirmed:true});
  await changeVault('vaultBackup',{id:originalId});
  if(activeVaultId===originalId)throw Error('Backup opened original');
  await call('unlock',{pin:'7'});
  const recovered=await call('get',{id});
  if(JSON.stringify(before)!==JSON.stringify(recovered))throw Error('Restored copy lost history or attachments');
  return 'PASS field search, offline health, generator and separate encrypted recovery with attachment and history';
}
if(menuBench){
  for(let i=0;i<100;i++)await call('save',{id:'',values:{title:'Fixture '+i,username:'test',password:'fixture',folderId:'root'},time:'test'});
  const result=await call('testMenuLatency');

  const firstVault=activeVaultId;
  await changeVault('vaultAddFile',{});
  if(activeVaultId===firstVault)throw Error('Second benchmark vault was not opened');
  await call('unlock',{pin:'7'});
  const multiple=await call('testMenuLatency');
  if(!(result.count===100 && multiple.count===200 && result.p95<=200 && multiple.p95<=200))throw Error(JSON.stringify({result,multiple}));
  await call('lock');
  if(!await call('testResponsiveUnlock'))throw Error('Main queue stalled during unlock');
  await call('lock');
  const attempt=call('unlock',{pin:'7'}).then(()=>true,()=>false);
  await call('lock');
  if(await attempt || (await call('status')).open)throw Error('Lock accepted a stale unlock result');
  return JSON.stringify({one:result,two:multiple,responsiveUnlock:true,staleUnlockRejected:true});
}
if(browserTest){
  const id=await call('save',{id:'',values:{title:'Browser fixture',username:'demo',password:'demo',website:'https://example.invalid/'},time:new Date().toISOString()});
  const token=(await call('mcpConnection')).match(/KEYKEEP_MCP_TOKEN='([A-Za-z0-9_-]+)'/)[1];
  const rpc=(name,args)=>call('testMcpPost',{token,rpc:{jsonrpc:'2.0',id:45,method:'tools/call',params:{name,arguments:args}}});
  edit(await call('get',{id}));
  el('note').value='Saved on change';el('note').dispatchEvent(new Event('change',{bubbles:true}));
  await until(()=>el('savedFields').textContent.includes('Заметки') && Number(el('revisionCount').textContent)>0,'autosave and revision');
  await call('openWebsite',{id,url:entryWebsite()});
  if(!(await call('browserStatus',{id})).profile.startsWith('keep:'))throw Error('Profile was not saved automatically');
  await call('testLoginForm',{load:true});
  await until(()=>call('testLoginForm'),'managed login fields stay empty');
  if(!await call('testReturnFromWebsite'))throw Error('Could not return from the side window to the entry');
  el('browserSession').open=true;
  await until(()=>el('browserSummary').textContent.includes('KeyKeep'),'managed profile status');
  el('browserMcp').checked=true;el('browserMcp').dispatchEvent(new Event('change'));
  await until(async()=> (await call('browserStatus',{id})).mcp,'browser binding');
  const list=await rpc('list_sessions',{});
  if(!list.result?.structuredContent.sessions.some(row=>row.id===id && row.profile==='KeyKeep'))throw Error('MCP session missing');
  const opened=await rpc('open_session',{id});
  if(opened.result?.structuredContent.status!=='opened')throw Error('MCP managed window');
  const handle=opened.result.structuredContent.sessionId;
  if(!handle || (await rpc('close_session',{sessionId:handle})).result?.structuredContent.status!=='closed')throw Error('MCP close handle');
  if(!(await rpc('get_session_page',{sessionId:handle})).error)throw Error('closed browser handle accepted');
  el('browserMcp').checked=false;el('browserMcp').dispatchEvent(new Event('change'));
  await until(()=>!el('browserMcp').checked,'MCP disabled');
  if(!(await rpc('open_session',{id})).error)throw Error('unapproved profile opened');
  await call('browserUnbind',{id});await call('deleteEntry',{id,confirmed:true});
  return 'PASS website binding, MCP list/open, managed profile and access revocation';
}
if(testAddFile){
  const id=await call('save',{id:'',values:{title:'Copied entry',username:'fixture',password:'fixture',folderId:'root'},time:new Date().toISOString()});
  edit(await call('get',{id}));
  el('filesTab').click();
  if(el('entryAttachments').hidden || el('attachmentCount').textContent!=='0' || !el('history').hidden || !el('recordPanel').hidden)throw Error('missing card sections');
  await attachFile();
  el('editor').requestSubmit();
  await until(()=>current?.attachments?.['fixture.bin']?.digest?.length===64,'save attached bytes');
  if(el('attachmentCount').textContent!=='1' || !el('attachmentList').textContent.includes('fixture.bin'))throw Error('missing attachment in card');
  el('attachmentList').querySelector('button:last-child').click();
  el('editor').requestSubmit();
  await until(()=>current && !current.attachmentChanges && !current.attachments && current.history.length===2,'remove attached file');
  el('revisionsTab').click();
  const revision=el('revisions').firstElementChild;revision.open=true;
  await until(()=>revision.textContent.includes('fixture.bin'),'file in previous version');
  await call('testDropVault');
  await until(()=>!catalogBusy && el('activeVaultName').textContent==='Копия' && el('enter').textContent==='Открыть','attach local file');
  el('pin').value='7';el('enter').click();
  await until(()=>!el('vault').hidden && metal.find('data-entry',id),'unlock attached file');
  el('toggleCatalog').click();el('catalogAdd').click();
  if(!el('vaultAddChoice').matches(':popover-open') || el('catalogAdd').getAttribute('aria-expanded')!=='true')throw Error('missing add menu');
  el('addFromFile').click();
  await until(()=>el('vaultAddChoice').hidden && !catalogBusy,'select same file again');
  if(el('catalogRows').children.length!==2 || el('vault').hidden)throw Error('duplicate attachment');
  const attached=activeVaultId;
  el('catalogRows').querySelector('[aria-current=true]').closest('.vault-row').querySelector('.vault-trash').click();
  el('trashDetach').click();
  await until(()=>!catalogBusy && el('catalogRows').children.length===1,'remove only from list');
  await call('testDropVault',{mustExist:true});
  await until(()=>!catalogBusy && activeVaultId===attached && !el('access').hidden,'reconnect original profile');
  el('pin').value='7';el('enter').click();
  await until(()=>!el('vault').hidden && metal.find('data-entry',id),'read original file after removal');
  el('toggleCatalog').click();
  el('catalogRows').querySelector('[aria-current=true]').closest('.vault-row').querySelector('.vault-trash').click();
  el('trashConfirm').click();
  await until(()=>!catalogBusy && el('catalogRows').children.length===1,'trash attached file');
  if(!(await call('trashList')).some(item=>item.name==='Копия'))throw Error('missing trashed file');
  return 'PASS detach, reopen original file with PIN, then remove file and verify trash receipt';
}

{
  if(el('tree').children.length)throw Error('Empty vault shows a folder');
  const notice=el('message'),file=el('revealVaultFile');
  notice.textContent='Импорт завершён. Записей: 227, папок: 31';
  const link=file.getBoundingClientRect();
  if(!link.width || notice.getBoundingClientRect().bottom>el('vaultLocation').getBoundingClientRect().top+1 ||
     !file.contains(document.elementFromPoint(link.x+link.width/2,link.y+link.height/2)))throw Error('notice covers vault path');
  notice.textContent='';
  if(notice.getClientRects().length)throw Error('empty notice occupies space');
  const pane=el('folders'), scroll=pane.querySelector('.folder-scroll'), button=el('showDeleted');
  const filler=document.createElement('div');
  filler.style.height='200vh';scroll.append(filler);
  const start=button.getBoundingClientRect();
  scroll.scrollTop=scroll.scrollHeight;
  if(scroll.scrollTop===0 || Math.abs(button.getBoundingClientRect().top-start.top)>1 ||
     Math.abs(start.bottom-pane.getBoundingClientRect().bottom)>1 || Math.abs(start.width-pane.clientWidth)>1 ||
     !button.querySelector('svg'))throw Error('trash footer geometry');
  filler.remove();
  button.click();
  await until(()=>button.getAttribute('aria-current')==='true' && el('entriesEmpty').textContent==='Корзина пуста','empty trash column');
  if(el('entriesTitle').textContent!=='Корзина' || document.querySelector('dialog[open]') || !el('editor').hidden)throw Error('trash layout');
  const id=await call('save',{id:'',values:{title:'Fixture trash',username:'test',password:'test',folderId:'root'},time:new Date().toISOString()});
  await call('deleteEntry',{id,confirmed:true});await refresh();
  el('deletedList').querySelector('button').click();
  await until(()=>!el('deletedList').children.length,'restore inline');
  el('tree').querySelector('.tree-name').click();
  await until(()=>el('entriesTitle').textContent==='Записи' && el('rows').textContent.includes('Fixture trash'),'return to folder');
  await call('deleteEntry',{id,confirmed:true});await refresh();
}
{
  el('generalSettings').click();await until(()=>el('generalDialog').open,'open appearance');
  el('metalTab').click();
  el('fillTab').click();
  const savedShortcut=(await call('autofillSettings')).shortcut;
  try{
    el('recordShortcut').click();
    await call('testRecorderKey');
    await until(()=>el('recordShortcut').textContent==='⌃⌥⇧P','capture native key with non-Latin layout');
    if((await call('autofillSettings')).shortcut!=='ctrlOptionShiftP')throw Error('Native shortcut not registered');
    el('recordShortcut').click();await call('testRecorderKey',{escape:true});
    await until(()=>!el('recordShortcut').dataset.recording,'Escape cancels shortcut recording');
    if((await call('autofillSettings')).shortcut!=='ctrlOptionShiftP')throw Error('Cancellation changed saved shortcut');
    el('disableShortcut').click();await until(()=>el('recordShortcut').textContent==='Задать сочетание…','disable global shortcut');
  }finally{await call('autofillSettings',{shortcut:savedShortcut});}
  el('metalTab').click();
  const stored=await call('motionStyles');
  await until(()=>!el('motion-folder').disabled,'appearance loaded');
  for(const [group,value] of Object.entries(stored)){
    if(el('motion-'+group).value!==value)throw Error('saved appearance missing on startup');
  }
  const initialStyles={...metal.styles};
  for(const group of Object.keys(initialStyles)){
    const styleSelect=el('motion-'+group);
    await until(()=>!styleSelect.disabled,'load saved motion styles');
    for(const style of Object.keys(metal.options[group])){
      styleSelect.value=style;styleSelect.dispatchEvent(new Event('change'));
      el('try-'+group).click();
      if(metal.styles[group]!==style)throw Error('motion choice was not applied');
      await until(async()=>(await call('motionStyles'))[group]===style,'persist '+group+' '+style);
    }
  }
  for(const [group,style] of Object.entries(initialStyles)){
    const select=el('motion-'+group);select.value=style;select.dispatchEvent(new Event('change'));
  }
  await until(async()=>Object.entries(initialStyles).every(([g,v])=>metal.styles[g]===v) &&
    JSON.stringify(await call('motionStyles'),Object.keys(initialStyles).sort())===JSON.stringify(initialStyles,Object.keys(initialStyles).sort()),'restore original styles');
  el('generalClose').click();
}
if(benchCount>0){
  await call('mcpCreationMode',{enabled:true});
  const command=await call('mcpConnection');
  const token=command.match(/KEYKEEP_MCP_TOKEN='([A-Za-z0-9_-]+)'/)[1];
  const rpc=(name,args)=>call('testMcpPost',{token,rpc:{jsonrpc:'2.0',id:11,method:'tools/call',params:{name,arguments:args}}});
  if(!(await call('mcpStatus')).allowCreation)throw Error('missing session grant');
  const parent=(await rpc('create_folder',{name:'Latency fixture'})).result.structuredContent.id;
  const start=performance.now();
  for(let n=0;n<benchCount;n++){
    const response=await rpc('create_password_entry',{folderId:parent,title:'Demo '+n,username:'demo',password:'test-only'});
    if(!response.result?.structuredContent?.id)throw Error('benchmark write failed');
  }
  const writeTiming='PASS MCP '+benchCount+' sequential writes '+Math.round(performance.now()-start)+' ms';
  const readback=(await rpc('list_vault_structure',{})).result.structuredContent;
  if(readback.entries.filter(e=>e.folderId===parent).length!==benchCount)throw Error('benchmark count');
  const child=(await rpc('create_folder',{name:'Child',parentId:parent})).result.structuredContent.id;
  const id=(await rpc('create_password_entry',{title:'Nested',username:'demo',password:'test-only',folderId:child})).result.structuredContent.id;
  el('search').value='demo';await refresh();edit(await call('get',{id}));
  // Exercise the same selection path as two consecutive clicks in the list.
  const first=readback.entries.find(entry=>entry.folderId===parent).id;
  for(const target of [first,id]){
    metal.find('data-entry',target).click();
    await until(()=>current?.id===target && metal.find('data-entry',target)?.getAttribute('aria-current')==='true','selected entry');
    for(const animation of el('editor').getAnimations()){
      if(animation.effect.getKeyframes().some(frame=>frame.transform || frame.opacity==null))throw Error('card transition must only fade');
    }
  }
  const prefix='Latency fixture › Child';
  if(el('entryPath').textContent!==prefix || el('cardName').textContent!=='Nested')throw Error('nested entry path');
  el('title').value='Renamed';el('title').dispatchEvent(new Event('input'));
  if(el('entryPath').textContent!==prefix || el('cardName').textContent!=='Renamed')throw Error('edited entry path');
  const other=readback.entries.find(e=>e.folderId===parent).id;
  const menuFor=node=>node.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:20,clientY:30}));
  menuFor(metal.find('data-entry',other));
  if(el('contextDelete').hidden || el('contextRename').hidden || !el('folderCreateAction').hidden)throw Error('wrong entry actions');
  el('contextRename').click();el('vaultDisplayName').value='Renamed from list';el('renameVaultForm').requestSubmit();
  await until(()=>!el('vaultRename').open && metal.find('data-entry',other)?.title==='Renamed from list','rename other row');
  menuFor(metal.find('data-entry',other));el('contextDelete').click();
  await until(()=>el('confirmDeletion').open && el('deleteTitle').textContent.includes('Renamed from list'),'confirm target by name');
  el('acceptDelete').click();await until(()=>!metal.find('data-entry',other),'delete other row');
  if(current?.id!==id || el('title').value!=='Renamed' || el('editor').hidden)throw Error('lost open editor changes');
  el('showDeleted').click();await until(()=>el('deletedList').textContent.includes('Renamed from list'),'trash contains target');
  const removed=Array.from(el('deletedList').children).find(line=>line.textContent.includes('Renamed from list'));
  menuFor(removed);if(el('contextRestore').hidden || !el('contextDelete').hidden)throw Error('wrong trash actions');
  el('contextRestore').click();await until(()=>!el('deletedList').textContent.includes('Renamed from list'),'restore from menu');
  el('folders').querySelector('.level-back').click();await until(()=>el('entriesTitle').textContent==='Записи' && metal.find('data-entry',other),'restored row');
  edit(await call('get',{id}));
  el('generalSettings').click();await until(()=>el('generalDialog').open,'appearance settings');
  el('metalTab').click();
  if(el('metalPane').hidden || !el('mcpPane').hidden || !el('accountPane').hidden)throw Error('appearance pane');
  const select=el('metalIntensity'),original=await call('metalPreference');
  for(const level of ['off','minimal','extended','standard']){
    select.value=level;select.dispatchEvent(new Event('change'));
    if(await call('metalPreference')!==level)throw Error('persist motion mode');
    if(document.body.dataset.metal!==(matchMedia('(prefers-reduced-motion:reduce)').matches?'off':level))throw Error('motion level');
  }
  el('generalClose').click();
  el('revealPassword').click();
  if(el('password').type!=='text')throw Error('metal reveal');
  if(!matchMedia('(prefers-reduced-motion:reduce)').matches){
    const originalPassword=el('password').value;
    const inspect=value=>{
      el('password').value=value;showEntryPassword(true);
      const layer=document.querySelector('.password-reveal');
      if(layer?.textContent!==value || el('password').value!==value)throw Error('reveal value');
      return Number.parseFloat(layer.children[1].style.getPropertyValue('--delay'));
    };
    const short=inspect('👩‍💻é字');
    if(document.querySelector('.password-reveal').childElementCount!==3)throw Error('split grapheme');
    if(inspect('x'.repeat(80))>=short)throw Error('long reveal pacing');
    await until(()=>!document.querySelector('.password-reveal'),'reveal settles');
    inspect(originalPassword);
  }
  el('revealPassword').click();
  if(el('password').type!=='password' || document.querySelector('.password-reveal'))throw Error('instant conceal');
  const otp=appendField({name:'OTP',type:'oneTimePassword',value:'JBSWY3DPEHPK3PXP'});
  el('custom').open=true;
  otp.querySelector('.field-actions button:last-of-type').click();
  await until(()=>/^\d{6}$/.test(otp.querySelector('output').textContent),'OTP available');
  if(!otp.querySelector('.metal-expiry').textContent)throw Error('missing OTP expiration');
  el('lock').click();
  if(!document.body.classList.contains('metal-sealed') || getComputedStyle(el('vault')).visibility!=='hidden')throw Error('delayed lock');
  await until(()=>el('vault').hidden && !el('gate').hidden && !el('access').hidden,'lock finished');
  await until(()=>!document.querySelector('.metal-surface') &&
    !document.getAnimations().some(a=>a.playState==='running'),'idle motion');
  await call('metalPreference',{level:original});metal.apply(original);
  return writeTiming;
}
if(!el('editor').hidden || el('entriesEmpty').hidden)throw Error('empty workspace layout');
if(!el('workspaceBar').contains(el('search')) || !el('folders').contains(el('rows')))throw Error('missing toolbar search or sidebar entries');
async function pointer(target,right){
  await Promise.race([new Promise(resolve=>requestAnimationFrame(resolve)),new Promise(resolve=>setTimeout(resolve,150))]);
  await Promise.race([Promise.allSettled(document.getAnimations().map(animation=>animation.finished)),new Promise(resolve=>setTimeout(resolve,500))]);
  // A listing refresh may replace the entire tree while the layout settles.
  if(!target.isConnected){
    const id=target.closest('[data-folder]')?.dataset.folder;
    const replacement=Array.from(el('tree').children).find(line=>line.dataset.folder===id);
    if(replacement)target=target.matches('.tree-name')?replacement.querySelector('.tree-name'):replacement;
  }
  const rect=target.getBoundingClientRect();
  if(!rect.width || !rect.height)throw Error('Invisible pointer target '+target.className);
  if(domInput){
    if(right)target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));
    else target.click();
  }else await call('testPointer',{x:rect.left+rect.width/2,y:rect.top+rect.height/2,right});
}
async function chooseMenu(target,menu,command){
  await pointer(target,true);
  await until(()=>menu.matches(':popover-open'),'native secondary click opens '+menu.id);
  await new Promise(resolve=>setTimeout(resolve,600));
  if(!menu.matches(':popover-open'))throw Error('menu disappeared on release');
  const r=command.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
  if(!command.contains(hit))throw Error('Menu hit test '+command.id+' got '+hit?.id+' '+hit?.className);
  await pointer(command,false);
}
await chooseMenu(el('folders').querySelector('h2'),el('folderMenu'),el('folderCreateAction'));
await until(()=>el('folderCreateDialog').open,'native folder action');
el('folderName').value='Папка из меню';el('newFolder').requestSubmit();
await until(()=>!el('folderCreateDialog').open && el('folders').querySelector('h2 .tree-name')?.textContent==='Папка из меню','created folder');
const destination=folder;
await openFolderLevel('root',true);
{
  const treeText=el('tree').querySelector('[data-folder="'+destination+'"] .tree-name');
  const row=treeText.closest('[data-gesture]'),right=row.getBoundingClientRect().right-3;
  const wheel=deltaX=>row.dispatchEvent(new WheelEvent('wheel',{deltaX,clientX:right,bubbles:true,cancelable:true}));
  wheel(8);
  if(metal.duration() && !(parseFloat(row.style.translate)<0))throw Error('Missing swipe preview');
  wheel(18);
  if(!el('swipeActions').matches(':popover-open'))throw Error('Swipe actions did not open');
  hideSwipe();
  if(row.style.translate || el('swipeActions').matches(':popover-open'))throw Error('Swipe did not reset');
  if(getComputedStyle(treeText).webkitUserSelect!=='none')throw Error('list text selectable');
  if(getComputedStyle(el('title')).webkitUserSelect==='none')throw Error('editor selection disabled');
  const selection=window.getSelection(),range=document.createRange();
  range.selectNodeContents(treeText);selection.removeAllRanges();selection.addRange(range);
  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  if(!selection.isCollapsed)throw Error('list selection survived Escape');
}
if(el('tree').querySelector('[data-folder=root]'))throw Error('Unexpected empty root group');
await openFolderLevel('root');
await chooseMenu(el('tree').lastElementChild,el('folderMenu'),el('contextNewEntry'));
await until(()=>current?.folderId===destination && folder===destination,'create in right-clicked folder');
if(el('draftRow').hidden || !el('entriesEmpty').hidden)throw Error('draft missing');
el('cancelDraft').click();
await until(()=>!el('entriesEmpty').hidden,'draft cancelled');
await chooseMenu(el('entriesEmpty'),el('folderMenu'),el('contextNewEntry'));
await until(()=>current?.folderId===destination,'empty list context creation');
if(!el('entryFolderLabel').hidden || current.folderId!==destination)throw Error('folder must be inherited');

if(getComputedStyle(el('detail')).display==='none')throw Error('missing editor');
el('title').value='Тестовая запись';
if(el('editor').checkValidity())throw Error('empty credentials accepted');
if(formatLogin('8 999 123 45 67')!=='+7 (999) 123-45-67' || formatLogin('admin')!=='admin')throw Error('contact login format');
if(!el('websiteBlock').hidden || !el('noteBlock').hidden)throw Error('optional fields visible');
el('addNote').click();el('addWebsite').click();
el('note').value='Документация: www.example.test/help';el('note').dispatchEvent(new Event('input'));
if(el('openWebsite').hidden || entryWebsite()!=='https://www.example.test/help')throw Error('website from note');
el('website').value='javascript:alert(1)';el('website').dispatchEvent(new Event('input'));
if(!el('openWebsite').hidden)throw Error('unexpected website scheme');
el('website').value='example.test/path';
el('username').value=' USER@EXAMPLE.TEST ';
if(el('editor').checkValidity())throw Error('empty password accepted');
el('password').value='synthetic-only';
el('addField').click();
const field=el('customList').firstElementChild;
const [fieldName,fieldValue]=field.querySelectorAll('input');
fieldName.value='Тестовый TOTP';fieldValue.value='JBSWY3DPEHPK3PXP';
field.querySelector('.field-actions select').value='oneTimePassword';field.querySelector('.field-actions select').dispatchEvent(new Event('change'));
Array.from(field.querySelectorAll('button')).find(b=>b.textContent==='Показать код').click();
await until(()=>/^\d{6}$/.test(field.querySelector('output').textContent),'TOTP');

for(const [type,good,bad] of [['phone','+7 (999) 123-45-67','++123'],['website','https://example.test/path','javascript:alert(1)'],['email','dev+work@example.test','a@@b']]){
  const row=appendField({name:type,value:bad,type});
  const value=row.querySelectorAll('input')[1];
  value.dispatchEvent(new Event('blur'));
  await until(()=>row.querySelector('.field-error').textContent,'invalid '+type);
  if(value.checkValidity())throw Error('accepted invalid '+type);
  let refused=false;
  try{await call('save',{id:'',time:new Date().toISOString(),values:{title:'Rejected',username:'test',password:'test',customFields:[{name:type,type,value:bad}]}});}catch{refused=true;}
  if(!refused)throw Error('core accepted invalid '+type);
  value.value=good;value.dispatchEvent(new Event('input'));value.dispatchEvent(new Event('blur'));
  await until(()=>value.getAttribute('aria-invalid')==='false','valid '+type);
}
el('filesTab').click();el('revisionsTab').click();el('usageTab').click();
await until(()=>!el('entryUsage').hidden && el('entryUsage').textContent.includes('Пока нет использований'),'entry usage tab');
el('recordTab').click();
if(collectFields().length!==4 || el('title').value!=='Тестовая запись')throw Error('tab switch lost edits');
el('editor').requestSubmit();
await until(()=>el('rows').children.length===1,'save');
if((await call('get',{id:current.id})).folderId!==destination)throw Error('wrong saved folder');
for(const [id,secret] of [['password',true],['username',false]]){
  const field=el(id),status=field.parentElement.querySelector('[role=status]');
  if(!field.readOnly)throw Error('saved field starts in edit mode');
  await pointer(field,false);
  await until(()=>status.textContent.includes('Скопировано'),'inline copy confirmation');
  if(!status.querySelector('svg path'))throw Error('Missing copy checkmark');
  if(!await call('testCopiedFixture',{text:field.value,protected:secret}))throw Error('wrong clipboard value or protection');
  if(secret && field.type!=='password')throw Error('copy revealed secret');
  if(getComputedStyle(field).cursor!=='pointer' || getComputedStyle(field.parentElement,'::after').cursor!=='pointer')throw Error('missing system pointing hand');
  await pointer(el('editCard'),false);
  await until(()=>!field.readOnly,'card editor opens');
  if(getComputedStyle(field).cursor!=='text')throw Error('copy cursor while editing');
  await pointer(el('editCard'),false);
  await until(()=>field.readOnly,'card returns to reading mode');
  if(!field.readOnly)throw Error('copy mode not restored');
}
const movedEntry=current.id;
const sourceRow=el('rows').firstChild, rootLine=el('folders').querySelector('h2 .level-back');
const transfer=new DataTransfer();
sourceRow.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:transfer}));
rootLine.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:transfer}));
rootLine.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
await until(()=>!el('moveNotice').hidden && !el('rows').children.length,'drop in root');
if((await call('get',{id:movedEntry})).folderId!=='root')throw Error('entry move failed');
el('undoMove').click();await until(()=>el('moveNotice').hidden && el('rows').children.length===1,'undo entry move');
const nested=await call('addFolder',{name:'Вложенная',parent:destination});
await refresh();
const lineFor=id=>Array.from(el('tree').children).find(line=>line.dataset.folder===id);
if(!lineFor(nested) || el('tree').dataset.level!==destination)throw Error('missing child in branch');
lineFor(nested).querySelector('.tree-name').click();
await until(()=>el('tree').dataset.level===nested,'opened leaf folder');
const motionPreference=el('metalIntensity').value;
metal.apply('standard');
function checkLevelMotion(direction){
  const animations=el('tree').getAnimations();
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){
    if(animations.length)throw Error('folder motion ignores reduced motion');
    return;
  }
  const frames=animations.at(-1)?.effect.getKeyframes();
  if(!frames || Math.sign(new DOMMatrix(frames[0].transform).m41)!==direction || new DOMMatrix(frames.at(-1).transform).m41!==0)throw Error('incorrect folder navigation direction');
}
el('folders').querySelector('h2 .level-back').click();
await until(()=>el('tree').dataset.level===destination,'back to parent');
el('folders').querySelector('h2 .level-back').click();
await until(()=>el('tree').dataset.level==='root','back to root');
checkLevelMotion(-1);
lineFor(destination).querySelector('.tree-name').click();
await until(()=>lineFor(nested),'reopen branch');
checkLevelMotion(1);
metal.apply(motionPreference);
if(document.querySelector('.folder-outgoing'))throw Error('stale outgoing folders');
if(canMove({kind:'folder',id:destination,from:'root'},nested))throw Error('cyclic drop permitted');
await chooseMenu(lineFor(nested).querySelector('.tree-name'),el('folderMenu'),el('contextRename'));
await until(()=>lineFor(nested).querySelector('input'),'inline rename');
const inline=lineFor(nested).querySelector('input');inline.value='Новая ветка';inline.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
await until(()=>lineFor(nested).textContent.includes('Новая ветка'),'rename saved');
await chooseMenu(lineFor(nested).querySelector('.tree-name'),el('folderMenu'),el('contextMove'));
await until(()=>el('moveDialog').open,'move menu');
el('moveTo').value='root';el('moveForm').requestSubmit();
await until(()=>!el('moveDialog').open,'move dialog closed');
if((await call('folderInfo',{id:nested})).folder.parentId!=='root')throw Error('folder move');
el('undoMove').click();await until(()=>el('moveNotice').hidden,'undo folder');
if((await call('folderInfo',{id:nested})).folder.parentId!==destination)throw Error('folder undo failed');
let rejected=false;
try{await call('moveItem',{kind:'folder',id:destination,from:'root',to:nested});}catch{rejected=true;}
if(!rejected)throw Error('core accepted a cycle');
await chooseMenu(el('folders').querySelector('h2 .tree-name'),el('folderMenu'),el('contextDelete'));
await until(()=>el('confirmDeletion').open,'subtree deletion prompt');
if(!el('deleteDescription').textContent.includes('Подпапок: 1 · Записей: 1'))throw Error('incorrect subtree counts');
el('cancelDelete').click();
el('lock').click();
await until(()=>el('enter').textContent==='Открыть' && !el('gate').hidden,'lock');
el('pin').value='7';el('enter').click();
await expectFolderHome();
el('search').value='тестовая';el('search').dispatchEvent(new Event('input'));
await until(()=>el('rows').firstChild,'search from folder home');
el('rows').firstChild.click();
await until(()=>el('password').value==='synthetic-only','reopen');
if(el('username').value!=='user@example.test' || el('website').value!=='https://example.test/path')throw Error('persisted contact format');
if(el('password').type!=='password') throw Error('visible password');
if(collectFields().map(f=>f.type).join(',')!=='oneTimePassword,phone,website,email')throw Error('TOTP type lost');
el('note').value='Изменение для истории';el('editor').requestSubmit();
await until(()=>current.note==='Изменение для истории','history');
el('revisionsTab').click();const past=el('revisions').firstElementChild;past.open=true;
await until(()=>past.querySelector('button'),'history masked');
if(past.textContent.includes('synthetic-only'))throw Error('history leaked password');
Array.from(past.querySelectorAll('button')).find(b=>b.textContent==='Показать').click();
await until(()=>past.textContent.includes('synthetic-only'),'history reveal');
const revisionCount=current.history.length;
Array.from(past.querySelectorAll('button')).find(b=>b.textContent==='Восстановить эту версию').click();
await until(()=>current.history.length===revisionCount+1 && current.note!=='Изменение для истории','restore snapshot as new revision');
const undoRevision=el('revisions').firstElementChild;undoRevision.open=true;
await until(()=>undoRevision.querySelector('button'),'undo restore is available');
Array.from(undoRevision.querySelectorAll('button')).find(b=>b.textContent==='Восстановить эту версию').click();
await until(()=>current.note==='Изменение для истории' && current.history.length===revisionCount+2,'restore restored revision');
const original=await call('get',{id:current.id});
el('deleteEntry').click();el('acceptDelete').click();
await until(()=>!el('undoNotice').hidden && !el('rows').children.length,'deletion');
el('undoDelete').click();
await until(()=>el('undoNotice').hidden && el('rows').children.length===1,'undo deletion');
if(JSON.stringify(original)!==JSON.stringify(await call('get',{id:original.id})))throw Error('undo changed entry or history');

el('settings').click();
await until(()=>vaultSettingsVisible() && !el('vaultCloudSettings').hidden,'settings');
el('oldPin').value='wrong-pin';el('newPin').value=el('confirmPin').value='42';el('newPin').dispatchEvent(new Event('input'));
if(el('changePinHint').hidden || !el('change').checkValidity())throw Error('short PIN change blocked');
el('change').requestSubmit();
await until(()=>el('settingsMessage').textContent==='Неверный текущий PIN','wrong current PIN');
el('oldPin').value='7';el('change').requestSubmit();
await until(()=>el('settingsMessage').textContent==='PIN изменён','change PIN');
el('generalClose').click();el('lock').click();
await until(()=>!el('gate').hidden && el('enter').textContent==='Открыть','lock after change');
el('pin').value='7';el('enter').click();
for(let i=0;i<200 && !el('message').textContent;i++)await new Promise(r=>setTimeout(r,50));
if(el('gate').hidden || !el('message').textContent)throw Error('old PIN accepted');
el('pin').value='42';el('enter').click();
await expectFolderHome();
if(getComputedStyle(el('lock')).fontWeight!=='400')throw Error('button weight');
el('generalSettings').click();el('mcpTab').click();
await until(()=>el('generalDialog').open && el('mcpState').textContent==='Запущен' && !el('mcpControls').hidden,'MCP automatically started');
const command=await call('mcpConnection');
const token=command.match(/KEYKEEP_MCP_TOKEN='([A-Za-z0-9_-]+)'/)[1];
const rpc=(name,args)=>call('testMcpPost',{token,rpc:{jsonrpc:'2.0',id:11,method:'tools/call',params:{name,arguments:args}}});
await call('testMcpPost',{token,rpc:{jsonrpc:'2.0',id:1,method:'initialize',params:{clientInfo:{name:'Codex fixture'}}}});
const liveTools=await call('testMcpPost',{token,rpc:{jsonrpc:'2.0',id:2,method:'tools/list'}});
if(JSON.stringify(liveTools.result.tools.map(tool=>tool.name))!==JSON.stringify(catalogNames))throw Error('catalog differs from MCP');
const metadata=await rpc('list_vault_structure',{});
const entry=metadata.result.structuredContent.entries[0];
if(!entry || JSON.stringify(entry).includes('synthetic-only'))throw Error('MCP metadata');
for(const allow of [false,true]){
  const task=rpc('get_password_entry',{id:entry.id});
  await until(()=>el('mcpApproval').open && el('mcpDetails').textContent.includes(entry.title),'MCP approval');
  el(allow?'mcpAllow':'mcpDeny').click();
  const reply=await task;
  if(allow?reply.result?.structuredContent?.password!=='synthetic-only':!reply.error)throw Error('MCP decision');
  await until(()=>!el('mcpApproval').open,'MCP decision closed');
}
await until(()=>el('mcpCount').textContent==='5' && el('mcpClient').textContent==='Codex fixture','live request counter and client');
el('mcpToggle').click();await until(()=>el('mcpControls').hidden,'MCP stop');
if(el('mcpCopy').disabled || !el('mcpCopy').getClientRects().length)throw Error('copy hidden while stopped');
el('mcpCopy').click();await until(()=>el('mcpFeedback').textContent.includes('скопирована'),'copy action');
if(!await call('testCopiedConnection') || (await call('mcpStatus')).running)throw Error('copy without starting server');
el('generalClose').click();
if(el('toggleCatalog').getAttribute('aria-expanded')!=='false')throw Error('drawer did not collapse');
el('toggleCatalog').click();
await until(()=>!el('vaultCatalog').inert && el('catalogRows').textContent.includes('Основное'),'drawer while unlocked');
const context=target=>target.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:50,clientY:110,button:2}));
context(el('vaultCatalog'));
if(el('menuCreate').hidden || !el('menuDelete').hidden)throw Error('background menu');
el('menuCreate').click();el('createBlank').click();
await until(()=>!catalogBusy && el('activeVaultName').textContent==='Проверка' && el('enter').textContent==='Создать хранилище','new profile');
const secondFile=el('vaultPath').textContent;
if(!secondFile.endsWith('/Downloads/Проверка.kdbx'))throw Error('missing vault path');

el('pin').value=el('repeat').value='separate-pin';el('enter').click();
await until(()=>!el('vault').hidden && el('entryFolder').options.length && el('vaultCatalog').inert,'second opened');
if(el('rows').children.length || (await call('diskStatus')).enabled)throw Error('vault isolation');
const choose=name=>{
  if(el('toggleCatalog').getAttribute('aria-expanded')==='false')el('toggleCatalog').click();
  Array.from(el('catalogRows').querySelectorAll('button')).find(b=>b.textContent===name).click();
};
await until(()=>!diskBusy && !catalogBusy,'finished active account callbacks');
choose('Основное');
await until(()=>!el('vault').hidden && el('activeVaultName').textContent==='Основное' && !catalogBusy,'first still open');
if(el('vaultPath').textContent===secondFile)throw Error('stale vault path');

await expectFolderHome();await openFolderLevel(destination);
el('rows').firstChild.click();await until(()=>!el('editor').hidden && current && current.id,'edit original');
el('note').value='Черновик рабочей заметки';
choose('Проверка');
await until(()=>!catalogBusy && el('vaultPath').textContent===secondFile && !el('vault').hidden && !el('rows').children.length,'remembered second');
choose('Основное');
await until(()=>!catalogBusy && !el('vault').hidden && el('rows').children.length===1,'remembered original');
if(el('editor').hidden || el('note').value!=='Черновик рабочей заметки')throw Error('lost draft on switch');
el('lock').click();await until(()=>!el('gate').hidden && !el('vaultCatalog').inert,'lock current');
choose('Проверка');
await until(()=>!catalogBusy && el('vaultPath').textContent===secondFile && !el('vault').hidden,'second stays open');
el('lockAll').click();await until(()=>!el('gate').hidden && !el('vaultCatalog').inert,'lock all');
choose('Проверка');
await until(()=>!catalogBusy && !el('gate').hidden && el('vaultPath').textContent===secondFile,'lock forgot second');
choose('Основное');
await until(()=>!catalogBusy && el('activeVaultName').textContent==='Основное','choose remaining vault');
const trashSecond=()=>el('catalogRows').querySelector('[aria-label="Удалить хранилище «Проверка»"]').click();
trashSecond();
if(!el('vaultRemoveMenu').matches(':popover-open') || contextTrigger?.closest('.vault-row')?.firstChild.title!==secondFile)throw Error('wrong delete target');
document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
if(el('vaultRemoveMenu').matches(':popover-open') || el('catalogRows').children.length!==2)throw Error('delete cancellation');
const secondRow=()=>Array.from(el('catalogRows').children).find(row=>row.querySelector('button').title===secondFile);
await chooseMenu(secondRow().firstChild,el('catalogMenu'),el('menuRename'));
await until(()=>el('vaultRename').open,'native rename action');
el('vaultDisplayName').value='Рабочее';el('renameVaultForm').requestSubmit();
await until(()=>secondRow()?.textContent==='Рабочее' && !el('vaultRename').open,'rename inactive vault');
if(el('activeVaultName').textContent!=='Основное')throw Error('rename switched vault');
context(secondRow());el('menuDelete').click();
if(contextTrigger?.closest('.vault-row')?.firstChild.title!==secondFile || !el('vaultRemoveMenu').getAttribute('aria-label').includes('Рабочее'))throw Error('renamed delete target');
el('trashConfirm').click();
await until(()=>!catalogBusy && el('catalogRows').children.length===1 && !el('vaultRemoveMenu').matches(':popover-open'),'delete without old PIN');
el('pin').value='42';el('enter').click();
await expectFolderHome();
el('settings').click();await until(()=>vaultSettingsVisible(),'erase settings');
el('eraseVault').click();await until(()=>el('eraseDialog').open,'erase prompt');
el('cancelErase').click();await until(()=>!el('eraseDialog').open,'erase cancelled');
if(!(await call('status')).exists)throw Error('cancel erased vault');
el('eraseVault').click();el('erasePin').value='wrong';el('eraseForm').requestSubmit();
await until(()=>el('eraseMessage').textContent==='Неверный текущий PIN','erase wrong PIN');
if(!(await call('status')).exists)throw Error('wrong PIN erased vault');
el('erasePin').value='42';el('eraseForm').requestSubmit();
await until(()=>!el('gate').hidden && el('enter').textContent==='Создать хранилище','erase complete');
el('pin').value=el('repeat').value='after-erase';el('enter').click();
await until(()=>!el('vault').hidden && el('entryFolder').options.length,'create after erase');
if(el('rows').children.length)throw Error('old entry survived');
if(domInput){
  await until(()=>el('vaultCatalog').inert && !el('vaultLocation').hidden && Boolean(el('vaultPath').textContent),'drawer and file path state');
}else{
  await until(()=>el('vaultCatalog').getBoundingClientRect().right<=1 && el('vaultLocation').getBoundingClientRect().bottom<=innerHeight+1,'drawer collapsed and file path visible');
}
if(checkFinder){
  if(el('revealVaultFile').getBoundingClientRect().width<1)throw Error('Finder link not visible');
  el('revealVaultFile').click();
  await new Promise(resolve=>setTimeout(resolve,2500));
  if(el('message').textContent)throw Error('Finder action failed');
}
el('toggleCatalog').click();
el('catalogRows').querySelector('.vault-trash').click();
el('trashConfirm').click();
await until(()=>!catalogBusy && !el('emptyCreate').hidden && !el('catalogRows').children.length,'trash last vault');
if(!el('access').hidden || !el('vaultLocation').hidden || el('workspaceTitle').textContent)throw Error('stale UI after trash');
el('catalogRecover').click();
await until(()=>el('recoveryDialog').open,'recovery list');
el('recoveryList').querySelector('[aria-label="Восстановить «Основное»"]').click();
await until(()=>!catalogBusy && el('activeVaultName').textContent==='Основное' && el('enter').textContent==='Открыть','restored vault');
el('pin').value='after-erase';el('enter').click();
await until(()=>!el('vault').hidden,'unlock restored file');
return 'PASS WKWebView: empty state, create, trash last vault, recovery and PIN unlock';
