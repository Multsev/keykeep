'use strict';
const addressSchemes=['https','http','ssh','sftp'];
function addressScheme(text){
  return text.trim().match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1].toLowerCase();
}
function protocolPicker(input){
  const select=document.createElement('select');
  select.className='protocol-picker';select.setAttribute('aria-label','Протокол подключения');
  for(const scheme of addressSchemes)select.add(new Option(scheme.toUpperCase(),scheme));
  const sync=()=>{select.value=addressScheme(input.value) || 'https';};
  sync();input.addEventListener('input',sync);
  select.onchange=()=>{
    input.value=select.value+'://'+input.value.replace(/^[a-z][a-z0-9+.-]*:\/\//i,'');
    input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
  };
  input.before(select);
  return select;
}
function installConnectionFields(){
  el('websiteBlock').querySelector('label').textContent='Адрес';
  el('addWebsite').textContent='Добавить адрес';
  const field=el('website'),select=protocolPicker(field);
  field.addEventListener('input',()=>{
    const raw=field.value.trim();
    field.setCustomValidity(addressScheme(raw) && !validConnection(raw)?'Проверьте адрес подключения':'');
    updateConnectionRequirements();
  });
  el('websiteBlock').querySelector('label').after(select);
  const add=actionButton('Ещё адрес',()=>{
    const row=appendField({name:'Адрес подключения',type:'text',value:'ssh://'});
    el('custom').open=true;row.querySelector('.copy-field input').focus();
  });
  add.id='addConnection';el('optionalActions').append(add);
}
function installExtraConnection(row,name,input,type){
  const picker=protocolPicker(input),open=actionButton('↗',()=>launchConnection(input.value));
  picker.classList.add('extra-protocol');open.title='Открыть подключение справа';
  open.setAttribute('aria-label',open.title);
  const line=input.closest('.field-line');line.prepend(picker);line.append(open);
  function sync(){
    const applies=type.value==='text' && (name.value==='Адрес подключения' || addressSchemes.includes(addressScheme(input.value)));
    picker.hidden=!applies;open.hidden=!applies || !validConnection(input.value);
    if(applies)input.setCustomValidity(validConnection(input.value)?'':'Проверьте адрес подключения');
    else if(input.validationMessage==='Проверьте адрес подключения')input.setCustomValidity('');

  }
  for(const control of [name,input,type])control.addEventListener('input',sync);
  sync();
}
function validConnection(raw){
  try{
    const url=new URL(raw);
    return addressSchemes.includes(url.protocol.slice(0,-1)) && !!url.hostname && !url.password &&
      (['https:','http:'].includes(url.protocol)?!url.username:(!url.search && !url.hash && ['','/'].includes(url.pathname)));
  }catch{return false;}
}
async function launchConnection(raw){
  if(!current?.id || !validConnection(raw))throw Error('Укажите адрес и сохраните запись');
  const record=current;autoSaveEntry();await pendingSaves.get(record);
  if(current!==record)return;
  await call('openConnection',{id:record.id,url:raw});
}

function updateConnectionRequirements(){
  const remote=['ssh','sftp'].includes(addressScheme(el('website').value));
  for(const key of ['username','password'])
    el(key).required=!remote && (!current?.id || Boolean(current[key]));
}
