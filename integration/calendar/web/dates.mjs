const dateFormat = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Warsaw',year:'numeric',month:'2-digit',day:'2-digit'});
const timeFormat = new Intl.DateTimeFormat('pl-PL',{timeZone:'Europe/Warsaw',hour:'2-digit',minute:'2-digit'});
export function dayOf(value) {
  if (!value) return '';
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return value;
  const d=new Date(value);
  return Number.isNaN(+d) ? '' : dateFormat.format(d);
}
export function timeOf(value) {
  return value?.includes('T') && dayOf(value) ? timeFormat.format(new Date(value)) : '';
}
export const today = ()=>dayOf(new Date().toISOString());
export const date = iso=>new Date(iso+'T12:00:00Z');
export const iso = d=>d.toISOString().slice(0,10);
export function plus(day,count) { const d=date(day);d.setUTCDate(d.getUTCDate()+count);return iso(d); }
export const monday = day=>plus(day,-((date(day).getUTCDay()+6)%7));
export function month(day,n=0) { const d=date(day);d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+n);return iso(d); }
export function range(day,mode) {
  if (mode==='day') return [day,day];
  if (mode==='week') return [monday(day),plus(monday(day),6)];
  return [month(day),plus(month(day,1),-1)];
}
export function monthGrid(day) {
  const [start,end]=range(day,'month'), first=monday(start), last=plus(monday(end),6);
  const days=[];
  for(let d=first;d<=last;d=plus(d,1)) days.push(d);
  return days;
}
export function format(day,options){return day ? date(day).toLocaleDateString('pl-PL',{...options,timeZone:'UTC'}) : 'Bez daty';}
export function filterRows(rows,f={},matches=null) {
  return rows.filter(r=>{
    const d=dayOf(r.start);
    return (!matches || matches.has(r.id)) && (!f.client || r.client===f.client) && (!f.project || r.project===f.project)
      && (!f.category || r.category===f.category) && (!f.tag || r.tags.includes(f.tag)) && (!f.person || r.attendees.includes(f.person))
      && (!f.from || d>=f.from) && (!f.to || (!!d && d<=f.to))
      && (!f.privacy || (f.privacy==='private' ? r.category==='Prywatne' : r.category==='Praca'))
      && (!f.summary || (f.summary==='yes' ? Boolean(r.summary) : r.indexed && !r.summary))
      && (!f.transcript || (r.indexed && r.hasTranscript===(f.transcript==='yes')))
      && (!f.tasks || r.hasOpenTasks);
  }).sort((a,b)=>dayOf(a.start).localeCompare(dayOf(b.start)) || timeOf(a.start).localeCompare(timeOf(b.start)) || a.title.localeCompare(b.title,'pl'));
}

export function meetingAssignment({client, project}) {
  const known = [client, project].map(label => typeof label === 'string' ? label.trim() : '')
    .filter(label => label && !/^nie ustalono$/i.test(label));
  return [...new Set(known)].join(' · ') || 'Do przypisania';
}
