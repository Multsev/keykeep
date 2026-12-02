// Executed in the top-level page by the extension after a matching profile was opened.
function keyKeepPageSummary(){
  const headings=[];
  for(const element of document.querySelectorAll('h1,h2,h3,[role="heading"]')){
    if(element.closest('[hidden],[aria-hidden=true],[contenteditable=true]') || !element.getClientRects().length)continue;
    if(getComputedStyle(element).visibility!=='visible' || (element.checkVisibility && !element.checkVisibility({opacityProperty:true})))continue;
    const text=element.innerText?.trim().slice(0,160);
    if(text)headings.push(text);
    if(headings.length===20)break;
  }
  const loginForm=Array.from(document.querySelectorAll('form input[autocomplete~="current-password"]')).some(input=>
    input.type==='password' && input.getClientRects().length>0 && getComputedStyle(input).visibility==='visible');
  return {origin:location.origin,title:document.title.slice(0,160),headings,loginForm};
}
keyKeepPageSummary();
