const wait=async predicate=>{
    for(let n=0;n<900;n++){if(await predicate())return;await new Promise(r=>setTimeout(r,160));}
    throw Error('Cloud fixture timeout · '+el('accountMessage').textContent+' '+el('message').textContent);
};
await wait(()=>!el('emptyCreate').hidden);
el('generalSettings').click();await wait(()=>el('cloudRemote').textContent.includes('пока нет'));
el('cloudCreate').click();await wait(()=>!el('access').hidden);
el('pin').value=el('repeat').value='cloud-fixture';el('enter').click();await wait(()=>!el('vault').hidden);
const id=await call('save',{id:'',time:new Date().toISOString(),values:{title:'From Mac',username:'demo',password:'qa',folderId:'root'}});
async function req(action,args={}){
    for(let i=0;i<90;i++){
        try{return await call('cloudLibrary',{action,...args});}
        catch(error){
            if(error.message!=='Дождитесь завершения обмена')throw error;
            await new Promise(resolve=>setTimeout(resolve,160));
        }
    }
    throw Error('Обмен не завершился перед '+action);
}
await wait(async()=>Object.keys((await req('status')).files).length>0);
await wait(async()=>{try{return (await req('sync',{id:activeVaultId})).status==='synced';}catch{return false;}});
el('generalSettings').click();
await wait(()=>el('cloudLocal').textContent.includes('✓'));
await call('testStep',{step:'waiting for Android cloud edit'});
await wait(async()=>{
    try{
        return (await call('list',{folder:'root',query:'From Android'})).entries.some(e=>e.title==='From Android');
    }catch{return false;}
});
const last=(await req('status')).files[activeVaultId].last;
await new Promise(r=>setTimeout(r,1100));
await call('save',{id:'',time:new Date().toISOString(),values:{title:'Mac response',username:'demo',password:'qa',folderId:'root'}});
await wait(async()=>{const s=await req('status');return s.files[activeVaultId]?.last>last && s.files[activeVaultId]?.report?.status==='synced';});
await req('backup',{id:activeVaultId});
const name=(await req('status')).files[activeVaultId].name;
if(!(await req('versions',{name})).items.length)throw Error('Missing backup');
el('generalClose').click();el('cloudBadge').click();
await wait(()=>el('generalDialog').open && el('cloudLocal').querySelector('.cloud-detail') && document.activeElement===el('cloudLocal').querySelector('input'));
el('cloudFolder').value='/Another';el('cloudFolder').dispatchEvent(new Event('input'));el('cloudApply').click();
await wait(()=>el('cloudConfirm').open);el('cloudConfirm').querySelector('button[value=cancel]').click();
await wait(()=>!el('cloudConfirm').open);
if((await req('status')).folder!=='KeyKeep')throw Error('Folder changed after cancellation');
el('cloudMenu').open=true;el('accountDisconnect').click();await wait(()=>!el('accountConnect').hidden);
if(!(await call('get',{id})).title)throw Error('Lost local entry on disconnect');
return 'PASS badge selects vault, folder change cancelled, account disconnected with local vault retained; opened settings without vault, created bound KDBX, received Android edit in unlocked Mac session, verified cloud backup';
