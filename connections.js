import { editProfile, savingProfile } from './profile.js';
import { ConnectionError, connectionRoute, sendQuiet } from './connection-route.js';
import { nativeSettingsAvailable } from './native-api.js';

export const MODEL_SCOPES=Object.freeze([
    Object.freeze({id:'directorPlan',label:'故事导演 · 商量与编排',description:'商量剧情、提炼大纲与生成逐轮计划',
        parent:'assistant',parentLabel:'跟随助手',allowAssistant:false}),
    Object.freeze({id:'directorWrite',label:'故事导演 · 临场代写',description:'预览一条、只跑 1 轮与连跑代写玩家消息',
        parent:'directorPlan',parentLabel:'跟随商量与编排',allowAssistant:true}),
    Object.freeze({id:'correction',label:'按楼回复校正',description:'回复校正面板与助手按楼修正',
        parent:'assistant',parentLabel:'跟随助手',allowAssistant:false}),
    Object.freeze({id:'memory',label:'跨会话记忆摘要',description:'分段自动摘要与手动整理本会话',
        parent:'assistant',parentLabel:'跟随助手',allowAssistant:false}),
]);
export const MODEL_STORAGE_KEY='ttWorkbench:models:v1';

const scopeMap=new Map(MODEL_SCOPES.map(item=>[item.id,item]));
const unavailable='无法读取酒馆连接，请检查 TT 版本和原生助手设置。';
const stale='助手或模型目标已变化，请刷新后重新确认。';
const scopeStale='模型设置或目标已变化，请刷新后重试。';
const resync='助手连接尚未同步，请在「设置 → API 连接」重新应用模型目标。';
const scopeResync='该功能的模型目标连接已变化，请重新选择或同步。';
const changed='模型连接已变化，本次已停止。请核对模型后再继续。';
const trim=value=>typeof value==='string'?value.trim():'';
const safe=error=>error instanceof ConnectionError?error.message:unavailable;
const sameModel=(a,b)=>a?.mode===b?.mode && a?.connectionRef===b?.connectionRef && a?.modelId===b?.modelId;
const title=(name,model,source)=>[trim(name)!==trim(model)?trim(name):'',trim(model),source].filter(Boolean).join(' · ');
const isTarget=model=>trim(model?.connectionRef).startsWith('model-target-');
const configured=model=>Boolean(model?.mode==='connectionRef' && trim(model.connectionRef) && trim(model.modelId));
const sorted=(_key,value)=>value && typeof value==='object' && !Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value;

// Non-reversible fingerprint so localStorage never stores endpoint URLs,
// secret_id values, or proxy preset names while still detecting route drift.
function routeDigest(key) {
    let a=0x811c9dc5,b=0x9e3779b1;
    for(let i=0;i<key.length;i++) {
        const c=key.charCodeAt(i);
        a=Math.imul(a^c,0x01000193);
        b=Math.imul(b^(c+i),0x85ebca6b);
    }
    return (a>>>0).toString(16).padStart(8,'0')+(b>>>0).toString(16).padStart(8,'0');
}

function defaultStorage() {
    try {
        const store=globalThis.localStorage;
        if(store && typeof store.getItem==='function' && typeof store.setItem==='function' && typeof store.removeItem==='function')
            return store;
    } catch { /* Node runtimes without --localstorage-file */ }
    const data=new Map();
    return {
        getItem:k=>data.has(k)?data.get(k):null,
        setItem:(k,v)=>{data.set(k,String(v));},
        removeItem:k=>{data.delete(k);},
    };
}

function normalizeEntry(scope,raw) {
    if(raw==null) return null;
    if(typeof raw!=='object' || Array.isArray(raw)) return {mode:'invalid'};
    if(raw.mode==='follow') return null;
    if(raw.mode==='assistant') return scope.allowAssistant?{mode:'assistant'}:{mode:'invalid'};
    if(raw.mode==='target') {
        const ref=trim(raw.ref),modelId=trim(raw.modelId),digest=trim(raw.digest);
        if(ref.startsWith('model-target-') && modelId && /^[0-9a-f]{16}$/.test(digest))
            return {mode:'target',ref,modelId,digest};
    }
    return {mode:'invalid'};
}

function readStore(storage) {
    let text;
    try {text=storage.getItem(MODEL_STORAGE_KEY);} catch {return {error:true,entries:{}};}
    if(!text) return {error:false,entries:{}};
    try {
        const parsed=JSON.parse(text);
        if(!parsed || typeof parsed!=='object' || Array.isArray(parsed)) return {error:true,entries:{}};
        const entries={};
        for(const scope of MODEL_SCOPES) {
            if(Object.prototype.hasOwnProperty.call(parsed,scope.id)) {
                const normalized=normalizeEntry(scope,parsed[scope.id]);
                if(normalized) entries[scope.id]=normalized;
            }
        }
        return {error:false,entries};
    } catch {return {error:true,entries:{}};}
}

function writeStore(storage,entries) {
    const clean={};
    for(const scope of MODEL_SCOPES) {
        if(entries[scope.id]) clean[scope.id]=entries[scope.id];
    }
    const keys=Object.keys(clean);
    try {
        if(!keys.length) {
            storage.removeItem(MODEL_STORAGE_KEY);
            if(storage.getItem(MODEL_STORAGE_KEY)!=null) throw new Error();
            return clean;
        }
        const serialized=JSON.stringify(clean);
        storage.setItem(MODEL_STORAGE_KEY,serialized);
        if(storage.getItem(MODEL_STORAGE_KEY)!==serialized) throw new Error();
        return clean;
    } catch {
        throw new ConnectionError('本机存储空间不足或不可写，模型设置未保存。');
    }
}

function list(helper,targets,proxies) {
    const entries=targets.map(target=>{
        const entry={label:title(target.name,target.model,trim(target.api))||'未命名目标'};
        try {
            entry.ref=helper.modelTargetConnectionRef(target);
            const model=helper.modelBindingFromTarget(target);
            const connection=helper.buildLlmConnectionFromModelTarget(target);
            const route=connectionRoute(connection,model,proxies);
            entry.label=title(target.name,model.modelId,route.fields.chat_completion_source);
            entry.model=model;
            entry.connection=connection;
            entry.route=route;
            entry.key=JSON.stringify([target.id,entry.label,route.key]);
        } catch(error) {entry.issue=error instanceof ConnectionError?error.message:'该目标缺少模型或密钥引用，请在酒馆 API 设置中核对。';}
        return entry;
    });
    // TT normalizes target IDs. Two different IDs can become the same connection.
    const seen=new Map();
    for(const entry of entries) {
        if(!entry.ref) continue;
        const prior=seen.get(entry.ref);
        if(prior) entry.issue=prior.issue='模型目标 ID 冲突，请先到酒馆 API 设置中处理。';
        seen.set(entry.ref,entry);
    }
    return entries;
}

export function createConnections({api,context,busy=()=>false,storage=defaultStorage(),
    loadTargets=()=>import('/scripts/tauritavern/agent/model-target-llm-connection.js'),
    loadOpenAI=()=>import('/scripts/openai.js')}) {
    const sessions=()=>api?.agent?.sessions;
    const canSave=()=>typeof sessions()?.profile?.save==='function' && typeof sessions()?.list==='function' &&
        typeof api?.llmConnections?.load==='function';
    const listeners=new Set();
    let disposed=false;
    function emit() {
        if(disposed) return;
        for(const fn of listeners) {
            try {fn();} catch { /* UI listeners never break connection state */ }
        }
    }
    const onStorage=event=>{
        if(!event || event.key===MODEL_STORAGE_KEY || event.key===null) emit();
    };
    const hasWindowStorage=typeof globalThis.window?.addEventListener==='function' &&
        typeof globalThis.localStorage!=='undefined' && storage===globalThis.localStorage;
    if(hasWindowStorage) globalThis.window.addEventListener('storage',onStorage);

    // Reading the panel, diagnostics or a route never materializes a target.
    // Only the host's explicit Session profile save should do that for us.
    async function catalog(connection) {
        let helper,targets,openai;
        try {
            helper=await loadTargets();
            targets=helper.listSavedModelTargets(context());
        } catch {targets=null;}
        if(connection?.routing?.reverseProxy?.preset || targets?.some(t=>t.proxy && t.proxy!=='None')) {
            try {openai=await loadOpenAI();} catch { /* non-proxy targets remain usable */ }
        }
        // Read live settings after the final await, including after loading a
        // proxy module. Saving must not use a pre-confirmation copy of targets.
        return ()=>{
            const proxies=openai?.proxies;
            const entries=targets?list(helper,helper.listSavedModelTargets(context()),proxies):null;
            return {entries,proxies};
        };
    }

    async function loadProfileSafe() {
        try {return {ok:true,profile:(await sessions().profile.load()).profile};}
        catch {return {ok:false,profile:null};}
    }

    async function snapshot(profile,sharedCatalog) {
        const model=profile?.model;
        let connection;
        if(configured(model)) {
            try {connection=(await api.llmConnections.load(model.connectionRef)).connection;}
            catch { /* deleted or no longer valid in TT */ }
        }
        const read=sharedCatalog ?? await catalog(connection);
        const {entries,proxies}=read();
        const target=isTarget(model)?entries?.find(item=>item.ref===model.connectionRef):null;
        const data={entries,proxies,target,stored:Boolean(connection && connection.id===model?.connectionRef),
            label:title(target?.connection?.displayName??connection?.displayName,model?.modelId,'')};
        try {
            if(!profile) throw new ConnectionError('请先在原生助手（A 抽屉）选择模型并保存一次。');
            if(!configured(model)) throw new ConnectionError('请选择一个酒馆模型目标。');
            if(isTarget(model)) {
                if(!entries) throw new ConnectionError(unavailable);
                if(!target) throw new ConnectionError('助手使用的模型目标已不存在，请在「设置 → API 连接」重新选择。');
                if(target.issue) throw new ConnectionError(target.issue);
            }
            if(!connection) throw new ConnectionError(isTarget(model)?resync:'未找到助手的原生连接，请重新选择模型目标。');
            const route=connectionRoute(connection,model,proxies);
            // The Session modelId is a snapshot, not necessarily today's target.model.
            // Use the saved model, but never reuse an orphaned URL or credential.
            if(target && connectionRoute(target.connection,model,proxies).key!==route.key)
                throw new ConnectionError(resync);
            data.route=route;
            data.label=title(target?.connection.displayName??connection.displayName,model.modelId,route.fields.chat_completion_source);
            if(typeof context().ChatCompletionService?.sendRequest!=='function') throw new ConnectionError(unavailable);
        } catch(error) {data.issue=safe(error);}
        return data;
    }

    function resolveTargetBinding(entry,entries,proxies) {
        const target=entries?.find(item=>item.ref===entry.ref)??null;
        const data={
            mode:'target',inherited:false,inheritedFrom:null,target,entries,proxies,
            label:title(target?.connection?.displayName,entry.modelId,'')||entry.modelId,
            modelChanged:false,needsResync:false,
        };
        try {
            if(!entries) throw new ConnectionError(unavailable);
            if(!target) throw new ConnectionError('该功能使用的模型目标已不存在，请重新选择。');
            if(target.issue) throw new ConnectionError(target.issue);
            const binding={mode:'connectionRef',connectionRef:target.ref,modelId:entry.modelId};
            const route=connectionRoute(target.connection,binding,proxies);
            if(routeDigest(route.key)!==entry.digest) {
                data.needsResync=true;
                throw new ConnectionError(scopeResync);
            }
            data.route=route;
            data.label=title(target.connection.displayName,entry.modelId,route.fields.chat_completion_source);
            data.modelChanged=entry.modelId!==target.model.modelId;
            if(typeof context().ChatCompletionService?.sendRequest!=='function') throw new ConnectionError(unavailable);
        } catch(error) {data.issue=safe(error);}
        return data;
    }

    async function resolveScope(scopeId,profileArg,cached={}) {
        if(!scopeId || scopeId==='assistant') {
            if(!cached.assistant) {
                let profile=profileArg;
                if(profile===undefined) {
                    const loaded=await loadProfileSafe();
                    if(!loaded.ok) {
                        cached.assistant={entries:null,proxies:undefined,target:null,stored:false,label:'',issue:unavailable};
                    } else profile=loaded.profile;
                }
                if(!cached.assistant) {
                    cached.assistantProfile=profile;
                    cached.assistant=await snapshot(profile,cached.read);
                    if(!cached.read) cached.read=()=>({entries:cached.assistant.entries,proxies:cached.assistant.proxies});
                }
            }
            return {
                ...cached.assistant,
                mode:'assistant',inherited:false,inheritedFrom:null,
                effectiveLabel:cached.assistant.label,ownLabel:cached.assistant.label,
                modelChanged:Boolean(cached.assistant.target && !cached.assistant.target.issue &&
                    profileArg!==null && !sameModel(profileArg?.model,cached.assistant.target.model)),
                needsResync:false,
            };
        }
        const meta=scopeMap.get(scopeId);
        if(!meta) throw new ConnectionError('不支持的功能模型槽位。');
        const store=cached.store ??= readStore(storage);
        if(store.error) {
            const read=cached.read ??= await catalog();
            const {entries,proxies}=read();
            return {
                scope:scopeId,mode:'invalid',inherited:false,inheritedFrom:null,entries,proxies,
                target:null,label:'',effectiveLabel:'',ownLabel:'',modelChanged:false,needsResync:false,
                issue:'本机功能模型配置无法读取，请重新选择。',
            };
        }
        const entry=store.entries[scopeId];
        if(!entry || entry.mode==='follow' || entry.mode==='assistant') {
            const parentId=entry?.mode==='assistant'?'assistant':meta.parent;
            const parentState=await resolveScope(parentId,profileArg,cached);
            return {
                scope:scopeId,
                mode:entry?.mode==='assistant'?'assistant':'follow',
                inherited:true,
                inheritedFrom:parentId,
                entries:parentState.entries,
                proxies:parentState.proxies,
                target:parentState.target,
                route:parentState.route,
                label:parentState.label,
                effectiveLabel:parentState.effectiveLabel||parentState.label,
                ownLabel:'',
                issue:parentState.issue,
                modelChanged:false,
                needsResync:false,
            };
        }
        if(entry.mode==='invalid') {
            const read=cached.read ??= await catalog();
            const {entries,proxies}=read();
            return {
                scope:scopeId,mode:'invalid',inherited:false,inheritedFrom:null,entries,proxies,
                target:null,label:'',effectiveLabel:'',ownLabel:'',modelChanged:false,needsResync:false,
                issue:'该功能的模型配置无效，请重新选择。',
            };
        }
        const read=cached.read ??= await catalog();
        const {entries,proxies}=read();
        const resolved=resolveTargetBinding(entry,entries,proxies);
        return {
            scope:scopeId,
            ...resolved,
            effectiveLabel:resolved.label,
            ownLabel:resolved.label,
        };
    }

    async function apply(baseline,item) {
        let attempted=false;
        try {
            return await editProfile(api,async sessions=>{
                if(!item?.key || item.issue || !baseline || !canSave()) throw new ConnectionError(stale);
                const read=await catalog();
                const [{activeRuns},{profile}]=await Promise.all([sessions.list(),sessions.profile.load()]);
                if(!Array.isArray(activeRuns) || activeRuns.length || busy())
                    throw new ConnectionError('有任务正在运行，请等助手、导演和酒馆空闲后再切换。');
                const current=read().entries?.find(entry=>entry.ref===item.ref);
                if(!profile || profile.id!==baseline.id || !sameModel(profile.model,baseline.model) ||
                    current?.issue || current?.key!==item.key) throw new ConnectionError(stale);
                const next={...profile,model:current.model};
                const expected=JSON.stringify(next,sorted);
                attempted=true;
                await sessions.profile.save(next);
                const {profile:saved}=await sessions.profile.load();
                if(!sameModel(saved?.model,current.model) || JSON.stringify({...saved,model:next.model},sorted)!==expected)
                    throw new Error();
                const checked=await snapshot(saved);
                if(!checked.route || checked.target?.key!==item.key) throw new Error();
                emit();
                return saved;
            });
        } catch(error) {
            throw new ConnectionError(attempted?'保存结果未确认，请刷新核对助手连接。没有自动重试。':safe(error));
        }
    }

    async function applyScope(scopeId,baseline,selection) {
        const meta=scopeMap.get(scopeId);
        if(!meta) throw new ConnectionError('不支持的功能模型槽位。');
        if(busy() || savingProfile(api))
            throw new ConnectionError('有任务正在运行，请等当前任务空闲后再切换模型。');
        const before=readStore(storage);
        const currentRaw=before.error?'__error__':JSON.stringify(before.entries[scopeId]??null);
        if(baseline && currentRaw!==baseline.raw) throw new ConnectionError(scopeStale);
        const nextEntries=before.error?{}:{...before.entries};
        if(selection==='follow') {
            delete nextEntries[scopeId];
        } else if(selection==='assistant') {
            if(!meta.allowAssistant) throw new ConnectionError('该功能不支持此选项。');
            nextEntries[scopeId]={mode:'assistant'};
        } else {
            const idx=typeof selection==='number'?selection:/^\d+$/.test(String(selection))?Number(selection):-1;
            const item=baseline?.entries?.[idx];
            if(!item?.key || item.issue) throw new ConnectionError(scopeStale);
            const read=await catalog();
            if(busy() || savingProfile(api))
                throw new ConnectionError('有任务正在运行，请等当前任务空闲后再切换模型。');
            const latest=readStore(storage);
            const latestRaw=latest.error?'__error__':JSON.stringify(latest.entries[scopeId]??null);
            if(latestRaw!==currentRaw) throw new ConnectionError(scopeStale);
            const {entries,proxies}=read();
            const current=entries?.find(entry=>entry.ref===item.ref);
            if(!current || current.issue || current.key!==item.key) throw new ConnectionError(scopeStale);
            const route=connectionRoute(current.connection,current.model,proxies);
            nextEntries[scopeId]={mode:'target',ref:current.ref,modelId:current.model.modelId,digest:routeDigest(route.key)};
        }
        writeStore(storage,nextEntries);
        emit();
        return scopeView(scopeId);
    }

    // Only labels and opaque indexes reach the local controls. No profile or
    // connection details are exposed via diagnostics or the tool catalog.
    async function view(profile) {
        if(profile===undefined) {
            try {profile=(await sessions().profile.load()).profile;}
            catch {throw new ConnectionError(unavailable);}
        }
        const {entries,target,label,issue,route}=await snapshot(profile);
        const choices=(entries??[]).map(item=>({label:item.label,disabled:Boolean(item.issue)}));
        const selected=target && !target.issue && sameModel(profile.model,target.model)?entries.indexOf(target):-1;
        const baseline=profile?{id:profile.id,model:{...profile.model}}:null;
        return {label,issue,choices,selected,ready:!issue,aligned:Boolean(route && selected!==-1),
            canApply:Boolean(profile && canSave() && entries),hasCatalog:Boolean(entries),
            modelChanged:Boolean(target && !target.issue && selected===-1),
            apply:index=>apply(baseline,entries?.[index])};
    }

    function formatScopeView(meta,state,store) {
        const entries=state.entries??[];
        const choices=entries.map(item=>({label:item.label,disabled:Boolean(item.issue)}));
        let selected='';
        if(state.mode==='follow') selected='follow';
        else if(state.mode==='assistant') selected='assistant';
        else if(state.mode==='target' && state.target && !state.target.issue && !state.modelChanged && !state.needsResync) {
            const idx=entries.indexOf(state.target);
            selected=idx>=0?String(idx):'';
        }
        const resyncIndex=state.mode==='target' && state.target && !state.target.issue && (state.modelChanged || state.needsResync)
            ? entries.indexOf(state.target) : -1;
        const baseline={
            entries,
            raw:store.error?'__error__':JSON.stringify(store.entries[meta.id]??null),
        };
        return {
            scope:meta.id,
            label:meta.label,
            description:meta.description,
            parentLabel:meta.parentLabel,
            allowAssistant:meta.allowAssistant,
            mode:state.mode,
            inherited:state.inherited,
            inheritedFrom:state.inheritedFrom,
            effectiveLabel:state.effectiveLabel||'',
            ownLabel:state.ownLabel||'',
            issue:state.issue,
            ready:!state.issue,
            modelChanged:Boolean(state.modelChanged),
            needsResync:Boolean(state.needsResync),
            resyncIndex,
            choices,
            selected,
            hasCatalog:Boolean(state.entries),
            canApply:true,
            apply:selection=>applyScope(meta.id,baseline,selection),
        };
    }

    async function scopeView(scopeId,profile) {
        const meta=scopeMap.get(scopeId);
        if(!meta) throw new ConnectionError('不支持的功能模型槽位。');
        const cached={};
        const state=await resolveScope(scopeId,profile,cached);
        return formatScopeView(meta,state,cached.store ?? readStore(storage));
    }

    async function allScopeViews(profile) {
        const cached={};
        const views={};
        for(const meta of MODEL_SCOPES) {
            const state=await resolveScope(meta.id,profile,cached);
            views[meta.id]=formatScopeView(meta,state,cached.store ?? readStore(storage));
        }
        return views;
    }

    async function summary() {
        let profile;
        try {profile=(await sessions().profile.load()).profile;} catch {return null;}
        const cached={};
        const assistant=await resolveScope('assistant',profile,cached);
        const plan=await resolveScope('directorPlan',profile,cached);
        const write=await resolveScope('directorWrite',profile,cached);
        const entries=assistant.entries;
        return {profileConfigured:configured(profile?.model),targetCount:entries?.length??null,
            selectableCount:entries?.filter(item=>!item.issue).length??null,
            connectionStored:assistant.stored,bindingResolved:Boolean(assistant.route),
            directorReady:!plan.issue && !write.issue,
            canSelect:Boolean(profile && entries?.some(item=>!item.issue) && canSave()),
            nativeSettingsAvailable:nativeSettingsAvailable()};
    }

    async function checked(signal,scope='assistant',pinned) {
        signal.throwIfAborted();
        try {
            const beforeStore=storage.getItem(MODEL_STORAGE_KEY);
            const cached={};
            const state=await resolveScope(scope,undefined,cached);
            const usedAssistant='assistantProfile' in cached;
            if(usedAssistant && pinned) {
                const latest=(await sessions().profile.load()).profile;
                // The native drawer is independent of the workbench's busy lock.
                // It may have switched the binding while TT was loading the route.
                if(!sameModel(cached.assistantProfile?.model,latest?.model))
                    throw new ConnectionError(changed);
            }
            if(pinned && storage.getItem(MODEL_STORAGE_KEY)!==beforeStore)
                throw new ConnectionError(changed);
            signal.throwIfAborted();
            if(usedAssistant && savingProfile(api)) throw new ConnectionError('助手配置正在保存，请稍后再试。');
            if(state.issue) throw new ConnectionError(state.issue);
            if(pinned && state.route.key!==pinned) throw new ConnectionError(changed);
            return state;
        } catch(error) {
            signal.throwIfAborted();
            throw new ConnectionError(safe(error));
        }
    }

    // Pin one destination for a whole operation, including multi-batch planning,
    // auto-play, correction, or memory summarization. Check again before sending
    // and before using a reply.
    async function begin(signal,scope='assistant') {
        const pinned=(await checked(signal,scope)).route.key;
        return async request=>{
            const {route,proxies}=await checked(signal,scope,pinned);
            const result=await sendQuiet(context().ChatCompletionService,route,proxies,request,signal);
            await checked(signal,scope,pinned);
            return result;
        };
    }

    function subscribe(fn) {
        listeners.add(fn);
        return ()=>listeners.delete(fn);
    }
    function dispose() {
        disposed=true;
        listeners.clear();
        if(hasWindowStorage) globalThis.window.removeEventListener('storage',onStorage);
    }

    return {scopes:MODEL_SCOPES,view,scopeView,allScopeViews,summary,begin,subscribe,dispose};
}
