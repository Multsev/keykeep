'use strict';
const metal=(()=>{
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const durations={off:0,minimal:100,standard:180,extended:240};
  const active=new Set();
  let level='off';
  function duration(){return reduced.matches?0:durations[level];}
  let outgoing=null;
  function clearOutgoing(){outgoing?.remove();outgoing=null;}
  function stop(){clearOutgoing();for(const animation of active)animation.cancel();active.clear();}
  function apply(value){
    stop();
    level=Object.hasOwn(durations,value)?value:'standard';
    document.body.dataset.metal=duration()?level:'off';
    document.getElementById('metalIntensity').value=level;
  }
  function animate(node,frames,ms,easing='cubic-bezier(.2,.65,.25,1)'){
    if(!ms || !node?.isConnected)return;
    for(const previous of active)if(previous.effect.target===node)previous.cancel();
    const animation=node.animate(frames,{duration:ms,easing});
    active.add(animation);
    animation.onfinish=animation.oncancel=()=>active.delete(animation);
    return animation;
  }
  function fade(node){
    animate(node,[{opacity:.55},{opacity:1}],duration());
  }
  function slideFolderLevel(tree,forward,scrollTop){
    clearOutgoing();
    const ms=duration()*2.6;
    if(!ms)return;
    const old=document.createElement('nav');
    old.className='folder-outgoing';old.inert=true;old.setAttribute('aria-hidden','true');
    old.style.top=-scrollTop+'px';
    old.append(...tree.children);
    tree.before(old);outgoing=old;
    const easing='cubic-bezier(.35,0,.15,1)';
    const position=percent=>({transform:'translateX('+percent+'%)'});
    const direction=forward?100:-100;
    const exit=animate(old,[position(0),position(-direction)],ms,easing);
    exit.finished.catch(()=>{}).finally(()=>{if(outgoing===old)clearOutgoing();});
    animate(tree,[position(direction),position(0)],ms,easing);
  }
  if(!window.KeyKeep)reduced.addEventListener('change',()=>apply(level));
  function find(key,id){return document.querySelector('['+key+'="'+CSS.escape(id)+'"]');}
  return {apply,stop,fade,slideFolderLevel,find};
})();
