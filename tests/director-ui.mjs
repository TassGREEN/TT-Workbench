// Optional DOM suite. No TT instance, disk profile, network, or real provider.
import {Window} from 'happy-dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createBuiltin} from '../director/runtime.js';
import {createDirectorDock,directorStatus} from '../director-dock.js';
import {createDiagnostics} from '../diagnostics.js';
import {mount} from '../ui.js';
import {connectionFixture} from './connection-fixture.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const key=id=>'yanDirector:v1:'+JSON.stringify(['player.png',id]);
const field=(root,name)=>root.querySelector('[data-d="'+name+'"]');
const input=(root,name,value)=>{
    const node=field(root,name);
    node.value=value;
    node.dispatchEvent(new Event('input',{bubbles:true}));
};
const trigger=async(root,name)=>{await field(root,name).onclick();await tick();};

function fixture(t) {
    const win=new Window({url:'http://localhost/',settings:{
        disableCSSFileLoading:true,disableJavaScriptFileLoading:true,handleDisabledFileLoadingAsSuccess:true,
    }});
    for(const name of ['document','localStorage','MutationObserver','Event','window']) {
        const old=Object.getOwnPropertyDescriptor(globalThis,name);
        Object.defineProperty(globalThis,name,{value:win[name],writable:true,configurable:true});
        t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
    }
    t.after(()=>win.happyDOM.close());
    document.body.innerHTML='<textarea id="send_textarea"></textarea><input id="file_form_input" type="file">';
    const events=new EventEmitter();
    const types=Object.fromEntries(['CHAT_CHANGED','CHAT_LOADED','MESSAGE_SENT','MESSAGE_RECEIVED','MESSAGE_EDITED',
        'MESSAGE_SWIPED','MESSAGE_DELETED','GENERATION_STARTED','GENERATION_STOPPED'].map(k=>[k,k]));
    const sent=[],calls=[],answers=[],payloads=[];
    const shared=connectionFixture();
    const ctx=Object.assign(shared.ctx,{eventSource:events,eventTypes:types,characterId:0,characters:[{avatar:'player.png'}],
        chatId:'demo-A',name1:'作者',name2:'角色',chat:[{mes:'桥边见。'}],
        ConnectionManagerRequestService:{sendRequest:()=>assert.fail('legacy profile must never run')},
        ChatCompletionService:{
            async sendRequest(payload,extract,signal) {
                assert.equal(extract,true);
                payloads.push(payload);
                calls.push(payload.messages);
                const answer=answers.shift();
                if(typeof answer==='function') return answer(signal);
                assert.ok(answer,'unexpected provider call');
                return {content:JSON.stringify(answer)};
            },
        },
    });
    localStorage.setItem('yanDirector:v1:connection',JSON.stringify({mode:'profile:fake',preset:'none',depth:6,tokens:4096}));
    const tt={
        sendMessageAsUser:()=>assert.fail('no bridge send while a director job is active'),
        async sendTextareaMessage() {
            const textarea=document.getElementById('send_textarea');
            sent.push(textarea.value);
            ctx.chat.push({is_user:true,mes:textarea.value});
            textarea.value='';
            events.emit('MESSAGE_SENT',ctx.chat.length-1);
            ctx.chat.push({is_user:false,mes:'角色答复 '+sent.length});
            events.emit('MESSAGE_RECEIVED',ctx.chat.length-1);
        },
        waitForGenerationIdle:async()=>{},
    };
    const services={context:()=>ctx,tt,busy:()=>false,api:shared.api,connections:shared.connections,tools:[],bridgeState:{status:'off'}};
    const diagnostics=createDiagnostics({...services,host:tt,getMode:()=>'full',approve:()=>assert.fail('unexpected prompt')});
    services.diagnostics=diagnostics;
    const layers=[];
    const build=options=>{
        const panel=createBuiltin(options,{selected_world_info:[]});
        layers.push(panel);
        return panel;
    };
    const load=async()=>build;
    function dock(opts={}) {
        const host=document.createElement('div');
        host.id='tt-workbench';
        const pane=document.createElement('div');
        host.attachShadow({mode:'open'}).append(pane);
        document.body.append(host);
        const busy=[];
        const panel=createDirectorDock({host,services,load,reopen:()=>panel.show(pane),
            hide:()=>panel.leave(),onBusy:value=>busy.push(value),...opts});
        return {host,pane,busy,show:()=>panel.show(pane),leave:panel.leave,dispose:()=>{panel.dispose();host.remove();}};
    }
    // All test state belongs to this isolated document.
    t.after(()=>diagnostics.dispose());
    return {ctx,events,answers,sent,calls,services,layers,build,dock,shared,payloads};
}

test('只有砚台：继承旧记录而非旧连接，切换聊天、切页和重新挂载均不重复初始化或请求',async t=>{
    const f=fixture(t);
    localStorage.setItem(key('demo-A'),JSON.stringify({direction:'旧版大纲',note:'原来的草稿',rounds:2,
        messages:[{role:'assistant',text:'旧讨论'}],historySettings:{enabled:true,limit:30000}}));
    const page=f.dock();
    assert.deepEqual(directorStatus(),{source:'builtin',loaded:false,embedded:false,busy:false});
    await page.show();
    const {root}=f.layers[0];
    assert.equal(document.getElementById('yd-story-director'),root);
    assert.equal(root.parentElement,page.host);
    assert.equal(root.slot,page.pane.querySelector('slot').name);
    assert.equal(directorStatus().embedded,true);
    assert.equal(field(root,'mode'),null);
    await tick();
    assert.match(field(root,'connectionInfo').textContent,/目标甲.*model-A/);
    assert.doesNotMatch(root.textContent,/reference-A|fixture.invalid/);
    assert.equal(field(root,'note').value,'原来的草稿');
    assert.equal(field(root,'direction').value,'旧版大纲');
    assert.equal(field(root,'historyEnabled').checked,true);
    assert.match(field(root,'thread').textContent,/旧讨论/);
    assert.equal(root.querySelectorAll('[data-tab]').length,4);
    const initial=f.events.listenerCount('CHAT_CHANGED');
    input(root,'note','修改后的草稿');
    page.leave();
    assert.equal(root.hidden,true);
    assert.equal(root.parentElement,document.body);
    for(let i=0;i<3;i++){await page.show();page.leave();}
    await page.show();
    assert.equal(f.layers.length,1);
    assert.equal(f.events.listenerCount('CHAT_CHANGED'),initial);
    assert.equal(field(root,'note').value,'修改后的草稿');
    f.ctx.chatId='demo-B';
    f.events.emit('CHAT_CHANGED');
    assert.equal(field(root,'direction').value,'');
    input(root,'direction','另一个聊天');
    f.ctx.chatId='demo-A';
    f.events.emit('CHAT_CHANGED');
    assert.equal(field(root,'direction').value,'旧版大纲');
    assert.equal(JSON.parse(localStorage.getItem(key('demo-B'))).direction,'另一个聊天');
    const state=await f.services.diagnostics.execute('tt_status',{}, {source:'codex'});
    assert.equal(state.director.embedded,true);
    assert.doesNotMatch(JSON.stringify(state),/demo-A|作者|原来的草稿|旧讨论|旧版大纲|fake/);
    assert.equal(f.calls.length+f.sent.length,0);
    page.dispose();
    assert.equal(f.events.listenerCount('CHAT_CHANGED'),initial-2);
    assert.equal(document.getElementById('yd-story-director'),null);
    assert.equal(document.getElementById('yd-director-live'),null);
});

test('旧版自定义连接不再生效：仅继承生成参数，原密钥库与连接记录保留，不配置模型也能保存草稿',async t=>{
    const f=fixture(t),page=f.dock();
    const original=JSON.stringify({mode:'custom',url:'https://legacy.invalid',model:'old-model',
        models:['old-model'],preset:'none',depth:4,tokens:777,defaults:true});
    localStorage.setItem('yanDirector:v1:connection',original);
    localStorage.setItem('yanDirector:v1:remember','not a credential store');
    const existing=f.shared.profile;
    f.shared.profile=null;
    await page.show();
    const {root}=f.layers[0];
    await tick();
    assert.match(field(root,'connectionInfo').textContent,/原生助手/);
    assert.equal(field(root,'depth').value,'4');
    assert.equal(field(root,'tokens').value,'777');
    assert.equal(field(root,'defaults').checked,true);
    assert.doesNotMatch(root.innerHTML,/legacy.invalid|old-model|API 密钥/);
    input(root,'note','未发送的想法');
    await trigger(root,'ask');
    assert.equal(field(root,'note').value,'未发送的想法');
    assert.match(field(root,'status').textContent,/原生助手/);
    assert.doesNotMatch(field(root,'status').textContent,/已请求/);
    await trigger(root,'save');
    assert.deepEqual(JSON.parse(localStorage.getItem('yanDirector:v1:generation')),
        {preset:'none',depth:4,tokens:777,defaults:true});
    assert.equal(localStorage.getItem('yanDirector:v1:connection'),original);
    assert.equal(localStorage.getItem('yanDirector:v1:remember'),'not a credential store');
    assert.equal(JSON.parse(localStorage.getItem(key('demo-A'))).note,'未发送的想法');
    assert.equal(f.sent.length+f.calls.length+f.shared.saves.length,0);
    f.shared.profile=existing;
    f.answers.push({reply:'OK'});
    await trigger(root,'test');
    assert.deepEqual(f.calls,[[{role:'user',content:'请只回复 OK。'}]]);
    assert.equal(f.payloads[0].model,'model-A');
    assert.equal(f.payloads[0].max_tokens,64);
    assert.equal(f.sent.length,0);
    page.dispose();
});

test('原生助手换模型后下次讨论自动跟随，讨论不进入助手会话，连跑等待中改连接不发到主聊天',async t=>{
    const f=fixture(t),page=f.dock();
    await page.show();
    const {root}=f.layers[0];
    await (await f.shared.connections.view()).apply(1);
    input(root,'note','只在这里说。');
    f.answers.push({action:'chat',reply:'先讨论。'});
    await trigger(root,'ask');
    assert.equal(f.payloads[0].model,'model-B');
    assert.match(field(root,'thread').textContent,/先讨论/);
    assert.equal(f.sent.length,0);
    f.answers.push(()=>{
        f.shared.profile.model.modelId='other';
        return {content:JSON.stringify({message:'不应发出。'})};
    });
    await trigger(root,'once');
    assert.match(field(root,'status').textContent,/连接已变化/);
    assert.equal(f.calls.length,2);
    assert.equal(f.sent.length,0);
    assert.equal(f.shared.saves.length,1);
    assert.doesNotMatch(JSON.stringify(f.calls[1]),/只在这里说|先讨论/);
    page.dispose();
});

test('内置讨论 → 计划预览 → 用户采用 → 本地预览 → 单轮，只有最后的明确操作才发送',async t=>{
    const f=fixture(t),page=f.dock();
    await page.show();
    const {root}=f.layers[0];
    input(root,'note','给我拟两轮。');
    f.answers.push({action:'plan',reply:'请核对。',outline:'去旧桥找人',rounds:2,steps:[
        {round:1,goal:'相遇',message:'他站在桥边。'},{round:2,goal:'交谈',message:'他问起旧事。'},
    ]});
    await trigger(root,'ask');
    assert.equal(field(root,'proposal').open,true,field(root,'status').textContent);
    assert.equal(JSON.parse(localStorage.getItem(key('demo-A'))).plan,null);
    await trigger(root,'later');
    page.leave();await page.show();
    await trigger(root,'review');
    await trigger(root,'accept');
    assert.equal(field(root,'proposal').open,false);
    assert.equal(field(root,'direction').value,'去旧桥找人');
    assert.equal(field(root,'board').querySelectorAll('.yd-card').length,2);
    assert.equal(f.calls.length,1);
    assert.equal(f.payloads[0].model,'model-A');
    assert.equal(f.payloads[0].secret_id,'reference-A');
    assert.equal(f.payloads[0].custom_url,'https://fixture.invalid/v1');
    f.answers.push({message:'他在旧桥边停步。'});
    await trigger(root,'preview');
    assert.equal(field(root,'draft').value,'他在旧桥边停步。',field(root,'status').textContent);
    assert.equal(f.sent.length,0);
    const textarea=document.getElementById('send_textarea');
    textarea.value='已有主聊天草稿';
    await trigger(root,'once');
    assert.equal(f.sent.length,0);
    assert.equal(textarea.value,'已有主聊天草稿');
    textarea.value='';
    await trigger(root,'once');
    assert.deepEqual(f.sent,['他在旧桥边停步。']);
    assert.equal(f.calls.length,2);
    const saved=JSON.parse(localStorage.getItem(key('demo-A')));
    assert.equal(saved.plan.done,1,field(root,'status').textContent);
    assert.equal(saved.plan.pending,undefined);
    assert.equal(saved.plan.steps[0].sent,f.sent[0]);
    page.dispose();
});

function oldPlan(pending) {
    const actor='作者',direction='在桥边谈一谈',requirements='',rounds=2;
    const steps=[{goal:'先招手',message:'他挥手示意。'},{goal:'再开口',message:'他开口问好。'}];
    const signature=JSON.stringify([actor,direction,requirements,rounds]);
    localStorage.setItem(key('demo-A'),JSON.stringify({actor,direction,requirements,rounds,
        plan:{steps,done:0,signature,pending},messages:[{role:'user',text:'私聊专用标记'}]}));
}

test('内置连跑：第二轮参考第一轮实际答复，不带导演私聊；完成后再按开始不重复发送',async t=>{
    const f=fixture(t);
    oldPlan();
    const page=f.dock();
    await page.show();
    const {root}=f.layers[0];
    f.answers.push({message:'她走到石桥旁。'},{message:'她轻声问好。'});
    await trigger(root,'start');
    assert.deepEqual(f.sent,['她走到石桥旁。','她轻声问好。'],field(root,'status').textContent);
    assert.match(JSON.stringify(f.calls[1]),/角色答复 1/);
    assert.doesNotMatch(JSON.stringify(f.calls),/私聊专用标记/);
    assert.equal(JSON.parse(localStorage.getItem(key('demo-A'))).plan.done,2);
    await trigger(root,'start');
    assert.equal(f.sent.length,2);
    assert.equal(f.calls.length,2);
    page.dispose();
});

test('暂停已经发出的轮次：等角色回复后停止，重新载入时只保留剩余任务，明确续跑才继续',async t=>{
    const f=fixture(t),entered=Promise.withResolvers(),idle=Promise.withResolvers();
    f.services.tt.waitForGenerationIdle=async()=>{entered.resolve();await idle.promise;};
    oldPlan();
    const page=f.dock();
    await page.show();
    f.answers.push({message:'她挥了挥手。'},{message:'她轻声问了一句。'});
    const pending=field(f.layers[0].root,'start').onclick();
    t.after(()=>idle.resolve());
    await Promise.race([entered.promise,pending.then(()=>assert.fail('没有发起首轮'))]);
    page.leave();
    await trigger(f.layers[0].mini,'pause');
    idle.resolve();
    await pending;
    assert.equal(f.sent.length,1);
    assert.equal(JSON.parse(localStorage.getItem(key('demo-A'))).plan.done,1);
    page.dispose();
    const next=f.dock();
    await next.show();
    const root=f.layers[1].root;
    assert.match(field(root,'start').textContent,/续跑 1 轮/);
    assert.equal(f.calls.length,1);
    await trigger(root,'start');
    assert.deepEqual(f.sent,['她挥了挥手。','她轻声问了一句。']);
    assert.equal(JSON.parse(localStorage.getItem(key('demo-A'))).plan.done,2);
    next.dispose();
});

test('接手独立版遗留待确认记录：重启不能重发，手动核对后只更新计划',async t=>{
    const f=fixture(t);
    oldPlan({line:'此前实发的内容。',count:1});
    f.ctx.chat.push({is_user:true,mes:'此前实发的内容。'},{is_user:false,mes:'此前收到的回复。'});
    const page=f.dock();
    await page.show();
    const {root}=f.layers[0];
    assert.equal(field(root,'recovery').hidden,false);
    await trigger(root,'once');
    assert.match(field(root,'status').textContent,/待人工确认/);
    await trigger(root,'reconcile');
    const plan=JSON.parse(localStorage.getItem(key('demo-A'))).plan;
    assert.equal(plan.done,1);
    assert.equal(plan.pending,undefined);
    assert.equal(plan.steps[0].manual,true);
    assert.equal(plan.steps[0].reply,'此前收到的回复。');
    assert.equal(f.calls.length+f.sent.length,0);
    page.dispose();
});

test('切出工作台时保留暂停浮条，阻止调试桥并发发送，暂停后不会发出迟到的结果',async t=>{
    const f=fixture(t),page=f.dock();
    await page.show();
    const {root,mini}=f.layers[0];
    const wait=Promise.withResolvers(),entered=Promise.withResolvers();
    f.answers.push(signal=>{entered.resolve(signal);return wait.promise;});
    const pending=field(root,'once').onclick();
    t.after(async()=>{wait.resolve({content:''});await pending;});
    const signal=await entered.promise;
    await tick();
    assert.equal(directorStatus().busy,true);
    assert.equal(page.busy.at(-1),true);
    page.leave();
    assert.equal(mini.hidden,false);
    await assert.rejects(f.services.diagnostics.execute('tt_chat_send',{text:'并发消息'},{source:'codex',beforeCommit:async()=>{}}),
        error=>error.code==='busy');
    await trigger(mini,'show');
    assert.equal(directorStatus().embedded,true);
    assert.equal(mini.hidden,true);
    page.leave();
    await trigger(mini,'pause');
    assert.equal(signal.aborted,true);
    wait.resolve({content:JSON.stringify({message:'迟到的数据'})});
    await pending;
    await tick();
    assert.equal(mini.hidden,true);
    assert.equal(page.busy.at(-1),false);
    assert.equal(f.sent.length,0);
    assert.equal(f.calls.length,1);
    page.dispose();
});

test('异步加载期间离开、反复点击、后来出现独立版：不抢页面、不启动第二个引擎',async t=>{
    const f=fixture(t);
    const wait=Promise.withResolvers();
    const page=f.dock({load:()=>wait.promise});
    const pending=page.show();
    page.leave();
    wait.resolve(f.build);
    await pending;
    assert.equal(f.layers.length,0);
    const req=page.show(),req2=page.show();
    const external=f.build({...f.services,reopen:()=>{},bridgeBusy:()=>false});
    external.root.removeAttribute('data-tw-bundled');
    field(external.mini,'show').onclick=external.open;
    await Promise.all([req,req2]);
    assert.equal(f.layers.length,1);
    assert.equal(directorStatus().source,'standalone');
    assert.equal(external.root.hidden,false);
    assert.equal(external.root.parentElement,page.host);
    page.dispose();
    assert.equal(external.root.isConnected,true);
    assert.equal(external.root.parentElement,document.body);
    assert.equal(external.root.hasAttribute('slot'),false);
    external.dispose();
});

test('独立版存在时复用原节点；真实导航切页、收起和销毁不破坏外部面板',async t=>{
    const f=fixture(t);
    const ext=f.build({...f.services,reopen:()=>{},bridgeBusy:()=>false});
    ext.root.removeAttribute('data-tw-bundled');
    ext.root.removeAttribute('data-tt-sensitive');
    field(ext.mini,'show').onclick=ext.open;
    input(ext.root,'note','保留独立版草稿');
    const page=await mount(f.services);
    await page.open();
    const host=document.getElementById('tt-workbench'),shadow=host.shadowRoot;
    const select=label=>shadow.querySelector('nav button[aria-label="'+label+'"]').onclick();
    await select('故事导演');
    assert.equal(document.querySelectorAll('#yd-story-director').length,1);
    assert.equal(ext.root.parentElement,host);
    assert.equal(field(ext.root,'note').value,'保留独立版草稿');
    assert.equal(ext.root.dataset.ttSensitive,'true');
    ext.root.querySelector('[data-tab=run]').click();
    await select('助手');
    assert.equal(ext.root.parentElement,document.body);
    assert.equal(ext.root.hidden,true);
    assert.equal(ext.root.getAttribute('data-tt-sensitive'),null);
    await select('故事导演');
    assert.equal(ext.root.querySelector('[data-page=run]').hidden,false);
    page.hide();
    assert.equal(ext.root.hidden,true);
    assert.equal(ext.root.parentElement,document.body);
    await page.open();
    assert.equal(ext.root.hidden,false);
    field(ext.root,'close').click();
    await tick();
    assert.equal(shadow.querySelector('.frame').hidden,true);
    page.dispose();
    assert.equal(ext.root.isConnected,true);
    ext.open();
    assert.equal(ext.root.hidden,false);
    assert.equal(f.sent.length+f.calls.length,0);
    ext.dispose();
});

test('未知或半加载的外部面板不会被顶替；空聊天不能发送',async t=>{
    const f=fixture(t),page=f.dock();
    const other=document.createElement('section');
    other.id='yd-story-director';
    document.body.append(other);
    await assert.rejects(page.show(),/不兼容/);
    assert.equal(other.parentElement,document.body);
    assert.equal(f.layers.length,0);
    other.remove();
    f.ctx.chatId=null;
    await page.show();
    const {root}=f.layers[0];
    await trigger(root,'once');
    await trigger(root,'ask');
    assert.match(field(root,'status').textContent,/单聊/);
    assert.equal(f.sent.length+f.calls.length,0);
    page.dispose();
});

const record=()=>JSON.parse(localStorage.getItem(key('demo-A')));
function switchTo(root,id) {
    const menu=field(root,'switchEvent');
    menu.value=String(id);menu.dispatchEvent(new Event('change',{bubbles:true}));
}

test('沿用旧版草稿和进度；事件可切、可重开，清空讨论和删除只动本事件',async t=>{
    const f=fixture(t);
    oldPlan();
    let page=f.dock();
    await page.show();
    let root=f.layers[0].root;
    const value=name=>field(root,name).value;
    input(root,'draft','第一段的手写稿。');
    await trigger(root,'once');
    assert.equal(record().plan.done,1);
    input(root,'note','还有想讨论的');
    input(root,'draft','未发的第二条。');
    await trigger(root,'copyArc');
    assert.equal(value('arc'),value('direction'));
    assert.match(field(root,'focusArc').textContent,/在桥边谈一谈/);
    input(root,'arc','以后一起查清旧案');
    await trigger(root,'newEvent');
    assert.equal(value('switchEvent'),'2');
    assert.equal(value('arc'),'以后一起查清旧案');
    for(const name of ['draft','note','direction','requirements']) assert.equal(value(name),'');
    assert.equal(record().plan,null);
    assert.doesNotMatch(field(root,'thread').textContent,/私聊专用标记/);
    for(const name of ['arrange','preview','once','start']) {
        await trigger(root,name);
        assert.match(field(root,'status').textContent,/当前事件/);
    }
    assert.equal(f.calls.length,0);
    input(root,'direction','只在岸边交谈');
    input(root,'note','帮我看看');
    f.answers.push({action:'chat',reply:'只聊第二段'});
    await trigger(root,'ask');
    assert.match(JSON.stringify(f.calls[0]),/以后一起查清旧案.*只在岸边交谈/);
    assert.doesNotMatch(JSON.stringify(f.calls[0]),/在桥边谈一谈|私聊专用标记|还有想讨论的|未发的第二条/);
    await trigger(root,'clear');await trigger(root,'clear');
    assert.equal(record().messages.length,0);
    input(root,'draft','第二段的台词。');
    switchTo(root,1);
    assert.equal(value('draft'),'未发的第二条。');
    assert.equal(value('note'),'还有想讨论的');
    assert.match(field(root,'thread').textContent,/私聊专用标记/);
    assert.equal(record().plan.done,1);
    assert.match(field(root,'notice').textContent,/重排/);
    await trigger(root,'once');
    assert.equal(f.sent.length,1);
    f.answers.push({steps:[{round:2,goal:'试探',message:'他拿出了信。'}]});
    await trigger(root,'arrange');
    assert.equal(record().plan.done,1);
    assert.equal(record().plan.steps[0].sent,'第一段的手写稿。');
    assert.equal(JSON.parse(record().plan.signature)[4],value('arc'));
    assert.equal(value('draft'),'未发的第二条。');
    assert.doesNotMatch(JSON.stringify(f.calls[1]),/只在岸边交谈|私聊专用标记|第二段的台词/);
    page.dispose();
    page=f.dock();await page.show();root=f.layers.at(-1).root;
    assert.equal(value('switchEvent'),'1');
    switchTo(root,2);assert.equal(value('draft'),'第二段的台词。');
    await trigger(root,'removeEvent');
    assert.equal(record().eventId,2);
    input(root,'draft','改过的稿子。');
    await trigger(root,'removeEvent');
    assert.equal(record().eventId,2);
    await trigger(root,'removeEvent');
    assert.equal(record().eventId,1);
    assert.deepEqual(record().otherEvents,[]);
    assert.equal(field(root,'switchEvent').hidden,true);
    assert.equal(value('draft'),'未发的第二条。');
    assert.equal(record().plan.done,1);
    assert.equal(value('arc'),'以后一起查清旧案');
    f.ctx.chatId='demo-B';f.events.emit('CHAT_CHANGED');
    assert.equal(value('arc'),'');
    input(root,'arc','另一个聊天');
    f.ctx.chatId='demo-A';f.events.emit('CHAT_CHANGED');
    assert.equal(value('arc'),'以后一起查清旧案');
    assert.equal(f.calls.length,2);
    assert.equal(f.sent.length,1);
    page.dispose();
});

test('提炼与讨论均须采用才更新，未定方案不能换事件；只改当前事件不会重写长线',async t=>{
    const f=fixture(t),page=f.dock();
    await page.show();
    const {root}=f.layers[0];
    input(root,'note','先定长线，再看当下。');
    f.answers.push({action:'brief',reply:'看这份。',arc:'一起查旧案',outline:'重逢',rounds:3});
    await trigger(root,'ask');
    assert.match(field(root,'offerBody').textContent,/长线剧情.*一起查旧案.*当前事件.*重逢/);
    assert.equal(record().arc,'');
    await trigger(root,'later');await trigger(root,'newEvent');
    assert.match(field(root,'status').textContent,/待定/);
    await trigger(root,'review');await trigger(root,'accept');
    assert.equal(record().arc,'一起查旧案');
    assert.equal(record().direction,'重逢');
    f.answers.push({action:'brief',arc:'提前收尾'});
    await trigger(root,'plan');await trigger(root,'reject');
    assert.equal(record().arc,'一起查旧案');
    f.answers.push({action:'brief',outline:'河畔相遇'});
    await trigger(root,'plan');await trigger(root,'accept');
    assert.equal(record().direction,'河畔相遇');
    assert.equal(record().arc,'一起查旧案');
    assert.equal(record().rounds,'3');
    f.answers.push({action:'brief',arc:'这个提案会过期'});
    await trigger(root,'plan');
    f.ctx.chat[0].mes='已变更的正文。';
    await trigger(root,'accept');
    assert.equal(record().offer,null);
    assert.equal(record().arc,'一起查旧案');
    assert.match(field(root,'status').textContent,/变化/);
    assert.equal(f.calls.length,4);
    assert.equal(f.sent.length,0);
    page.dispose();
});

test('其他事件改长线后保留旧预览文本、拒绝自动发出；临场不带其他事件资料',async t=>{
    const f=fixture(t),page=f.dock();
    await page.show();
    const {root}=f.layers[0];
    input(root,'arc','旧长线');
    input(root,'direction','桥边偶遇');
    f.answers.push({message:'她走近石桥。'});
    await trigger(root,'preview');
    await trigger(root,'newEvent');
    input(root,'direction','第二件事独有的设定');
    input(root,'arc','改后的长线');
    switchTo(root,1);
    assert.equal(field(root,'draft').value,'她走近石桥。');
    assert.equal(record().anchor,'stale');
    await trigger(root,'once');
    assert.match(field(root,'status').textContent,/重新预览/);
    assert.equal(f.calls.length,1);
    f.answers.push({message:'她重新走近石桥。'});
    await trigger(root,'preview');
    const prompt=JSON.stringify(f.calls.at(-1));
    assert.match(prompt,/改后的长线.*桥边偶遇/);
    assert.doesNotMatch(prompt,/旧长线|第二件事独有/);
    assert.equal(f.sent.length,0);
    assert.equal(field(root,'draft').value,'她重新走近石桥。');
    page.dispose();
});

test('待确认的发送不能靠新建事件或清除计划绕过',async t=>{
    const f=fixture(t);
    oldPlan({line:'已发？',count:1});
    const page=f.dock();await page.show();
    const {root}=f.layers[0];
    const before=record();
    for(const action of ['newEvent','resetPlan','resetPlan']) {
        await trigger(root,action);
        assert.match(field(root,'status').textContent,/核对/);
        assert.deepEqual(record(),before);
    }
    assert.equal(f.calls.length+f.sent.length,0);
    page.dispose();
});

test('配额不足、存档损坏或其他窗口修改，不丢原事件和计划，不继续发消息',async t=>{
    const f=fixture(t);
    oldPlan();
    const page=f.dock();await page.show();
    const {root}=f.layers[0];
    const before=record(),original=globalThis.localStorage;
    globalThis.localStorage={getItem:k=>original.getItem(k),setItem:()=>{throw Error('quota');}};
    try {
        for(const name of ['newEvent','copyArc','clear','clear','resetPlan','resetPlan']) await trigger(root,name);
        assert.match(field(root,'status').textContent,/未保存/);
        assert.equal(field(root,'arc').value,'');
        assert.equal(field(root,'direction').value,before.direction);
        assert.match(field(root,'thread').textContent,/私聊专用标记/);
        assert.equal(field(root,'board').querySelectorAll('.yd-card').length,2);
        assert.deepEqual(record(),before);
    } finally {globalThis.localStorage=original;}
    const other=JSON.stringify({...before,arc:'另一窗口的更改'});
    localStorage.setItem(key('demo-A'),other);
    await trigger(root,'newEvent');await trigger(root,'once');
    assert.match(field(root,'status').textContent,/另一窗口/);
    assert.equal(localStorage.getItem(key('demo-A')),other);
    const bad='{"otherEvents":[null]}';
    localStorage.setItem(key('bad'),bad);
    f.ctx.chatId='bad';f.events.emit('CHAT_CHANGED');
    input(root,'direction','不能覆盖');
    await trigger(root,'newEvent');await trigger(root,'preview');
    assert.match(field(root,'status').textContent,/无法读取/);
    assert.equal(localStorage.getItem(key('bad')),bad);
    assert.equal(f.calls.length+f.sent.length,0);
    page.dispose();
});

test('导演设置可分别独立指定商量编排与临场代写模型，代写默认跟随编排且可单独测试连接',async t=>{
    const f=fixture(t);
    f.shared.targets.push({id:'third',name:'目标丙',api:'openai',model:'model-C',secretRef:{key:'openai',id:'reference-C'}});
    const page=f.dock();
    await page.show();
    const {root}=f.layers[0];
    await tick();
    const planSelect=field(root,'planModel');
    const writeSelect=field(root,'writeModel');
    assert.equal(planSelect.value,'follow');
    assert.equal(writeSelect.value,'follow');
    assert.equal(root.dataset.modelMode,'follow');
    assert.equal(field(root,'testWrite').hidden,true);

    // 商量与编排改为目标乙 → 代写默认跟随编排自动用目标乙
    planSelect.value='1';
    planSelect.dispatchEvent(new Event('change'));
    await tick();await tick();
    assert.equal(root.dataset.modelMode,'custom');
    assert.match(field(root,'connectionInfo').textContent,/目标乙.*model-B/);
    assert.equal(f.shared.saves.length,0);
    input(root,'note','用目标乙聊剧情');
    f.answers.push({action:'chat',reply:'收到。'});
    await trigger(root,'ask');
    assert.equal(f.payloads[0].model,'model-B');

    // 临场代写单独改为目标丙 → 显示单独测试按钮，预览走目标丙，编排仍走目标乙
    writeSelect.value='2';
    writeSelect.dispatchEvent(new Event('change'));
    await tick();await tick();
    assert.equal(field(root,'testWrite').hidden,false);
    assert.match(field(root,'connectionInfo').textContent,/商量\/编排：目标乙.*代写：目标丙/);
    input(root,'direction','桥边试探');
    f.answers.push({message:'她轻敲栏杆。'});
    await trigger(root,'preview');
    assert.equal(f.payloads[1].model,'model-C');
    f.answers.push({reply:'OK'},{reply:'OK'});
    await trigger(root,'test');
    await trigger(root,'testWrite');
    assert.deepEqual(f.payloads.slice(2).map(p=>p.model),['model-B','model-C']);
    assert.doesNotMatch(root.innerHTML,/reference-|fixture\.invalid|model-target-/);
    page.dispose();
});
