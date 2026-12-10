'use strict';
function actionButton(title, run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = title;
  button.onclick = async () => {
    try { await run(button); }
    catch (error) { el('message').textContent = error.message; }
  };
  return button;
}

function formatLogin(source) {
  const value=source.trim();
  if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))return value.toLowerCase();
  if(!/^[+\d()\s-]+$/.test(value))return value;
  const digits=value.replace(/\D/g,'');
  const local=/^[78]\d{10}$/.test(digits)?digits.slice(1):digits;
  return /^\d{10}$/.test(local)?'+7 ('+local.slice(0,3)+') '+local.slice(3,6)+'-'+local.slice(6,8)+'-'+local.slice(8):value;
}
function formatWebsite(source) {
  const value=source.trim();
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#][^\s]*)?$/i.test(value)?'https://'+value:value;
}
function entryWebsite() {
  const noteLink=el('note').value.match(/(?:https?:\/\/|www\.)(?:[a-z0-9-]+\.)+[a-z]{2,}[^\s<]*/i);
  const value=formatWebsite(el('website').value.trim() || (noteLink?noteLink[0]:''));
  try {
    const url=new URL(value);
    return ['http:','https:'].includes(url.protocol) && !url.username && !url.password?url.href:'';
  } catch {return '';}
}
function updateSiteButton() {
  const raw=el('website').value.trim();
  const address=!window.KeyKeep && validConnection(raw)?raw:entryWebsite();
  const picker=el('websiteBlock').querySelector('.protocol-picker');
  if(picker)picker.value=addressScheme(raw) || 'https';
  el('openWebsite').hidden=!address;
  el('openWebsite').title=address;
}

const usageRequests=new WeakMap();
async function loadUsage(node,id){
  const request=Symbol();usageRequests.set(node,request);node.replaceChildren();
  if(el('vault').hidden){node.textContent='Откройте хранилище, чтобы посмотреть журнал';return;}
  if(id===''){node.textContent='Пока нет использований';return;}
  try{
    const rows=await call('usageHistory',id?{id}:{});
    if(usageRequests.get(node)!==request || el('vault').hidden || (id && current?.id!==id))return;
    for(const row of rows){
      const line=document.createElement('div');line.className='usage-event';
      const resource=document.createElement('strong'),detail=document.createElement('small');
      resource.textContent=row.kind==='website'?row.resource:row.application;
      const time=new Date(row.time).toLocaleString('ru-RU');
      const field=row.field==='otp'?'Одноразовый код':row.field==='password'?'Пароль':'Логин';
      detail.textContent=[id?'':row.title,field,row.kind==='website'?row.application:row.resource,time].filter(Boolean).join(' · ');
      line.append(resource,detail);node.append(line);
    }
    if(!rows.length)node.textContent='Пока нет использований';
  }catch(error){if(usageRequests.get(node)===request)node.textContent=error.message;}
}
function refreshVisibleUsage(){
  if(!el('editor').hidden && !el('entryUsage').hidden)loadUsage(el('entryUsage'),current?.id||'');
  if(el('generalDialog').open && !el('usagePane').hidden)loadUsage(el('vaultUsage'));
}
function clearUsage(){
  for(const id of ['entryUsage','vaultUsage']){const node=el(id);usageRequests.delete(node);node.replaceChildren();}
}
function selectEntryTab(tab){
  for(const button of document.querySelectorAll('.entry-tabs [role=tab]')){
    const selected=button===tab;
    button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;
    el(button.getAttribute('aria-controls')).hidden=!selected;
  }
  if(window.KeyKeep)el('detail').scrollTop=0;
  if(tab.id==='usageTab')refreshVisibleUsage();
}
function installEntryTabs(){
  const tabs=Array.from(document.querySelectorAll('.entry-tabs [role=tab]'));
  tabs.forEach((tab,index)=>{
    tab.onclick=()=>selectEntryTab(tab);
    tab.onkeydown=e=>{
      const next={ArrowLeft:(index+tabs.length-1)%tabs.length,ArrowRight:(index+1)%tabs.length,Home:0,End:tabs.length-1}[e.key];
      if(next===undefined)return;
      e.preventDefault();tabs[next].click();tabs[next].focus();
    };
  });
  el('editor').addEventListener('invalid',event=>{
    if(el('recordPanel').contains(event.target)){
      selectEntryTab(el('recordTab'));
      if(el('custom').contains(event.target))el('custom').open=true;
    }
  },true);
}
function secretField(kind){return kind==='protected' || kind==='oneTimePassword';}
function clearEntryExtras() {
  for (const id of ['customList', 'revisions','attachmentList']) setChildren(el(id));
  el('custom').open=false;
  showEntryPassword(false);
}

const copyControls=new WeakMap();
function setCopyMode(field,saved){
  const ui=copyControls.get(field);
  if(!ui)return;
  ui.saved=saved;
  ui.serial++;
  clearTimeout(ui.timer);
  ui.status.textContent='';
  field.readOnly=saved;
  field.title=field.readOnly?'Нажмите, чтобы скопировать':'';
}
function bindCopyField(field,label,isProtected,editButton){
  const wrap=document.createElement('span');
  wrap.className='copy-field';
  field.before(wrap);wrap.append(field);
  const status=document.createElement('span');
  status.className='copy-status';status.setAttribute('role','status');wrap.append(status);
  editButton?.remove();
  const ui={status,serial:0,saved:false,timer:null};
  copyControls.set(field,ui);
  async function copy(){
    if(!field.readOnly || !field.value)return;
    const serial=++ui.serial;
    try{
      await call('copyField',{text:field.value,protected:isProtected()});
      if(serial!==ui.serial || !field.isConnected || el('editor').hidden || el('vault').hidden)return;
      clearTimeout(ui.timer);
      metal.copyFeedback(status);
      ui.timer=setTimeout(()=>{status.textContent='';},1100);
    }catch(error){if(serial===ui.serial)el('message').textContent=error.message;}
  }
  wrap.addEventListener('click',copy);
  field.addEventListener('keydown',event=>{
    if(field.readOnly && ['Enter',' '].includes(event.key)){
      event.preventDefault();if(!event.repeat)copy();
    }
  });
}

function appendField(field,saved=false) {
  const row = document.createElement('fieldset');
  const name = document.createElement('input');
  name.placeholder = 'Название поля';
  name.setAttribute('aria-label',name.placeholder);
  name.value = field.name;
  name.required = true;
  const value = document.createElement('input');
  value.setAttribute('aria-label','Значение поля');
  value.autocomplete = 'off';
  value.value = field.value;
  const type = document.createElement('select');
  type.setAttribute('aria-label','Тип поля');
  for (const [kind,label] of [['text','Текст'],['phone','Телефон'],['website','Сайт'],['email','Email'],['protected','Защищённое'],['oneTimePassword','Код TOTP']]) {
    type.add(new Option(label,kind));
  }
  type.value = field.type;
  const code = document.createElement('output');
  const expires=document.createElement('small');expires.className='metal-expiry';
  const show = actionButton('Показать код',async () => {
    const result = await call('totp',{secret:value.value});
    if(!row.isConnected || el('vault').hidden || document.body.classList.contains('metal-sealed'))return;
    code.textContent = result.code;
    expires.textContent='до '+new Date(result.validUntil*1000).toLocaleTimeString('ru-RU');
    const generation = String(result.validUntil);
    code.dataset.generation = generation;
    setTimeout(() => { if(code.dataset.generation===generation){code.textContent='';expires.textContent='';} },Math.max(0,result.validUntil*1000-Date.now()));
  });
  const controls = document.createElement('div');
  controls.className='field-actions';
  controls.append(type,actionButton('Удалить поле',()=>{row.remove();autoSaveEntry();}),show,code,expires);
  const hint=document.createElement('small');hint.className='field-error';hint.setAttribute('role','status');
  let revision=0;
  async function validate(){
    const request=++revision;
    if(!['phone','website','email'].includes(type.value))return;
    try{
      const error=await call('validateField',{field:{name:name.value,value:value.value,type:type.value}});
      if(request!==revision || !row.isConnected)return;
      hint.textContent=error || '';value.setCustomValidity(error || '');
      value.setAttribute('aria-invalid',String(Boolean(error)));
    }catch(error){if(request===revision && row.isConnected)hint.textContent=error.message;}
  }
  function clearHint(){
    revision++;hint.textContent='';value.setCustomValidity('');value.removeAttribute('aria-invalid');
  }
  function syncType() {
    clearHint();value.type=secretField(type.value)?'password':type.value==='text' && name.value==='Действует до'?'date':'text';
    value.inputMode=({phone:'tel',website:'url',email:'email'})[type.value] || 'text';
    value.placeholder=({phone:'+7 (999) 123-45-67',website:'https://example.com',email:'name@example.com'})[type.value] || '';
    show.hidden=type.value!=='oneTimePassword';
    code.textContent='';expires.textContent='';
  }
  type.onchange=()=>{syncType();if(value.value)validate();};
  value.onblur=validate;
  value.oninput=()=>{clearHint();code.textContent='';expires.textContent='';};
  syncType();
  row.append(name,value,hint,controls);
  {
    const line=document.createElement('div');line.className='field-line';
    value.before(line);line.append(value);
    bindCopyField(value,name.value || 'Значение поля',()=>secretField(type.value));
    setCopyMode(value,saved);
    if(!window.KeyKeep)installExtraConnection(row,name,value,type);
  }
  el('customList').append(row);return row;
}

function collectFields() {
  return Array.from(el('customList').children,row=>{
    const [name,value] = row.querySelectorAll('input');
    return {name:name.value,value:value.value,type:row.querySelector('.field-actions select').value};
  });
}

function previewMobileFile(name,file){
  const dialog=el('attachmentPreview');
  const body=dialog.querySelector('form > div');
  dialog.querySelector('h2').textContent=name;
  const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));
  const ext=name.split('.').pop().toLowerCase();
  const mime={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'}[ext];
  let url;
  if(typeof mime==='string'){
    const image=new Image();url=URL.createObjectURL(new Blob([bytes],{type:mime}));
    image.alt=name;image.src=url;body.replaceChildren(image);
  }else if(['txt','md','log','csv','json','xml','yaml','yml'].includes(ext)){
    const text=document.createElement('pre');text.textContent=new TextDecoder().decode(bytes.subarray(0,65536));
    body.replaceChildren(text);
    if(bytes.length>65536)body.append('Показаны первые 64 КБ');
  }else body.textContent='Размер файла: '+bytes.length+' Б. Для открытия в другом приложении выберите «Сохранить как…».';
  dialog.addEventListener('close',()=>{if(url)URL.revokeObjectURL(url);body.replaceChildren();},{once:true});
  dialog.showModal();
}
function attachmentRows(files,remove,index){
  return Object.entries(files).map(([name,file])=>{
    const row=document.createElement('div');
    const label=document.createElement('span');label.textContent=name;
    row.className='field-actions';row.append(label);
    if(window.KeyKeep){
      row.append(actionButton('Посмотреть',()=>previewMobileFile(name,file)));
      if(remove)row.append(actionButton('Убрать',()=>{remove(name);mobileEditing(true);}));
      row.append(actionButton('Сохранить как…',()=>call('chooseAttachment',{id:current.id,updatedAt:current.updatedAt,name,index,export:true})));
    }else{
      row.append(actionButton('Сохранить как…',()=>call('exportAttachment',{id:current.id,name,index,digest:file.digest,token:file.token})));
      if(remove)row.append(actionButton('Убрать',()=>remove(name)));
    }
    return row;
  });
}
function renderAttachments(item){
  const files=new Map(Object.entries(item.attachments||{}));
  for(const [name,file] of Object.entries(item.attachmentChanges||{})){
    if(file===null)files.delete(name);else files.set(name,file);
  }
  el('attachmentCount').textContent=String(files.size);
  el('attachFile').hidden=Boolean(window.KeyKeep && !item.id);
  const rows=attachmentRows(Object.fromEntries(files),name=>{
    item.attachmentChanges={...item.attachmentChanges,[name]:null};renderAttachments(item);autoSaveEntry();
  });
  setChildren(el('attachmentList'),...(rows.length?rows:[document.createTextNode('Нет вложений')]));
}
async function attachFile(){
  if(window.KeyKeep){
    if(entryModified())throw Error('Сохраните изменения перед добавлением файла');
    return call('chooseAttachment',{id:current.id,updatedAt:current.updatedAt});
  }
  const item=current,file=await call('pickAttachment');
  if(!file || !item || current!==item || el('vault').hidden)return;
  const existing=Object.hasOwn(item.attachmentChanges||{},file.name)?item.attachmentChanges[file.name]:Object.getOwnPropertyDescriptor(item.attachments||{},file.name)?.value;
  if(existing)throw Error('Файл с таким именем уже есть. Сначала уберите его.');
  item.attachmentChanges={...item.attachmentChanges,[file.name]:{...file,protected:true}};
  renderAttachments(item);autoSaveEntry();
}

function renderRevision(revision,item,index) {
  const panel=document.createElement('details');
  const summary=document.createElement('summary');
  const date=new Date(revision.changedAt);
  summary.textContent='Версия '+(index+1)+' · '+(Number.isNaN(date.valueOf())?revision.changedAt:date.toLocaleString('ru-RU'));
  panel.append(summary);
  panel.ontoggle=()=>{
    while(panel.children.length>1)panel.lastChild.remove();
    if(!panel.open)return;
    if(revision.unreadable){panel.append(document.createTextNode('Не удалось прочитать версию'));return;}
    let values;
    try {values=revision.values?JSON.parse(revision.values):{password:revision.password};}
    catch {panel.append(document.createTextNode('Не удалось прочитать версию'));return;}
    function add(label,value,secret) {
      if(!value)return;
      const line=document.createElement('p');
      line.append(document.createTextNode(label+' '));
      const output=document.createElement('span');
      output.textContent=secret?'••••••':value;
      line.append(output);
      if(secret)line.append(actionButton('Показать',button=>{
        const reveal=button.textContent==='Показать';
        output.textContent=reveal?value:'••••••';button.textContent=reveal?'Скрыть':'Показать';
      }));
      panel.append(line);
    }
    const diffs=[];
    function difference(label,before,after,secret=false){
      if(before===after)return;
      diffs.push(label);
      if(secret){
        add(label+' · версия',before || 'Пусто',true);
        add(label+' · сейчас',after || 'Пусто',true);
      }else add(label,(before || 'Пусто')+' → '+(after || 'Пусто'),false);
    }
    for(const [key,label] of [['title','Название'],['username','Логин'],['password','Пароль'],['website','Сайт'],['note','Заметки']]){
      if(revision.values || key==='password')difference(label,values[key]||'',item[key]||'',key==='password');
    }
    if(revision.values){
      const folderName=id=>Array.from(el('entryFolder').options).find(o=>o.value===id)?.textContent.trim() || id;
      difference('Папка',folderName(values.folderId),folderName(item.folderId));
      const then=values.customFields||[],now=item.customFields||[];
      for(let i=0;i<Math.max(then.length,now.length);i++){
        const a=then[i],b=now[i],label=b?.name||a?.name||'Дополнительное поле';
        difference('Название поля',a?.name,b?.name);
        difference(label+' · тип',a?.type,b?.type);
        difference(label,a?.value,b?.value,secretField(a?.type)||secretField(b?.type));
      }
      const oldFiles=values.attachments||{},newFiles=item.attachments||{};
      for(const name of new Set([...Object.keys(oldFiles),...Object.keys(newFiles)])){
        const a=oldFiles[name],b=newFiles[name];
        if((a?.digest??a?.data)!==(b?.digest??b?.data) || a?.protected!==b?.protected){
          diffs.push(name);add('Вложение',name+' · '+(!a?'добавлено':!b?'удалено':'изменено'),false);
        }
      }
    }
    if(diffs.length){
      const caption=document.createElement('p');caption.textContent='Отличия от текущей записи';summary.after(caption);
      panel.append(actionButton(revision.values?'Восстановить эту версию':'Восстановить пароль',async()=>{
        if(current!==item)return;
        await pendingSaves.get(item);
        if(current!==item || entryModified())throw Error('Сначала завершите редактирование записи');
        await call('restoreRevision',{id:item.id,index,revision,expectedUpdated:item.updatedAt,time:new Date().toISOString()});
        if(current!==item)return;
        const restored=await call('get',{id:item.id});
        if(current===item){edit(restored);selectEntryTab(el('revisionsTab'));await refresh();}
      }));
    }else panel.append(document.createTextNode('Совпадает с текущей записью'));
    const caption=document.createElement('p');caption.textContent=revision.values?'Поля этой версии':'Пароль этой версии';panel.append(caption);
    for(const [key,label] of [['title','Название'],['username','Логин'],['password','Пароль'],['website','Сайт'],['note','Заметки']])add(label,values[key],key==='password');
    const parent=Array.from(el('entryFolder').options).find(o=>o.value===values.folderId);
    if(parent)add('Папка',parent.textContent.trim(),false);
    panel.append(...attachmentRows(values.attachments||{},null,index));
    for(const field of values.customFields||[])add(field.name,field.value,secretField(field.type));
  };
  return panel;
}

function renderEntryExtras(item) {
  clearEntryExtras();
  for(const field of item.customFields)appendField(field,Boolean(item.id));
  el('custom').open=item.customFields.length>0;
  renderAttachments(item);renderHistory(item);
}
function renderHistory(item){
  const history=item.history||[];
  el('revisionCount').textContent=String(history.length);
  setChildren(el('revisions'), ...(history.length?history.map((revision,index)=>renderRevision(revision,item,index)).reverse():[document.createTextNode('Пока нет изменений')]));
}

let revealTimer;
function finishPasswordReveal(){
  clearTimeout(revealTimer);
  el('password').parentElement.querySelector('.password-reveal')?.remove();
}
function showEntryPassword(shown){
  const field=el('password');
  finishPasswordReveal();
  field.type=shown?'text':'password';
  setPasswordLabel(shown);
  if(!shown || !field.value || window.KeyKeep || document.body.dataset.metal==='off' ||
     matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const layer=document.createElement('span');
  layer.className='password-reveal';layer.setAttribute('aria-hidden','true');
  // Bound temporary glyphs to the visible line even for very long imported secrets.
  const limit=Math.max(32,field.clientWidth);
  const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(field.value);
  for(const {segment} of segments){
    const glyph=document.createElement('span');
    glyph.textContent=segment;layer.append(glyph);
    if(layer.childElementCount>=limit)break;
  }
  const count=layer.childElementCount;
  const step=Math.min(52,480/Math.max(1,count-1));
  Array.from(layer.children).forEach((glyph,index)=>glyph.style.setProperty('--delay',index*step+'ms'));
  field.after(layer);field.scrollLeft=0;
  revealTimer=setTimeout(finishPasswordReveal,(count-1)*step+180);
}

function setPasswordLabel(shown){
  const label=shown?'Скрыть пароль':'Показать пароль',button=el('revealPassword');
  if(button.classList.contains('card-icon')){button.title=label;button.setAttribute('aria-label',label);button.setAttribute('aria-pressed',String(shown));}
  else button.textContent=label;
}
