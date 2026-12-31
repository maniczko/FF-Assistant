import {dayOf,timeOf,today,plus,monday,month,range,monthGrid,format,filterRows,meetingAssignment} from './dates.mjs';
import {icon} from './icons.mjs';
const $=id=>document.getElementById(id);
for (const node of document.querySelectorAll('[data-icon]')) {
  if (!node.querySelector('svg')) node.prepend(icon(node.dataset.icon));
}
const token=location.hash.slice(1) || sessionStorage.getItem('ff-session');
if(token) sessionStorage.setItem('ff-session',token);
const isEmbedded = location.search.includes('embedded=1') || sessionStorage.getItem('ff-embedded') === '1';
if (isEmbedded) {
  sessionStorage.setItem('ff-embedded', '1');
  document.documentElement.setAttribute('data-embedded', '1');
}
history.replaceState(null,'','/');
const p={mode:'month',day:today(),filters:{},theme:isEmbedded?'light':(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'),group:'day',order:'desc'};
let rows=[],status={},matches=null,searchVersion=0,selection=new Set(),panelId='',panelVersion=0,dayPanel='',pendingSave=Promise.resolve(),searchTimer;
const messages={notion_token_required:'Dodaj token Notion w FF Assistant → Wiedza → Źródła i bezpieczeństwo.',notion_no_sources:'Dodaj katalog spotkań do źródeł w FF Assistant → Wiedza.',catalog_not_found:'Katalog spotkań jest poza zakresem wybranym w ustawieniach Wiedza.',ambiguous_catalog:'Wybierz jeden katalog w ustawieniach Wiedza.',notion_unauthorized:'Notion odmówiło dostępu. Sprawdź połączenie w ustawieniach Wiedza.',notion_not_found:'Strona jest niedostępna w Notion.',notion_unavailable:'Notion jest offline.',notion_timeout:'Minął czas oczekiwania na Notion.',notion_rate_limited:'Notion osiągnęło limit zapytań. Spróbuj ponownie później.',pricing_unavailable:'Sprawdź model i cennik w ustawieniach budżetu FF Assistant.',budget_input_too_large:'Zakres przekracza limit wejścia w budżecie FF Assistant.',scope_too_large:'Wybierz krótszy okres lub mniej spotkań.',openai_key_required:'Dodaj klucz OpenAI w ustawieniach FF Assistant.',incomplete_note:'Odczyt notatki jest niepełny.',unknown_meeting:'Spotkanie jest poza aktualnym katalogiem.'};
const explain=e=>messages[e.message] || 'Operacja nie powiodła się ('+e.message+').';
async function api(path,body={}) {
  const response=await fetch('/'+path,{method:'POST',headers:{'X-FF-Calendar':token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(response.status===403) throw Error('session_expired');
  const data=await response.json();if(!response.ok) throw Error(data.error);return data;
}
function toast(text){$('toast').textContent=text;$('toast').hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>$('toast').hidden=true,4200);}
function save(){const snapshot=structuredClone(p);pendingSave=pendingSave.catch(()=>{}).then(()=>api('prefs',snapshot)).catch(e=>toast(explain(e)));}
function el(tag,txt='',cls=''){const n=document.createElement(tag);n.textContent=txt;if(cls)n.className=cls;return n;}
function btn(text,fn,cls=''){const b=el('button',text,cls);b.type='button';b.onclick=fn;return b;}
function opt(value,label){const n=el('option',label);n.value=value;return n;}
function fillSelect(n,values,current){n.replaceChildren(...values.map(([v,l])=>opt(v,l)));n.value=current||'';}
function field(container,title,node){const label=el('label',title,'formfield');label.append(node);container.append(label);}
function groupColor(m){const label=[m.client,m.project].filter(x=>x && !/nie ustalono/i.test(x)).join('|');return 'c'+([...label].reduce((n,c)=>(n*31+c.codePointAt(0))>>>0,0)%6);}
function link(label,url){const a=el('a',label);a.href=url;a.target='_blank';a.rel='noopener noreferrer';return a;}
function filtered(){return filterRows(rows,p.filters,matches);}
function onDay(d,list=filtered()){return list.filter(r=>dayOf(r.start)===d);}
function updateStatus(){
  $('refresh').disabled=!!status.syncing;
  const isSetupHint=status.error==='notion_token_required';
  const last=status.lastSync?'Ostatnia synchronizacja '+new Date(status.lastSync).toLocaleString('pl-PL'):'Oczekiwanie na pierwszą synchronizację';
  $('status').dataset.error=String(Boolean(status.error&&!status.syncing&&!isSetupHint));
  $('status').textContent=status.syncing?'Synchronizacja z Notion…':(status.error?(messages[status.error]||status.error)+' · ':'')+last;
}
function renderFilters(){
  const f=p.filters,more=$('more');more.replaceChildren();
  const specs=[['client','Klient','Wszyscy klienci','client'],['project','Projekt','Wszystkie projekty','project'],['person','Uczestnik','Wszyscy','attendees'],['category','Kategoria','Wszystkie','category'],['tag','Tag','Wszystkie','tags']];
  for(const [key,label,all,prop] of specs){
    const select=$(key)||el('select');const choices=new Set(rows.flatMap(r=>r[prop]||[]).filter(Boolean));
    if(f[key])choices.add(f[key]);
    fillSelect(select,[['',all],...[...choices].sort((a,b)=>a.localeCompare(b,'pl')).map(x=>[x,x])],f[key]);
    select.onchange=()=>changeFilter(key,select.value);
    if(!$(key))field(more,label,select);
  }
  for(const [k,l,options] of [
    ['transcript','Transkrypcja',[['yes','Dostępna'],['no','Brak w odczytanej notatce']]],
    ['summary','Podsumowanie',[['yes','Dostępne'],['no','Brak w odczytanej notatce']]],
    ['privacy','Rodzaj',[['private','Prywatne'],['work','Służbowe']]],
    ['tasks','Zadania',[['open','Otwarte lub bez potwierdzenia']]]]){
    const s=el('select');fillSelect(s,[['','Wszystkie'],...options],f[k]);s.onchange=()=>changeFilter(k,s.value);field(more,l,s);
  }
  for(const [k,label] of [['from','Od'],['to','Do']]){const n=el('input');n.type='date';n.value=f[k]||'';n.onchange=()=>changeFilter(k,n.value);field(more,label,n);}
  more.append(btn('Wyczyść',()=>{p.filters={};matches=null;++searchVersion;$('query').value='';save();renderFilters();render();}));
  more.append(btn('Indeksuj treść spotkań…',indexDialog));
}
function changeFilter(k,v){p.filters[k]=v;save();render();if(dayPanel)showDay(dayPanel);}
async function search(){
  const version=++searchVersion,q=p.filters.q||'';
  try {const ids=q?await api('search',{q}):null;if(version!==searchVersion)return;matches=ids?new Set(ids):null;render();}
  catch(e){if(version===searchVersion)toast(explain(e));}
}
function meetingBtn(m,week=false){const b=btn('',()=>showMeeting(m.id),'event '+groupColor(m));
  const time=timeOf(m.start),assignment=meetingAssignment(m),title=el('span','','event-title');
  b.title=[m.title,assignment].filter(Boolean).join(' · ');
  b.setAttribute('aria-label',[time,m.title,assignment].filter(Boolean).join(' · '));
  if(time)title.append(el('time',time));title.append(document.createTextNode(m.title));b.append(title);
  if(week&&assignment)b.append(el('small',assignment));return b;}
function listRow(m,selectable=false){
  const n=el('div','','row');if(selectable){const c=el('input');c.type='checkbox';c.checked=selection.has(m.id);c.setAttribute('aria-label','Zaznacz '+m.title);
    c.onchange=()=>{c.checked?selection.add(m.id):selection.delete(m.id);renderCount();};n.append(c);}
  const b=btn(m.title,()=>showMeeting(m.id),groupColor(m));b.append(el('small',[timeOf(m.start),meetingAssignment(m)].filter(Boolean).join(' · ')));n.append(b);return n;
}
function renderCount(){const list=filtered();$('count').textContent='Spotkania po filtrach: '+list.length+' / '+rows.length+(selection.size?' · Zaznaczone: '+selection.size:'');
  $('coverage').textContent='Treść w indeksie: '+rows.filter(r=>r.indexed).length+' / '+rows.length;}
function render(){
  document.documentElement.dataset.theme=p.theme;
  $('theme').textContent=p.theme==='dark'?'Motyw: ciemny · przełącz na jasny':'Motyw: jasny · przełącz na ciemny';
  document.querySelectorAll('[data-mode]').forEach(b=>{b.classList.toggle('active',b.dataset.mode===p.mode);b.setAttribute('aria-pressed',String(b.dataset.mode===p.mode));});
  const list=filtered(),c=$('canvas');c.replaceChildren();
  if(!rows.length && status.error==='notion_token_required'){
    const onboard=el('div','','onboarding-card');
    onboard.append(
      el('strong','Połącz spotkania z Notion, aby wypełnić kalendarz'),
      el('p','Otwórz w głównym oknie FF Assistant zakładkę Wiedza → Źródła i bezpieczeństwo i dodaj token integracji Notion. Po zapisaniu kliknij Odśwież.','muted')
    );
    c.append(onboard);
  }
  const week=p.mode==='week',isList=p.mode==='list';for(const id of ['prev','next','today'])$(id).hidden=isList;
  const period=range(p.day,week?'week':'month');
  $('period').textContent=isList?'Wszystkie spotkania':week?format(period[0],{day:'numeric',month:'short'})+' – '+format(period[1],{day:'numeric',month:'short',year:'numeric'}):format(p.day,{month:'long',year:'numeric'});
  if(isList){
    const tools=el('div','','listbar');
    for(const [key,opts] of [['group',[['day','Grupuj według dni'],['week','Grupuj według tygodni'],['month','Grupuj według miesięcy']]],['order',[['desc','Od najnowszych'],['asc','Od najstarszych']]]]){
      const s=el('select');s.setAttribute('aria-label',key==='group'?'Grupowanie':'Sortowanie');fillSelect(s,opts,p[key]);s.onchange=()=>{p[key]=s.value;save();render();};tools.append(s);
    }c.append(tools);if(!list.length)c.append(el('p','Brak spotkań dla wybranych filtrów.','empty'));
    let group=null;
    for(const m of p.order==='desc'?[...list].reverse():list){
      const d=dayOf(m.start),g=!d?'':p.group==='week'?monday(d):p.group==='month'?month(d):d;
      if(g!==group){group=g;const opts=p.group==='month'?{month:'long',year:'numeric'}:{day:'numeric',month:'long',year:'numeric'};
        c.append(el('h3',(p.group==='week'&&g?'Tydzień od ':'')+format(g,opts),'shead'));}c.append(listRow(m,true));
    }
  } else {
    const grid=el('div','','grid'+(week?' week':''));
    for(const day of ['Pon','Wt','Śr','Czw','Pt','Sob','Ndz'])grid.append(el('div',day,'weekday'));
    const days=week?Array.from({length:7},(_,i)=>plus(period[0],i)):monthGrid(p.day);
    for(const day of days){const ms=onDay(day,list),cell=el('div','','cell'+(!week&&!day.startsWith(p.day.slice(0,7))?' outside':'')+(day===dayPanel?' chosen':''));
      cell.onclick=e=>{if(e.target===cell)showDay(day);};
      const d=btn(String(Number(day.slice(-2))),()=>showDay(day),'daynum'+(day===today()?' current':''));d.setAttribute('aria-label',format(day,{dateStyle:'full'})+', spotkania: '+ms.length);cell.append(d);
      for(const m of week?ms:ms.slice(0,3))cell.append(meetingBtn(m,week));
      if(!week&&ms.length>3)cell.append(btn('+'+(ms.length-3)+' kolejne',()=>showDay(day),'extra'));grid.append(cell);
    }c.append(grid);
  }renderCount();
}
function panel(type){
  const pane=$('panel');pane.hidden=false;$('panelType').textContent=type;$('detail').replaceChildren();
  if(matchMedia('(max-width: 900px)').matches) pane.focus();
  return $('detail');
}
function closePanel(){panelId='';dayPanel='';++panelVersion;$('panel').hidden=true;render();}
function showDay(day){++panelVersion;panelId='';dayPanel=day;p.day=day;save();render();const n=panel('Agenda dnia');n.append(el('h3',format(day,{weekday:'long',day:'numeric',month:'long'})));
  const list=onDay(day);if(!list.length)n.append(el('p','Brak spotkań.','muted'));list.forEach(m=>n.append(listRow(m,true)));}
function section(n,title,text){if(!text)return;n.append(el('h4',title),el('p',text,'bodytext'));}
function dialog(title){const n=$('dialogBody');n.replaceChildren(el('h3',title));if(!$('dialog').open)$('dialog').showModal();return n;}
async function showMeeting(id){
  const row=rows.find(m=>m.id===id);if(!row)return;
  dayPanel='';panelId=id;const version=++panelVersion,n=panel('Szczegóły spotkania');n.append(el('h3',row.title));
  const subtitle=el('p','','muted');n.append(subtitle);function stamp(m){subtitle.textContent=[format(dayOf(m.start),{dateStyle:'long'}),timeOf(m.start),m.duration,m.client,m.project].filter(Boolean).join(' · ');}stamp(row);
  const a=el('div','','actions');a.append(link('Otwórz w Notion ↗',row.notionUrl),btn('Brief przed spotkaniem',()=>briefDialog({client:row.client,project:row.project,meetingTitle:row.title})),btn('Produktywność',()=>productivityDialog(row)),btn('Zapytaj AI',()=>aiDialog([row.id])),btn('Powiązane',()=>related(row)));n.append(a);
  const loading=el('p','Odczyt notatki…','muted');n.append(loading);
  try {const d=await api('detail',{id});if(version!==panelVersion)return;loading.remove();stamp({...row,...d,start:d.start||row.start});
    if(d.offline)n.append(el('small','Kopia offline','muted'));
    if(d.firefliesUrl)a.append(link('Fireflies ↗',d.firefliesUrl));
    section(n,'Uczestnicy',(d.attendees.length?d.attendees:row.attendees).join(', '));
    section(n,'Podsumowanie',d.summary||row.summary);if(d.summary||row.summary)a.append(btn('Kopiuj podsumowanie',async()=>{try{await navigator.clipboard.writeText(d.summary||row.summary);toast('Skopiowano podsumowanie');}catch{toast('Schowek jest niedostępny');}}));
    section(n,'Decyzje i ustalenia',d.decisions);section(n,'Zadania',d.tasks);section(n,'Notatki',d.notes);
    if(d.hasTranscript){section(n,'Transkrypcja',d.transcript);n.append(btn('Pokaż pełną transkrypcję',async()=>{const out=dialog('Transkrypcja');out.append(el('p',row.title));const body=el('p','Wczytywanie…','bodytext');out.append(body);
      try{body.textContent=(await api('detail',{id,full:true})).transcript||'Brak treści.';}catch(e){body.textContent=explain(e);}}));}
    if(!d.summary&&!d.notes&&!d.tasks&&!d.hasTranscript)n.append(el('p','Brak treści w odczytanej notatce.','muted'));
    await reload(false);
  }catch(e){if(version===panelVersion)loading.textContent=explain(e);}
}
function related(row){const out=dialog('Powiązane spotkania');const known=x=>x&&!/nie ustalono|do (?:sprawdzenia|potwierdzenia)/i.test(x);
  const list=rows.filter(m=>m.id!==row.id&&((known(row.client)&&m.client===row.client)||(known(row.project)&&m.project===row.project)));
  if(!list.length)out.append(el('p','Brak spotkań z tym samym rozpoznanym klientem lub projektem.'));
  list.forEach(m=>out.append(btn(m.title,()=>{$('dialog').close();showMeeting(m.id);},'event '+groupColor(m))));}
const actions=['Podsumuj wybrany okres','Wyszukaj decyzje projektowe','Wyszukaj otwarte zadania','Przygotuj mnie do kolejnego spotkania','Przeanalizuj historię spotkań z klientem','Wskaż nierozwiązane problemy','Porównaj ustalenia ze spotkań'];
function aiDialog(ids){
  const out=dialog('Zapytaj AI o spotkania'),scope=el('select'),preset=el('select'),q=el('textarea'),include=el('input'),label=el('label'),total=el('p','','muted'),result=el('div');
  const options=ids?[['one','Wybrane spotkanie']]:[['day','Wybrany dzień'],['week','Wybrany tydzień'],['month','Wybrany miesiąc'],['filtered','Wszystkie po filtrach'],['selected','Zaznaczone na liście']];
  fillSelect(scope,options,ids?'one':selection.size?'selected':p.mode==='list'?'filtered':p.mode);
  fillSelect(preset,actions.map(x=>[x,x]),actions[0]);q.value=actions[0];q.maxLength=1500;preset.onchange=()=>q.value=preset.value;
  const resolveIds=()=>{if(ids)return ids;if(scope.value==='selected')return [...selection];const list=filtered();if(scope.value==='filtered')return list.map(m=>m.id);
    const [a,b]=range(p.day,scope.value);return list.filter(m=>dayOf(m.start)>=a && dayOf(m.start)<=b).map(m=>m.id);};
  field(out,'Zakres',scope);field(out,'Polecenie',preset);field(out,'Twoje pytanie',q);include.type='checkbox';label.append(include,document.createTextNode(' Uwzględnij transkrypcje'));out.append(label,total);
  const send=btn('Wyślij do OpenAI',async()=>{send.disabled=true;const wanted=resolveIds();result.replaceChildren(el('p','Odczyt źródeł i analiza…'));
    try{const r=await api('analyze',{ids:wanted,question:q.value,transcript:include.checked});result.replaceChildren(el('p',r.answer,'bodytext'));if(r.shortened)result.append(el('p','Skrócone materiały źródłowe: '+r.shortened,'muted'));r.sources.forEach((s,i)=>{const div=el('div');div.append(link('['+(i+1)+'] '+s.title,s.url));result.append(div);});}
    catch(e){result.textContent=explain(e);}finally{send.disabled=false;}},'accent');
  function describe(){const list=resolveIds();const overCap=list.length>125;total.textContent=overCap?'Wybrano '+list.length+' spotkań — przekracza limit pojedynczego zapytania (zawęź filtry lub okres).':'Do OpenAI trafią fragmenty z '+list.length+' spotkań (limit 11 300 zn., szacowany maks. koszt: <= $0.01 USD, model gpt-5.4-mini). '+(list.length<=3?rows.filter(m=>list.includes(m.id)).map(m=>m.title).join(' · '):'');send.disabled=!list.length||overCap;}
  scope.onchange=describe;describe();out.append(send,result);
}
function indexDialog(){const out=dialog('Indeksowanie treści'),list=filtered();out.append(el('p','Pobierz z Notion notatki i dostępne transkrypcje dla '+list.length+' spotkań po filtrach. Zapisany tekst będzie dostępny w wyszukiwarce offline.'));
  let stop=false;const progress=el('p','','muted'),cancel=btn('Zatrzymaj',()=>{stop=true;});const start=btn('Pobierz i indeksuj',async()=>{start.disabled=true;let done=0,errors=0;
    for(const m of list){if(stop||!$('dialog').open)break;progress.textContent='Odczyt '+(done+1)+' / '+list.length;try{await api('detail',{id:m.id,full:true});}catch(e){errors++;if(/unauthorized|offline|unavailable|rate_limited/.test(e.message))stop=true;}done++;}
    progress.textContent='Odczytano: '+(done-errors)+' · Błędy: '+errors;await reload(false);},'accent');out.append(start,cancel,progress);}
async function reload(initial){const s=await api('state');rows=s.rows;status=s;
  if(initial&&s.prefs)Object.assign(p,s.prefs);if(initial&&isEmbedded&&!p.modeChosen&&matchMedia('(max-width: 700px)').matches)p.mode='list';if(isEmbedded&&!sessionStorage.getItem('ff-cal-embedded-theme'))p.theme='light';p.filters||={};$('query').value=p.filters.q||'';
  selection=new Set([...selection].filter(id=>rows.some(r=>r.id===id)));renderFilters();updateStatus();if(p.filters.q)await search();else render();}
$('views').onclick=e=>{if(e.target.dataset.mode){p.mode=e.target.dataset.mode;p.modeChosen=true;save();closePanel();}};
for(const [id,direction] of [['prev',-1],['next',1]])$(id).onclick=()=>{p.day=p.mode==='week'?plus(p.day,7*direction):month(p.day,direction);save();closePanel();};
$('today').onclick=()=>{p.day=today();save();showDay(p.day);};
$('theme').onclick=()=>{p.theme=p.theme==='dark'?'light':'dark';if(isEmbedded)sessionStorage.setItem('ff-cal-embedded-theme',p.theme);save();render();};
$('filters').onclick=()=>{$('more').hidden=!$('more').hidden;$('filters').setAttribute('aria-expanded',String(!$('more').hidden));};
$('query').oninput=e=>{p.filters.q=e.target.value;++searchVersion;clearTimeout(searchTimer);searchTimer=setTimeout(()=>{save();search();},180);};
$('ask').onclick=()=>aiDialog();
const weeklyBtn=btn('Brief i Raport',()=>weeklyDialog());if($('ask')?.parentElement)$('ask').parentElement.insertBefore(weeklyBtn,$('ask'));
$('close').onclick=()=>{closePanel();$('canvas').focus();};

function appendBullet(parent,txt,url=''){const li=el('div','','bodytext');li.style.margin='4px 0';li.append(document.createTextNode('• '+txt+' '));if(url)li.append(link('Notion ↗',url));parent.append(li);}

async function briefDialog({client='',project='',meetingTitle=''}={}){
  const out=dialog('Brief przed spotkaniem');
  const pick=el('select');
  const clients=[...new Set(rows.map(r=>r.client).filter(c=>c && !/nie ustalono|do sprawdzenia/i.test(c)))].sort((a,b)=>a.localeCompare(b,'pl'));
  fillSelect(pick,[['','Auto / Wybierz klienta'],...clients.map(c=>[c,c])],client);
  field(out,'Klient',pick);
  const body=el('div');out.append(body);
  async function loadBrief(){
    body.replaceChildren(el('p','Przygotowywanie briefu z archiwum...','muted'));
    try{
      const r=await api('brief',{client:pick.value,project,meetingTitle});
      body.replaceChildren();
      if(r.needsClientPick){body.append(el('p','Wybierz konkretnego klienta powyżej, aby wykluczyć mieszanie danych między projektami.'));return;}
      body.append(el('h4','Ostatnie decyzje'));
      if(!r.recentDecisions.length)body.append(el('p','Brak potwierdzonych decyzji.','muted'));
      else r.recentDecisions.forEach(d=>appendBullet(body,d.text,d.sourceUrl));
      body.append(el('h4','Otwarte zobowiązania'));
      if(!r.openCommitments.length)body.append(el('p','Brak otwartych zobowiązań.','muted'));
      else r.openCommitments.forEach(c=>appendBullet(body,c.text+' ['+(c.owner||'właściciel: do potwierdzenia')+'; '+(c.deadline||'termin: do potwierdzenia')+']',c.sourceUrl));
      body.append(el('h4','Ryzyka i otwarte pytania'));
      if(!r.openRisks.length&&!r.openQuestions.length)body.append(el('p','Brak zapisanych ryzyk i otwartych pytań.','muted'));
      r.openRisks.forEach(x=>appendBullet(body,'[Ryzyko] '+x.text,x.sourceUrl));
      r.openQuestions.forEach(x=>appendBullet(body,'[Pytanie] '+x.text,x.sourceUrl));
      if(r.gaps.length){body.append(el('h4','Luki do potwierdzenia'));r.gaps.forEach(g=>appendBullet(body,g));}
      body.append(btn('Kopiuj Brief (Markdown)',async()=>{try{await navigator.clipboard.writeText(r.markdown);toast('Skopiowano brief');}catch{toast('Schowek niedostępny');}},'accent'));
    }catch(e){body.replaceChildren(el('p',explain(e)));}
  }
  pick.onchange=loadBrief;
  await loadBrief();
}

async function productivityDialog(row){
  const out=dialog('Produktywność spotkania');
  const speakerInp=el('input');speakerInp.placeholder='Np. Anna (dla EN Coach i Moich zobowiązań)';
  const langSel=el('select');fillSelect(langSel,[['pl','Polski (follow-up)'],['en','English (follow-up)']],'pl');
  const runBtn=btn('Przelicz offline',()=>run(),'accent');
  field(out,'Twój mówca w transkrypcji',speakerInp);field(out,'Język follow-up',langSel);out.append(runBtn);
  const body=el('div');out.append(body);
  async function run(){
    runBtn.disabled=true;body.replaceChildren(el('p','Analiza offline transkrypcji...','muted'));
    try{
      const r=await api('productivity',{mode:'meeting',id:row.id,userSpeaker:speakerInp.value,language:langSel.value});
      body.replaceChildren();
      body.append(el('h4','Zobowiązania ('+r.commitmentsView.items.length+')'));
      r.commitmentsView.items.forEach(c=>appendBullet(body,'['+(c.direction==='mine'?'Moje':(c.direction==='others'?'Oczekuję':'Nieprzypisane'))+'] '+c.task+' | właściciel: '+(c.owner||'do potwierdzenia')+' | termin: '+(c.deadline||'do potwierdzenia'),c.sourceUrl));
      if(!r.commitmentsView.items.length)body.append(el('p','Brak wykrytych zobowiązań.','muted'));
      body.append(el('h4','Ryzyka i CR ('+r.risks.items.length+')'));
      r.risks.items.forEach(x=>appendBullet(body,'['+x.category+'/'+x.kind+(x.crCandidate?'/CR':'')+'] '+x.evidence+' -> '+x.question));
      if(!r.risks.items.length)body.append(el('p','Brak wykrytych ryzyk.','muted'));
      body.append(el('h4','Szkic maila follow-up (edycja lokalna — brak auto-wysyłki)'));
      const mail=el('textarea');mail.rows=8;mail.value=r.followUp.emailDraft.body;body.append(mail);
      body.append(btn('Kopiuj szkic maila',async()=>{try{await navigator.clipboard.writeText(mail.value);toast('Skopiowano szkic maila');}catch{toast('Schowek niedostępny');}}));
      body.append(el('h4','Proponowany diff Notion (wymaga akceptacji)'));
      r.followUp.notionUpdates.forEach(u=>{const lbl=el('label');const cb=el('input');cb.type='checkbox';lbl.append(cb,document.createTextNode(' '+u.section));body.append(lbl,el('pre',u.diffMarkdown,'bodytext'));});
      body.append(el('h4','Komunikacja angielska (EN Coach)'));
      body.append(el('p',r.english.summaryPl,'muted'));
      r.english.findings.forEach(f=>appendBullet(body,f.category+': "'+f.original+'" -> "'+f.improved+'" ('+f.explanationPl+')'));
      body.append(el('h4','Ocena spotkania · średnia: '+(r.performance.averageScore??'brak danych')));
      Object.entries(r.performance.rubric).forEach(([k,v])=>appendBullet(body,k+': '+(v.score??'brak danych')+'/5 — '+v.note));
    }catch(e){body.replaceChildren(el('p',explain(e)));}finally{runBtn.disabled=false;}
  }
  await run();
}

async function weeklyDialog(){
  const out=dialog('Brief i Raport tygodniowy');
  const cPick=el('select');
  const clients=[...new Set(rows.map(r=>r.client).filter(c=>c && !/nie ustalono|do sprawdzenia/i.test(c)))].sort((a,b)=>a.localeCompare(b,'pl'));
  fillSelect(cPick,[['','Wszyscy / wg filtrów'],...clients.map(c=>[c,c])],p.filters.client||'');
  const btnBrief=btn('Pokaż Brief klienta',()=>{$('dialog').close();briefDialog({client:cPick.value});});
  const btnWk=btn('Generuj raport tygodniowy',()=>loadWk(),'accent');
  field(out,'Klient (izolacja danych)',cPick);out.append(btnBrief,btnWk);
  const body=el('div');out.append(body);
  async function loadWk(){
    btnWk.disabled=true;body.replaceChildren(el('p','Liczenie raportu tygodniowego...','muted'));
    try{
      const ids=(selection.size?[...selection]:filtered().map(m=>m.id)).slice(0,15);
      const r=await api('productivity',{mode:'weekly',ids,client:cPick.value});
      body.replaceChildren();
      body.append(el('p','Przeanalizowano unikalnych spotkań: '+r.performanceWeekly.meetingsAnalyzed,'muted'));
      r.performanceWeekly.qualityNotes.forEach(n=>appendBullet(body,n));
      body.append(el('h4','Max 3 kroki rozwojowe na tydzień'));
      r.performanceWeekly.weeklyActions.forEach(a=>appendBullet(body,a.action+' (częstość: '+a.frequency+')'));
      body.append(el('h4','Otwarte zobowiązania ('+r.commitments.items.length+')'));
      r.commitments.items.slice(0,12).forEach(c=>appendBullet(body,c.task+' ['+(c.owner||'właściciel: do potwierdzenia')+'; '+(c.deadline||'termin: do potwierdzenia')+']',c.sourceUrl));
    }catch(e){body.replaceChildren(el('p',explain(e)));}finally{btnWk.disabled=false;}
  }
  await loadWk();
}
$('refresh').onclick=async()=>{try{status=await api('refresh');updateStatus();}catch(e){toast(explain(e));}};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('dialog').open&&!$('panel').hidden){closePanel();$('canvas').focus();}});
try{await reload(true);
  setInterval(async()=>{try{const next=await api('status');if(next.lastSync!==status.lastSync||next.syncing!==status.syncing||next.error!==status.error)await reload(false);}catch{ $('status').textContent='Utracono połączenie z FF Assistant.';}},1700);
}catch(e){$('status').textContent=explain(e);}
