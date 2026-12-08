'use strict';
const $=id=>document.getElementById(id);
let row=null, records=[], dirty=false, busy=false;
function notice(text='',error=false) {
  $('notice').textContent=text;$('notice').dataset.error=error;
}
async function api(route,method='GET',body={}) {
  const res=await fetch('/api/admin'+route,{method,cache:'no-store',headers:method==='GET'?{}:{'Content-Type':'application/json','X-Arena-Admin':'1'},body:method==='GET'?undefined:JSON.stringify(body)});
  const data=await res.json();
  if (!res.ok) {
    if(res.status===401){$('studio').hidden=true;$('logout').hidden=true;$('loginCard').hidden=false;}
    throw Error(data.error || '请求失败');
  }
  return data;
}
function cleanToLeave(){return !dirty || confirm('放弃尚未保存的修改？');}
function controls() {
  for(const btn of document.querySelectorAll('button')) btn.disabled=busy;
  if(!row) return;
  $('save').disabled=busy || !dirty;
  $('publish').disabled=busy || dirty || row.tested!==row.stamp;
  $('hide').disabled=busy || !row.visible;
  $('bundle').readOnly=busy;
  $('copyPrompt').disabled=busy || !$('prompt').value;
  $('state').textContent=dirty?'未保存':row.visible?'大厅 v'+row.active:row.active?'已下架':'草稿';
}
async function action(fn) {
  if(busy) return;
  busy=true;notice();controls();
  try {await fn();}catch(e){notice(e.message,true);}
  finally {busy=false;controls();}
}
function renderList() {
  $('list').replaceChildren(...records.map(r=>{
    const b=document.createElement('button'),n=document.createElement('strong'),s=document.createElement('span');
    n.textContent=r.name;s.textContent=r.visible?'v'+r.active:r.active?'已下架':'草稿';
    b.append(n,s);b.setAttribute('aria-current',String(row?.id===r.id));
    b.onclick=()=>action(async()=>{if(cleanToLeave()) await load(r.id);});return b;
  }));
}
function markDirty() {dirty=true;$('report').hidden=true;controls();}
function readDraft() {
  let value;
  try { value=JSON.parse($('bundle').value); } catch(e) { throw Error('JSON 格式错误：'+e.message); }
  if (!value || typeof value!=='object' || Array.isArray(value)) throw Error('请粘贴一个 AI 定义对象');
  const unknown=Object.keys(value).filter(k=>!['name','description','params','source'].includes(k));
  if(unknown.length) throw Error('未知字段：'+unknown.join('、'));
  return value;
}
function updateLine() {
  const el=$('bundle');$('line').textContent='JSON 第 '+el.value.slice(0,el.selectionStart).split('\n').length+' 行';
}
let prompts=new Map();
async function loadPrompts() {
  const res=await fetch('/admin/AI生成提示词.md');
  if(!res.ok) throw Error('提示词载入失败，请刷新重试');
  const sections=(await res.text()).split(/^## /m).slice(1);
  prompts=new Map(sections.map(section=>{
    const end=section.indexOf('\n');
    return [section.slice(0,end).trim(),section.slice(end+1).trim()];
  }));
}
function updatePrompt() {
  const key=[...prompts.keys()].find(k=>k.toLowerCase()===row.id || k===row.draft.name);
  const role=key ? prompts.get(key) : 'name 填 '+JSON.stringify(row.draft.name)+'。按以下简介设计独立玩法：'+(row.draft.description || '自行设计可移动、可开火的完整游戏 AI。');
  $('prompt').value=prompts.get('通用约定')+'\n\n'+role;
}
function display(next) {
  row=next;dirty=false;
  $('editor').hidden=!row;$('empty').hidden=Boolean(row);renderList();
  if(!row)return;
  $('title').textContent=row.draft.name;
  const {name,description,params,source}=row.draft;
  $('bundle').value=JSON.stringify({name,description,params,source:source.split('\n')},null,2);
  updatePrompt();
  const report=row.report;
  $('report').hidden=!report;
  if(report) {
    $('report').dataset.error=!report.ok;
    $('report').textContent=report.ok
      ? '试跑通过 · '+report.seconds+' 秒 · 实际移动 '+report.distance+' · 实际开火 '+report.shots+' 次'+(!report.distance&&!report.shots?'。本次没有移动或开火，请检查是否符合预期。':'')
      : '试跑失败\n'+report.error;
  }
  $('history').replaceChildren(...row.history.map(v=>{
    const box=document.createElement('div'),text=document.createElement('span'),btn=document.createElement('button');
    box.className='version';text.textContent='v'+v.v+' · '+v.name+' · '+new Date(v.created.replace(' ','T')+'Z').toLocaleString();
    btn.textContent='恢复此版';btn.onclick=()=>action(async()=>{
      if(confirm('用 v'+v.v+' 的内容生成一个新发布版本，并替换当前草稿？')) await mutate('rollback',{version:v.v},'已恢复并发布到大厅');
    });
    box.append(text,btn);return box;
  }));
  if(!row.history.length) $('history').textContent='暂无已发布版本';
  updateLine();controls();
}
async function summaries(){records=await api('/ais');}
async function load(id) {display(id?await api('/ais/'+id):null);}
async function enter() {
  await Promise.all([summaries(),loadPrompts()]);$('studio').hidden=false;$('loginCard').hidden=true;$('logout').hidden=false;
  await load(records[0]?.id);
}
async function mutate(op,extra={},msg='') {
  const id=row.id, result=await api('/ais/'+id+'/'+op,'POST',{stamp:row.stamp,...extra});
  await summaries();
  if(op==='delete') await load(records[0]?.id); else display(result);
  notice(msg);
}
async function save() {
  if(!dirty)return;
  const result=await api('/ais/'+row.id,'PUT',{draft:readDraft(),stamp:row.stamp});
  await summaries();display(result);
}
$('login').onsubmit=e=>{e.preventDefault();action(async()=>{await api('/login','POST',{password:$('password').value});$('password').value='';await enter();notice();});};
$('logout').onclick=()=>action(async()=>{if(cleanToLeave()){await api('/logout','POST');dirty=false;location.reload();}});
$('create').onclick=()=>action(async()=>{if(!cleanToLeave())return;const r=await api('/ais','POST');await summaries();display(r);$('bundle').focus();$('bundle').select();});
$('copy').onclick=()=>action(async()=>{await save();const r=await api('/ais','POST',{copy:row.id});await summaries();display(r);notice('已复制为独立草稿');});
$('save').onclick=()=>action(async()=>{await save();notice('草稿已保存');});
$('test').onclick=()=>action(async()=>{
  await save();notice('正在固定地图上模拟对局…');
  await mutate('test');
  const match=!row.report?.ok && /ai\.js:(\d+)/.exec(row.report?.error||'');
  if(match){
    const el=$('bundle'),lines=el.value.split('\n');
    const first=lines.findIndex(line=>line.startsWith('  "source": ['));
    const i=Math.min(lines.length-1,first+Number(match[1]));
    const pos=lines.slice(0,i).reduce((n,line)=>n+line.length+1,0);
    el.focus();el.setSelectionRange(pos,pos+lines[i].length);updateLine();
  }
});
$('publish').onclick=()=>action(()=>mutate('publish',{},'已发布，下一局生效'));
$('hide').onclick=()=>action(async()=>{if(cleanToLeave() && confirm('从大厅下架这个 AI？已开始的对局将继续使用原版本。')) await mutate('hide',{},'已下架');});
$('delete').onclick=()=>action(async()=>{if(confirm('永久删除「'+row.draft.name+'」的草稿和发布历史？')) await mutate('delete',{},'已删除');});
$('bundle').oninput=()=>{updateLine();markDirty();};
$('bundle').onkeyup=$('bundle').onclick=updateLine;
$('copyPrompt').onclick=async()=>{
  try {await navigator.clipboard.writeText($('prompt').value);notice('已复制当前 AI 的完整提示词');}
  catch {$('promptBox').open=true;$('prompt').focus();$('prompt').select();notice('提示词已选中，请复制');}
};
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue='';}});
document.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey) && e.key==='s' && row && !$('studio').hidden){e.preventDefault();$('save').click();}});
enter().catch(e=>{if($('loginCard').hidden)notice(e.message,true);else $('password').focus();});
