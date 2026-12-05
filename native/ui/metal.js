'use strict';
const metal=(()=>{
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const durations={off:0,minimal:100,standard:180,extended:240};
  const active=new Set();
  const options={
    folder:{slide:'Сдвиг',zoom:'Приближение',hinge:'Створка',iris:'Раскрытие контура',rise:'Подъём',off:'Без анимации'},
    swipe:{slide:'Сдвиг',spring:'Пружина',tilt:'Наклон',stack:'Стопка',fold:'Складка',off:'Без анимации'},
    copy:{draw:'Росчерк',roll:'Перекат',pulse:'Импульс',unfold:'Раскрытие подписи',pop:'Отскок',off:'Без анимации'}
  };
  const styles={folder:'slide',swipe:'slide',copy:'draw'};
  function choose(group,style){
    if(Object.hasOwn(options,group) && Object.hasOwn(options[group],style))styles[group]=style;
  }
  let level='standard';
  function duration(){return reduced.matches?0:durations[level];}
  function stop(){for(const animation of active)animation.cancel();active.clear();}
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
  function enterFolder(node,direction){
    const style=styles.folder;
    if(!duration() || style==='off')return;
    const frames={
      slide:[{transform:'translateX('+direction*12+'px)',opacity:.85},{transform:'translateX(0)',opacity:1}],
      zoom:[{transform:'scale('+(direction>0?.94:1.06)+')',opacity:.7},{transform:'scale(1)',opacity:1}],
      hinge:[{transform:'perspective(450px) rotateY('+direction*15+'deg)',transformOrigin:'left center'},{transform:'perspective(450px) rotateY(0deg)',transformOrigin:'left center'}],
      iris:[{clipPath:'inset(0 '+(direction>0?'45% 0 0':'0 0 45%')+' round 10px)'},{clipPath:'inset(0 round 0px)'}],
      rise:[{transform:'translateY('+direction*10+'px)',opacity:.6},{transform:'translateY(0)',opacity:1}]
    };
    animate(node,frames[style],duration());
  }
  function swipePose(progress){
    const p=Math.max(0,Math.min(1,progress/22));
    const style=styles.swipe;
    const distance=style==='spring'?18*Math.sqrt(p):14*p;
    const transform={tilt:'rotate('+(-3*p)+'deg)',stack:'scale('+(1-.07*p)+')',fold:'perspective(280px) rotateY('+p*17+'deg)'};
    return {translate:-distance+'px 0',transform:transform[style]||'none'};
  }
  function releaseSwipe(row,pose){
    const frames=[pose];
    if(styles.swipe==='spring')frames.push({translate:'3px 0',offset:.7});
    frames.push({translate:'0px 0',transform:'none'});
    return animate(row,frames,duration());
  }
  function copyFeedback(status){
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');
    icon.setAttribute('viewBox','0 0 16 16');icon.setAttribute('aria-hidden','true');
    const stroke=document.createElementNS(icon.namespaceURI,'path');
    stroke.setAttribute('d','M2 8.5 6 12 14 3.5');stroke.setAttribute('pathLength','1');
    icon.append(stroke);status.replaceChildren(icon,'Скопировано');
    const style=styles.copy;
    if(style==='off' || !duration())return;
    if(style==='draw'){animate(stroke,[{strokeDashoffset:'1'},{strokeDashoffset:'0'}],duration());return;}
    const frames={
      roll:[{transform:'translateY(.65em) rotate(-35deg)',opacity:.2},{transform:'none',opacity:1}],
      pulse:[{transform:'scale(.85)'},{transform:'scale(1.4)',offset:.55},{transform:'none'}],
      unfold:[{clipPath:'inset(0 85% 0 0 round 4px)'},{clipPath:'inset(0 round 4px)'}],
      pop:[{scale:'.7',opacity:.3},{scale:'1.07',offset:.7},{scale:'1',opacity:1}]
    };
    animate(['unfold','pop'].includes(style)?status:icon,frames[style],duration());
  }
  reduced.addEventListener('change',()=>apply(level));
  function find(key,id){return document.querySelector('['+key+'="'+CSS.escape(id)+'"]');}
  return {apply,stop,fade,enterFolder,find,duration,animate,options,styles,choose,swipePose,releaseSwipe,copyFeedback};
})();
