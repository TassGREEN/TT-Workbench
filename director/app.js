import { mountPanel } from './panel.js';
import { createController } from './controller.js';
import { inventory, compilePreset, getPreset } from './preset.js';
import { makeMessages, parseOutput } from './prompt.js';
import { brief, pendingContext, discussContext, propose } from './dialogue.js';
import { arrange, batchSize, checkPlan, excerpt, signature, turnContext } from './outline.js';
import { presetEditor, renderSteps, showOffer } from './views.js';
import { chatKey, createReader, play, nextLine, previewKey } from './run.js';
import { resolvePending, deleteRound } from './plan-actions.js';
import { normalizeWorldSettings, mountedNames, readGlobalWorldbooks } from './worldbooks.js';
import { HISTORY_LIMITS, normalizeHistorySettings, historySummary, readBaiBai } from './baibai.js';
import { correctionPanel } from './correction.js';
import { eventFields, eventList, eventTitle, moveEvent, checkDirection } from './events.js';

const ns = 'yanDirector:v1:';
function load(key, initial) {
    try { return {...initial, ...JSON.parse(localStorage.getItem(ns+key) || '{}')}; }
    catch { return {...initial}; }
}
function fill(select, entries, value) {
    if (value && !entries.some(([v])=>v===value)) entries.push([value,'已失效，请重新选择']);
    select.replaceChildren(...entries.map(([v,name])=>{
        const o=document.createElement('option'); o.value=v; o.textContent=name; return o;
    }));
    select.value=value;
}
function number(control, min, max, label) {
    const n=Number(control.value);
    if (!Number.isInteger(n) || n<min || n>max) throw Error(label+'请填 '+min+'–'+max+' 的整数。');
    return n;
}
function delay(signal) {
    return new Promise((resolve,reject)=>{
        const stop = ()=>{ clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();}, 1800);
        signal.addEventListener('abort',stop,{once:true});
        if(signal.aborted) stop();
    });
}

export function boot(host) {
    const ui=mountPanel();
    const { el, root, mini, tab }=ui;
    const command=createController(host);
    const read=createReader(host.context,command);
    const ctx=host.context;
    let connectionSeq=0,planModelView=null,writeModelView=null,savingModel=false;
    function fillModelSelect(select,view) {
        const doc=select.ownerDocument;
        const list=[];
        const opt=(value,text,disabled=false)=>{
            const node=doc.createElement('option');
            node.value=value;node.textContent=text;node.disabled=disabled;
            return node;
        };
        list.push(opt('follow',view.parentLabel));
        if(view.allowAssistant) list.push(opt('assistant','跟随助手'));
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
    function renderScopeSlot(select,syncBtn,infoEl,view) {
        fillModelSelect(select,view);
        select.disabled=Boolean(job) || savingModel || !view.canApply;
        syncBtn.hidden=view.resyncIndex<0;
        syncBtn.disabled=Boolean(job) || savingModel || view.resyncIndex<0;
        infoEl.textContent=view.issue?view.issue:
            view.modelChanged?'当前仍使用：'+view.effectiveLabel+'。目标的模型 ID 已修改，点「同步」即可切换。':
            view.inherited?(view.effectiveLabel?'生效：'+view.effectiveLabel:'尚未配置所跟随的模型'):
            '独立使用：'+view.effectiveLabel;
        infoEl.dataset.warn=String(Boolean(view.issue || view.modelChanged));
    }
    async function showConnection() {
        const seq=++connectionSeq;
        const supportsScopes=typeof host.connections?.scopeView==='function';
        let planView,writeView,fallbackView;
        try {
            if(supportsScopes) [planView,writeView]=await Promise.all([
                host.connections.scopeView('directorPlan'),
                host.connections.scopeView('directorWrite'),
            ]);
            else fallbackView=await host.connections?.view();
        } catch { /* host not ready */ }
        if(seq!==connectionSeq || !root.isConnected) return;
        if(planView && writeView) {
            planModelView=planView;
            writeModelView=writeView;
            el.modelGrid.hidden=false;
            renderScopeSlot(el.planModel,el.syncPlanModel,el.planModelInfo,planView);
            renderScopeSlot(el.writeModel,el.syncWriteModel,el.writeModelInfo,writeView);
            const split=writeView.mode!=='follow';
            const custom=!planView.inherited || !writeView.inherited || writeView.mode==='assistant';
            root.dataset.modelMode=custom?'custom':'follow';
            const planSummary=planView.issue || planView.effectiveLabel || '请在「设置 → API 连接」中检查。';
            const writeSummary=writeView.issue || writeView.effectiveLabel || '请在「设置 → API 连接」中检查。';
            el.connectionInfo.textContent=split?'商量/编排：'+planSummary+' · 代写：'+writeSummary:planSummary;
            el.modelHint.textContent=planView.ready?planView.effectiveLabel:'请检查导演模型';
            el.modelHint.title='管理 API 连接 · '+el.connectionInfo.textContent;
            el.test.textContent=split?'测试编排连接 · 1 次请求':'测试连接 · 1 次请求';
            el.testWrite.hidden=!split;
            return;
        }
        el.modelGrid.hidden=true;
        el.testWrite.hidden=true;
        delete root.dataset.modelMode;
        el.modelHint.textContent=fallbackView?.ready?fallbackView.label:'请检查助手连接';
        el.connectionInfo.textContent=fallbackView?.issue || fallbackView?.label || '请在「设置 → API 连接」中检查。';
        el.modelHint.title='管理 API 连接 · '+el.connectionInfo.textContent;
    }
    async function changeDirectorModel(which,selection) {
        const view=which==='plan'?planModelView:writeModelView;
        if(!view || job || savingModel) {void showConnection();return;}
        savingModel=true;
        el.planModel.disabled=el.writeModel.disabled=true;
        el.syncPlanModel.disabled=el.syncWriteModel.disabled=true;
        try {
            const updated=await view.apply(selection);
            info('已更新「'+updated.label+'」模型。');
        } catch(e) {
            info(e?.message||'未能保存模型设置，请刷新核对。',true);
        } finally {
            savingModel=false;
            await showConnection();
        }
    }
    el.planModel.onchange=()=>{
        const next=el.planModel.value;
        if(!planModelView || next===planModelView.selected) return;
        void changeDirectorModel('plan',next==='follow'?'follow':Number(next));
    };
    el.writeModel.onchange=()=>{
        const next=el.writeModel.value;
        if(!writeModelView || next===writeModelView.selected) return;
        void changeDirectorModel('write',next==='follow' || next==='assistant'?next:Number(next));
    };
    el.syncPlanModel.onclick=()=>{if(planModelView && planModelView.resyncIndex>=0) void changeDirectorModel('plan',planModelView.resyncIndex);};
    el.syncWriteModel.onclick=()=>{if(writeModelView && writeModelView.resyncIndex>=0) void changeDirectorModel('write',writeModelView.resyncIndex);};
    el.refreshModels.onclick=()=>{if(!job) void showConnection();};
    async function prepareRequest(current=job,scope='directorPlan') {
        if(!host.connections) throw Error('请在「设置 → API 连接」中检查。');
        current.checkConnection=true;
        current.request=await host.connections.begin(current.aborter.signal,scope);
    }
    let room='', messages=[], job=null, anchor='', clearUntil=0;
    const corrections=correctionPanel(el.correction,host,()=>Boolean(job));
    let plan=null, resetUntil=0, offer=null, agreedRounds=null;
    let worldSettings=normalizeWorldSettings();
    let historySettings=normalizeHistorySettings();
    fill(el.historyLimit,HISTORY_LIMITS.map(n=>[String(n),n.toLocaleString('zh-CN')+' 字符'+
        (n===historySettings.limit?'（默认）':'')]),String(historySettings.limit));
    const spec=()=>brief(settings(false),agreedRounds);
    const fields=[...eventFields,'arc'];
    let eventId=1,otherEvents=[],removeUntil=0,stored=null,savedShared='',broken=false;
    const editor=presetEditor(el,load('rules',{}),save,info);
    function info(text,error=false) {
        el.status.textContent=text;
        el.status.dataset.error=String(error);
    }
    function save(key,data,strict=false) {
        try { localStorage.setItem(ns+key,JSON.stringify(data)); }
        catch {
            if (strict) throw Error('本机存储空间不足，设置未保存。');
            info('本机存储空间不足，设置未保存。',true);
        }
    }
    function snapshot() {
        return {eventId,otherEvents,messages:messages.slice(-80),anchor,plan,agreedRounds,offer,worldSettings,historySettings,
            ...Object.fromEntries(fields.map(name=>[name,el[name].value]))};
    }
    const sharedKey=data=>JSON.stringify([data.arc??'',data.worldSettings,data.historySettings]);
    function verifyRecord() {
        if(!room || chatKey(ctx())!==room) throw Error('聊天已经切换，请重新打开目标单聊。');
        if(broken) throw Error('本聊天的导演记录无法读取，未覆盖原记录。');
        let current;
        try {current=localStorage.getItem(ns+room);} catch {throw Error('无法核对导演存档，未保存。');}
        if(current!==stored) throw Error('另一窗口已修改导演记录，未覆盖。请先复制草稿，再重新载入。');
    }
    function persist(data) {
        verifyRecord();
        const shared=sharedKey(data);
        if(savedShared!==shared) {
            // Other events' handwritten drafts remain usable. Old generated
            // previews stay readable but cannot be sent after shared edits.
            data.otherEvents=data.otherEvents.map(row=>row.anchor?{...row,anchor:'stale'}:row);
            if(data.eventId!==eventId && data.anchor) data.anchor='stale';
        }
        const key=ns+room;
        const next=JSON.stringify(data);
        try {if(stored!==next) localStorage.setItem(key,next);}
        catch {throw Error('本机存储空间不足，事件与大纲未保存。');}
        stored=next;savedShared=shared;otherEvents=data.otherEvents;
        delete root.dataset.unsaved;
    }
    function remember(strict=false) {
        if (!room) return;
        try {persist(snapshot());}
        catch(e) {
            if(strict) throw e;
            root.dataset.unsaved='true';
            info(e.message,true);
        }
    }
    function refreshFocus() {
        const row={eventId,direction:el.direction.value};
        const title=eventTitle(row);
        const arc=el.arc.value.trim();
        el.focusOutline.hidden=el.eventBar.hidden=!room;
        el.focusArc.hidden=!arc;
        el.focusArc.textContent=arc?'长线 · '+arc.slice(0,150):'';
        el.focusEvent.textContent=el.eventName.textContent=title;
        el.copyArc.hidden=Boolean(arc) || !row.direction.trim();
        const selected=Array.from(el.switchEvent.options).find(item=>item.value===String(eventId));
        if(selected) selected.textContent=title;
    }
    function refreshMenu() {
        const entries=eventList({eventId,otherEvents,direction:el.direction.value});
        const single=entries.length===1;
        el.eventName.hidden=!single;
        el.switchEvent.hidden=el.removeEvent.hidden=single;
        fill(el.switchEvent,entries.map(row=>[String(row.eventId),eventTitle(row)]),String(eventId));
        refreshFocus();
    }
    function readEvent(data) {
        eventId=data.eventId??1;
        otherEvents=data.otherEvents??[];
        messages=Array.isArray(data.messages)?data.messages:[];
        for (const name of fields) el[name].value=data[name]??'';
        anchor=data.anchor||'';
        if(el.proposal.open) el.proposal.close();
        el.offerBody.replaceChildren();
        plan=Array.isArray(data.plan?.steps)?data.plan:null;
        agreedRounds=data.agreedRounds??plan?.steps.length??null;
        offer=data.offer??null;
        clearUntil=resetUntil=removeUntil=0;
        el.outline.open=!plan || (!plan.pending && needsReplan());
        el.manual.open=Boolean(el.draft.value.trim());
        el.recent.hidden=true;
        el.recent.textContent='';
        refreshMenu();drawPlan();renderThread();
        el.outline.parentElement.scrollTop=0;
    }
    function changeEvent(action,id) {
        if(job || !room || chatKey(ctx())!==room || host.corrections?.busy) {
            el.switchEvent.value=String(eventId);
            info('请先打开目标单聊并等待当前任务结束。',true);
            return;
        }
        try {
            const next=moveEvent(snapshot(),action,id);
            if(action==='remove' && Date.now()>removeUntil) {
                removeUntil=Date.now()+5000;
                info('5 秒内再点一次将删除事件 '+eventId+' 的讨论、计划和草稿。长线和酒馆聊天不变。',true);
                return;
            }
            persist(next);
            readEvent(next);
            info(action==='new'?'已保留上一事件和长线。可以填写当前事件，或和导演商量。'
                :action==='remove'?'已移除这一事件的导演记录，主聊天不变。':'已切换事件，不会自动续跑。请核对草稿和主聊天。');
            if(action==='new') el.direction.focus();
        } catch(e) {el.switchEvent.value=String(eventId);info(e.message,true);}
    }
    el.newEvent.onclick=()=>changeEvent('new');
    el.removeEvent.onclick=()=>changeEvent('remove');
    el.switchEvent.onchange=()=>changeEvent('open',Number(el.switchEvent.value));
    el.focusOutline.onclick=()=>{
        tab('run');
        el.outline.open=true;
        el.direction.focus();
        el.outline.parentElement.scrollTop=0;
    };
    function needsReplan() {
        return plan && plan.signature!==signature({...settings(false),rounds:Number(el.rounds.value)});
    }
    function refreshPlan() {
        refreshFocus();
        el.boardBar.hidden=!plan;
        el.recovery.hidden=!plan?.pending || Boolean(job?.inChat);
        el.recoveryRound.textContent=plan?.pending?'第 '+(plan.done+1)+' 轮 · 人工确认':'';
        el.recoveryLine.textContent=plan?.pending?String(plan.pending.line??''):'';
        el.manualLabel.textContent=el.draft.value.trim()?'下一条实发稿 · 按原文发送':'手写下一条（可选）';
        const finished=plan && plan.done===plan.steps.length;
        const changed=needsReplan();
        el.progress.textContent=plan?'已完成 '+plan.done+' / '+plan.steps.length+' 轮':'';
        el.arrange.textContent=!plan?'生成逐轮计划':finished?'编排新增轮次':plan.done?'重排剩余轮次':'重新编排';
        el.arrangeInfo.textContent=plan?'保留已完成记录，替换未发候选。':'先排每轮目标和候选，不发送。';
        el.notice.textContent=plan?.pending ? '上轮发送结果未自动核实。请查看主聊天，然后人工确认、保留或跳过本轮；操作本身不会发送消息。'
            :finished?'本事件已完成。点「新事件」可保留长线和本段记录；也可增加轮数继续写。'
            :changed?'大纲或要求已变。已完成的轮次会保留，继续前请重排。'
            :anchor==='stale'?'长线或参考资料有变化，请手动修改草稿或重新预览后再发。'
            :el.arc.value.trim() && !el.direction.value.trim()?'长线只作方向，先写当前事件，或回到「商量剧情」定下这段的范围。'
            :plan && el.draft.value.trim()?'下一轮将直接使用实发稿；清空后恢复临场改写。':'';
        el.notice.hidden=!el.notice.textContent;
        el.start.textContent=plan?'按计划连跑':'直接连跑';
        if (plan && plan.done && !finished) el.start.textContent='续跑 '+(plan.steps.length-plan.done)+' 轮';
        el.talkOffer.hidden=!offer;
        el.runInfo.textContent=plan?'每轮根据大纲、候选和最新回复调整实发内容。暂停后可编辑或删除未完成轮次，后续轮次自动前移。'
            :'未分轮时直接按大纲代写。每轮发一条，等角色回完再继续。';
    }
    function drawPlan() {
        refreshPlan();
        renderSteps(el.board,plan,()=>{clearUntil=resetUntil=removeUntil=0;dropOffer();invalidatePreview();remember();refreshPlan();},Boolean(job),removeStep);
    }
    // Save the plan, total, draft and offer atomically; restore in-memory state on failure.
    function applyPlanChange(next,{updateRounds=false,resetDraft=false}={}) {
        const previous={plan,offer,anchor,agreedRounds,messages};
        const rounds=el.rounds.value,draft=el.draft.value,manualOpen=el.manual.open;
        plan=next;
        if (updateRounds) {
            agreedRounds=next?.steps.length||null;
            el.rounds.value=String(agreedRounds||1);
        }
        if (resetDraft || anchor) {
            el.draft.value='';anchor='';el.manual.open=false;
        }
        if (offer) {
            messages=messages.map(m=>m.decision==='待确认'?{...m,decision:'已失效'}:m);
            offer=null;
        }
        try {remember(true);} catch(e) {
            ({plan,offer,anchor,agreedRounds,messages}=previous);
            el.rounds.value=rounds;el.draft.value=draft;el.manual.open=manualOpen;
            throw e;
        }
        if (el.proposal.open) el.proposal.close();
        clearUntil=resetUntil=removeUntil=0;
        if (!plan) el.outline.open=true;
        renderThread();drawPlan();
    }
    function removeStep(index) {
        if (job || !plan || chatKey(ctx())!==room) return;
        try {
            const next=deleteRound(plan,index);
            applyPlanChange(next.steps.length?next:null,{updateRounds:true,resetDraft:index===plan.done});
            info(plan?'已删除第 '+(index+1)+' 轮，剩余 '+(plan.steps.length-plan.done)+' 轮。后续编号已更新，主聊天不变。'
                :'已删除最后一个候选，保留大纲和主聊天。可重新编排。');
        } catch(e) {info(e.message,true);}
    }
    function invalidatePreview() {
        if (anchor) {el.draft.value='';anchor='';el.manual.open=false;}
    }
    function renderThread() {
        const content=document.createDocumentFragment();
        if (!messages.length) {
            const empty=document.createElement('div');
            empty.className='yd-empty';
            empty.textContent='可以聊整条长线，也可以只排眼前这件事。说“这段排四轮，先别拆信”，导演会给你看候选。采用不会发送。';
            content.append(empty);
        }
        for (const turn of messages) {
            const entry=document.createElement('div'), who=document.createElement('strong');
            entry.className='yd-entry'; entry.dataset.side=turn.role;
            who.textContent=turn.role==='user'?'你':'导演'+(turn.decision?' · '+turn.decision:'');
            entry.append(who,document.createTextNode(turn.text));
            content.append(entry);
        }
        el.thread.replaceChildren(content);
        el.thread.scrollTop=el.thread.scrollHeight;
    }

    function showOptions() {
        el.presetInfo.textContent = el.preset.value==='none'
            ? '仅使用上方导演预设。主聊天照常使用自己的预设。'
            : '读取已启用的提示词、宏和常用采样参数。不运行预设脚本，也不切换主预设。';
    }
    function options(preset) {
        const catalog=inventory(ctx());
        fill(el.preset,[['none','仅导演预设 · 不叠加'],['active','跟随当前预设'+(catalog.active?' · '+catalog.active:'')],
            ...catalog.names.map(n=>['preset:'+n,n])],preset);
        showOptions();
    }
    function generationOptions() {
        return {preset:el.preset.value,defaults:el.defaults.checked,
            tokens:number(el.tokens,256,32768,'输出上限'),depth:number(el.depth,1,12,'上下文条数') };
    }
    function roomChanged() {
        const key=chatKey(ctx());
        if (room===key && root.dataset.ready) return;
        if (job) cancel('聊天已切换');
        room=key;
        delete root.dataset.unsaved;
        root.dataset.ready='1';
        const empty={actor:ctx().name1 || '梅洛',rounds:10};
        let data=empty;
        broken=false;stored=null;
        if(room) {
            try {
                stored=localStorage.getItem(ns+room);
                const raw=stored===null?{}:JSON.parse(stored);
                if(!raw || typeof raw!=='object' || Array.isArray(raw)) throw Error();
                eventList(raw);
                data={...empty,...raw};
            } catch {broken=true;}
        }
        worldSettings=normalizeWorldSettings(data.worldSettings);
        historySettings=normalizeHistorySettings(data.historySettings);
        savedShared=sharedKey({...data,worldSettings,historySettings});
        renderHistorySettings();
        renderWorldSettings();
        el.worldReadInfo.textContent='';
        readEvent(data);
        el.room.textContent=room ? (ctx().name2 || '当前聊天')+' · '+JSON.parse(room)[1] : '请先打开一个单聊';
        el.room.title=el.room.textContent;
        if(broken) info('本聊天的导演记录无法读取，已保留原记录。',true);
        else if (!job) info(room ? '大纲和草稿按聊天保存在这台设备。' : '请先打开要代写的角色单聊。');
    }
    function open() {
        roomChanged();
        corrections.refresh();
        if (!job) {options(el.preset.value);renderWorldSettings();void showConnection();}
        root.hidden=false; mini.hidden=true;
        el.thread.scrollTop=el.thread.scrollHeight;
    }
    el.show.onclick=host.reopen;

    function cancel(reason='已暂停') {
        if (!job) return;
        job.reason=reason;
        job.aborter.abort();
        el.stop.disabled=el.pause.disabled=true;
        info(job.inChat ? '暂停已生效，已发出的这轮等待酒馆回完，不再发下一条。' : reason+'，不会继续发送。');
        el.show.textContent='正在暂停';
    }
    function lock(value) {
        root.querySelectorAll('[data-work],input,select,textarea').forEach(node=>node.disabled=value);
        el.stop.disabled=el.pause.disabled=false;
        el.footer.hidden=!value;
        mini.hidden=!value || !root.hidden;
        corrections.refresh();
    }
    function status(label,done=0,total=1) {
        if (!job || job.aborter.signal.aborted) return;
        el.step.textContent=label;
        el.meter.max=total; el.meter.value=done;
        el.show.textContent=label;
        info(label);
    }
    el.pause.onclick=el.stop.onclick=()=>cancel();

    async function work(label,fn,{needsChat=true,running=false}={}) {
        if (job) return;
        if(host.corrections?.busy) {info('回复正在校正，请稍后再运行导演。',true);return;}
        const previous=room;
        roomChanged();
        if (needsChat && !room) { info('请先打开目标单聊。',true);return; }
        if (needsChat && previous!==room) {info('聊天已切换，请核对当前事件后再试。',true);return;}
        if (needsChat) {
            try {verifyRecord();} catch(e) {info(e.message,true);return;}
        }
        clearUntil=resetUntil=removeUntil=0;
        const aborter=new AbortController();
        const current=job={aborter,room,done:0,inChat:false,running,calls:0};
        lock(true); status(label);
        el.stop.textContent=el.pause.textContent=running?'暂停':'取消';
        const since=Date.now();
        const clock=()=>{ const sec=Math.floor((Date.now()-since)/1000); el.elapsed.textContent=Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'); };
        clock();
        const timer=setInterval(clock,1000);
        try {
            const result=await fn(aborter.signal,current);
            if (!aborter.signal.aborted && result) info(result);
        } catch (e) {
            if (!aborter.signal.aborted) info((running?'已完成 '+current.done+' 轮。':'')+(e?.message||'操作未完成。'),true);
        } finally {
            clearInterval(timer);
            if (aborter.signal.aborted) info((current.reason||'已暂停')+(running?'，已完成 '+current.done+' 轮。':'。'));
            const title=el.status.textContent;
            const isError=el.status.dataset.error==='true';
            job=null; lock(false);
            if (current.running) drawPlan(); else refreshPlan();
            if(current.checkConnection && !root.hidden) void showConnection();
            if (current.review && !aborter.signal.aborted && room===current.room && !root.hidden && offer)
                showOffer(el,offer,spec(),plan);
            if (root.hidden && current.room===room && !aborter.signal.aborted)
                globalThis.toastr?.[isError?'warning':'info']?.(title,'故事导演',{escapeHtml:true});
        }
    }

    function settings(validate=true) {
        return {key:room,actor:el.actor.value.trim() || ctx().name1 || '梅洛',
            arc:el.arc.value.trim(),direction:el.direction.value.trim(),requirements:el.requirements.value.trim(),rules:editor.current(),
            depth:validate?number(el.depth,1,12,'上下文条数'):Number(el.depth.value),
            worldSettings:normalizeWorldSettings(worldSettings),historySettings:normalizeHistorySettings(historySettings)};
    }
    function makeWriter(config, opts) {
        return async (kind,rows,signal,discussion=[],stage)=>{
            const context=ctx();
            const template=compilePreset(context,getPreset(context,config.preset),rows,opts.actor);
            if (template.skipped) el.presetInfo.textContent='本次跳过 '+template.skipped+' 个脚本块，保留其余已启用的提示词。';
            if (!stage && plan && (kind==='discuss' || kind==='plan'))
                stage=discussContext(plan);
            const lore=await readGlobalWorldbooks(host.worldbooks,opts.worldSettings,signal);
            signal.throwIfAborted();
            if (opts.key!==chatKey(ctx())) throw Error('聊天已切换，本次未发送给导演。');
            if (opts.worldSettings?.mode!=='off') el.worldReadInfo.textContent=loreSummary(lore);
            const memory=readHistory(opts,rows,signal);
            const prompt=makeMessages(kind,opts,rows,discussion,template,stage,lore.books,memory);
            const raw=await job.request({messages:prompt,sample:template.sample,tokens:config.tokens,defaults:config.defaults,
                beforeSend:()=>{
                    if(opts.key!==chatKey(ctx())) throw Error('聊天已切换，本次未发送给导演。');
                    job.calls++;
                }});
            signal.throwIfAborted();
            if (opts.key!==chatKey(ctx())) throw Error('聊天已切换，结果未写入。');
            return parseOutput(kind,raw);
        };
    }

    function renderHistorySettings() {
        el.historyEnabled.checked=historySettings.enabled;
        el.historyLimit.value=String(historySettings.limit);
        el.historyOptions.hidden=!historySettings.enabled;
        el.historyState.textContent=historySettings.enabled?'已开启':'未开启';
        el.historyReadInfo.textContent='';
    }
    function readHistory(opts,rows,signal) {
        if (!opts.historySettings.enabled) return null;
        signal.throwIfAborted();
        const context=ctx();
        if (opts.key!==chatKey(context)) throw Error('聊天已切换，本次未读取摘要。');
        try {
            const result=readBaiBai(host.baibai,opts.historySettings,context,rows);
            signal.throwIfAborted();
            if (opts.key!==chatKey(ctx())) throw Error('聊天已切换，本次未发送给导演。');
            el.historyReadInfo.textContent=historySummary(result);
            return result;
        } catch(e) {
            if (!signal.aborted && opts.key===room) el.historyReadInfo.textContent=e.message;
            throw e;
        }
    }
    el.historyInspect.onclick=()=>work('正在本机检查柏宝书摘要',async signal=>{
        const opts=settings();
        if (!opts.historySettings.enabled) throw Error('请先开启当前聊天的摘要读取。');
        const state=await read(opts.depth);
        const result=readHistory(opts,state.messages,signal);
        return historySummary(result)+'未请求导演模型。';
    });
    el.depth.oninput=()=>{el.historyReadInfo.textContent='';};

    function loreSummary(result) {
        return '读取 '+result.books.length+' 本 · '+result.count+' 条 · '+result.chars+' 字符'
            +(result.missing.length?'；未挂载，已排除：'+result.missing.join('、'):'');
    }
    function renderWorldSettings() {
        el.worldMode.value=worldSettings.mode;
        el.worldEntries.value=worldSettings.entries;
        el.worldLimit.value=String(worldSettings.limit);
        el.worldOptions.hidden=worldSettings.mode==='off';
        el.worldList.hidden=worldSettings.mode!=='selected';
        let names=[];
        try {
            names=mountedNames(host.worldbooks);
            el.worldMountInfo.textContent=names.length?'当前全局挂载 '+names.length+' 本：'+names.join('、'):'当前没有全局挂载的世界书。';
        } catch(e) {el.worldMountInfo.textContent=e.message;}
        const selected=new Set(worldSettings.names);
        const labels=names.map(name=>{
            const label=document.createElement('label'),input=document.createElement('input'),span=document.createElement('span');
            label.className='yd-check';input.type='checkbox';input.checked=selected.has(name);
            input.disabled=Boolean(job)||!room;span.textContent=name;
            input.onchange=()=>{
                const next=new Set(worldSettings.names);
                if (input.checked) next.add(name); else next.delete(name);
                changeWorldSettings({...worldSettings,names:[...next]});
            };
            label.append(input,span);return label;
        });
        el.worldList.replaceChildren(...labels);
        const missing=worldSettings.names.filter(name=>!names.includes(name));
        el.worldMissing.textContent=worldSettings.mode==='selected'&&missing.length?'已选但当前未挂载（不会读取）：'+missing.join('、'):'';
        el.worldMissing.hidden=!el.worldMissing.textContent;
    }
    function changeReferences({world,history}) {
        const render=history?renderHistorySettings:renderWorldSettings;
        if (job || !room || chatKey(ctx())!==room) {
            render();
            if (!room) info('请先打开要配置的角色单聊。',true);
            return;
        }
        // A generated preview or pending proposal belongs to the old references.
        // Save the change atomically; retain confirmed plans and handwritten drafts.
        const previous={worldSettings,historySettings,offer,messages,anchor};
        const draft=el.draft.value,manualOpen=el.manual.open;
        if (world) worldSettings=normalizeWorldSettings(world);
        if (history) historySettings=normalizeHistorySettings(history);
        if (offer) {
            messages=messages.map(m=>m.decision==='待确认'?{...m,decision:'已失效'}:m);
            offer=null;
        }
        invalidatePreview();
        try {remember(true);} catch(e) {
            ({worldSettings,historySettings,offer,messages,anchor}=previous);
            el.draft.value=draft;el.manual.open=manualOpen;
            render();info(e.message,true);return;
        }
        if (el.proposal.open) el.proposal.close();
        if (previous.offer) renderThread();
        refreshPlan();
        if (world) el.worldReadInfo.textContent='';
        render();
        info(history?'当前聊天的柏宝书选项已保存。':'当前聊天的导演世界书选项已保存。');
    }
    const changeWorldSettings=world=>changeReferences({world});
    el.historyEnabled.onchange=()=>changeReferences({history:{...historySettings,enabled:el.historyEnabled.checked}});
    el.historyLimit.onchange=()=>changeReferences({history:{...historySettings,limit:Number(el.historyLimit.value)}});
    el.worldMode.onchange=()=>changeWorldSettings({...worldSettings,mode:el.worldMode.value});
    el.worldEntries.onchange=()=>changeWorldSettings({...worldSettings,entries:el.worldEntries.value});
    el.worldLimit.onchange=()=>changeWorldSettings({...worldSettings,limit:Number(el.worldLimit.value)});
    el.worldRefresh.onclick=()=>{if(!job)renderWorldSettings();};
    el.worldDetails.ontoggle=()=>{if(el.worldDetails.open && !job)renderWorldSettings();};
    el.worldInspect.onclick=()=>work('读取世界书统计（不请求模型）',async signal=>{
        try {
            const result=await readGlobalWorldbooks(host.worldbooks,worldSettings,signal);
            signal.throwIfAborted();
            el.worldReadInfo.textContent=loreSummary(result);
            return loreSummary(result)+'；未请求导演模型。';
        } catch(e) {
            if (!signal.aborted) el.worldReadInfo.textContent=e.message;
            throw e;
        }
    });

    el.preset.onchange=showOptions;
    el.manage.onclick=el.modelHint.onclick=()=>host.manage?.();
    el.save.onclick=()=>work('正在保存导演设置',async()=>{
        save('generation',generationOptions(),true);
        editor.persist();
        tab('talk');
        return '导演设置已保存。';
    },{needsChat:false});
    el.test.onclick=()=>work('正在测试导演连接',async (signal,current)=>{
        await prepareRequest(current,'directorPlan');
        await current.request({messages:[{role:'user',content:'请只回复 OK。'}],tokens:64,defaults:true});
        return '导演模型已返回文本，连接正常。';
    },{needsChat:false});
    el.testWrite.onclick=()=>work('正在测试代写连接',async (signal,current)=>{
        await prepareRequest(current,'directorWrite');
        await current.request({messages:[{role:'user',content:'请只回复 OK。'}],tokens:64,defaults:true});
        return '临场代写模型已返回文本，连接正常。';
    },{needsChat:false});

    function decision(label) {
        const msg=messages.findLast(m=>m.role==='assistant' && m.decision==='待确认');
        if (msg) msg.decision=label;
    }
    function dropOffer(label='已失效') {
        if (offer) {
            decision(label);
            offer=null;
            if (el.proposal.open) el.proposal.close();
            renderThread();
        }
    }
    for (const name of fields) el[name].oninput=()=>{
        clearUntil=resetUntil=removeUntil=0;
        if (name==='rounds') {
            const value=Number(el.rounds.value);
            agreedRounds=Number.isInteger(value) && value>0 && value<=50 ? value : null;
        }
        if (!['note','draft'].includes(name)) dropOffer();
        if (name==='draft') anchor='';
        else if (name!=='note') invalidatePreview();
        if (name!=='note') refreshPlan();
        remember();
    };
    // Local bulk edits are committed before we replace any text on screen.
    function updateLocal(changes,decision='已失效') {
        if(job) throw Error('请等待当前任务结束。');
        const data=snapshot();
        if (data.offer) data.messages=data.messages.map(m=>m.decision==='待确认'?{...m,decision}:m);
        if (anchor && ('direction' in changes || 'arc' in changes)) {
            data.anchor='';data.draft='';
        }
        Object.assign(data,changes,{offer:null});
        persist(data);
        offer=null;messages=data.messages;
        if(el.proposal.open) el.proposal.close();
        if(anchor && !data.anchor) invalidatePreview();
        for (const field of ['arc','direction']) if(field in changes) el[field].value=changes[field];
        clearUntil=resetUntil=removeUntil=0;
        renderThread();refreshPlan();
    }
    el.clear.onclick=()=>{
        if(!room || chatKey(ctx())!==room) {info('请先打开目标单聊。',true);return;}
        if (Date.now()>clearUntil) {
            clearUntil=Date.now()+5000;
            info('5 秒内再点一次将清空当前事件的讨论和待定方案。大纲、计划和主聊天不变。');
            return;
        }
        try {updateLocal({messages:[]});info('当前事件的讨论已清空。');}
        catch(e) {info(e.message,true);}
    };
    function adopt(text,field='direction') {
        if (!text?.trim() || text.length>10000) {info('请选择 1–10000 字的大纲。',true);return;}
        try {
            updateLocal({[field]:text});
            el.outline.open=true;
            tab('run');
            info(field==='arc'?'已复制到长线。当前事件的原文还在，可改写成这段要做的事。'
                :el.draft.value.trim()?'当前事件已更新。已有实发稿，请核对或重新预览。':'已填入当前事件。确认轮数后，可生成逐轮计划。');
        } catch(e) {info(e.message,true);}
    }
    el.copyArc.onclick=()=>{
        if(!el.arc.value.trim()) adopt(el.direction.value,'arc');
    };
    el.use.onclick=()=>{
        const last=messages.findLast(m=>m.role==='assistant');
        if (last) adopt(last.text); else info('请先和导演聊聊。');
    };
    async function ensureUnchanged(before,depth,signal) {
        signal.throwIfAborted();
        const after=await read(depth);
        signal.throwIfAborted();
        if (after.busy || previewKey(before)!==previewKey(after) ||
            JSON.stringify(before.messages)!==JSON.stringify(after.messages))
            throw Error('讨论或编排期间正文有变化，请重新确认。');
    }

    async function buildPlan(prior,opts,cfg,before,signal,seed=null) {
        if (prior?.pending) throw Error('请先人工处理待确认轮次，再重新编排。');
        if (before.busy || before.last==='user') throw Error('请先等角色回完，再生成计划。');
        const writer=makeWriter(cfg,opts);
        return arrange(prior,opts,cfg.tokens,async stage=>{
            status('第 '+(job.calls+1)+' 次请求 · 编排 '+stage.起始轮+'–'+stage.结束轮+' / '+opts.rounds+' 轮',
                stage.起始轮-1,opts.rounds);
            const steps=await writer('schedule',before.messages,signal,[],stage);
            await ensureUnchanged(before,opts.depth,signal);
            return steps;
        },signal,seed);
    }

    function showReview() {
        if (!job && offer) showOffer(el,offer,spec(),plan);
    }
    el.review.onclick=showReview;
    el.later.onclick=()=>{
        el.proposal.close();
        tab('talk');
        info('暂不应用。可直接告诉导演要改哪里，也能重新打开待定方案。');
        el.note.focus();
    };
    el.proposal.oncancel=e=>{e.preventDefault();el.later.click();};
    el.reject.onclick=()=>{
        try {updateLocal({},'未采用');}
        catch(e) {info(e.message,true);el.proposal.close();return;}
        tab('talk');
        info('已放弃这份提议，原设定和计划不变。');
        el.note.focus();
    };
    el.accept.onclick=async()=>{
        const item=offer;
        if (!item || job || el.accept.disabled) return;
        el.accept.disabled=true;
        try {
            const current=await read(1);
            if (offer!==item || current.key!==room) return;
            if (current.busy || previewKey(current)!==item.anchor) {
                updateLocal({});
                info('主聊天已变化，未采用旧提议。请让导演按最新正文重排。',true);
                return;
            }
            const previous={plan,offer,anchor,agreedRounds,messages};
            const manualOpen=el.manual.open;
            const values=Object.fromEntries(fields.map(name=>[name,el[name].value]));
            const next=item.spec;
            el.actor.value=next.actor;el.arc.value=next.arc??el.arc.value;
            el.direction.value=next.direction;el.requirements.value=next.requirements;
            agreedRounds=next.rounds;
            if (agreedRounds) el.rounds.value=String(agreedRounds);
            if (item.plan) plan=item.plan;
            invalidatePreview();
            offer=null;
            messages=messages.map(m=>m.decision==='待确认'?{...m,decision:'已采用'}:m);
            try {remember(true);} catch(e) {
                ({plan,offer,anchor,agreedRounds,messages}=previous);
                for (const name of fields) el[name].value=values[name];
                el.manual.open=manualOpen;
                throw e;
            }
            el.proposal.close();
            el.outline.open=!item.plan;
            clearUntil=resetUntil=removeUntil=0;renderThread();drawPlan();tab('talk');
            info(item.plan?'计划已采用，尚未发送。可继续聊，或到「编排与代写」开始。':'设定已采用。可以继续聊，或说“按这个排好每轮候选”。');
            el.note.focus();
        } catch(e) {
            el.proposal.close();
            info(e.message,true);
        } finally {el.accept.disabled=false;}
    };
    function converse(extract=false) {
        return work(extract?'整理已讨论的大纲':'导演正在回复 · 第 1 次请求',async (signal,current)=>{
            const note=el.note.value.trim();
            if (extract && !messages.some(m=>m.role==='assistant')) throw Error('请先和导演交流，再提炼大纲。');
            if (!extract && !note) throw Error('先写下想和导演商量的事。');
            const config=generationOptions();
            await prepareRequest(current,'directorPlan');
            const state=await read(config.depth);
            signal.throwIfAborted();
            if (state.busy) throw Error('请等当前回复完成再讨论。');
            if (offer && offer.anchor!==previewKey(state)) {
                dropOffer();remember(true);refreshPlan();
            }
            const oldMessages=messages;
            const oldOffer=offer;
            const thread=extract?messages:[...messages,{role:'user',text:note}];
            if (!extract) {el.note.value='';messages=thread;renderThread();}
            const prior=plan && plan.done<plan.steps.length?plan:null;
            try {
                const options={...settings(),agreedRounds,batch:batchSize(config.tokens),
                    startRound:(prior?.done??0)+1,proposal:pendingContext(offer)};
                const answer=await makeWriter(config,options)(extract?'plan':'discuss',state.messages,signal,thread);
                signal.throwIfAborted();
                if (answer.action!=='chat') await ensureUnchanged(state,config.depth,signal);
                const proposed=await propose(answer,spec(),plan,offer,(next,seed)=>
                    buildPlan(prior,{...options,...next},config,state,signal,seed));
                signal.throwIfAborted();
                if (room!==state.key || messages!==thread) throw Error('讨论已变化，本次结果未保存。');
                const text=answer.reply || (proposed?.plan?'已整理好候选，请看这份计划。':proposed?'整理好了，请核对这份设定。':'当前方案没有变化。');
                const entry={role:'assistant',text};
                if (proposed) {
                    offer={...proposed,anchor:previewKey(state),calls:current.calls};
                    entry.decision='待确认';
                }
                const previous=proposed?thread.map(m=>m.decision==='待确认'?{...m,decision:'已替换'}:m):thread;
                messages=[...previous,entry].slice(-80);
                remember(true);
                renderThread();
                current.review=Boolean(proposed);
                return (proposed?'方案待确认':answer.plain?'仅收到文字回复，计划未改':'导演已回复')+' · 模型请求 '+current.calls+' 次';
            } catch(e) {
                if (room===state.key && (!signal.aborted || messages===thread)) {
                    messages=oldMessages;offer=oldOffer;
                    if (!extract) el.note.value=note;
                    renderThread();remember();
                }
                throw Error((e?.message||'本次操作未完成。')+(current.calls?'（已请求 '+current.calls+' 次）':''));
            }
        });
    }
    el.ask.onclick=()=>converse();
    el.note.onkeydown=e=>{
        if (e.key==='Enter' && !e.shiftKey && !e.isComposing && !job) {
            e.preventDefault(); el.ask.click();
        }
    };
    el.plan.onclick=()=>converse(true);

    function recover(mode) {
        if (chatKey(ctx())!==room) {roomChanged();info('聊天已切换，请确认当前计划。',true);return;}
        return work('处理待确认轮次',async signal=>{
            const prior=plan,key=room;
            if (!prior?.pending) throw Error('没有待人工确认的轮次。');
            if (host.busy()) throw Error('酒馆正在生成，请等回复结束后再确认。');
            // A transcript read is optional enrichment, not a condition for manual confirmation.
            let state=null;
            if (mode==='complete') {
                try {state=await read(12);} catch {}
            }
            signal.throwIfAborted();
            if (room!==key || chatKey(ctx())!==key || plan!==prior)
                throw Error('聊天或计划已切换，本次未修改。');
            if (state?.busy || host.busy()) throw Error('酒馆正在生成，请等回复结束后再确认。');
            const round=prior.done+1;
            let next=resolvePending(prior,mode==='complete'?'complete':'retry',state?.messages??[]);
            if (mode==='skip') next=deleteRound(next,next.done);
            applyPlanChange(next.steps.length?next:null,{updateRounds:mode==='skip',resetDraft:true});
            if (mode==='complete') return '已人工确认第 '+round+' 轮完成。未发送新消息，可继续剩余轮次。';
            if (mode==='skip') return '已跳过第 '+round+' 轮并删除候选。主聊天不变，未发送新消息。';
            return '已解除待确认状态，保留第 '+round+' 轮。请检查主聊天后手动续跑或编辑候选。';
        });
    }
    el.reconcile.onclick=()=>recover('complete');
    el.retryPending.onclick=()=>recover('retry');
    el.skipPending.onclick=()=>recover('skip');
    el.resetPlan.onclick=()=>{
        if (!plan || job) return;
        if (plan.pending) {info('请先核对上次发送结果，再清除计划。',true);return;}
        if (Date.now()>resetUntil) {
            resetUntil=Date.now()+5000;
            info('5 秒内再点一次会清除本事件的分轮计划和进度。保留大纲、要求和主聊天。');
            return;
        }
        try {
            applyPlanChange(null);
            info('已清除分轮计划。两层大纲和主聊天未改。');
        } catch(e) {info(e.message,true);}
    };

    el.arrange.onclick=()=>work('正在读取大纲',async signal=>{
        const opts={...settings(),rounds:number(el.rounds,1,50,'总轮数')};
        checkDirection(opts);
        const cfg=generationOptions();
        await prepareRequest(job,'directorPlan');
        const before=await read(opts.depth);
        const next=await buildPlan(plan,opts,cfg,before,signal);
        signal.throwIfAborted();
        applyPlanChange(next,{updateRounds:true});
        el.outline.open=false;
        return '已编排 '+(next.steps.length-next.done)+' 轮，尚未发送。展开下方各轮可修改。';
    });

    function player(options) {
        const writer=makeWriter(generationOptions(),options);
        return {
            read, between:delay,
            write:(rows,signal,index)=>writer('compose',rows,signal,[],options.plan
                ? turnContext(options.plan,options.offset+index)
                : {本轮:index+1,总轮数:options.rounds}),
            send:(text,at)=>command({action:'send',at,text}),
        };
    }
    function runOptions() {
        const opts={...settings(),rounds:number(el.rounds,1,50,'轮数')};
        checkDirection(opts);
        if (plan) checkPlan(plan,opts);
        return {...opts,plan,offset:plan?.done??0};
    }
    el.preview.onclick=()=>work('导演正在代写',async signal=>{
        const opts=runOptions();
        await prepareRequest(job,'directorWrite');
        const draft=await nextLine(player(opts),opts,signal);
        signal.throwIfAborted();
        persist({...snapshot(),draft:draft.text,anchor:draft.anchor});
        el.draft.value=draft.text;el.manual.open=true;
        anchor=draft.anchor;refreshPlan();
        return '已生成预览，没有发到主聊天。可以修改或重新生成。';
    });
    function start(once) {
        return work('准备读取正文',async (signal,current)=>{
            if (offer) throw Error('有一份待定方案，请先回到「商量剧情」选择采用或不采用。');
            const base=runOptions();
            if(anchor==='stale' && el.draft.value.trim()) throw Error('长线或参考资料有变化，请手动修改草稿或重新预览。');
            const rounds=once?1:base.rounds-base.offset;
            const opts={...base,rounds,draft:el.draft.value,anchor};
            const total=base.plan?base.rounds:rounds;
            current.done=base.offset;
            if(rounds>1 || !opts.draft.trim()) await prepareRequest(current,'directorWrite');
            remember(true);
            await play(player(opts),opts,signal,({phase,done:relative,line,reply,count})=>{
                const done=relative+base.offset;
                current.done=done;
                if (room!==opts.key || plan!==base.plan) return;
                const mark=(done+1)+'/'+total;
                if (phase==='writing') status((plan?'临场改写 · ':'代写中 · ')+mark,done,total);
                if (phase==='sending') {
                    verifyRecord();
                    if (plan) {
                        plan.pending={line,count};
                        try {remember(true);} catch (e) { delete plan.pending;throw e; }
                    }
                    current.inChat=true;
                    status('等回复 · '+mark,done,total);
                }

                if (phase==='posted') {
                    if (relative===0) {el.draft.value=''; anchor='';el.manual.open=false;remember(true);}
                    el.recent.textContent='本轮已发 · '+line;
                    el.recent.hidden=false;
                }
                if (phase==='received') {
                    current.inChat=false;
                    if (plan) {
                        Object.assign(plan.steps[done-1],{sent:line,reply:excerpt(reply)});
                        plan.done=done;
                        delete plan.pending;
                        drawPlan();remember(true);
                    }
                    status('已完成 '+done+'/'+total+' 轮',done,total);
                }
            });
            return '已完成 '+current.done+'/'+total+' 轮，自动发送已结束。';
        },{running:true});
    }
    el.start.onclick=()=>start(false);
    el.once.onclick=()=>start(true);

    for (const k of ['CHAT_CHANGED','CHAT_LOADED']) {
        if (host.types[k]) host.listen(host.types[k],()=>{
            if (job) cancel('聊天已切换或重载');
            roomChanged();
        });
    }
    if (host.types.GENERATION_STOPPED) host.listen(host.types.GENERATION_STOPPED,()=>{if(job?.running)cancel('收到酒馆停止指令');});
    for(const k of ['MODEL_TARGET_CREATED','MODEL_TARGET_UPDATED','MODEL_TARGET_DELETED']) {
        if(host.types[k]) host.listen(host.types[k],()=>{
            if(!root.hidden) {void showConnection();corrections.refreshModel?.();}
        });
    }
    const unsubConnections=host.connections?.subscribe?.(()=>{if(!root.hidden && !job) void showConnection();});
    // Carry forward only non-connection options. Never open the old key vault,
    // fetch its models, or write to the standalone director's connection record.
    const saved=load('generation',{});
    const {preset='none',tokens=4096,depth=6,defaults=false}=saved.preset?saved:load('connection',{});
    options(preset);
    el.tokens.value=tokens; el.depth.value=depth;
    el.defaults.checked=Boolean(defaults);
    roomChanged();
    tab('talk');
    return {root,mini,open,hide:ui.hide,stop:()=>cancel('工作台已关闭'),
        showCorrection:()=>{tab('fix');corrections.refresh();},
        dispose:()=>{connectionSeq++;unsubConnections?.();corrections.dispose();}};
}
