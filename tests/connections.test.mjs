import test from 'node:test';
import assert from 'node:assert/strict';
import {createConnections,MODEL_STORAGE_KEY} from '../connections.js';
import {connectionRoute,ConnectionError} from '../connection-route.js';
import {savingProfile,saveTools} from '../profile.js';
import {createDiagnostics} from '../diagnostics.js';
import {connectionFixture,buildLlmConnectionFromModelTarget,modelBindingFromTarget} from './connection-fixture.mjs';

const begin=(f,signal=new AbortController().signal)=>f.connections.begin(signal);
const request={messages:[{role:'user',content:'private synthetic story'}],tokens:800};
const key='model-target-first';
function rematerialize(f) {
    f.records.set(key,buildLlmConnectionFromModelTarget(f.targets[0]));
}

test('入口、诊断和准备请求只读：不调用原生助手会话、不取主聊天凭据、不测试模型',async()=>{
    const f=connectionFixture();
    Object.defineProperty(f.ctx,'chatCompletionSettings',{get(){assert.fail('main connection');}});
    Object.defineProperty(f.ctx,'ConnectionManagerRequestService',{get(){assert.fail('legacy profiles');}});
    const view=await f.connections.view();
    assert.equal(view.ready,true);
    assert.equal(view.selected,0);
    assert.equal(view.aligned,true);
    assert.equal(view.canApply,true);
    assert.match(view.label,/目标甲.*model-A/);
    assert.doesNotMatch(JSON.stringify(view),/reference-A|fixture.invalid|system text|some-tool|model-target-/);
    const summary=await f.connections.summary();
    assert.deepEqual(summary,{profileConfigured:true,targetCount:2,selectableCount:2,bindingResolved:true,
        connectionStored:true,directorReady:true,canSelect:true,nativeSettingsAvailable:false});
    const app=createDiagnostics({...f.options,connections:f.connections,getMode:()=>'debug',
        restartReady:async()=>false,loadPower:async()=>null,loadWorld:async()=>null});
    try {
        const report=await app.execute('tt_workspace',{}, {source:'codex'});
        assert.deepEqual(report.connection,{...summary,shared:true});
        assert.equal(report.restartReady,false);
        assert.doesNotMatch(JSON.stringify(report),/目标甲|model-A|reference|invalid|system text|model-target-|some-tool/);
        assert.equal('restartReady' in await app.execute('tt_workspace',{}, {source:'agent',target:{kind:'session'}}),false);
    } finally {app.dispose();}
    await begin(f);
    assert.equal(f.calls.length+f.saves.length,0);
});

test('导演只提交自己的消息和四个有限采样参数，模型、路由、输出上限不可被预设覆盖',async()=>{
    const f=connectionFixture();
    const signal=new AbortController().signal;
    const send=await begin(f,signal);
    let starts=0;
    const sample={top_p:0.8,temperature:0.6,frequency_penalty:0,presence_penalty:-0.2,
        model:'wrong',custom_url:'wrong',messages:[],stream:true,tools:['wrong'],secret_id:'wrong',max_tokens:1};
    assert.equal(await send({...request,sample,beforeSend:()=>starts++}),'fixture text');
    assert.deepEqual(f.calls[0],{signal,extract:true,payload:{chat_completion_source:'custom',custom_api_format:'openai_compat',
        model:'model-A',secret_id:'reference-A',custom_url:'https://fixture.invalid/v1',messages:request.messages,type:'quiet',stream:false,n:1,
        max_tokens:800,temperature:0.6,top_p:0.8,frequency_penalty:0,presence_penalty:-0.2}});
    assert.equal(starts,1);
    await send({...request,sample,defaults:true});
    assert.equal('temperature' in f.calls[1].payload,false);
    await send({...request,sample:{temperature:NaN,top_p:Infinity}});
    assert.equal('top_p' in f.calls[2].payload,false);
    assert.deepEqual(f.saves,[]);
});

test('只更新 Session 的模型：保留最新工具、指令、权限、预设、工作区，回读确认后下一次跟随',async()=>{
    const f=connectionFixture(),view=await f.connections.view();
    f.profile.instructions.agentSystemPrompt='updated during confirmation';
    f.profile.tools.allow.push('recent-tool');
    f.profile.skills={visible:[],deny:['other']};
    const expected={...structuredClone(f.profile),model:modelBindingFromTarget(f.targets[1])};
    assert.deepEqual(await view.apply(1),expected);
    assert.deepEqual(f.saves,[expected]);
    assert.equal((await f.connections.view()).selected,1);
    await (await begin(f))(request);
    assert.equal(f.calls[0].payload.model,'model-B');
    assert.equal(f.calls[0].payload.chat_completion_source,'deepseek');
    assert.equal(f.calls[0].payload.secret_id,'reference-B');
    assert.equal('custom_url' in f.calls[0].payload,false);
});

test('目标修改模型名不暗换保存的 modelId；地址或密钥引用变更要求重新确认同步',async()=>{
    const f=connectionFixture();
    f.targets[0].model='replacement';
    const view=await f.connections.view();
    assert.equal(view.modelChanged,true);
    assert.equal(view.selected,-1);
    await (await begin(f))(request);
    assert.equal(f.calls[0].payload.model,'model-A');
    f.targets[0].url='https://moved.invalid/';
    f.targets[0].secretRef.id='different';
    await assert.rejects(view.apply(0),/变化/);
    const current=await f.connections.view();
    assert.equal(current.ready,false);
    await assert.rejects(begin(f),/重新应用/);
    assert.deepEqual(f.saves,[]);
    await current.apply(0);
    await (await begin(f))(request);
    assert.equal(f.calls[1].payload.custom_url,'https://moved.invalid/');
    assert.equal(f.calls[1].payload.secret_id,'different');
    assert.equal(f.calls[1].payload.model,'replacement');
});

test('确认期间改选、目标改名/移除/冲突、模型或代理变化、原生任务与导演忙时均停止',async()=>{
    for(const mutate of [
        f=>{f.profile.model.modelId='changed';}, f=>{f.profile=null;}, f=>{f.targets.pop();},
        f=>{f.targets[1].name='renamed';},f=>{f.targets[1].model='changed';},
        f=>{f.targets[1].secretRef.id='changed';},
        f=>{f.targets.push({...f.targets[1],id:'SECOND'});},
        f=>{f.activeRuns.push({});}, f=>{f.busy=true;},
        f=>{f.proxies[0].url='https://changed.invalid';},
    ]) {
        const f=connectionFixture();
        f.targets[1].proxy='local';
        f.proxies.push({name:'local',url:'https://original.invalid'});
        const view=await f.connections.view();
        await mutate(f);
        await assert.rejects(view.apply(1),ConnectionError);
        assert.equal(f.saves.length+f.calls.length,0);
    }
});

test('保存异常、写后资料丢失、物化未生效时不自动重试，不回显宿主错误',async()=>{
    for(const kind of ['throw','ignore','drop','missing']) {
        const f=connectionFixture(),session=f.api.agent.sessions.profile,save=session.save;
        session.save=async next=>{
            if(kind==='ignore') {f.saves.push(next);return;}
            await save(next);
            if(kind==='throw') throw Error('private endpoint URL');
            if(kind==='drop') delete f.profile.workspace;
            if(kind==='missing') f.records.clear();
        };
        await assert.rejects((await f.connections.view()).apply(1),error=>
            /未确认.*没有自动重试/.test(error.message) && !/private/.test(error.message));
        assert.equal(f.saves.length,1);
        assert.equal(savingProfile(f.api),false);
    }
});

test('等待原生 profile 读回时目标被替换也要中止，不能把未经确认的新地址写入助手',async()=>{
    const f=connectionFixture(),view=await f.connections.view();
    const read=f.api.agent.sessions.profile.load;
    f.api.agent.sessions.profile.load=async()=>{
        f.targets[1].api='custom';
        f.targets[1].url='https://late-change.invalid';
        return read();
    };
    await assert.rejects(view.apply(1),/变化/);
    assert.equal(f.saves.length,0);
});

test('同一助手的工具和连接保存互斥，写入期间不会启动导演请求',async()=>{
    const f=connectionFixture(),view=await f.connections.view();
    const entered=Promise.withResolvers(),resume=Promise.withResolvers();
    const p=f.api.agent.sessions.profile,save=p.save;
    p.save=async value=>{entered.resolve();await resume.promise;return save(value);};
    const changing=view.apply(1);
    await entered.promise;
    assert.equal(savingProfile(f.api),true);
    await assert.rejects(saveTools(f.api,[],[],[]),/正在保存/);
    await assert.rejects(view.apply(1),ConnectionError);
    await assert.rejects(begin(f),/正在保存/);
    resume.resolve();
    await changing;
    assert.equal(f.saves.length,1);
});

test('缺助手、缺目标、目标冲突、物化项错误、连接丢失、无凭据、缺宿主 API 均不回退',async()=>{
    for(const mutate of [
        f=>{f.profile=null;},f=>{f.profile.model.mode='current';},f=>{f.targets.shift();},f=>{f.targets.push({...f.targets[0],id:'FIRST'});},
        f=>{f.records.get(key).id='wrong';},f=>{f.records.clear();},f=>{delete f.records.get(key).auth.secretRef;},
        f=>{delete f.targets[0].secretRef;},f=>{delete f.api.llmConnections;},f=>{delete f.ctx.ChatCompletionService;},
        f=>{f.api.agent.sessions.profile.load=async()=>{throw Error('private upstream');};},
        f=>{f.api.llmConnections.load=async()=>{throw Error('private endpoint');};},
        f=>{f.connections=createConnections({...f.options,loadTargets:async()=>{throw Error('private path');}});},
    ]) {
        const f=connectionFixture();
        mutate(f);
        await assert.rejects(begin(f),e=>e instanceof ConnectionError && !/private|model-A|reference/.test(e.message));
        assert(!(await f.connections.summary())?.directorReady);
        assert.equal(f.calls.length+f.saves.length,0);
    }
});

test('直连原生 LLM Connection 也可跟随，代理仅在提交时临时取值，重名或缺失停止',async()=>{
    const f=connectionFixture(),id='native-profile';
    f.profile.model={mode:'connectionRef',connectionRef:id,modelId:'other'};
    const record={...f.records.get(key),id,provider:{chatCompletionSource:'openai'},auth:{},endpoint:{},routing:{reverseProxy:{preset:'local'}}};
    f.records.set(id,record);
    let reads=0;
    f.proxies.push({name:'local',url:'https://proxy.invalid/',get password(){reads++;return 'ephemeral';}});
    const view=await f.connections.view();
    assert.equal(view.selected,-1);
    assert.equal(view.ready,true);
    assert.doesNotMatch(JSON.stringify(view),/proxy.invalid|ephemeral/);
    const send=await begin(f);
    assert.equal(reads,0);
    await send(request);
    assert.equal(f.calls[0].payload.proxy_password,'ephemeral');
    assert.equal(f.calls[0].payload.reverse_proxy,'https://proxy.invalid/');
    assert.equal('secret_id' in f.calls[0].payload,false);
    f.proxies.push({name:'local',url:'https://duplicate.invalid/'});
    await assert.rejects(send(request),/代理/);
    f.proxies.length=0;
    await assert.rejects(send(request),/代理/);
    assert.equal(f.calls.length,1);
    record.routing.reverseProxy={url:'https://direct.invalid'};
    await (await begin(f))(request);
    assert.equal(f.calls[1].payload.proxy_password,'');
});

test('同一操作跨批次改变模型、目标端点或路由，和等待答复时切换连接，均安全停下',async()=>{
    for(const mutate of [
        f=>{f.profile.model=modelBindingFromTarget(f.targets[1]);},
        f=>{f.targets[0].url='https://other.invalid';rematerialize(f);},
        f=>{f.targets[0].secretRef.id='other';rematerialize(f);},
        f=>{f.targets[0].hints={promptPostProcessing:'strict'};rematerialize(f);},
    ]) {
        const f=connectionFixture(),send=await begin(f);
        await send(request);
        mutate(f);
        await assert.rejects(send(request),/连接已变化/);
        assert.equal(f.calls.length,1);
    }
    const f=connectionFixture(),send=await begin(f);
    f.ctx.ChatCompletionService.sendRequest=async()=>{f.profile.model.modelId='different';return {content:'late'};};
    await assert.rejects(send(request),/连接已变化/);
});

test('原生抽屉在连接加载期间切换目标，提交前发现变化，两个模型都不会收到消息',async()=>{
    const f=connectionFixture(),send=await begin(f),read=f.api.llmConnections.load;
    f.api.llmConnections.load=async ref=>{
        f.profile.model=modelBindingFromTarget(f.targets[1]);
        return read(ref);
    };
    await assert.rejects(send(request),/连接已变化/);
    assert.deepEqual(f.calls,[]);
});

test('读取期间取消、提交前发现聊天变化不计请求；真实调用只一次，错误不带回敏感数据',async()=>{
    const f=connectionFixture(),controller=new AbortController();
    const send=await begin(f,controller.signal);
    await assert.rejects(send({...request,beforeSend(){throw Error('聊天变化');}}),/聊天变化/);
    const check=f.api.llmConnections.load;
    f.api.llmConnections.load=async id=>{controller.abort();return check(id);};
    await assert.rejects(send(request),{name:'AbortError'});
    assert.equal(f.calls.length,0);
    f.api.llmConnections.load=check;
    let count=0;
    f.ctx.ChatCompletionService.sendRequest=async()=>{count++;throw Error('403 private-token https://fixture.invalid');};
    await assert.rejects((await begin(f))(request),e=>/拒绝访问/.test(e.message) && !/private|https|fixture/.test(e.message));
    assert.equal(count,1);
});

test('TT 适配字段白名单：传递原生提示与供应商字段，拒绝混入正文、密钥或路由覆盖',()=>{
    const f=connectionFixture(),model=f.profile.model;
    const fields=({api='custom',url,format,specific,hints,proxy})=>connectionRoute(
        buildLlmConnectionFromModelTarget({...f.targets[0],api,url,format,specific,hints,proxy}),model,[]).fields;
    const url='https://test.invalid';
    assert.deepEqual(fields({url,format:'claude_messages',hints:{claudePromptCaching:'enabled',promptPostProcessing:'strict',
        customIncludeHeaders:'X: fixture',customIncludeBody:'flag: true',customExcludeBody:'drop',secret_id:'wrong'}}),
        {chat_completion_source:'custom',custom_url:url,model:'model-A',secret_id:'reference-A',
            custom_api_format:'claude_messages',custom_claude_prompt_caching:true,custom_prompt_post_processing:'strict',
            custom_include_headers:'X: fixture',custom_include_body:'flag: true',custom_exclude_body:'drop'});
    assert.equal(fields({url,format:'openai_responses',hints:{openaiResponsesMode:'websocket'}}).custom_openai_responses_websocket,true);
    assert.equal(fields({api:'nano-gpt',specific:{nanogpt_payg_override:false}}).nanogpt_payg_override,false);
    assert.equal(fields({api:'vertexai',specific:{vertexai_region:'global'}}).vertexai_region,'global');
    for(const invalid of [
        {api:'claude',specific:{model:'other'}},{api:'nanogpt',specific:{nanogpt_payg_override:'true'}},
        {api:'zai',specific:{moonshot_endpoint:'other'}},{url,specific:{messages:[]}}, {url,format:'other'},
        {api:'unknown'},{api:'custom'},{url:'file:///no'},{url:'https://token@invalid/'},
    ]) assert.throws(()=>fields(invalid),ConnectionError);
});

test('各功能独立模型互不干扰：级联跟随、单独覆盖、零敏感持久化、不触碰助手配置',async()=>{
    const f=connectionFixture();
    f.targets.push({id:'third',name:'目标丙',api:'openai',model:'model-C',secretRef:{key:'openai',id:'reference-C'}});
    const saved=new Map();
    const storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,String(v)),removeItem:k=>saved.delete(k)};
    const connections=createConnections({...f.options,storage});
    const sig=()=>new AbortController().signal;

    // 默认全部跟随助手（目标甲）
    const init=await connections.allScopeViews();
    assert.equal(init.directorPlan.selected,'follow');
    assert.equal(init.directorWrite.selected,'follow');
    assert.equal(init.correction.selected,'follow');
    assert.equal(init.memory.selected,'follow');
    assert.doesNotMatch(JSON.stringify(init),/reference-|fixture\.invalid|model-target-|system text/);

    // 商量与编排设为目标乙 → 临场代写默认跟随编排自动走目标乙
    await init.directorPlan.apply(1);
    assert.equal(f.saves.length,0);
    await (await connections.begin(sig(),'directorPlan'))(request);
    await (await connections.begin(sig(),'directorWrite'))(request);
    assert.deepEqual(f.calls.map(c=>c.payload.model),['model-B','model-B']);

    // 临场代写单独改为目标丙；校正改目标乙；摘要保持跟随助手（目标甲）
    await (await connections.scopeView('directorWrite')).apply(2);
    await (await connections.scopeView('correction')).apply(1);
    await (await connections.begin(sig(),'directorPlan'))(request);
    await (await connections.begin(sig(),'directorWrite'))(request);
    await (await connections.begin(sig(),'correction'))(request);
    await (await connections.begin(sig(),'memory'))(request);
    assert.deepEqual(f.calls.slice(2).map(c=>c.payload.model),['model-B','model-C','model-B','model-A']);

    // 临场代写可直接改为跟随助手，不受独立编排影响
    await (await connections.scopeView('directorWrite')).apply('assistant');
    await (await connections.begin(sig(),'directorWrite'))(request);
    assert.equal(f.calls.at(-1).payload.model,'model-A');

    // 本地持久化绝不存放 URL、密钥引用或代理密码
    const raw=saved.get(MODEL_STORAGE_KEY);
    assert(raw && !/reference-|fixture\.invalid|password/.test(raw));
    assert.equal(f.saves.length,0);

    // 全部切回默认跟随后清理存储项
    for(const id of ['directorPlan','directorWrite','correction'])
        await (await connections.scopeView(id)).apply('follow');
    assert.equal(saved.has(MODEL_STORAGE_KEY),false);
});

test('独立模型防漂移、目标删除/损坏不静默回退、任务中改槽位中止、无助手也可独立工作',async()=>{
    const f=connectionFixture();
    const saved=new Map();
    const storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,String(v)),removeItem:k=>saved.delete(k)};
    const connections=createConnections({...f.options,storage});
    const sig=()=>new AbortController().signal;

    // 即使未配置原生助手，独立指定的模型目标依然可用
    f.profile=null;
    await (await connections.scopeView('directorPlan')).apply(0);
    await (await connections.scopeView('memory')).apply(1);
    assert.equal((await connections.summary()).directorReady,true);
    await (await connections.begin(sig(),'directorPlan'))(request);
    await (await connections.begin(sig(),'memory'))(request);
    assert.deepEqual(f.calls.map(c=>c.payload.model),['model-A','model-B']);
    await assert.rejects(connections.begin(sig(),'correction'),/原生助手/);

    // 目标仅改模型 ID：不暗换已保存 modelId，提供 resyncIndex
    f.targets[0].model='model-A-v2';
    const drifted=await connections.scopeView('directorPlan');
    assert.equal(drifted.modelChanged,true);
    assert.equal(drifted.ready,true);
    assert.equal(drifted.resyncIndex,0);
    await (await connections.begin(sig(),'directorPlan'))(request);
    assert.equal(f.calls.at(-1).payload.model,'model-A');
    await drifted.apply(drifted.resyncIndex);
    await (await connections.begin(sig(),'directorPlan'))(request);
    assert.equal(f.calls.at(-1).payload.model,'model-A-v2');

    // 目标地址/密钥变更：拦截发送，点同步后恢复
    f.targets[0].url='https://changed-endpoint.invalid/v1';
    const broken=await connections.scopeView('directorPlan');
    assert.equal(broken.ready,false);
    assert.equal(broken.needsResync,true);
    await assert.rejects(connections.begin(sig(),'directorPlan'),/变化/);
    await broken.apply(broken.resyncIndex);
    await (await connections.begin(sig(),'directorPlan'))(request);
    assert.equal(f.calls.at(-1).payload.custom_url,'https://changed-endpoint.invalid/v1');

    // 任务执行期间中途切换该槽位模型：安全停下
    const send=await connections.begin(sig(),'directorPlan');
    await (await connections.scopeView('directorPlan')).apply(1);
    await assert.rejects(send(request),/连接已变化/);

    // 目标被删除或存储损坏：绝不静默回退到助手模型
    f.targets.pop();
    await assert.rejects(connections.begin(sig(),'directorPlan'),/已不存在/);
    saved.set(MODEL_STORAGE_KEY,'{broken-json');
    await assert.rejects(connections.begin(sig(),'directorPlan'),/无法读取/);
    assert.equal((await connections.summary()).directorReady,false);
});
