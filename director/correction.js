import {options,labels,MODES,selectFloors} from '../correction/targets.js';
import {room} from '../correction/chat.js';

const controls=String.raw`
<div class="yd-row yd-wrap">
  <strong class="yd-grow">按楼校正</strong>
  <button type="button" data-f="latest">最新回复</button>
  <button type="button" data-f="recent">最近 3 条</button>
</div>
<div class="yd-grid">
  <label>目标楼号<input data-f="floors" maxlength="100" placeholder="37、37,39 或 37-43" autocomplete="off"></label>
  <label data-f="refLabel">参考楼号（可选）<input data-f="reference" inputmode="numeric" maxlength="8" placeholder="自动找相邻回复" autocomplete="off"></label>
</div>
<small data-f="targets" role="status"></small>
<div class="yd-row yd-wrap">
  <small class="yd-grow">本机排查标签、酒馆助手、提示词模板与近期相关前端告警。不执行脚本，不请求模型。</small>
  <button data-f="check" type="button">只检查</button>
</div>
<section class="yd-stack yd-fix-result" data-f="inspection" aria-live="polite" hidden></section>
<div class="yd-model-card yd-stack" data-f="modelBox" data-tt-sensitive="true" hidden>
  <div class="yd-row yd-wrap">
    <strong class="yd-grow">校正模型</strong>
    <button type="button" data-f="modelSync" hidden>同步</button>
  </div>
  <select data-f="model" aria-label="按楼校正模型"></select>
  <small data-f="modelInfo" role="status"></small>
</div>
<div class="yd-fix-modes" data-f="modes" role="group" aria-label="校正类型"></div>
<small data-f="description"></small>
<label><span data-f="label">补充要求（可选）</span>
  <textarea data-f="instruction" rows="3" maxlength="500" placeholder="例如：正文包在 story 标签内，对话单独成段。"></textarea>
</label>
<div class="yd-row yd-wrap">
  <small class="yd-grow">校正会直接改所选楼层。简单标签在本机修复，其余最多请求所选校正模型 1 次。</small>
  <button class="yd-action" data-f="run" type="button">校正并保存</button>
</div>
<section class="yd-stack yd-fix-result" data-f="result" hidden>
  <div class="yd-row yd-wrap">
    <span class="yd-grow" data-f="report" role="status"></span>
    <button type="button" data-f="stop" class="yd-stop" hidden>停止校正</button>
    <button type="button" data-f="undo" hidden>撤销上次</button>
  </div>
  <details data-f="comparison" hidden>
    <summary data-f="compareTitle">对照上次改动</summary>
    <div class="yd-stack yd-fix-diff" data-f="diff"></div>
  </details>
</section>
<details class="yd-tools">
  <summary>楼号、写入和撤销规则</summary>
  <div class="yd-stack">
    <small>使用酒馆消息上的 # 楼号，从 0 开始。多个楼号用逗号分隔，区间如 12-18 自动跳过玩家和系统消息。每批最多 6 条角色回复。</small>
    <small>直接改各楼当前选中的版本，不新增消息或重摇。切换聊天或版本后不会覆盖新内容。当前单聊内可逐批撤销最近 5 次；换聊天、重载或重开后清空撤销记录。</small>
    <small>校正模型只收目标正文、补充要求和参考楼的排版骨架，不取参考楼台词、其他版本或导演私聊。变量、推理、脚本等保护块以占位符代替。不会在每次收到回复时自动运行。</small>
  </div>
</details>`;

function comparison(id,before,after) {
    // Highlight the changed range. Keep the common surroundings visible,
    // even when the edit is only punctuation or a missing closing tag.
    let a=0,b=0;
    while(a<before.length && before[a]===after[a]) a++;
    while(b<Math.min(before.length,after.length)-a && before.at(-1-b)===after.at(-1-b)) b++;
    const card=document.createElement('section');
    const title=document.createElement('strong');
    title.textContent='#'+id;
    card.append(title);
    for(const [name,value] of [['原文',before],['校正',after]]) {
        const heading=document.createElement('small'),line=document.createElement('p'),mark=document.createElement('mark');
        heading.textContent=name;
        mark.textContent=value.slice(a,value.length-b)||'∅';
        line.append(value.slice(0,a),mark,value.slice(value.length-b));
        card.append(heading,line);
    }
    return card;
}

function fillModelSelect(select,view) {
    const doc=select.ownerDocument;
    const list=[];
    const opt=(value,text,disabled=false)=>{
        const node=doc.createElement('option');
        node.value=value;node.textContent=text;node.disabled=disabled;
        return node;
    };
    list.push(opt('follow',view.parentLabel));
    if(view.selected==='') {
        list.push(opt('',view.modelChanged?'已保存：'+view.ownLabel+'（目标模型已修改）':
            view.needsResync?'已保存：'+view.ownLabel+'（连接已变更，需同步）':'当前绑定不可用，请重新选择',true));
    }
    for(const [i,item] of view.choices.entries()) {
        list.push(opt(String(i),item.label+(item.disabled?'（请在酒馆核对）':''),item.disabled));
    }
    select.replaceChildren(...list);
    select.value=view.selected;
}

export function correctionPanel(node,host,isWorking) {
    const service=host.corrections;
    if(!service) {
        node.textContent='请从新版砚台打开内置故事导演。';
        return {refresh(){},dispose(){}};
    }
    node.innerHTML=controls;
    const el=Object.fromEntries(Array.from(node.querySelectorAll('[data-f]'),n=>[n.dataset.f,n]));
    const buttons=new Map();
    const supportsModel=typeof host.connections?.scopeView==='function';
    let key,mode='format',version=0,modelSeq=0,modelView=null,savingModel=false;
    function args() {
        const ref=el.reference.value.trim().replace(/^#/,'');
        return {floors:el.floors.value,mode,instruction:el.instruction.value,
            ...(mode==='format' && ref?{reference:/^\d+$/.test(ref)?Number(ref):NaN}:{})};
    }
    function describe() {
        const format=mode==='format';
        el.refLabel.hidden=!format;
        el.description.textContent=MODES[mode][1];
        el.label.textContent=mode==='custom'?'具体修改要求（必填）':'补充要求（可选）';
        el.instruction.placeholder=format?'例如：正文包在 story 标签内，对话单独成段。':'例如：只改第二段，保留名字和地名。';
        for(const [id,button] of buttons) button.setAttribute('aria-pressed',String(mode===id));
    }
    let checking=null;
    function clearCheck() {
        checking?.abort();
        checking=null;
        el.inspection.replaceChildren();
        el.inspection.hidden=true;
        el.check.textContent='只检查';
    }
    function renderModelState() {
        if(!supportsModel || !modelView) return;
        const locked=service.busy || isWorking() || savingModel;
        el.modelBox.hidden=false;
        fillModelSelect(el.model,modelView);
        el.model.disabled=locked || !modelView.canApply;
        el.modelSync.hidden=modelView.resyncIndex<0;
        el.modelSync.disabled=locked || modelView.resyncIndex<0;
        el.modelInfo.textContent=modelView.issue?modelView.issue:
            modelView.modelChanged?'当前仍使用：'+modelView.effectiveLabel+'。目标的模型 ID 已修改，点「同步」即可切换。':
            modelView.inherited?(modelView.effectiveLabel?'当前跟随助手：'+modelView.effectiveLabel:'尚未配置助手模型'):
            '当前独立使用：'+modelView.effectiveLabel;
        el.modelInfo.dataset.warn=String(Boolean(modelView.issue || modelView.modelChanged));
    }
    async function refreshModel() {
        if(!supportsModel) return;
        const seq=++modelSeq;
        let view;
        try {view=await host.connections.scopeView('correction');} catch {return;}
        if(seq!==modelSeq || !node.isConnected) return;
        modelView=view;
        renderModelState();
    }
    async function changeModel(selection) {
        if(!modelView || savingModel || service.busy || isWorking()) {void refreshModel();return;}
        savingModel=true;
        renderModelState();
        try {
            modelView=await modelView.apply(selection);
            el.modelInfo.dataset.warn='false';
        } catch(e) {
            el.modelInfo.textContent=e?.message||'未能保存校正模型，请刷新核对。';
            el.modelInfo.dataset.warn='true';
        } finally {
            savingModel=false;
            await refreshModel();
        }
    }
    el.model.onchange=()=>{
        const next=el.model.value;
        if(!modelView || next===modelView.selected) return;
        void changeModel(next==='follow'?'follow':Number(next));
    };
    el.modelSync.onclick=()=>{if(modelView && modelView.resyncIndex>=0) void changeModel(modelView.resyncIndex);};

    function preview() {
        let ready=false,readable=false;
        try {
            const ctx=host.context();
            if(!room(ctx)) throw Error('请先打开角色单聊。');
            const {ids,skipped}=selectFloors(ctx.chat,el.floors.value);
            readable=true;
            el.targets.textContent='已选 '+labels(ids)+' 的当前版本'+(skipped.length?' · 跳过 '+labels(skipped):'')+'。';
            options(ctx.chat,args());
            ready=true;
        } catch(e) {el.targets.textContent=(readable?el.targets.textContent+'校正：':'')+e.message;}
        el.targets.dataset.invalid=String(!ready);
        el.check.disabled=!readable || !service.inspect || Boolean(checking) || isWorking() || service.busy;
        el.run.disabled=!ready || Boolean(checking) || isWorking() || service.busy;
    }
    function showCheck({results,note,warnings}) {
        for(const {floor,body,helper,regex,template} of results) {
            const item=document.createElement('details'),title=document.createElement('summary');
            item.open=floor===results[0].floor;
            title.textContent='#'+floor+' · '+body;
            item.append(title);
            for(const line of [helper,regex,template]) {
                const p=document.createElement('p');
                p.textContent=line;
                item.append(p);
            }
            el.inspection.append(item);
        }
        for(const text of [warnings,note]) if(text) {
            const p=document.createElement('small');
            p.textContent=text;
            el.inspection.append(p);
        }
    }
    el.check.onclick=async event=>{
        if(!event.isTrusted || el.check.disabled || !node.isConnected || node.hidden) return;
        if(room(host.context())!==key) {refresh();return;}
        clearCheck();
        const task=checking=new AbortController();
        preview();
        el.check.textContent='检查中…';
        try {
            const result=await service.inspect(el.floors.value,task.signal);
            if(task.signal.aborted) return;
            el.inspection.dataset.bad='false';
            showCheck(result);
        } catch(e) {
            if(task.signal.aborted) return;
            el.inspection.dataset.bad='true';
            el.inspection.textContent=e.message || '本次无法核对，未修改。';
        } finally {
            if(!task.signal.aborted) {
                checking=null;el.check.textContent='只检查';
                el.inspection.hidden=false;
                preview();
            }
        }
    };
    function refresh() {
        clearCheck();
        const current=room(host.context());
        if(current!==key) {
            key=current;mode='format';
            el.floors.value='最新';
            el.instruction.value=el.reference.value='';
            delete el.instruction.dataset.unsaved;
            describe();
        }
        const state=service.view(),locked=state.busy || isWorking();
        for(const n of [el.latest,el.recent,el.floors,el.reference,el.instruction,...buttons.values()]) n.disabled=locked;
        preview();
        el.result.hidden=!state.note && !state.undo.length;
        el.result.dataset.bad=String(state.state==='failed');
        el.report.textContent=state.note+(state.busy || !state.id?'':' · '+state.requests+' 次模型请求');
        el.stop.hidden=!state.stoppable;
        el.undo.hidden=el.comparison.hidden=!state.undo.length;
        el.undo.disabled=locked;
        el.compareTitle.textContent='对照上次改动 · '+labels(state.undo);
        el.undo.title='撤销 '+labels(state.undo);
        version++;
        el.comparison.open=false;
        el.diff.replaceChildren();
        if(supportsModel) {
            if(modelView) renderModelState();
            void refreshModel();
        }
    }
    for(const [id,[name,description]] of Object.entries(MODES)) {
        const button=document.createElement('button');
        button.type='button';button.textContent=name;button.title=description;
        button.onclick=()=>{mode=id;describe();preview();};
        buttons.set(id,button);
        el.modes.append(button);
    }
    el.latest.onclick=()=>{el.floors.value='最新';clearCheck();preview();};
    el.recent.onclick=()=>{el.floors.value='最近3条';clearCheck();preview();};
    el.floors.oninput=()=>{clearCheck();preview();};
    el.reference.oninput=preview;
    el.instruction.oninput=()=>{
        el.instruction.dataset.unsaved=String(Boolean(el.instruction.value.trim()));
        preview();
    };
    el.comparison.ontoggle=async()=>{
        const seq=++version;
        el.diff.replaceChildren();
        if(!el.comparison.open) return;
        try {
            const rows=await service.compare();
            if(seq!==version) return;
            el.diff.replaceChildren(...rows.map(row=>comparison(row.id,row.before,row.after)));
        } catch {if(seq===version) el.diff.textContent='无法显示对照。';}
    };
    async function run(event,undo=false) {
        if(!event.isTrusted || checking || isWorking() || service.busy || !node.isConnected || node.hidden) return;
        if(room(host.context())!==key) {refresh();return;}
        try {
            const result=await service.run(undo?{action:'undo'}:args());
            if(['saved','unchanged'].includes(result.state)) delete el.instruction.dataset.unsaved;
        }
        catch(e) {
            el.result.hidden=false;el.result.dataset.bad='true';
            el.report.textContent=e.message || '请检查聊天或稍后再试。';
        }
    }
    el.run.onclick=e=>run(e);
    el.undo.onclick=e=>run(e,true);
    el.stop.onclick=()=>service.stop();
    const unsubscribe=service.subscribe(refresh);
    const unsubConn=supportsModel?host.connections.subscribe?.(()=>{if(!savingModel) void refreshModel();}):null;
    refresh();
    return {refresh,refreshModel:()=>{if(!savingModel) void refreshModel();},dispose(){
        version++;modelSeq++;clearCheck();unsubscribe();unsubConn?.();
    }};
}
