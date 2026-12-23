import {FIX_TOOL,CHECK_TOOL,toolId} from '../catalog.js';
import {allowed,savingProfile} from '../profile.js';
import {userText} from '../sessions-branch.js';
import {validId} from '../memory/document.js';
import {ConnectionError} from '../connection-route.js';
import {DiagnosticError} from '../diagnostics-plugins.js';
import {formatWarnings} from '../diagnostics-summaries.js';
import {FixError,insist,labels,options,userIntent,inspectionIntent,roleReply,selectFloors} from './targets.js';
import {room,pin,canUndo,commit,idle} from './chat.js';

const readDenied='请在「设置 → 工作台工具」中授权按楼排查格式，仅限当前助手任务。';
const denied='请在「设置 → 工作台工具」中授权按楼校正，仅限当前助手任务。';
const switched='聊天已切换或有新消息，请重新指定楼层。';
const summaryError=e=>e instanceof FixError || e instanceof ConnectionError
    ?e.message:'未能完成校正，请核对当前聊天和酒馆接口，不要自动重试。';

// Some custom adapters observe abort only on their next network read.
// Release the UI lock promptly; a delayed response has no path to commit.
async function interruptible(signal,send) {
    signal.throwIfAborted();
    let cancel;
    const aborted=new Promise((_,reject)=>{cancel=()=>reject(signal.reason);});
    signal.addEventListener('abort',cancel,{once:true});
    try {return await Promise.race([send(),aborted]);}
    finally {signal.removeEventListener('abort',cancel);}
}

export function createCorrections({api,context,host,busy,connections,extensions,notify=()=>{},record=()=>{},waitMs=38000}) {
    const listeners=new Set(),events=[],runs=new Set(),undo=[];
    const {eventSource:bus,eventTypes}=context();
    let job=null,last=null,disposed=false,changedAt=0,sequence=0,revision=0;
    function update() {
        for(const listener of listeners) {try {listener();} catch { /* local display only */ }}
    }
    function stop() {
        if(!job || job.saving) return false;
        job.controller.abort();
        return true;
    }
    for(const key of ['CHAT_CHANGED','CHAT_LOADED','MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_DELETED','MESSAGE_EDITED','MESSAGE_SWIPED','GENERATION_STARTED',
        'MESSAGE_UPDATED','PRESET_CHANGED','SETTINGS_UPDATED']) {
        const event=eventTypes?.[key];
        if(!event || !bus?.on) continue;
        const listener=()=>{
            revision++;
            if(key==='PRESET_CHANGED' || key==='SETTINGS_UPDATED' || key==='MESSAGE_UPDATED') {update();return;}
            changedAt=Date.now();
            if(job && !job.saving) {job.changed=true;stop();}
            if(key.startsWith('CHAT_')) {undo.length=0;last=null;}
            update();
        };
        bus.on(event,listener);
        events.push([event,listener]);
    }
    async function permissions() {
        const profile=(await api.agent.sessions.profile.load()).profile;
        const ids=!disposed && !savingProfile(api)?allowed(profile):[];
        return {correctionAccess:ids.includes(toolId(FIX_TOOL)),inspectionAccess:ids.includes(toolId(CHECK_TOOL)),
            logs:ids.includes(toolId('tt_logs'))};
    }
    const authorized=async()=> (await permissions()).correctionAccess;
    // Pin execution to a real, live native Session. An earlier question,
    // injected notes, a branch transcript or an assistant message is not consent.
    async function turn(meta,name=FIX_TOOL) {
        const {source,target,runId,signal}=meta;
        const message=name===CHECK_TOOL?readDenied:denied;
        insist(!disposed && source==='agent' && target?.kind==='session' &&
            validId(target.sessionId) && validId(runId) && signal && !signal.aborted,message);
        const access=await permissions();
        insist(name===CHECK_TOOL?access.inspectionAccess:access.correctionAccess,message);
        const page=await api.agent.sessions.read({sessionId:target.sessionId,limit:32});
        const entry=page.messages?.findLast(m=>m.runId===runId && !m.origin && !m.compaction && m.message?.role==='user');
        insist(!disposed && !signal.aborted && page.session?.id===target.sessionId &&
            page.activeRun?.runId===runId && page.activeRun?.sessionId===target.sessionId && entry,message);
        return {text:userText(entry),started:Date.parse(page.activeRun.createdAt??entry.createdAt),logs:access.logs};
    }
    // This path does not call start, hydrate swipes, request a model, render
    // anything, or touch the correction/undo history. Verify both the latest
    // user turn and the exact chat again after optional asynchronous reads.
    async function check(args,meta,signal=meta?.signal) {
        const source=meta?'agent':'ui';
        try {
            const first=context(),key=room(first),chat=first.chat,length=chat?.length,epoch=revision;
            function guard() {
                const ctx=context();
                insist(!disposed && !signal?.aborted && !job && revision===epoch &&
                    key===room(ctx) && chat===ctx.chat && length===ctx.chat?.length,switched);
                idle(ctx,host,busy,true);
                return ctx;
            }
            if(meta) insist(meta.source==='agent',readDenied);
            guard();
            const origin=meta?await turn(meta,CHECK_TOOL):null;
            guard();
            if(origin) insist(!changedAt || origin.started>=changedAt,switched);
            const picked=selectFloors(chat,args.floors);
            if(origin) inspectionIntent(origin.text,chat,picked);
            const rows=picked.ids.map(id=>({id,msg:chat[id],mes:chat[id].mes,swipe:chat[id].swipe_id}));
            function stable() {
                const ctx=guard();
                insist(rows.every(({id,msg,mes,swipe})=>chat[id]===msg && roleReply(msg) &&
                    msg.mes===mes && msg.swipe_id===swipe),switched);
                return ctx;
            }
            const {inspectReplies}=await import('./inspection.js');
            stable();
            const warnings=!meta || origin.logs?await formatWarnings(api):'';
            if(meta) {
                stable();
                const now=await turn(meta,CHECK_TOOL);
                insist(now.text===origin.text && (!warnings || now.logs),readDenied);
            }
            const results=inspectReplies(stable(),picked.ids,extensions);
            stable();
            if(!meta) record(CHECK_TOOL,source,'ok');
            return {state:'checked',...picked,results,...(warnings?{warnings}:{}),
                note:'仅按当前设置和选中版本静态排查。规则按组从第 1 条计，候选不代表命中。未执行脚本、正则或模板，未修改聊天。'};
        } catch(e) {
            if(!meta) record(CHECK_TOOL,source,'error');
            throw new DiagnosticError(e instanceof FixError?e.message:'无法核对该楼的显示线索，未修改聊天。');
        }
    }
    function view() {
        const ctx=context(),active=job && job.key===room(ctx) && job.chat===ctx.chat;
        const result=active?job.report:last?.key===room(ctx) && last.chat===ctx.chat?last.report:null;
        return {...(result??{state:'idle',note:''}),busy:Boolean(job),stoppable:Boolean(active && !job.saving),
            undo:!job && canUndo(ctx,undo.at(-1))?undo.at(-1).rows.map(r=>r.id):[]};
    }
    // Only the local panel may render this comparison. Never serialize it
    // in the tool result, memory, event stream or localStorage.
    async function compare() {
        const {protect}=await import('./format.js');
        const entry=undo.at(-1);
        return !job && canUndo(context(),entry)?entry.rows.map(({id,before,after})=>
            ({id,before:protect(before).text,after:protect(after).text})):[];
    }
    async function perform(current,args,meta) {
        const {key,chat,report,controller}=current,signal=controller.signal;
        const action=args.action??'fix';
        function guard() {
            signal.throwIfAborted();
            const ctx=context();
            insist(!disposed && key && key===room(ctx) && chat===ctx.chat && chat.length===current.length,switched);
            idle(ctx,host,busy);
            return ctx;
        }
        async function recheck() {
            if(meta) {
                // Once the 60 s host call is handed off the run may legitimately
                // have finished. The permission and chat lock still apply.
                if(current.detached) insist(await authorized(),denied);
                else await turn(meta);
            }
            guard();
        }
        const origin=meta?await turn(meta):null;
        const ctx=guard();
        if(origin) insist(!changedAt || origin.started>=changedAt,switched);
        const previous=undo.at(-1);
        const revert=action==='undo';
        if(revert) insist(canUndo(ctx,previous),'没有可撤销的校正，或原楼层已经被编辑、切换版本或重载。');
        const opts=revert?{ids:previous.rows.map(r=>r.id),skipped:[]}:options(chat,args);
        if(meta) {
            userIntent(origin.text,action,chat,opts);
            insist(!runs.has(meta.runId),'同一轮助手请求只允许处理一批，不能重复校正或重试。');
            runs.add(meta.runId);
            if(runs.size>100) runs.delete(runs.values().next().value);
        }
        const target=pin(ctx,opts);
        report.ids=opts.ids;
        report.skipped=opts.skipped;
        report.note=(revert?'准备撤销 ':'检查格式与楼层 ')+labels(opts.ids);
        update();
        await target.hydrate(host,guard);
        const check=()=>target.check(guard());
        let edits;
        if(revert) edits=new Map(previous.rows.map(row=>[row.id,row.before]));
        else {
            const {prepare}=await import('./plan.js');
            check();
            const batch=prepare(chat,opts);
            let raw;
            if(batch.request) {
                const send=await connections.begin(signal,'correction');
                await recheck();
                check();
                raw=await interruptible(signal,()=>send({...batch.request,beforeSend:()=>{
                    check();
                    report.requests=1;
                    report.note='校正模型正在校正 '+labels(opts.ids)+' · 1 次请求';
                    update();
                }}));
                check();
            }
            edits=batch.finish(raw);
        }
        const entry=target.changed(edits);
        if(!entry.rows.length) {
            check();
            return {state:'unchanged',changed:[],note:'没有需要调整的内容，未写入。'};
        }
        const pending=host.flushDebouncedChatSave?.();
        if(pending) insist(await pending!==false,'请等待聊天保存后再试。');
        await recheck();
        check();
        const ids=entry.rows.map(row=>row.id);
        current.saving=true;
        report.note='正在保存 '+labels(ids);
        update();
        check();
        const refreshed=await commit(context,host,entry);
        if(revert) undo.pop();
        else if(!disposed && canUndo(context(),entry)) {
            undo.push(entry);
            if(undo.length>5) undo.shift();
        }
        changedAt=Date.now();
        return {state:revert?'undone':'saved',changed:ids,
            note:(revert?'已撤销校正 ':'已原位校正 ')+labels(ids)+(refreshed?'。':'，请刷新核对显示。')};
    }
    async function start(args,meta) {
        insist(!disposed && !job,'已有校正任务在运行，请勿重复提交。');
        const ctx=context(),key=room(ctx);
        idle(ctx,host,busy);
        const report={id:++sequence,state:'running',requests:0,note:'正在核对楼层…'};
        const current=job={key,chat:ctx.chat,length:ctx.chat.length,controller:new AbortController(),report};
        const source=meta?'agent':'ui';
        const cancel=()=>current.controller.abort();
        meta?.signal?.addEventListener('abort',cancel,{once:true});
        update();
        const done=(async()=>{
            try {
                Object.assign(report,await perform(current,args,meta));
            } catch(e) {
                const stopped=current.controller.signal.aborted && !current.saving;
                report.state=stopped?'cancelled':'failed';
                report.note=stopped?(current.changed?switched:'已停止校正，未写入。'):summaryError(e);
            } finally {
                job=null;
                meta?.signal?.removeEventListener('abort',cancel);
                if(!disposed) {
                    const bad=['failed','cancelled'].includes(report.state);
                    if(!meta || current.detached) record(FIX_TOOL,source,bad?'error':'ok');
                    if(room(context())===key && context().chat===ctx.chat) {
                        last=current;
                        try {notify(report.note,bad);} catch { /* not part of save */ }
                    }
                    update();
                }
            }
            return {...report};
        })();
        if(!meta) return done;
        // TT's native extension tool must answer within 60 s. Give normal
        // requests a synchronous result; very slow providers finish in-panel.
        let timer;
        try {
            return await Promise.race([done,new Promise(resolve=>{
                timer=setTimeout(()=>{
                    if(job!==current) return;
                    current.detached=true;
                    meta.signal.removeEventListener('abort',cancel);
                    resolve({...report,accepted:true,note:'校正仍在进行，尚未确认写入。不要重发。可在故事导演 → 回复校正查看或停止。'});
                },waitMs);
            })]);
        } finally {clearTimeout(timer);}
    }
    async function invoke(args,meta) {
        try {
            insist(meta?.source==='agent',denied);
            if(args.action==='status' || args.action==='stop') {
                const {text}=await turn(meta);
                if(args.action==='stop') {
                    insist(/停|中止|取消|中断/.test(text),'停止校正需要明确的用户要求。');
                    return {stopped:stop(),state:view().state};
                }
                return view();
            }
            const result=await start(args,meta);
            if(result.state==='failed' || result.state==='cancelled') throw new FixError(result.note);
            return result;
        } catch(e) {throw new DiagnosticError(summaryError(e));}
    }
    return {invoke,authorized,view,compare,stop,get busy(){return Boolean(job);},
        async access() {
            const {correctionAccess,inspectionAccess}=await permissions();
            return {correctionAccess,inspectionAccess};
        },
        inspect:(floors,signal)=>check({floors},null,signal),
        invokeCheck:(args,meta)=>check(args,meta??{}),
        run:args=>start(args,null),
        subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
        dispose(){
            disposed=true;stop();undo.length=0;last=null;listeners.clear();runs.clear();
            for(const [event,fn] of events) (bus.removeListener||bus.off)?.call(bus,event,fn);
        },
    };
}
