'use strict';
const term=new Terminal({fontSize:13,fontFamily:'Menlo, monospace',scrollback:1500,theme:{background:'#191a1c'},allowProposedApi:false});
const fit=new FitAddon.FitAddon();
term.loadAddon(fit);term.open(document.getElementById('terminal'));
const send=data=>window.webkit.messageHandlers.terminal.postMessage(data);
term.onData(text=>send({text}));
term.onResize(({rows,cols})=>send({rows,cols}));
window.receiveBytes=data=>term.write(Uint8Array.from(atob(data),c=>c.charCodeAt(0)));
new ResizeObserver(()=>fit.fit()).observe(document.body);
send({ready:true});fit.fit();term.focus();
const files=document.getElementById('files');
let working=false;
function fileAction(action,name=''){
  if(working)return;
  working=true;document.getElementById('status').textContent='Выполняется…';send({action,name});
}
window.fileIdle=()=>{working=false;document.getElementById('status').textContent='';};
window.fileResult=result=>{
  window.fileIdle();
  if(result.error){
    if(files.hidden)term.writeln(result.error);
    else document.getElementById('status').textContent=result.error;
    return;
  }
  document.getElementById('terminal').hidden=true;files.hidden=false;
  document.getElementById('path').textContent=result.path;
  const list=document.getElementById('rows');list.replaceChildren();
  result.rows.sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name));
  for(const row of result.rows){
    const button=document.createElement('button');
    button.textContent=(row.directory?'▸  ':'↓  ')+row.name;
    button.title=row.directory?'Открыть папку':'Скачать файл';
    button.onclick=()=>fileAction(row.directory?'list':'download',row.name);
    list.append(button);
  }
};
document.getElementById('up').onclick=()=>fileAction('list','..');
document.getElementById('refresh').onclick=()=>fileAction('list');
document.getElementById('upload').onclick=()=>fileAction('upload');
