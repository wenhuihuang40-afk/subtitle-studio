(function(){"use strict";const C=window.SubtitleWorkbenchCore,E=window.SubEngine,$=s=>document.querySelector(s);let projects=[],cur=null,currentIndex=0,selected=new Set(),history=new C.History(100),mode="compact",saveTimer=null,mediaUrl=null,loop=false,searchMatches=[],searchPos=-1,glossaryDraft=[],reviewCategoryFilter="all",mediaDialogTrigger=null,splitFrame=0,manualSelectAt=0;
const LAYOUT_DEFAULTS={translation:{previewWidth:460,showVideo:true,showQuickEditor:true,showTimeline:true,showReview:false,showStatus:true},timing:{previewWidth:480,showVideo:true,showQuickEditor:false,showTimeline:true,showReview:false,showStatus:true},review:{previewWidth:420,showVideo:true,showQuickEditor:false,showTimeline:false,showReview:true,showStatus:true}};
const typeLabels={dialogue:"对话",narration:"旁白",onscreen:"屏幕文字",song:"歌词",sfx:"音效"},statusLabels={untranslated:"未翻译",translated:"已翻译",reviewed:"已校对",final:"已终审"};
function toast(text){const el=$("#toast");el.textContent=text;el.classList.add("show");clearTimeout(el._t);el._t=setTimeout(()=>el.classList.remove("show"),2600)}
function snapshot(){return cur?C.clone(cur):null}
function textHas(text,needle,caseSensitive,wholeWord){if(!needle)return false;const source=String(text||""),term=String(needle);if(wholeWord){const escaped=term.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");return new RegExp("\\b"+escaped+"\\b",caseSensitive?"":"i").test(source)}return caseSensitive?source.includes(term):source.toLowerCase().includes(term.toLowerCase())}
function runChecks(project){if(!project)return;C.checkProject(project.cues);const glossary=project.glossary||[];project.cues.forEach(cue=>{glossary.forEach(term=>{if(!term.zh||!textHas(cue.src,term.zh,term.caseSensitive,term.wholeWord))return;const accepted=[term.en].concat(String(term.variants||"").split(/[|;；]/)).map(v=>v.trim()).filter(Boolean);if(accepted.length&&!accepted.some(v=>textHas(cue.en,v,term.caseSensitive,term.wholeWord)))cue.risks.push({code:"term-missing",severity:"warning",title:"术语未命中",message:"原文含“"+term.zh+"”，译文应使用“"+term.en+"”或可接受变体",suggestedFix:term.en,fixable:false,category:"terminology"});String(term.forbidden||"").split(/[|;；]/).map(v=>v.trim()).filter(Boolean).forEach(v=>{if(textHas(cue.en,v,term.caseSensitive,term.wholeWord))cue.risks.push({code:"term-forbidden",severity:"error",title:"命中禁止译法",message:"“"+term.zh+"”使用了禁止译法“"+v+"”",suggestedFix:term.en,fixable:false,category:"terminology"})})})})}
function commit(label,before){if(!cur)return;runChecks(cur);history.push(label,before,cur);scheduleSave();renderAll()}
function setSaveLabel(text){$("#saveState").textContent=text;const status=$("#statusSave");if(status)status.textContent=text}
function scheduleSave(){if(!cur)return;setSaveLabel("正在保存");clearTimeout(saveTimer);saveTimer=setTimeout(saveNow,700)}
async function saveNow(){if(!cur)return;try{cur.updatedAt=Date.now();await C.storage.putProject(cur);setSaveLabel("已保存");renderProjects()}catch(e){setSaveLabel("保存失败");toast("保存失败："+e.message)}}
function parseImported(text,name){const parsed=E.parseSubtitle(text);if(!parsed.cues.length)throw Error("没有解析到字幕");const p=C.migrateProject({id:"p"+Date.now(),name:name.replace(/\.[^.]+$/,""),sourceFormat:parsed.format,cues:parsed.cues},0);runChecks(p);return p}
function buildTranslationMatches(translated){const matches=[];if(translated.length===cur.cues.length){translated.forEach((cue,i)=>matches.push({target:i,text:String(cue.src||cue.en||"")}));return matches}const used=new Set();translated.forEach((cue,i)=>{let best=-1,bestDistance=Infinity;cur.cues.forEach((target,index)=>{if(used.has(index))return;const distance=Math.abs(Number(target.start)-Number(cue.start));if(distance<bestDistance){bestDistance=distance;best=index}});if(best>=0&&bestDistance<=1500){used.add(best);matches.push({target:best,text:String(cue.src||cue.en||"")})}else if(i<cur.cues.length&&!used.has(i)){used.add(i);matches.push({target:i,text:String(cue.src||cue.en||"")})}});return matches}
async function importTranslationText(text,fileName){if(!cur)throw Error("请先打开或导入原文字幕项目");const parsed=E.parseSubtitle(text),matches=buildTranslationMatches(parsed.cues).filter(m=>m.text.trim()),editable=matches.filter(m=>!cur.cues[m.target].locked&&cur.cues[m.target].status!=="final"),overwrites=editable.filter(m=>cur.cues[m.target].en.trim()).length,skipped=matches.length-editable.length;if(!editable.length)throw Error("没有可写入的译文；锁定或已终审字幕不会被覆盖");const message="将从“"+fileName+"”导入 "+editable.length+" 条译文"+(overwrites?"，覆盖 "+overwrites+" 条现有译文":"")+(skipped?"，跳过 "+skipped+" 条锁定或终审字幕":"")+"。此操作可以撤销。";if(!await uiConfirm(message,{title:"导入翻译字幕"}))return 0;const before=snapshot();editable.forEach(item=>{const cue=cur.cues[item.target];cue.en=item.text.trim();cue.lines=cue.en.includes("\n")?cue.en.split("\n"):null;cue.status="translated";cue.updatedAt=Date.now()});commit("导入翻译字幕",before);return editable.length}
function newBlank(){const now=Date.now(),p=C.migrateProject({id:"p"+now,name:"未命名项目",cues:[{start:0,end:2000,src:"",en:""}]},0);projects.unshift(p);openProject(p);scheduleSave()}
async function openProject(p){
  cur=p;currentIndex=0;selected.clear();history=new C.History(100);runChecks(cur);renderAll();
  /* 恢复该项目此前保存的媒体（视频/音频），并通知音频模块同步文件与波形 */
  let restored=false;
  try{
    if(mediaUrl){URL.revokeObjectURL(mediaUrl);mediaUrl=null}
    const m=$("#media");
    if(p.mediaRef){
      const rec=await C.storage.getMedia(p.mediaRef);
      if(rec&&rec.blob){
        mediaUrl=URL.createObjectURL(rec.blob);
        m.src=mediaUrl;m.load();
        $("#mediaEmpty").hidden=true;
        $("#mediaStage").classList.toggle("audio",String(rec.type||"").startsWith("audio"));
        document.dispatchEvent(new CustomEvent("studio:media-restored",{detail:{blob:rec.blob,name:rec.name||"",type:rec.type||""}}));
        restored=true;
      }
    }
  }catch(e){/* 恢复失败不影响字幕功能 */}
  if(!restored){
    const m=$("#media");
    m.removeAttribute("src");m.load();$("#mediaEmpty").hidden=false;
    $("#mediaStage").classList.remove("audio");
    document.dispatchEvent(new CustomEvent("studio:media-restored",{detail:{blob:null}}));
  }
}
function layoutStore(){const settings=C.storage.settings.read(),saved=settings.layouts||{};return{activePreset:saved.activePreset||"translation",translation:Object.assign({},LAYOUT_DEFAULTS.translation,saved.translation||{}),timing:Object.assign({},LAYOUT_DEFAULTS.timing,saved.timing||{}),review:Object.assign({},LAYOUT_DEFAULTS.review,saved.review||{})}}
function writeLayouts(value){const settings=C.storage.settings.read();settings.layouts=value;C.storage.settings.write(settings)}
function activeLayout(){const layouts=layoutStore();return{layouts,preset:layouts.activePreset,config:layouts[layouts.activePreset]}}
function applyLayout(preset){const state=layoutStore();if(preset&&LAYOUT_DEFAULTS[preset]&&preset!=="timing")state.activePreset=preset;if(preset==="review")state.review.showReview=true;if(!LAYOUT_DEFAULTS[state.activePreset]||state.activePreset==="timing")state.activePreset="translation";const config=state[state.activePreset];writeLayouts(state);const work=$("#workspace"),editor=$("#editor");work.dataset.preset=state.activePreset;work.style.setProperty("--preview-panel-width",Math.max(260,Math.min(700,Number(config.previewWidth)||270))+"px");work.classList.toggle("hide-video",!config.showVideo);work.classList.toggle("show-quick",!!config.showQuickEditor);work.classList.toggle("show-timeline",!!config.showTimeline);work.classList.toggle("show-review",!!config.showReview);work.classList.toggle("show-status",config.showStatus!==false);if(editor)editor.classList.toggle("review-open",!!config.showReview);document.querySelectorAll("[data-preset]").forEach(b=>{if(b.id==="workspace"){b.classList.remove("active");return}b.classList.toggle("active",b.dataset.preset===state.activePreset)});document.querySelectorAll("[data-view-toggle]").forEach(input=>{input.checked=Boolean(config[input.dataset.viewToggle])});const label={translation:"翻译布局",review:"复检布局",timing:"翻译布局"}[state.activePreset];$("#statusPreset").textContent=label;renderTimeline()}
function updateLayoutValue(key,value){const state=layoutStore();state[state.activePreset][key]=value;writeLayouts(state);applyLayout()}
function resetLayout(all){const state=layoutStore();if(all){const fresh={activePreset:"translation",translation:C.clone(LAYOUT_DEFAULTS.translation),timing:C.clone(LAYOUT_DEFAULTS.timing),review:C.clone(LAYOUT_DEFAULTS.review)};writeLayouts(fresh)}else state[state.activePreset]=C.clone(LAYOUT_DEFAULTS[state.activePreset]),writeLayouts(state);applyLayout();toast(all?"已恢复全部默认布局":"已恢复当前布局默认值")}
function renderQuickEditor(){if(!cur||!cur.cues.length)return;const cue=cur.cues[currentIndex];$("#quickIndex").textContent="#"+(currentIndex+1);$("#quickStart").value=C.formatTimecode(cue.start,false);$("#quickEnd").value=C.formatTimecode(cue.end,false);$("#quickDuration").textContent=((cue.end-cue.start)/1000).toFixed(3)+"s";if(document.activeElement!==$("#quickSrc"))$("#quickSrc").value=cue.src;if(document.activeElement!==$("#quickEn"))$("#quickEn").value=cue.lines&&cue.lines.length?cue.lines.join("\n"):cue.en;$("#quickStatus").value=cue.status;$("#quickLocked").checked=cue.locked;$("#quickSpeaker").value=cue.speaker||"";$("#quickType").value=cue.type||"dialogue";$("#quickNotes").value=cue.notes||"";
const fullBox=$("#quickFullEnWrap");if(fullBox){const hasFull=Boolean(cue.fullEn&&cue.fullEn!==cue.en);fullBox.hidden=!hasFull;const b=$("#quickFullEn");if(b)b.value=hasFull?cue.fullEn:"";const note=$("#quickCondenseNote");if(note)note.textContent=cue.condenseNote||""}
const chars=String(cue.en||"").replace(/\s/g,"").length,cps=(cue.end-cue.start)>0?chars/((cue.end-cue.start)/1000):0;$("#quickMetrics").textContent=chars+"字符 · CPS "+cps.toFixed(1);const riskBox=$("#quickRisk"),riskCount=$("#quickRiskCount");if(riskBox){riskBox.replaceChildren();if(!cue.risks.length){const empty=document.createElement("div");empty.className="risk-empty";empty.textContent="当前没有问题 · 点击「运行检查」可重新复检";riskBox.append(empty);if(riskCount)riskCount.textContent="0 条问题"}else{if(riskCount)riskCount.textContent=cue.risks.length+" 条问题";cue.risks.forEach(r=>{const row=document.createElement("div");row.className="risk-row "+(r.severity||"info");const level=document.createElement("span");level.className="risk-level";level.textContent=r.severity==="error"?"错误":r.severity==="warning"?"警告":"提示";const body=document.createElement("div"),title=document.createElement("strong"),msg=document.createElement("span");title.textContent=r.title||"风险提示";msg.textContent=r.message||"";body.append(title,msg);row.append(level,body);row.title="点击查看复检汇总";row.onclick=()=>{applyLayout("review");renderReview();const target=Array.from(document.querySelectorAll(".review-item")).find(x=>x.textContent.indexOf("#"+(currentIndex+1)+" ")===0);if(target)target.scrollIntoView({block:"nearest"})};riskBox.append(row)})}}}
function updateTimelinePlayhead(ms){const head=$("#timelinePlayhead");if(!head||!cur)return;const maxEnd=Math.max(1,...cur.cues.map(c=>c.end));head.style.left=Math.max(0,Math.min(100,(ms||0)/maxEnd*100))+"%"}
function renderStatusBar(){const total=cur?cur.cues.length:0,translated=cur?cur.cues.filter(c=>c.en.trim()).length:0,risks=cur?cur.cues.flatMap(c=>c.risks):[];$("#statusCue").textContent="字幕 "+(cur?currentIndex+1:"—")+" / "+(total||"—");$("#statusTranslated").textContent="已译 "+translated;$("#statusUntranslated").textContent="未译 "+(total-translated);$("#statusErrors").textContent="错误 "+risks.filter(r=>r.severity==="error").length;$("#statusWarnings").textContent="警告 "+risks.filter(r=>r.severity==="warning").length;$("#statusTime").textContent=C.formatTimecode($("#media").currentTime*1000||0,false);$("#projectFormat").textContent=cur?String(cur.sourceFormat||"srt").toUpperCase():"—";$("#topExportBtn").disabled=!cur}
function timelineMaxEnd(){return Math.max(1,...(cur&&cur.cues?cur.cues.map(c=>c.end):[0]))}
function timelineHoverTip(){
  let tip=document.getElementById("timelineHoverTip");
  if(!tip){tip=document.createElement("div");tip.id="timelineHoverTip";tip.className="time-hover-tip";document.body.appendChild(tip)}
  return tip;
}
function bindTimelineHover(){
  const track=$("#timelineTrack");if(!track||track._hoverBound)return;track._hoverBound=true;
  const head=document.createElement("div");head.className="timeline-hover-line";head.id="timelineHoverLine";track.appendChild(head);
  track.addEventListener("pointermove",e=>{
    if(!cur||!cur.cues||!cur.cues.length)return;
    const r=track.getBoundingClientRect();if(!r.width)return;
    const x=Math.max(0,Math.min(r.width,e.clientX-r.left));
    const ms=x/r.width*timelineMaxEnd();
    const tip=timelineHoverTip();
    tip.textContent=C.formatTimecode(ms,false);
    tip.style.display="block";
    let lx=e.clientX+12,ty=e.clientY-30;
    if(lx+tip.offsetWidth>window.innerWidth-8)lx=e.clientX-tip.offsetWidth-12;
    if(ty<4)ty=e.clientY+14;
    tip.style.left=lx+"px";tip.style.top=ty+"px";
    head.style.left=x+"px";head.style.display="block";
  });
  track.addEventListener("pointerleave",()=>{
    const tip=document.getElementById("timelineHoverTip");if(tip)tip.style.display="none";
    const h=document.getElementById("timelineHoverLine");if(h)h.style.display="none";
  });
}
function renderTimeline(){const box=$("#timelineBlocks");const ruler=$(".timeline-ruler");if(!box||!cur)return;const maxEnd=timelineMaxEnd();
  /* 刻度尺：整秒对齐的自适应步长，绝对定位；配合 CSS 无 flex，刻度不挤不丢 */
  if(ruler){
    ruler.replaceChildren();
    const totalSec=maxEnd/1000;
    const cands=[1,2,5,10,15,30,60,120,300,600];let step=cands[cands.length-1];
    for(const c of cands){if(totalSec/c<=10){step=c;break;}}
    const stepMs=step*1000;
    for(let t=0;t<=maxEnd+1e-6;t+=stepMs){
      const tick=document.createElement("span");tick.className="timeline-tick";
      tick.style.left=(t/maxEnd*100)+"%";
      tick.textContent=C.formatTimecode(t,false).slice(3,8);
      ruler.append(tick)
    }
  }
  box.replaceChildren();cur.cues.slice(0,120).forEach((cue,index)=>{
    const block=document.createElement("span");
    block.style.left=(cue.start/maxEnd*100)+"%";
    block.style.width=Math.max(1.2,(cue.end-cue.start)/maxEnd*100)+"%";
    const full=C.formatTimecode(cue.start,false)+" --> "+C.formatTimecode(cue.end,false);
    block.title="#"+(index+1)+" "+full;
    block.textContent=C.formatTimecode(cue.start,false).slice(3,8);
    block.onclick=()=>selectIndex(index,true,true);box.append(block)
  });updateTimelinePlayhead($("#media").currentTime*1000);bindTimelineHover()}
function renderProjects(){const box=$("#projectList"),empty=$("#emptyRecent");box.replaceChildren();if(empty)empty.replaceChildren();if(!projects.length){const e=document.createElement("div");e.className="menu-caption";e.textContent="暂无最近项目";box.append(e);return}projects.sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0)).forEach((p,projectIndex)=>{const row=document.createElement("div");row.className="project-item"+(cur&&cur.id===p.id?" active":"");row.setAttribute("role","menuitem");row.tabIndex=0;const wrap=document.createElement("span"),name=document.createElement("span"),meta=document.createElement("small"),del=document.createElement("button");name.textContent=p.name;meta.textContent=new Date(p.updatedAt||p.createdAt).toLocaleDateString()+" · "+p.cues.length+"条 · "+String(p.sourceFormat||"srt").toUpperCase();wrap.append(name,meta);del.textContent="×";del.className="icon-btn";del.setAttribute("aria-label","删除项目 "+p.name);del.onclick=async ev=>{ev.stopPropagation();if(!await uiConfirm("确定删除项目“"+p.name+"”？",{title:"删除项目",danger:true,okText:"删除"}))return;await C.storage.deleteProject(p.id);if(p.mediaRef){try{await C.storage.deleteMedia(p.mediaRef)}catch(_){}}projects=projects.filter(x=>x.id!==p.id);if(cur&&cur.id===p.id)cur=null;renderAll()};row.onclick=()=>{openProject(p);closeMenus()};row.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();row.click()}};row.append(wrap,del);box.append(row);if(empty&&projectIndex<5){const recent=document.createElement("button");recent.className="secondary-action";recent.textContent=p.name+" · "+p.cues.length+"条";recent.onclick=()=>openProject(p);empty.append(recent)}})}
function optionSelect(values,labels,value,cls){const s=document.createElement("select");s.className=cls||"";values.forEach(v=>{const o=document.createElement("option");o.value=v;o.textContent=labels[v]||v;o.selected=v===value;s.append(o)});return s}
function renderCues(){const box=$("#cueList");box.replaceChildren();box.classList.toggle("detail-mode",mode==="detail");if(!cur)return;const head=document.createElement("div");head.className="cue-header";["","序号","入点","出点","时长","原文","译文","状态","问题"].forEach(t=>{const s=document.createElement("span");s.textContent=t;head.append(s)});box.append(head);cur.cues.forEach((cue,i)=>{if($("#onlyProblems").checked&&!cue.risks.length)return;if($("#onlyUntranslated").checked&&cue.status!=="untranslated")return;const row=document.createElement("div");row.className="cue-row"+(i===currentIndex?" current":"")+(cue.risks.some(r=>r.severity==="error")?" has-error":"");row.dataset.index=i;row.ondblclick=()=>selectIndex(i,true);row.onclick=e=>{if(!e.target.closest("input,textarea,select,button")){selectIndex(i,true)}};
const selCell=document.createElement("div");selCell.className="select-cell";const cb=document.createElement("input");cb.type="checkbox";cb.checked=selected.has(i);cb.setAttribute("aria-label","选择第 "+(i+1)+" 条字幕");cb.onchange=()=>{cb.checked?selected.add(i):selected.delete(i);renderSelection()};selCell.append(cb);
const idx=document.createElement("div");idx.className="index";idx.textContent=String(i+1);
const start=fieldInput(cue,i,"start"),end=fieldInput(cue,i,"end");
const speakerCell=document.createElement("div");speakerCell.className="duration-cell";speakerCell.textContent=((cue.end-cue.start)/1000).toFixed(3)+"s";
const srcCell=document.createElement("div"),src=document.createElement("textarea");src.value=cue.src;src.placeholder="原文";src.addEventListener("focus",()=>selectIndex(i,true));src.addEventListener("change",()=>editField(i,"src",src.value,"修改原文"));srcCell.append(src);
const enCell=document.createElement("div"),en=document.createElement("textarea");en.value=cue.lines&&cue.lines.length?cue.lines.join("\n"):cue.en;en.placeholder="译文";en.addEventListener("focus",()=>selectIndex(i,true));en.addEventListener("change",()=>{const before=snapshot();cue.en=en.value;cue.lines=en.value.includes("\n")?en.value.split("\n"):null;cue.status=en.value.trim()?"translated":"untranslated";cue.updatedAt=Date.now();commit("修改译文",before)});enCell.append(en);
const statusCell=document.createElement("div");statusCell.className="status-cell";const status=optionSelect(C.STATUSES,statusLabels,cue.status);status.onchange=()=>editField(i,"status",status.value,"修改状态");const type=optionSelect(C.TYPES,typeLabels,cue.type);type.onchange=()=>editField(i,"type",type.value,"修改类型");const lock=document.createElement("label"),lockCb=document.createElement("input");lockCb.type="checkbox";lockCb.checked=cue.locked;lockCb.onchange=()=>editField(i,"locked",lockCb.checked,lockCb.checked?"锁定字幕":"解锁字幕");lock.append(lockCb,document.createTextNode("锁定"));statusCell.append(status,type,lock);
const risk=document.createElement("div");cue.risks.slice(0,3).forEach(r=>{const p=document.createElement("span");p.className="risk-pill "+r.severity;p.textContent=r.severity==="error"?"错误":r.severity==="warning"?"警告":"提示";p.title=r.message;risk.append(p)});if(!cue.risks.length){const ok=document.createElement("span");ok.className="risk-pill";ok.textContent="通过";risk.append(ok)}row.append(selCell,idx,start,end,speakerCell,srcCell,enCell,statusCell,risk);box.append(row)})}
function fieldInput(cue,i,key){const cell=document.createElement("div"),input=document.createElement("input");input.value=C.formatTimecode(cue[key],false);input.setAttribute("aria-label",(key==="start"?"入点":"出点")+"时间码");input.addEventListener("focus",()=>selectIndex(i,true));input.addEventListener("change",()=>{try{const before=snapshot(),value=C.parseTimecode(input.value);if(key==="start")C.setTimes(cue,value,cue.end);else C.setTimes(cue,cue.start,value);commit("修改时间码",before)}catch(e){input.value=C.formatTimecode(cue[key],false);toast(e.message)}});cell.append(input);return cell}
function editField(i,key,value,label){const before=snapshot();cur.cues[i][key]=value;cur.cues[i].updatedAt=Date.now();commit(label,before)}
function renderSelection(){const n=selected.size;$("#selectionInfo").textContent=n?"已选 "+n+" 条":"当前第 "+(currentIndex+1)+" 条";$("#batchCount").textContent="已选 "+n+" 条";$("#batchBar").classList.toggle("visible",n>0)}
function renderReview(){const box=$("#reviewList");box.replaceChildren();if(!cur)return;const sev=$("#riskSeverity").value;let count=0;cur.cues.forEach((cue,i)=>cue.risks.forEach(r=>{if(sev!=="all"&&r.severity!==sev)return;if(reviewCategoryFilter==="untranslated"&&r.code!=="untranslated")return;if(reviewCategoryFilter==="terminology"&&r.category!=="terminology")return;count++;const item=document.createElement("div");item.className="review-item "+r.severity;const title=document.createElement("strong"),msg=document.createElement("span");title.textContent="#"+(i+1)+" "+r.title;msg.textContent=r.message;item.append(title,msg);item.onclick=()=>selectIndex(i,true,true);box.append(item)}));if(!count){const e=document.createElement("div");e.className="review-summary";e.textContent="当前筛选下没有风险";box.append(e)}const all=cur.cues.flatMap(c=>c.risks);$("#stats").textContent="共 "+cur.cues.length+" 条 · 错误 "+all.filter(r=>r.severity==="error").length+" · 警告 "+all.filter(r=>r.severity==="warning").length+" · 提示 "+all.filter(r=>r.severity==="info").length}
function renderAll(){renderProjects();const has=!!cur;$("#emptyState").hidden=has;$("#editor").hidden=!has;if(has){$("#projectName").textContent=cur.name;renderCues();renderReview();renderSelection();renderQuickEditor();renderStatusBar();renderTimeline();syncButtons()}else{$("#projectName").textContent="未打开项目";$("#cueList").replaceChildren();$("#reviewList").replaceChildren();renderStatusBar()}applyLayout()}
function syncButtons(){$("#undoBtn").disabled=!history.canUndo;$("#redoBtn").disabled=!history.canRedo;const modeBtn=$("#modeBtn");if(modeBtn)modeBtn.textContent=mode==="compact"?"详细模式":"紧凑模式"}
function scrollCueRowIntoList(row){const list=$("#cueList");if(!row||!list)return;const header=list.querySelector(".cue-header"),headerHeight=header?header.offsetHeight:0,listRect=list.getBoundingClientRect(),rowRect=row.getBoundingClientRect(),rowTop=list.scrollTop+(rowRect.top-listRect.top),rowBottom=rowTop+rowRect.height,viewTop=list.scrollTop+headerHeight,viewBottom=list.scrollTop+list.clientHeight;if(rowTop<viewTop)list.scrollTop=Math.max(0,rowTop-headerHeight-6);else if(rowBottom>viewBottom)list.scrollTop=Math.max(0,rowBottom-list.clientHeight+8)}
function updateBackToTop(){const list=$("#cueList"),review=$("#reviewList"),pageTop=document.scrollingElement?document.scrollingElement.scrollTop:0;$("#backToTop").classList.toggle("visible",pageTop>160||(list&&list.scrollTop>160)||(review&&review.scrollTop>160))}
function goToWorkbenchTop(){const list=$("#cueList"),review=$("#reviewList");if(list)list.scrollTop=0;if(review)review.scrollTop=0;if(document.scrollingElement)document.scrollingElement.scrollTop=0;window.scrollTo(0,0);requestAnimationFrame(updateBackToTop)}
function selectIndex(i,seek,doScroll){if(!cur||!cur.cues.length)return;manualSelectAt=Date.now();const next=Math.max(0,Math.min(cur.cues.length-1,i)),changed=next!==currentIndex;currentIndex=next;if(changed){document.querySelectorAll(".cue-row.current").forEach(r=>r.classList.remove("current"));const active=$(".cue-row[data-index='"+currentIndex+"']");if(active)active.classList.add("current")}renderSelection();renderQuickEditor();renderStatusBar();const row=$(".cue-row[data-index='"+currentIndex+"']");if(row&&doScroll)scrollCueRowIntoList(row);if(mediaUrl){if(seek)$("#media").currentTime=cur.cues[currentIndex].start/1000;updateOverlay()}else{$("#subtitleOverlay").textContent=""}updateBackToTop()}
function updateOverlay(){if(!cur)return;const media=$("#media"),ms=media.currentTime*1000;const i=cur.cues.findIndex(c=>ms>=c.start&&ms<c.end);const ae=document.activeElement;const editing=ae&&(ae.closest("#cueList, #quickEditor")||/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName));if(i>=0&&i!==currentIndex&&!media.seeking&&!editing&&Date.now()-manualSelectAt>1500){currentIndex=i;document.querySelectorAll(".cue-row.current").forEach(r=>r.classList.remove("current"));const activeRow=$(".cue-row[data-index='"+currentIndex+"']");if(activeRow)activeRow.classList.add("current");renderSelection();renderQuickEditor()}const cue=i>=0?cur.cues[i]:null;$("#subtitleOverlay").textContent=cue?(cue.lines&&cue.lines.length?cue.lines.join("\n"):cue.en):"";$("#mediaClock").textContent=C.formatTimecode(ms,false);$("#largeClock").textContent=C.formatTimecode(ms,false);$("#statusTime").textContent=C.formatTimecode(ms,false);if(loop&&cue&&ms>=cue.end)media.currentTime=cue.start/1000;updateTimelinePlayhead(ms)}
function frameStep(dir){const fps=Number($("#frameRate").value)||25,media=$("#media");media.currentTime=Math.max(0,media.currentTime+dir/fps)}
function mutateStructure(label,fn){if(!cur)return;const before=snapshot();try{fn();C.renumber(cur.cues);currentIndex=Math.max(0,Math.min(currentIndex,cur.cues.length-1));commit(label,before)}catch(e){toast(e.message)}}
function makeCue(at){return C.migrateCue({start:at,end:at+2000,src:"",en:""},0,Date.now())}
function addCue(after){mutateStructure("新增字幕",()=>{const i=currentIndex+(after?1:0),base=cur.cues[currentIndex],at=after?(base?base.end:0):(base?Math.max(0,base.start-2000):0);cur.cues.splice(i,0,makeCue(at));currentIndex=i})}
function splitCurrent(){if(!cur)return;const row=$(".cue-row[data-index='"+currentIndex+"'] textarea:nth-of-type(1)");const focused=document.activeElement,field=focused&&focused.closest(".cue-row")&&focused.tagName==="TEXTAREA"?(focused.placeholder==="原文"?"src":"en"):"en";const text=cur.cues[currentIndex][field]||"";const position=focused&&focused.tagName==="TEXTAREA"?focused.selectionStart:Math.floor(text.length/2);mutateStructure("拆分字幕",()=>C.splitCue(cur.cues,currentIndex,{field,position,at:mediaUrl?$("#media").currentTime*1000:NaN,minDuration:300}))}
function undo(){if(!cur)return;const restored=history.undo(cur);if(restored){const i=projects.findIndex(p=>p.id===cur.id);cur=C.migrateProject(restored,0);projects[i]=cur;scheduleSave();renderAll()}}
function redo(){if(!cur)return;const restored=history.redo(cur);if(restored){const i=projects.findIndex(p=>p.id===cur.id);cur=C.migrateProject(restored,0);projects[i]=cur;scheduleSave();renderAll()}}
function download(name,content,type){const a=document.createElement("a"),url=URL.createObjectURL(new Blob([content],{type:type||"text/plain;charset=utf-8"}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
function searchOptions(){return{fields:[$("#searchSrc").checked&&"src",$("#searchEn").checked&&"en",$("#searchSpeaker").checked&&"speaker"].filter(Boolean),caseSensitive:$("#searchCase").checked,wholeWord:$("#searchWord").checked,regex:$("#searchRegex").checked}}
function refreshSearch(){try{searchMatches=C.searchCues(cur.cues,$("#searchQuery").value,searchOptions()).matches;searchPos=Math.min(searchPos,searchMatches.length-1);$("#searchResult").textContent="命中 "+searchMatches.length+" 处"}catch(e){searchMatches=[];$("#searchResult").textContent="错误："+e.message}}
function jumpMatch(delta){refreshSearch();if(!searchMatches.length)return;searchPos=(searchPos+delta+searchMatches.length)%searchMatches.length;selectIndex(searchMatches[searchPos].index,true,true)}
function newGlossaryTerm(){return{zh:"",en:"",variants:"",forbidden:"",caseSensitive:false,wholeWord:false,note:"",category:""}}
function renderGlossary(){const body=$("#glossaryBody");body.replaceChildren();const items=glossaryDraft;$("#glossaryCount").textContent=items.length+" 个术语";$("#glossaryEmpty").hidden=items.length>0;items.forEach((term,index)=>{const row=document.createElement("tr");const inputCell=(value,field,placeholder)=>{const td=document.createElement("td"),input=document.createElement("input");input.value=value||"";input.placeholder=placeholder;input.dataset.field=field;input.dataset.index=index;td.append(input);return td};row.append(inputCell(term.zh,"zh","中文术语"),inputCell(term.en,"en","指定英文"),inputCell(term.variants,"variants","用 | 分隔"),inputCell(term.forbidden,"forbidden","用 | 分隔"));const matchTd=document.createElement("td"),options=document.createElement("div");options.className="match-options";[["caseSensitive","大小写敏感"],["wholeWord","全词匹配"]].forEach(([field,label])=>{const l=document.createElement("label"),cb=document.createElement("input");cb.type="checkbox";cb.checked=Boolean(term[field]);cb.dataset.field=field;cb.dataset.index=index;l.append(cb,document.createTextNode(label));options.append(l)});matchTd.append(options);const meta=document.createElement("td"),metaBox=document.createElement("div");metaBox.className="meta-fields";[["category","分类"],["note","备注"]].forEach(([field,placeholder])=>{const input=document.createElement("input");input.value=term[field]||"";input.placeholder=placeholder;input.dataset.field=field;input.dataset.index=index;metaBox.append(input)});meta.append(metaBox);const action=document.createElement("td"),del=document.createElement("button");del.type="button";del.className="danger-text";del.textContent="删除";del.dataset.deleteGlossary=index;action.append(del);row.append(matchTd,meta,action);body.append(row)})}
function openGlossary(){if(!cur)return toast("请先创建项目");glossaryDraft=C.clone(cur.glossary||[]);renderGlossary();$("#glossaryDialog").showModal()}
function csvCell(value){const s=String(value==null?"":value);return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s}
function glossaryCSV(){const header=["中文术语","指定英文","可接受变体","禁止译法","大小写敏感","全词匹配","分类","备注"];return [header].concat((cur.glossary||[]).map(t=>[t.zh,t.en,t.variants,t.forbidden,t.caseSensitive?"是":"否",t.wholeWord?"是":"否",t.category,t.note])).map(row=>row.map(csvCell).join(",")).join("\r\n")+"\r\n"}
function importGlossaryCSV(text){const rows=C.parseCSV(text);if(!rows.length)return[];const headers=rows[0].map(v=>String(v).trim());const named=headers.some(h=>h==="中文术语"||h.toLowerCase()==="zh");const data=named?rows.slice(1):rows;const index=name=>headers.indexOf(name);return data.filter(r=>r.some(v=>String(v).trim())).map(r=>({zh:String(r[named?Math.max(0,index("中文术语")):0]||"").trim(),en:String(r[named?Math.max(1,index("指定英文")):1]||"").trim(),variants:String(r[named?Math.max(2,index("可接受变体")):2]||"").trim(),forbidden:String(r[named?Math.max(3,index("禁止译法")):3]||"").trim(),caseSensitive:/^(是|true|1)$/i.test(String(r[named?Math.max(4,index("大小写敏感")):4]||"")),wholeWord:/^(是|true|1)$/i.test(String(r[named?Math.max(5,index("全词匹配")):5]||"")),category:String(r[named?Math.max(6,index("分类")):6]||"").trim(),note:String(r[named?Math.max(7,index("备注")):7]||"").trim()}))}
function showAIProgress(total){$("#aiProgress").hidden=false;$("#aiProgressStatus").className="ai-progress-status running";$("#aiProgressStatus").textContent="翻译中";$("#aiProgressCurrent").textContent="正在准备翻译";$("#aiProgressCount").textContent="0 / "+total;$("#aiProgressBar").max=Math.max(1,total);$("#aiProgressBar").value=0;$("#aiProgressSource").textContent="正在整理待翻译字幕…";$("#aiProgressError").hidden=true;$("#aiProgressError").textContent="";$("#closeAiProgress").hidden=true}
function updateAIProgress(current,total,source,completed,stage){$("#aiProgressCurrent").textContent="正在"+(stage||"翻译")+"第 "+current+" 句";$("#aiProgressCount").textContent=completed+" / "+total;$("#aiProgressBar").value=completed;$("#aiProgressSource").textContent=source||"（此条原文为空）"}
function completeAIProgress(total,condensed){$("#aiProgressStatus").className="ai-progress-status complete";$("#aiProgressStatus").textContent="已完成";$("#aiProgressCurrent").textContent="全部字幕翻译完成";$("#aiProgressCount").textContent=total+" / "+total;$("#aiProgressBar").value=total;$("#aiProgressSource").textContent="已完成 "+total+" 条翻译"+(condensed?"，其中 "+condensed+" 条进行了缩译":"")+"。";$("#closeAiProgress").hidden=false}
function failAIProgress(current,total,error){$("#aiProgressStatus").className="ai-progress-status failed";$("#aiProgressStatus").textContent="翻译失败";$("#aiProgressCurrent").textContent="第 "+current+" 句翻译失败";$("#aiProgressCount").textContent=Math.max(0,current-1)+" / "+total;$("#aiProgressError").textContent=error;$("#aiProgressError").hidden=false;$("#closeAiProgress").hidden=false}
async function llmJsonCall(payload){
  const res=await window.studioCallLLM(payload);
  if(!res.ok)throw Error("API 请求失败：HTTP "+res.status+" "+(await res.text()).slice(0,120));
  const data=await res.json(),content=data.choices&&data.choices[0]&&data.choices[0].message&&data.choices[0].message.content;
  if(!content)throw Error("模型没有返回内容");
  let json;try{json=JSON.parse(String(content).replace(/^```(?:json)?\s*|\s*```$/g,"").trim())}catch(_){throw Error("模型返回内容不是合法 JSON")}
  return json;
}
function specOptions(){
  const base=E.SPECS[(cur&&cur.specKey)||"netflix"]||E.SPECS.netflix;
  const spec=cur&&cur.specKey==="custom"&&cur.customSpec?Object.assign({},base,cur.customSpec):base;
  return {maxCps:spec.maxCps,maxChars:spec.maxCharsPerLine,maxLines:spec.maxLines};
}
// 缩译：在预算内精简措辞，但数字、否定、术语等信息锚点必须全部保留；不通过则保留完整译文
function applyCondensation(cue,fullText,budget){
  const check=C.anchorsPreserved(fullText,cue.en);
  const lengthOK=cue.en.replace(/\s/g,"").length<=budget;
  const shorter=cue.en.replace(/\s/g,"").length<fullText.replace(/\s/g,"").length;
  if(!lengthOK||!shorter||!check.ok){
    cue.en=fullText;cue.condensed=false;cue.fullEn="";
    cue.condenseNote="自动缩译未采用："+(!check.ok?"可能丢失信息（"+check.missing.join("、")+"）":"未能生成更简洁且合规的版本")+"；已保留完整译文，请人工精简。";
    return false;
  }
  cue.fullEn=fullText;cue.condensed=true;cue.condenseNote="";
  return true;
}
/* ---------- AI 翻译：让模型严格遵循项目术语表 ---------- */
function glossaryTermLines(){return (cur&&cur.glossary||[]).filter(t=>t.zh&&t.en).map(t=>"- "+String(t.zh)+" → "+String(t.en)+(t.variants?"（可接受变体："+t.variants+"）":"")+(t.forbidden?"（禁止译法："+t.forbidden+"）":"")+(t.category?"（分类："+t.category+"）":"")+(t.note?"（备注："+t.note+"）":"")).join("\n")}
function glossaryHits(src){return (cur&&cur.glossary||[]).filter(t=>t.zh&&t.en&&textHas(src,t.zh,t.caseSensitive,t.wholeWord))}
function hitTermsJSON(hits){return hits.map(t=>({zh:t.zh,en:t.en,variants:t.variants||"",forbidden:t.forbidden||""}))}
function termSatisfied(en,t){const accepted=[t.en].concat(String(t.variants||"").split(/[|;；]/)).map(v=>String(v).trim()).filter(Boolean);return accepted.some(v=>textHas(en,v,t.caseSensitive,t.wholeWord))}
function termViolated(en,t){const forbidden=String(t.forbidden||"").split(/[|;；]/).map(v=>v.trim()).filter(Boolean);return !termSatisfied(en,t)||forbidden.some(v=>textHas(en,v,t.caseSensitive,t.wholeWord))}
async function enforceTerms(basePayload,cue,hits,en){
  const bad=hits.filter(t=>termViolated(en,t));
  if(!bad.length)return {en,fixed:false};
  const lines=bad.map(t=>"- "+t.zh+" → "+t.en+(t.variants?"（可接受变体："+t.variants+"）":"")+(t.forbidden?"（禁止译法："+t.forbidden+"）":"")).join("\n");
  const payload=Object.assign({},basePayload,{temperature:0,messages:[
    {role:"system",content:"你是字幕术语校对。只把英文译文中不符合项目术语表的用词替换为指定译法或可接受变体，并去掉禁止译法；其余措辞、语序、语气、数字和否定含义必须完全保持不变，不要重写整句，不要输出解释。只返回 JSON：{\"items\":[{\"id\":数字,\"en\":\"修订后英文\"}]}。\n必须遵守的术语：\n"+lines},
    {role:"user",content:JSON.stringify({id:cue.id,zh:cue.src,en:en,terms:hitTermsJSON(bad)})}
  ]});
  const json=await llmJsonCall(payload),item=(json.items||[]).find(x=>String(x.id)===String(cue.id));
  const revised=item&&String(item.en||"").trim();
  return revised?{en:String(revised).trim(),fixed:true}:{en,fixed:false};
}
async function runAI(){
  if(!cur)return;
  const settings=C.storage.settings.read(),doCondense=settings.llmCondense!==false;
  const targets=cur.cues.filter(c=>!c.locked&&c.status!=="final"&&!c.en.trim());
  if(!settings.llmBase||!settings.llmModel){openApiSettings();return}
  if(!targets.length){toast("没有可翻译的空译文");return}
  const confirmText=doCondense?"将翻译 "+targets.length+" 条未翻译字幕；英文过长时会缩译，并保留缩译前完整译文供复检。锁定和已终审字幕会跳过，操作可撤销。":"将翻译 "+targets.length+" 条未翻译字幕。锁定和已终审字幕会跳过，操作可撤销。";
  if(!await uiConfirm(confirmText,{title:"AI 翻译",okText:"开始翻译"}))return;
  const before=snapshot(),terms=glossaryTermLines();
  const url=settings.llmBase.replace(/\/+$/,"").replace(/\/chat\/completions$/i,"")+"/chat/completions";
  const opts=specOptions();let activeNumber=1,condensedCount=0,termFixedCount=0;
  cur.backups.push({createdAt:Date.now(),label:"AI 翻译前",project:C.clone(cur)});cur.backups=cur.backups.slice(-10);
  $("#translateBtn").disabled=true;showAIProgress(targets.length);
  try{
    for(let i=0;i<targets.length;i++){
      activeNumber=i+1;const cue=targets[i];updateAIProgress(activeNumber,targets.length,cue.src,0,"翻译");
      const basePayload={url,apiKey:settings.llmKey||"",model:settings.llmModel,temperature:.2,max_tokens:2048,timeout:120};
      const hits=glossaryHits(cue.src);
      // 阶段一：忠实翻译，完整保留原文信息，并严格套用本条命中的术语
      const tPayload=Object.assign({},basePayload,{messages:[
        {role:"system",content:"你是专业字幕翻译。把中文字幕翻译为准确、自然的英文，必须完整保留原文的信息、数字、人名、语气和否定含义，不要遗漏或添加内容，不要为了简短而删减信息。术语表为最高优先级：原文出现术语时，必须使用该术语指定的英文译法或列出的可接受变体，严禁使用禁止译法，不得意译、省略或替换成同义词。user 消息的 terms 字段列出本条命中的术语，必须逐条落实。只返回 JSON：{\"items\":[{\"id\":数字,\"en\":\"译文\"}]}。"+(terms?"\n项目术语表：\n"+terms:"")},
        {role:"user",content:JSON.stringify({id:cue.id,src:cue.src,terms:hitTermsJSON(hits)})}
      ]});
      const tJson=await llmJsonCall(tPayload),tItem=(tJson.items||[]).find(x=>String(x.id)===String(cue.id));
      if(!tItem||!String(tItem.en||"").trim())throw Error("模型没有返回有效译文");
      let full=String(tItem.en).trim();
      if(hits.length)try{const r=await enforceTerms(basePayload,cue,hits,full);if(r.fixed){full=r.en;termFixedCount++}}catch(_){/* 修订失败保留原译文，质检会报术语未命中 */}
      if(!cue.locked&&cue.status!=="final"&&!cue.en.trim()){cue.en=full;cue.status="translated"}
      // 阶段二：超长时缩译（仅调整措辞，不删信息）
      if(doCondense&&C.needsTranslationCondense(cue,opts)){
        const budget=C.translationBudget(cue,opts);
        updateAIProgress(activeNumber,targets.length,"原文："+cue.src,0,"缩译");
        const cPayload=Object.assign({},basePayload,{temperature:.1,messages:[
          {role:"system",content:"你是字幕缩译专家。把给出的英文字幕改写得更简短，使其不超过指定字符预算（按非空格字符计）。严格要求：不得遗漏任何事实、数字、人名、地点、时间、否定含义、因果关系；项目术语表中指定的英文译法（含可接受变体）必须原样保留，严禁改成同义词、简写或删掉，也严禁改用禁止译法。只能删去冗余措辞、重复表达和无实质信息的修饰语。改写后必须仍是完整、自然的英文句子。只返回 JSON：{\"items\":[{\"id\":数字,\"en\":\"缩译后英文\"}]}。"+(terms?"\n项目术语表：\n"+terms:"")},
          {role:"user",content:JSON.stringify({id:cue.id,zh:cue.src,full:full,budget:budget,terms:hitTermsJSON(hits),note:"请在不丢失信息、不改变术语译法的前提下压缩到 "+budget+" 个非空格字符以内"})}
        ]});
        let condensedOK=false;
        try{
          const cJson=await llmJsonCall(cPayload),cItem=(cJson.items||[]).find(x=>String(x.id)===String(cue.id));
          if(cItem&&String(cItem.en||"").trim()){cue.en=String(cItem.en).trim();condensedOK=applyCondensation(cue,full,budget)}
        }catch(err){cue.en=full;cue.condensed=false;cue.fullEn="";cue.condenseNote="自动缩译失败："+err.message+"；已保留完整译文，请人工精简。"}
        if(condensedOK)condensedCount++;
        if(condensedOK&&hits.length&&hits.some(t=>termViolated(cue.en,t))){cue.en=full;cue.condensed=false;cue.fullEn="";cue.condenseNote="缩译后术语译法不符，已保留完整译文，请人工精简。";condensedCount=Math.max(0,condensedCount-1)}
      }
      updateAIProgress(activeNumber,targets.length,cue.src,activeNumber,"翻译");
      setSaveLabel("已翻译 "+activeNumber+"/"+targets.length+(condensedCount?"（缩译 "+condensedCount+"）":""));
    }
    commit("AI 翻译",before);completeAIProgress(targets.length,condensedCount);
    toast("AI 翻译完成"+(termFixedCount?"，按术语表修订 "+termFixedCount+" 条":"")+(condensedCount?"，其中 "+condensedCount+" 条已缩译":""));
  }catch(e){
    runChecks(cur);history.push("AI 翻译（部分结果）",before,cur);scheduleSave();renderAll();
    failAIProgress(activeNumber,targets.length,e.message||"未知错误");toast("AI 翻译失败");
  }finally{$("#translateBtn").disabled=false}
}
function openApiSettings(){document.dispatchEvent(new CustomEvent("studio:open-api-settings"))}
window.studioRunAI=runAI;
function closeMenus(){document.querySelectorAll(".menu-popover").forEach(m=>m.hidden=true);document.querySelectorAll(".menu-trigger").forEach(b=>{b.classList.remove("active");b.setAttribute("aria-expanded","false")})}
function toggleMenu(button){const menu=$("#"+button.dataset.menu),opening=menu.hidden;closeMenus();if(!opening)return;const rect=button.getBoundingClientRect();menu.style.left=Math.min(rect.left,window.innerWidth-menu.offsetWidth-8)+"px";menu.hidden=false;button.classList.add("active");button.setAttribute("aria-expanded","true");const first=menu.querySelector("button,a,label");if(first)first.focus()}
function openMediaDialog(){mediaDialogTrigger=$("#expandMedia");const media=$("#media"),overlay=$("#subtitleOverlay");$("#largeMediaHost").append(media,overlay);$("#mediaDialog").showModal();$("#largePlay").focus()}
function closeMediaDialog(){const media=$("#media"),overlay=$("#subtitleOverlay"),stage=$("#mediaStage");stage.insertBefore(media,$("#mediaEmpty"));stage.append(overlay);$("#mediaDialog").close();if(mediaDialogTrigger)mediaDialogTrigger.focus()}
function bindQuickEditor(){const editText=(selector,key,label)=>$(selector).addEventListener("change",e=>{if(!cur)return;const before=snapshot(),cue=cur.cues[currentIndex];cue[key]=e.target.value;if(key==="en"){cue.lines=cue.en.includes("\n")?cue.en.split("\n"):null;cue.status=cue.en.trim()?"translated":"untranslated"}commit(label,before)});editText("#quickSrc","src","修改原文");editText("#quickEn","en","修改译文");editText("#quickSpeaker","speaker","修改说话人");editText("#quickNotes","notes","修改备注");$("#quickType").onchange=e=>editField(currentIndex,"type",e.target.value,"修改字幕类型");$("#quickStart").addEventListener("change",e=>{const cue=cur.cues[currentIndex],before=snapshot();try{C.setTimes(cue,C.parseTimecode(e.target.value),cue.end);commit("修改入点",before)}catch(err){toast(err.message);renderQuickEditor()}});$("#quickEnd").addEventListener("change",e=>{const cue=cur.cues[currentIndex],before=snapshot();try{C.setTimes(cue,cue.start,C.parseTimecode(e.target.value));commit("修改出点",before)}catch(err){toast(err.message);renderQuickEditor()}});$("#quickStatus").onchange=e=>editField(currentIndex,"status",e.target.value,"修改状态");$("#quickLocked").onchange=e=>editField(currentIndex,"locked",e.target.checked,e.target.checked?"锁定字幕":"解锁字幕")}
function bindSplitter(){const splitter=$("#previewSplitter");let startX=0,startWidth=0,dragging=false;splitter.addEventListener("pointerdown",e=>{dragging=true;startX=e.clientX;startWidth=$("#previewPanel").getBoundingClientRect().width;splitter.setPointerCapture(e.pointerId);document.body.style.cursor="col-resize"});splitter.addEventListener("pointermove",e=>{if(!dragging)return;const width=Math.max(260,Math.min(700,startWidth+e.clientX-startX));cancelAnimationFrame(splitFrame);splitFrame=requestAnimationFrame(()=>$("#workspace").style.setProperty("--preview-panel-width",width+"px"))});splitter.addEventListener("pointerup",e=>{if(!dragging)return;dragging=false;splitter.releasePointerCapture(e.pointerId);document.body.style.cursor="";const width=Math.round($("#previewPanel").getBoundingClientRect().width);updateLayoutValue("previewWidth",width)});splitter.ondblclick=()=>{const state=activeLayout();updateLayoutValue("previewWidth",LAYOUT_DEFAULTS[state.preset].previewWidth);toast("已恢复当前布局的预览宽度")};splitter.onkeydown=e=>{if(e.key!=="ArrowLeft"&&e.key!=="ArrowRight")return;e.preventDefault();const current=$("#previewPanel").getBoundingClientRect().width,step=e.shiftKey?20:10;updateLayoutValue("previewWidth",Math.max(260,Math.min(700,current+(e.key==="ArrowRight"?step:-step))))}}
function bind(){
$("#subtitleFile").onchange=async e=>{const f=e.target.files[0];if(!f)return;try{const p=parseImported(await f.text(),f.name);projects.unshift(p);openProject(p);await saveNow();toast("已导入 "+p.cues.length+" 条原文字幕")}catch(err){toast("导入失败："+err.message)}e.target.value=""};$("#translationFile").onchange=async e=>{const f=e.target.files[0];if(!f)return;try{const count=await importTranslationText(await f.text(),f.name);if(count)toast("已导入 "+count+" 条翻译字幕")}catch(err){toast("翻译字幕导入失败："+err.message)}e.target.value=""};$("#newProject").onclick=newBlank;
$("#projectFile").onchange=async e=>{const f=e.target.files[0];if(!f)return;try{const pkg=JSON.parse(await f.text());if(pkg.kind!=="subtitle-studio-project"||!pkg.project)throw Error("不是有效的字幕项目包");const p=C.migrateProject(pkg.project,0);p.id="p"+Date.now();projects.unshift(p);openProject(p);await saveNow();toast("项目包导入成功")}catch(err){toast(err.message)}e.target.value=""};
$("#restoreFullEn").onclick=()=>{if(!cur||!cur.cues.length)return;const cue=cur.cues[currentIndex];if(!cue.fullEn)return;const before=snapshot();cue.en=cue.fullEn;cue.lines=null;cue.condensed=false;cue.fullEn="";cue.condenseNote="";commit("恢复完整译文",before);toast("已恢复缩译前的完整译文")};
$("#mediaFile").onchange=async e=>{
  const f=e.target.files[0];if(!f)return;
  if(mediaUrl)URL.revokeObjectURL(mediaUrl);
  mediaUrl=URL.createObjectURL(f);
  const m=$("#media");m.src=mediaUrl;m.load();$("#mediaEmpty").hidden=true;
  $("#mediaStage").classList.toggle("audio",f.type.startsWith("audio"));
  m.onerror=()=>toast("媒体加载失败，请检查浏览器是否支持该格式");
  /* 持久化到当前项目，下次进入无需重新导入 */
  if(cur){
    try{
      const ref="media-"+cur.id;
      await C.storage.putMedia(ref,f,f.name,f.type);
      cur.mediaRef=ref;await saveNow();
      toast("媒体已保存到项目，下次进入自动恢复");
    }catch(err){toast("媒体已加载，但保存失败："+err.message)}
  }
};
$("#emptySubtitleFile").onchange=$("#subtitleFile").onchange;$("#emptyNewProject").onclick=newBlank;$("#mediaFileEmpty").onchange=$("#mediaFile").onchange;$("#workspace").addEventListener("dragover",e=>{e.preventDefault();$("#workspace").classList.add("drag-over")});$("#workspace").addEventListener("dragleave",()=>$("#workspace").classList.remove("drag-over"));$("#workspace").addEventListener("drop",async e=>{e.preventDefault();$("#workspace").classList.remove("drag-over");const file=e.dataTransfer.files[0];if(!file)return;try{if(/\.json$/i.test(file.name)){const pkg=JSON.parse(await file.text());if(pkg.kind!=="subtitle-studio-project")throw Error("不是有效的项目包");const p=C.migrateProject(pkg.project,0);p.id="p"+Date.now();projects.unshift(p);openProject(p);await saveNow()}else{const p=parseImported(await file.text(),file.name);projects.unshift(p);openProject(p);await saveNow()}toast("文件已导入")}catch(err){toast("拖放导入失败："+err.message)}});
const m=$("#media");m.ontimeupdate=updateOverlay;m.onloadedmetadata=updateOverlay;m.onplay=()=>$("#playBtn").textContent="Ⅱ";m.onpause=()=>$("#playBtn").textContent="▶";$("#playBtn").onclick=()=>m.paused?m.play():m.pause();$("#backBtn").onclick=()=>m.currentTime=Math.max(0,m.currentTime-1);$("#forwardBtn").onclick=()=>m.currentTime=Math.min(m.duration||Infinity,m.currentTime+1);$("#prevFrame").onclick=()=>frameStep(-1);$("#nextFrame").onclick=()=>frameStep(1);$("#playbackRate").onchange=e=>m.playbackRate=parseFloat(e.target.value);$("#volume").oninput=e=>m.volume=Number(e.target.value);$("#loopCue").onclick=()=>{loop=!loop;$("#loopCue").setAttribute("aria-pressed",String(loop));$("#loopCue").classList.toggle("primary",loop)};
$("#prevCueMedia").onclick=()=>selectIndex(currentIndex-1,true,true);$("#nextCueMedia").onclick=()=>selectIndex(currentIndex+1,true,true);$("#mediaMoreBtn").onclick=()=>$("#mediaMore").hidden=!$("#mediaMore").hidden;$("#expandMedia").onclick=openMediaDialog;$("#closeMediaDialog").onclick=closeMediaDialog;$("#mediaDialog").addEventListener("cancel",e=>{e.preventDefault();closeMediaDialog()});$("#largePlay").onclick=()=>$("#playBtn").click();$("#largePrevCue").onclick=()=>$("#prevCueMedia").click();$("#largeNextCue").onclick=()=>$("#nextCueMedia").click();$("#largeBack").onclick=()=>$("#backBtn").click();$("#largeForward").onclick=()=>$("#forwardBtn").click();$("#largePrevFrame").onclick=()=>$("#prevFrame").click();$("#largeNextFrame").onclick=()=>$("#nextFrame").click();$("#largeLoop").onclick=()=>$("#loopCue").click();$("#largeFullscreen").onclick=()=>$("#mediaDialog").requestFullscreen&&$("#mediaDialog").requestFullscreen();
$("#undoBtn").onclick=undo;$("#redoBtn").onclick=redo;const modeButton=$("#modeBtn");if(modeButton)modeButton.onclick=()=>{mode=mode==="compact"?"detail":"compact";const s=C.storage.settings.read();s.mode=mode;C.storage.settings.write(s);renderCues();syncButtons()};$("#recheckBtn").onclick=()=>{runChecks(cur);renderAll();toast("质检已更新")};$("#translateBtn").onclick=openApiSettings;$("#glossaryBtn").onclick=openGlossary;
$("#addBefore").onclick=()=>addCue(false);$("#addAfter").onclick=()=>addCue(true);$("#duplicateCue").onclick=()=>mutateStructure("复制字幕",()=>{const c=C.clone(cur.cues[currentIndex]);c.start=c.end;c.end=c.start+Math.max(1000,c.duration);cur.cues.splice(currentIndex+1,0,c);currentIndex++});$("#splitCue").onclick=splitCurrent;$("#mergePrev").onclick=()=>{if(currentIndex>0){currentIndex--;mutateStructure("与上一条合并",()=>C.mergeCues(cur.cues,currentIndex))}};$("#mergeNext").onclick=()=>mutateStructure("与下一条合并",()=>C.mergeCues(cur.cues,currentIndex));$("#deleteCue").onclick=()=>mutateStructure("删除字幕",()=>{cur.cues.splice(currentIndex,1);if(!cur.cues.length)cur.cues.push(makeCue(0))});
$("#setIn").onclick=()=>{if(!mediaUrl)return toast("请先加载媒体");const before=snapshot(),c=cur.cues[currentIndex],v=Math.round(m.currentTime*1000);try{C.setTimes(c,v,c.end);commit("设置入点",before)}catch(e){toast(e.message)}};$("#setOut").onclick=()=>{if(!mediaUrl)return toast("请先加载媒体");const before=snapshot(),c=cur.cues[currentIndex],v=Math.round(m.currentTime*1000);try{C.setTimes(c,c.start,v);commit("设置出点",before)}catch(e){toast(e.message)}};
$("#riskSeverity").onchange=renderReview;$("#onlyProblems").onchange=renderCues;$("#onlyUntranslated").onchange=renderCues;$("#shortcutHelp").onclick=()=>$("#helpDialog").showModal();$("#searchBtn").onclick=()=>{$("#searchDialog").showModal();$("#searchQuery").focus()};["#searchQuery","#searchSrc","#searchEn","#searchSpeaker","#searchCase","#searchWord","#searchRegex"].forEach(s=>$(s).addEventListener("input",refreshSearch));$("#findPrev").onclick=()=>jumpMatch(-1);$("#findNext").onclick=()=>jumpMatch(1);$("#replaceOne").onclick=()=>{refreshSearch();const hit=searchMatches[searchPos<0?0:searchPos];if(!hit)return;const before=snapshot(),cue=cur.cues[hit.index],opt=searchOptions(),q=$("#searchQuery").value,repl=$("#replaceValue").value;C.replaceAll([cue],q,repl,Object.assign({},opt,{fields:[hit.field]}));commit("替换当前",before);refreshSearch()};$("#replaceAll").onclick=async()=>{refreshSearch();if(!searchMatches.length)return;if(!await uiConfirm("将替换 "+searchMatches.length+" 处，操作可撤销。",{title:"全部替换"}))return;const before=snapshot(),n=C.replaceAll(cur.cues,$("#searchQuery").value,$("#replaceValue").value,searchOptions());commit("全部替换",before);toast("已替换 "+n+" 处")};
document.querySelectorAll(".menu-trigger").forEach(button=>button.onclick=e=>{e.stopPropagation();toggleMenu(button)});document.addEventListener("pointerdown",e=>{if(!e.target.closest(".menu-popover,.menu-trigger"))closeMenus()});$("#undoMenu").onclick=undo;$("#redoMenu").onclick=redo;$("#searchMenu").onclick=()=>$("#searchBtn").click();$("#toolbarSearch").onclick=()=>$("#searchBtn").click();$("#helpShortcutMenu").onclick=()=>$("#helpDialog").showModal();$("#translateMenuAction").onclick=openApiSettings;$("#glossaryMenuAction").onclick=openGlossary;$("#recheckMenuAction").onclick=()=>$("#recheckBtn").click();$("#toolbarExport").onclick=()=>{$("#topExportBtn").click()};$("#topExportBtn").onclick=()=>{const trigger=document.querySelector('[data-menu="fileMenu"]');toggleMenu(trigger);setTimeout(()=>$("#fileMenu").scrollTop=$("#fileMenu").scrollHeight,0)};$("#saveProjectMenu").onclick=saveNow;document.querySelectorAll("[data-command]").forEach(b=>b.onclick=()=>{const target=$("#"+b.dataset.command);if(target)target.click();closeMenus()});document.querySelectorAll("[data-export-mode]").forEach(b=>b.onclick=()=>{$("#exportMode").value=b.dataset.exportMode;document.querySelectorAll("[data-export-mode]").forEach(x=>x.classList.toggle("active",x===b))});document.querySelectorAll("[data-export-format]").forEach(b=>b.onclick=()=>{$("#exportFormat").value=b.dataset.exportFormat;$("#exportFormat").dispatchEvent(new Event("change"));closeMenus()});
document.querySelectorAll("[data-preset]").forEach(b=>{if(b.id==="workspace")return;b.onclick=()=>{applyLayout(b.dataset.preset);closeMenus()}});document.querySelectorAll("[data-view-toggle]").forEach(input=>input.onchange=()=>updateLayoutValue(input.dataset.viewToggle,input.checked));$("#resetCurrentLayout").onclick=()=>resetLayout(false);$("#resetAllLayouts").onclick=()=>resetLayout(true);$("#closeReview").onclick=()=>updateLayoutValue("showReview",false);$("#togglePreview").onclick=()=>updateLayoutValue("showVideo",false);$("#toggleQuickEditor").onclick=()=>updateLayoutValue("showQuickEditor",false);$("#statusErrors").onclick=()=>{applyLayout("review");$("#riskSeverity").value="error";reviewCategoryFilter="all";renderReview()};$("#statusWarnings").onclick=()=>{applyLayout("review");$("#riskSeverity").value="warning";reviewCategoryFilter="all";renderReview()};document.querySelectorAll("[data-risk-tab]").forEach(b=>b.onclick=()=>{document.querySelectorAll("[data-risk-tab]").forEach(x=>x.classList.toggle("active",x===b));const tab=b.dataset.riskTab;reviewCategoryFilter=tab==="untranslated"?"untranslated":tab==="terminology"?"terminology":"all";$("#riskSeverity").value=tab==="error"||tab==="warning"?tab:"all";renderReview()});
bindQuickEditor();bindSplitter();
$("#exportProjectBtn").onclick=()=>{const pkg={kind:"subtitle-studio-project",version:C.VERSION,checksum:"cue-count:"+cur.cues.length,exportedAt:Date.now(),project:C.clone(cur)};download(cur.name+".subtitle-project.json",JSON.stringify(pkg,null,2),"application/json")};$("#exportFormat").onchange=async e=>{const f=e.target.value;if(!f)return;runChecks(cur);const errors=cur.cues.flatMap(c=>c.risks).filter(r=>r.severity==="error").length;if(errors&&!(await uiConfirm("仍有 "+errors+" 个错误级问题，是否继续导出？",{title:"导出字幕"}))){e.target.value="";return}const ext=f==="sami"?"smi":f;download(cur.name+"-"+$("#exportMode").value+"."+ext,C.exportSubtitle(cur.cues,f,$("#exportMode").value));e.target.value=""};
$("#batchBar").onclick=async e=>{const action=e.target.dataset.batch;if(!action||!selected.size)return;const ids=Array.from(selected).sort((a,b)=>a-b),before=snapshot();if(action==="delete"&&!(await uiConfirm("删除选中的 "+ids.length+" 条字幕？操作可撤销。",{title:"批量删除",danger:true,okText:"删除"})))return;if(action==="offset"){const v=await uiPrompt("输入偏移毫秒数，例如 500 或 -250","0");if(v===null)return;try{C.offsetCues(cur.cues,ids,Number(v),false)}catch(err){return toast(err.message)}}else if(action==="delete")ids.reverse().forEach(i=>cur.cues.splice(i,1));else ids.forEach(i=>{const c=cur.cues[i];if(action==="confirm")c.confirmed=true;if(action==="lock")c.locked=true;if(action==="unlock")c.locked=false;if(action==="status")c.status="reviewed";if(action==="clear"&&!c.locked){c.en="";c.lines=null;c.status="untranslated"}});selected.clear();C.renumber(cur.cues);commit("批量操作",before)};
document.querySelectorAll("[data-collapse]").forEach(b=>b.onclick=()=>$("#workspace").classList.toggle(b.dataset.collapse==="projects"?"collapsed-projects":"collapsed-review"));$("#closeAiProgress").onclick=()=>$("#aiProgress").hidden=true;
$("#glossaryAdd").onclick=()=>{glossaryDraft.push(newGlossaryTerm());renderGlossary();const inputs=$("#glossaryBody").querySelectorAll("input");if(inputs.length)inputs[inputs.length-8].focus()};$("#glossaryBody").addEventListener("input",e=>{const index=Number(e.target.dataset.index),field=e.target.dataset.field;if(!Number.isInteger(index)||!field||!glossaryDraft[index])return;glossaryDraft[index][field]=e.target.type==="checkbox"?e.target.checked:e.target.value;$("#glossaryCount").textContent=glossaryDraft.length+" 个术语"});$("#glossaryBody").addEventListener("click",e=>{const raw=e.target.dataset.deleteGlossary;if(raw==null)return;glossaryDraft.splice(Number(raw),1);renderGlossary()});$("#glossarySave").onclick=()=>{const before=snapshot();cur.glossary=glossaryDraft.filter(t=>t.zh||t.en||t.variants||t.forbidden||t.note||t.category);runChecks(cur);history.push("更新术语表",before,cur);scheduleSave();$("#glossaryDialog").close();renderAll();toast("术语表已保存并重新质检")};$("#glossaryExport").onclick=()=>download(cur.name+"-术语表.csv","\uFEFF"+glossaryCSV(),"text/csv;charset=utf-8");$("#glossaryImport").onchange=async e=>{const file=e.target.files[0];if(!file)return;try{const imported=importGlossaryCSV(await file.text());glossaryDraft=glossaryDraft.concat(imported);renderGlossary();toast("已导入 "+imported.length+" 个术语，保存后生效")}catch(err){toast("术语 CSV 导入失败："+err.message)}e.target.value=""};
$("#backToTop").onclick=goToWorkbenchTop;$("#cueList").addEventListener("scroll",updateBackToTop,{passive:true});$("#reviewList").addEventListener("scroll",updateBackToTop,{passive:true});window.addEventListener("scroll",updateBackToTop,{passive:true});
document.addEventListener("keydown",e=>{const typing=e.target.matches("input,textarea,select,[contenteditable=true]");if(e.key==="Escape"){closeMenus();$("#mediaMore").hidden=true;return}if(e.ctrlKey&&e.key.toLowerCase()==="n"){e.preventDefault();newBlank();return}if(e.ctrlKey&&e.key.toLowerCase()==="o"){e.preventDefault();$("#subtitleFile").click();return}if(e.ctrlKey&&e.key.toLowerCase()==="s"){e.preventDefault();saveNow();return}if(e.ctrlKey&&(e.key.toLowerCase()==="z")){e.preventDefault();e.shiftKey?redo():undo();return}if(e.ctrlKey&&e.key.toLowerCase()==="y"){e.preventDefault();redo();return}if(e.ctrlKey&&(e.key.toLowerCase()==="f"||e.key.toLowerCase()==="h")){e.preventDefault();$("#searchBtn").click();return}if(e.ctrlKey&&e.key.toLowerCase()==="d"){e.preventDefault();splitCurrent();return}if(e.ctrlKey&&e.key.toLowerCase()==="m"){e.preventDefault();e.shiftKey?$("#mergePrev").click():$("#mergeNext").click();return}if(typing)return;if(e.code==="Space"){e.preventDefault();$("#playBtn").click()}else if(e.key==="ArrowLeft"){e.preventDefault();e.altKey?frameStep(-1):m.currentTime=Math.max(0,m.currentTime-(e.shiftKey?.1:1))}else if(e.key==="ArrowRight"){e.preventDefault();e.altKey?frameStep(1):m.currentTime+=e.shiftKey?.1:1}else if(e.altKey&&e.key==="ArrowUp"){e.preventDefault();selectIndex(currentIndex-1,true,true)}else if(e.altKey&&e.key==="ArrowDown"){e.preventDefault();selectIndex(currentIndex+1,true,true)}else if(e.key.toLowerCase()==="r")$("#loopCue").click();else if(e.key==="Insert")addCue(true)});window.addEventListener("beforeunload",e=>{if($("#saveState").textContent==="正在保存"){e.preventDefault();e.returnValue=""}})}
async function init(){bindProjectRename();const settings=C.storage.settings.read();mode=settings.mode||"compact";try{projects=(await C.storage.getProjects()).map((p,i)=>C.migrateProject(p,i));if(!projects.length){const legacy=C.readLegacyStorage();if(legacy.projects.length){projects=legacy.projects;for(const p of projects)await C.storage.putProject(p);toast("旧版项目已迁移，并已保留原始备份")}}}catch(e){try{projects=C.readLegacyStorage().projects;toast("IndexedDB 不可用，已以兼容模式载入") }catch(_){projects=[]}}if(projects.length)openProject(projects[0]);else renderAll();bind()}
/* ---------- 项目名称可编辑：双击标题改名 ---------- */
function bindProjectRename(){
  const el=$("#projectName");if(!el||el._renameBound)return;el._renameBound=true;
  el.title="双击重命名项目";
  el.style.cursor="text";
  el.addEventListener("dblclick",()=>{
    if(!cur)return;
    const old=cur.name;
    const input=document.createElement("input");
    input.type="text";input.value=old;input.className="project-name-input";
    input.style.cssText="font:inherit;width:180px;padding:2px 6px";
    el.replaceChildren(input);input.focus();input.select();
    let done=false;
    const commit=async(save)=>{
      if(done)return;done=true;
      const val=save?input.value.trim():old;
      if(save&&val&&val!==old){cur.name=val;await saveNow();renderAll();toast("项目已重命名");}
      else{el.textContent=cur.name;}
    };
    input.addEventListener("keydown",ev=>{
      if(ev.key==="Enter"){ev.preventDefault();commit(true)}
      else if(ev.key==="Escape"){ev.preventDefault();commit(false)}
    });
    input.addEventListener("blur",()=>commit(true));
  });
}

init();
})();
