function keyKeepSiteAction(origin, action, label) {
  if (location.origin !== origin) return {error:'Страница перешла на другой сайт'};
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible' && !el.closest('[hidden],[aria-hidden=true]');
  const clean = s => (s || '').replace(/\s+/g,' ').trim();
  const anchors = Array.from(document.querySelectorAll('a[href]')).filter(visible);
  if (action === 'follow_session_link') {
    const matches = anchors.filter(a => a.origin === origin && !a.username && !a.password && !a.hasAttribute('download') &&
      [a.innerText,a.getAttribute('aria-label')].some(text => clean(text) === clean(label)));
    const urls = new Set(matches.map(a => a.href));
    if (!label.trim() || urls.size !== 1) return {error:'Видимая ссылка отсутствует или неоднозначна'};
    location.assign(matches[0].href);
    return {status:'navigating'};
  }
  if (action !== 'list_avito_ads' || !['www.avito.ru','avito.ru'].includes(location.hostname) ||
      !(document.title.includes('Мои объявления') && (document.title.includes('Личный кабинет') || location.pathname.startsWith('/profile'))))
    return {error:'Откройте раздел «Мои объявления»'};
  const statusFrom = str => /^(Активные|На модерации|Ждут действий|Можно продать|Завершённые|Архив|Черновики)(?:\s+\d+)?$/iu.exec(clean(str))?.[1];
  const selected = Array.from(document.querySelectorAll('[aria-selected=true],[aria-current=page],input:checked + label,[data-state=active]')).filter(visible).map(el=>statusFrom(el.innerText)).filter(Boolean);
  const section = new Set(selected).size===1 ? selected[0] : null;
  const ads = new Map();
  for (const a of anchors) {
    if (a.origin!==origin || !/_\d{6,}\/?$/.test(a.pathname)) continue;
    const title = clean(a.querySelector('h2,h3,h4')?.innerText || a.innerText || a.getAttribute('aria-label'));
    if (!title) continue;
    const card=a.closest('article,[data-marker="item"],[data-marker="item-card"]');
    const status=card && Array.from(card.querySelectorAll('[data-marker*="status"]')).filter(visible).map(el=>clean(el.innerText)).find(Boolean);
    const url=a.origin+a.pathname;
    if (!ads.has(url)) ads.set(url,{title:title.slice(0,200),url,status:status || section || 'Не определён'});
    if (ads.size>=50) break;
  }
  const tabs=Array.from(document.querySelectorAll('[role=tab],[data-marker^="personal-items-tabs/tab("]')).filter(visible);
  const filters=[...new Set(tabs.map(el=>clean(el.innerText)).filter(Boolean))];
  return {filters,section,ads:[...ads.values()],scope:'Видимые карточки текущей страницы'};
}
