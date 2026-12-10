'use strict';
let folderIndex=new Map(), dragItem=null,moveTarget=null,lastMove=null;
let draftMap=new Map();
const folderOffsets=new Map();
function resetTreeTools(){
  folderOffsets.clear();
  resetGestures();clearFinderColumns();
  delete el('tree').dataset.level;delete el('tree').dataset.selection;
  draftMap.clear();folderIndex.clear();lastMove=moveTarget=dragItem=null;
  el('moveDialog').close();el('moveNotice').hidden=el('draftRow').hidden=true;
}
function ancestors(id){
  const path=[];
  while(id && folderIndex.has(id) && !path.includes(id)){
    path.push(id);id=folderIndex.get(id).parentId;
  }
  return path;
}
async function openFolderLevel(id,home=false){
  if(!window.KeyKeep && !trashSelected)folderOffsets.set(folder,el('folders').querySelector('.folder-scroll').scrollTop);
  resetSelection();hideSwipe();atFolderHome=home;
  const focusTree=el('tree').contains(document.activeElement);
  rememberDraft();selectTrash(false);folder=id;current=null;el('editor').hidden=true;screen('entries');
  await refresh();
  if(window.KeyKeep)mobileScroll('entries').scrollTop=mobileOffsets.get(folder+'|'+el('search').value)||0;
  if(focusTree && folder===id)el('tree').querySelector('.tree-name[aria-current=true]')?.focus();
}
function renderFolderBreadcrumbs(path){
  const trail=el('folderBreadcrumbs');
  if(!trail)return;
  const parts=(trashSelected?['root']:path).map(id=>({
    id,name:id==='root'?(el('workspaceTitle').textContent || 'Хранилище'):folderIndex.get(id).name
  }));
  if(trashSelected)parts.push({name:'Корзина'});
  else if(folder==='root' && !atFolderHome)parts.push({name:'Без папки'});
  trail.replaceChildren();
  for(const [index,part] of parts.entries()){
    if(index){
      const separator=document.createElement('span');separator.textContent='›';
      separator.setAttribute('aria-hidden','true');trail.append(separator);
    }
    const current=index===parts.length-1;
    const crumb=current?document.createElement('span'):actionButton(part.name,()=>{
      el('search').value='';return openFolderLevel(part.id,part.id==='root');
    });
    crumb.textContent=part.name;crumb.title=part.name;
    if(current)crumb.setAttribute('aria-current','location');
    trail.append(crumb);
  }
}
function renderFolderLevel(children,counts){
  const level=folder;
  const headingLabel=el('folders').querySelector('h2');
  headingLabel.dataset.folder=level;
  headingLabel.textContent=trashSelected?'Корзина':level==='root'?(el('workspaceTitle').textContent || 'Хранилище'):folderIndex.get(level).name;
  const title=document.createElement('span');title.className='tree-name';title.textContent=headingLabel.textContent;
  headingLabel.replaceChildren(title);
  if(trashSelected || level!=='root' || !atFolderHome){
    const back=actionButton('‹',()=>openFolderLevel(trashSelected?folder:(folderIndex.get(level)?.parentId || 'root'),trashSelected?atFolderHome:true));
    back.className='level-back';back.setAttribute('aria-label','На уровень выше');headingLabel.prepend(back);
    if(!trashSelected && level!=='root')bindFolderDrop(back,folderIndex.get(level).parentId);
  }
  const path=ancestors(level).reverse();
  renderFolderBreadcrumbs(path);
  const tree=el('tree');
  const previousLevel=tree.dataset.level,previousSelection=tree.dataset.selection;
  tree.dataset.level=level;tree.dataset.selection=folder;
  const nodes=[];
  function line(id,hasChildren=false){
    const f=folderIndex.get(id);
    const button=row(id==='root'?'Без папки':f.name,()=>openFolderLevel(id),!trashSelected && id===folder && (id!=='root' || !atFolderHome));
    return treeLine(f,button,hasChildren,(counts[id] || 0)+(children.get(id)?.length || 0));
  }
  if(level==='root' && atFolderHome && (counts.root || draftMap.has('root')))nodes.push(line('root'));
  bindFolderDrop(headingLabel,level);bindFolderDrop(el('folders'),level);
  for(const child of children.get(level) || [])nodes.push(line(child.id,true));
  setChildren(tree,...nodes);
  if(previousLevel && previousLevel!==level){
    const scroll=tree.closest('.folder-scroll');
    scroll.scrollTop=0;
    const direction=ancestors(previousLevel).includes(level)?-1:1;
    metal.enterFolder(tree,direction);
    metal.enterFolder(el('rows'),direction);
  }
  if(previousLevel===level && previousSelection && previousSelection!==folder){
    metal.fade(tree.querySelector('.tree-line:has([aria-current=true])'));
    metal.fade(el('entries'));
  }
}
function treeLine(f,button,hasChildren,count){
  const line=document.createElement('div');
  line.className='tree-line';line.dataset.folder=f.id;
  button.className='tree-name';button.prepend(itemIcon('folder'));line.append(button);
  if(hasChildren)button.classList.add('has-children');
  if(count){const number=document.createElement('span');number.className='tree-count';number.textContent=count;line.append(number);}
  if(f.id!=='root')makeDraggable(line,{kind:'folder',id:f.id,from:f.parentId});
  bindFolderDrop(line,f.id);
  return line;
}
function bindFolderDrop(line,id){
  line.ondragover=e=>{
    if(!dragItem)return;
    e.stopPropagation();
    if(!heldItems.some(item=>canMove(item,id)))return;
    e.preventDefault();e.dataTransfer.dropEffect='move';line.classList.add('drop-target');
    if(line.matches('button,.tree-line') && !line.matches('.level-back'))beginHover(line,()=>previewFolder(line,id).catch(gestureError));
  };
  line.ondragleave=e=>{if(!line.contains(e.relatedTarget))line.classList.remove('drop-target');};
  line.ondrop=async e=>{
    e.preventDefault();e.stopPropagation();const items=heldItems.filter(item=>canMove(item,id));endDrag();
    if(items.length)try{await changeItems('move',items,{to:id});}catch(error){gestureError(error);}
  };
}
function endDrag(){
  finishGestureDrag();
  document.getElementById('metal-drag')?.remove();
  dragItem=null;
  document.querySelectorAll('.drop-target').forEach(node=>node.classList.remove('drop-target'));
}
function makeDraggable(node,item){
  registerGesture(node,item);node.draggable=true;
  node.ondragstart=e=>{
    hideSwipe();dragItem=item;heldItems=gestureBatch(item);e.dataTransfer.effectAllowed='move';
    const chip=document.createElement('span');chip.id='metal-drag';chip.textContent=heldItems.length>1?'Записей: '+heldItems.length:(node.title || node.querySelector('button')?.title || 'Перемещение');
    chip.setAttribute('aria-hidden','true');document.body.append(chip);
    e.dataTransfer.setDragImage?.(chip,8,8);
    e.dataTransfer.setData('application/x-keykeep-item',item.kind);
  };
  node.ondragend=endDrag;
}
function canMove(item,to){
  return item && item.from!==to && folderIndex.has(to) && (item.kind!=='folder' || !ancestors(to).includes(item.id));
}
async function moveTreeItem(item,to,undo=false){
  if(!canMove(item,to))return;
  await call('moveItem',{...item,to,time:new Date().toISOString()});
  if(item.kind==='entry' && current?.id===item.id)current.folderId=to;
  gestureUndo=null;el('moveNotice').firstChild.textContent='Перемещено ';lastMove=undo?null:{kind:item.kind,id:item.id,from:to,to:item.from};
  el('moveNotice').hidden=!lastMove;
  await refresh();
}
function chooseDestination(item){
  moveTarget=item;
  const choices=Array.from(el('entryFolder').options).filter(o=>canMove(item,o.value)).map(o=>
    new Option(ancestors(o.value).reverse().filter(id=>id!=='root').map(id=>folderIndex.get(id).name).join(' › ') || 'Верхний уровень',o.value));
  if(!choices.length){el('message').textContent='Нет другой папки для перемещения';return;}
  setChildren(el('moveTo'),...choices);el('moveDialog').showModal();
}
function renameInline(id){
  const line=Array.from(el('tree').querySelectorAll('.tree-line')).find(node=>node.dataset.folder===id) || el('folders').querySelector('h2');
  const original=folderIndex.get(id), input=document.createElement('input');
  input.value=original.name;input.setAttribute('aria-label','Название папки');
  const name=line.querySelector('.tree-name');name.hidden=true;line.draggable=false;line.append(input);input.select();input.focus();
  const finish=()=>{input.remove();name.hidden=false;line.draggable=line.classList.contains('tree-line');};
  input.onblur=finish;
  input.onkeydown=async e=>{
    if(!['Enter','Escape'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    if(e.key==='Escape'){finish();name.focus();return;}
    if(!input.value.trim()){input.focus();return;}
    try{await call('editFolder',{id,name:input.value,parent:original.parentId});await refresh();}
    catch(error){el('message').textContent=error.message;}
  };
}
function rememberDraft(){
  if(window.KeyKeep || !current || current.id || el('editor').hidden)return;
  const item={...current,customFields:collectFields()};
  for(const key of keys)item[key]=el(key).value;
  draftMap.set(item.folderId,item);
}
function openDraft(id){
  atFolderHome=false;
  if(window.KeyKeep){edit();return;}
  rememberDraft();edit(draftMap.get(id) || {id:'',folderId:id,customFields:[]});
}
function paintDraft(){
  rememberDraft();
  const drafts=Array.from(draftMap.values()).filter(d=>d.folderId===folder && !(atFolderHome && folder==='root'));
  setChildren(el('draftRow'),...drafts.map(d=>{
    const b=actionButton(d.title || 'Новая запись',()=>openDraft(d.folderId));
    b.dataset.draftFolder=d.folderId;const tag=document.createElement('small');tag.textContent='Черновик';b.append(tag);return b;
  }));
  el('draftRow').hidden=!drafts.length;
  if(drafts.length)el('entriesEmpty').hidden=true;
}
function setupCard(item){
  for(const [key,button,block] of [['website','addWebsite','websiteBlock'],['note','addNote','noteBlock']]){
    el(block).hidden=!item[key];el(button).hidden=Boolean(item[key]);
  }
  el('optionalActions').hidden=false;el('cancelDraft').hidden=Boolean(item.id);paintDraft();
}
