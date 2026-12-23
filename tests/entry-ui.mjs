// Load the real extension entry, including its lazy UI and built-in director.
// Only the TT modules are stubbed. No user profile, real TT, or provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {EventEmitter} from 'node:events';
import {readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {Window} from 'happy-dom';
import {connectionFixture} from './connection-fixture.mjs';
import {fixture as memoryFixture,message,at} from './memory-fixture.mjs';
import {SUMMARY_TOOL,READ_TOOL,FIX_TOOL,CHECK_TOOL,toolId} from '../catalog.js';
import {attachedNotes} from '../sessions-branch.js';

const base=new URL('../',import.meta.url);
const manifest=JSON.parse(await readFile(new URL('manifest.json',base),'utf8'));
const on='ttWorkbench:bridge:v1',mode='ttWorkbench:bridge:mode:v1';
const imported=new Set();
const targetPath='/scripts/tauritavern/agent/model-target-llm-connection.js';
const modules=new Map([
    [targetPath,'export * from "'+new URL('./connection-fixture.mjs',import.meta.url).href+'";'],
    ['/script.js','export const isGenerating=()=>false;'],
    ['/scripts/extensions.js','export const extensionNames=[];'],
    ['/scripts/openai.js','export function createGenerationParameters(){throw Error("unexpected generation");}'],
    ['/scripts/world-info.js','export const selected_world_info=[];'],
    ['/scripts/power-user.js','export function applyGlobalTheme(){throw Error("unexpected theme change");}'],
]);
const hooks=registerHooks({resolve(id,ctx,next) {
    if(!modules.has(id)) return next(id,ctx);
    imported.add(id);
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(modules.get(id))};
}});
test.after(()=>hooks.deregister());

let launchId=0;
async function until(get) {
    const signal=AbortSignal.timeout(4000);
    for(;;) {
        const value=get();
        if(value) return value;
        await wait(5,undefined,{signal});
    }
}
async function launch(t,initial={}) {
    const win=new Window({url:'https://tauri.localhost/',settings:{
        disableCSSFileLoading:true,disableJavaScriptFileLoading:true,handleDisabledFileLoadingAsSuccess:true,
    }});
    const requests=[],tools=new Map(),events=new EventEmitter();
    const fetch=async url=>{
        const name=new URL(url).pathname.split('/').at(-1);
        requests.push(name);
        if(name==='runtime.link.json') return Response.json({});
        throw Error('unexpected request');
    };
    const globals={window:win,document:win.document,localStorage:win.localStorage,
        MutationObserver:win.MutationObserver,Event:win.Event,fetch};
    const restore=Object.keys(globals).map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]);
    for(const [name,value] of Object.entries(globals))
        Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
    let disposed=false;
    async function close() {
        if(disposed) return;
        disposed=true;
        win.dispatchEvent(new win.Event('pagehide'));
        await win.happyDOM.close();
        for(const [name,old] of restore) {
            if(old) Object.defineProperty(globalThis,name,old);
            else delete globalThis[name];
        }
    }
    t.after(close);
    for(const [key,value] of Object.entries(initial)) win.localStorage.setItem(key,value);
    document.body.innerHTML='<div id="extensionsMenu"></div><div id="extensions_settings2"></div><textarea id="send_textarea"></textarea>';
    const ctx={eventSource:events,eventTypes:{CHAT_CHANGED:'CHAT_CHANGED',CHAT_LOADED:'CHAT_LOADED'},
        characterId:0,characters:[{avatar:'test.png'}],chatId:'room',chat:[]};
    win.SillyTavern={getContext:()=>ctx};
    win.__TAURITAVERN__={ready:Promise.resolve(),api:{agent:{tools:{register:({name},run)=>tools.set(name,run)}}}};
    const status=()=>tools.get('tt_status')({},{target:{kind:'session'},signal:new AbortController().signal});
    await import(new URL(manifest.js+'?test='+ ++launchId,base));
    const entry=await until(()=>document.getElementById('tt-workbench-launch'));
    assert.equal(entry.parentElement.id,'extensionsMenu');
    assert(document.getElementById('tt-workbench-settings'));
    assert.equal(document.getElementById('tt-workbench'),null);
    assert.equal(document.getElementById('yd-story-director'),null);
    entry.click();
    const shadow=await until(()=>{
        const root=document.getElementById('tt-workbench')?.shadowRoot;
        return root?.querySelector('nav button') && root;
    });
    const go=name=>shadow.querySelector('nav button[aria-label="'+name+'"]').onclick();
    return {status,go,shadow,requests,close,events,tools,ctx};
}

test('安装包入口：没有独立导演与原生助手模型，仍可从魔杖打开内置版并保留草稿',async t=>{
    assert.match(await readFile(new URL(manifest.css,base),'utf8'),/#tt-workbench > #yd-story-director/);
    const page=await launch(t);
    const before=await page.status();
    assert.equal(before.version,manifest.version);
    assert.equal(before.bridgeMode,'off');
    assert.equal(before.director.loaded,false);
    assert.equal(imported.has('/scripts/openai.js'),false);
    await page.go('故事导演');
    const panel=document.getElementById('yd-story-director');
    assert(panel,'missing director');
    assert.equal(panel.dataset.twBundled,'true');
    assert.equal(panel.hidden,false);
    assert.deepEqual([...panel.querySelectorAll('[data-tab]')].map(b=>b.textContent),['商量剧情','编排与代写','回复校正','导演设置']);
    assert.deepEqual((await page.status()).director,{source:'builtin',loaded:true,embedded:true,busy:false});
    assert.deepEqual(imported,new Set(['/scripts/extensions.js','/script.js','/scripts/world-info.js']));
    panel.querySelector('[data-tab=talk]').click();
    const note=panel.querySelector('[data-d=note]');
    note.value='虚拟草稿';note.dispatchEvent(new Event('input',{bubbles:true}));
    await page.go('诊断');
    assert.equal((await page.status()).director.embedded,false);
    await page.go('故事导演');
    assert.equal(document.getElementById('yd-story-director'),panel);
    assert.equal(note.value,'虚拟草稿');
    assert.deepEqual(page.requests,[]);
    await page.close();
    assert.equal(page.events.listenerCount('CHAT_CHANGED'),0);
});

test('导演直达设置：嵌入原生 API 整块，收起、导航、原生入口和退出都完整归还，不替用户切模型',async t=>{
    const page=await launch(t),f=connectionFixture();
    const api=window.__TAURITAVERN__.api;
    api.agent.sessions=f.api.agent.sessions;
    api.llmConnections=f.api.llmConnections;
    Object.assign(page.ctx,f.ctx);
    const toggle=document.createElement('div');
    toggle.id='sys-settings-button';
    toggle.innerHTML='<div class="drawer-toggle"><i></i></div><div id="rm_api_block" class="closedDrawer" style="display:none" slot="previous" data-tt-sensitive="original">'+
        '<select id="main_api"><option>a</option><option>b</option></select><input type="password"></div><span>after</span>';
    document.body.append(toggle);
    page.ctx.eventTypes.MODEL_TARGET_CREATED='created';
    const original=toggle.innerHTML,body=toggle.children[1],field=body.querySelector('input'),main=body.querySelector('select');
    let opens=0,changes=0;
    toggle.firstElementChild.onclick=()=>{opens++;assert.equal(toggle.children[1],body);};
    main.onchange=()=>changes++;
    field.value='not-copied';
    await page.go('故事导演');
    const director=document.getElementById('yd-story-director');
    await until(()=>director.querySelector('[data-d=connectionInfo]').textContent.includes('目标甲'));
    const directorListeners=page.events.listenerCount('created');
    assert(imported.has(targetPath));
    assert.equal(director.querySelector('input[type=password],input[type=url],[data-d=fetch],[data-d=mode]'),null);
    director.querySelector('[data-tab=setup]').click();
    await director.querySelector('[data-d=manage]').onclick();
    const byLabel=label=>page.shadow.querySelector('button[aria-label="'+label+'"]');
    const panel=page.shadow.querySelector('.connection-panel');
    assert.equal(panel.dataset.ttSensitive,'true');
    assert.deepEqual(Array.from(page.shadow.querySelectorAll('nav button'),button=>button.getAttribute('aria-label')),
        ['助手','故事导演','插件','诊断','设置']);
    assert.equal(page.shadow.querySelector('.rail .settings'),null);
    assert.equal(byLabel('酒馆 API 设置'),null);
    const sections=()=>Array.from(page.shadow.querySelectorAll('.fold'));
    assert.deepEqual(sections().map(s=>s.dataset.section),['api','tools','bridge']);
    const attached=()=>{
        assert.equal(body.parentElement.id,'tt-workbench');
        assert.equal(body.slot,'tt-native-connections');
        assert.equal(body.dataset.ttSensitive,'true');
        assert.equal(document.querySelectorAll('#main_api').length,1);
        assert.equal(document.getElementById('main_api'),main);
        assert.equal(field.value,'not-copied');
        assert.equal(page.events.listenerCount('created'),directorListeners+1);
    };
    const restored=(listeners=directorListeners)=>{
        assert.equal(toggle.children[1],body);
        assert.equal(toggle.innerHTML,original);
        assert.equal(field.value,'not-copied');
        assert.equal(page.events.listenerCount('created'),listeners);
    };
    attached();
    main.dispatchEvent(new Event('change',{bubbles:true}));
    assert.equal(changes,1);
    assert.equal(director.hidden,true);
    assert.doesNotMatch(panel.innerHTML,/reference-A|fixture.invalid|model-target-|type="password"/);
    const select=panel.querySelector('select');
    assert.equal(select.value,'0');
    select.value='1';select.dispatchEvent(new Event('change'));
    const pending=byLabel('应用模型目标').onclick();
    const dialog=page.shadow.querySelector('dialog');
    assert(dialog.open);
    assert.match(dialog.textContent,/目标乙.*model-B.*所有原生助手会话.*内置故事导演/);
    dialog.querySelector('.primary').click();
    assert(dialog.open);
    dialog.querySelector('.actions button').click();
    await pending;
    f.targets[1].name='新目标';
    page.events.emit('created');
    await until(()=>select.textContent.includes('新目标'));
    attached();
    sections()[0].open=false;
    sections()[0].dispatchEvent(new Event('toggle'));
    restored();
    await page.go('助手');
    await page.go('设置');
    assert.equal(sections()[0].open,false);
    sections()[0].open=true;
    sections()[0].dispatchEvent(new Event('toggle'));
    attached();
    byLabel('收起工作台').click();
    restored();
    document.getElementById('tt-workbench-launch').click();
    await until(()=>body.parentElement.id==='tt-workbench');
    assert.equal(opens,0);
    toggle.querySelector('.drawer-toggle i').click();
    restored();
    assert.equal(opens,1);
    assert(page.shadow.querySelector('.frame').hidden);
    document.getElementById('tt-workbench-launch').click();
    await until(()=>body.parentElement.id==='tt-workbench');
    await page.go('助手');
    restored();
    await byLabel('共享笔记').onclick();
    assert(sections()[1].open && page.shadow.querySelector('.memory-panel').open);
    assert.match(page.shadow.querySelector('.connection-panel').textContent,/助手当前使用：目标甲/);
    attached();
    assert.deepEqual(f.saves,[]);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(page.requests,[]);
    window.dispatchEvent(new Event('pagehide'));
    restored(0);
});

test('设置还在读取时离开或收起，不会迟到接管原生抽屉；重复点设置不丢待保存选择',async t=>{
    const page=await launch(t),f=connectionFixture();
    const api=window.__TAURITAVERN__.api;
    api.agent.sessions=f.api.agent.sessions;
    api.llmConnections=f.api.llmConnections;
    Object.assign(page.ctx,f.ctx);
    const parent=document.createElement('div');
    parent.id='sys-settings-button';
    parent.innerHTML='<div class="drawer-toggle"></div><div id="rm_api_block"><select id="main_api"></select></div>';
    document.body.append(parent);
    const panel=parent.lastElementChild;
    const original=f.api.agent.sessions.profile.load;
    for(const hide of [false,true]) {
        const gate=Promise.withResolvers();
        f.api.agent.sessions.profile.load=()=>gate.promise;
        const slow=page.go('设置');
        if(hide) page.shadow.querySelector('button[aria-label="收起工作台"]').click();
        else await page.go('诊断');
        gate.resolve(await original());
        await slow;
        assert(panel.parentNode===parent);
    }
    f.api.agent.sessions.profile.load=original;
    document.getElementById('tt-workbench-launch').click();
    await until(()=>panel.parentNode.id==='tt-workbench');
    const check=page.shadow.querySelector('.tool-option input');
    check.click();
    assert(check.checked);
    await page.go('设置');
    assert(check.isConnected && check.checked);
    assert.deepEqual(f.saves,[]);
});

test('从真实入口发送两段合成会话：新会话自动带入上次摘要，直接查原文，不给主聊天发消息',async t=>{
    const page=await launch(t),f=memoryFixture(t);
    const api=window.__TAURITAVERN__.api;
    Object.assign(api,{extension:f.api.extension,llmConnections:f.api.llmConnections});
    Object.assign(page.ctx,f.ctx);
    api.agent.sessions=f.sessions;
    let serial=0,finish;
    f.rooms.clear();
    f.activeRuns.length=0;
    f.profile.tools.allow.push(toolId('tt_status'),toolId('tt_workspace'));
    await f.setSince(0);
    await f.memory.saveNotes('','- 本机合成环境');
    f.sessions.create=async()=>({session:f.room('test_'+(++serial)).session});
    f.sessions.send=async({sessionId,text})=>{
        const runId='round_'+serial;
        f.rooms.get(sessionId).messages.push(message(1,runId,'user',text));
        const active={sessionId,runId,createdAt:at(0),status:'calling_model'};
        f.activeRuns.push(active);
        return active;
    };
    api.agent.subscribe=(runId,fn)=>{
        finish=answer=>{
            const running=f.activeRuns.shift();
            f.rooms.get(running.sessionId).messages.push(message(2,runId,'assistant',answer));
            fn({type:'run_completed',runId,seq:1});
        };
        return ()=>{};
    };
    const click=label=>page.shadow.querySelector('button[aria-label="'+label+'"]').onclick();
    const send=async text=>{
        const composer=page.shadow.querySelector('textarea.draft');
        composer.value=text;
        composer.dispatchEvent(new Event('input'));
        await click('发送消息');
        assert.equal(composer.value,'');
        return f.rooms.get('test_'+serial).messages[0];
    };
    await click('刷新当前页');
    await until(()=>page.shadow.querySelector('.assistant .flag')?.textContent.includes('个工作台工具'));
    const one=await send('首条真实用户文本');
    assert.match(attachedNotes(one),/故事导演已内置[\s\S]*本机合成环境/);
    assert.equal(f.calls.length,0);
    finish('示例答复'.repeat(1000));
    await until(()=>f.raw().includes('fixture text'));
    assert.equal(f.calls.length,1);
    assert.doesNotMatch(JSON.stringify(f.calls[0].payload.messages),/本机合成环境|故事导演已内置/);
    await click('新对话');
    const two=await send('第二个会话');
    assert.match(attachedNotes(two),/本机合成环境[\s\S]*fixture text/);
    const meta={target:{kind:'session',sessionId:'test_2'},runId:'round_2',signal:new AbortController().signal};
    const list=await page.tools.get(SUMMARY_TOOL)({},meta);
    assert.equal(list.items.length,1);
    assert.equal(list.items[0].summary,'fixture text');
    const read=await page.tools.get(READ_TOOL)({sessionId:list.items[0].sessionId},meta);
    assert.equal(read.messages[0].text,'示例答复'.repeat(1000));
    const prior=await page.tools.get(READ_TOOL)(read.next,meta);
    assert.equal(prior.messages[0].text,'首条真实用户文本');
    assert.equal(page.shadow.querySelector('dialog').open,false);
    finish('短回复');
    await wait(25);
    assert.equal(f.calls.length,1);
    assert.deepEqual(page.ctx.chat,[]);
    assert.deepEqual(page.requests,[]);
    assert.deepEqual(f.saves,[]);
});

test('升级与冷启动：保留原档位，切回只读也会保存，关闭后重启不联网；弹窗不能用脚本确认',async t=>{
    const first=await launch(t,{[on]:'on',[mode]:'full'});
    await first.go('设置');
    assert.equal(localStorage.getItem(mode),'full');
    assert.equal(first.shadow.querySelectorAll('.capability').length,25);
    assert(first.requests.length && first.requests.every(name=>name==='runtime.link.json'));
    const saved={[on]:localStorage.getItem(on),[mode]:localStorage.getItem(mode)};
    await first.close();
    const second=await launch(t,saved);
    assert.equal((await second.status()).bridgeMode,'full');
    assert.equal((await second.status()).rememberedMode,'full');
    assert(second.requests.every(name=>name==='runtime.link.json'));
    await second.go('设置');
    const pristine=second.shadow.querySelector('.connection-panel');
    const click=label=>second.shadow.querySelector('button[aria-label="'+label+'"]').onclick();
    await click('只读');
    assert.equal(second.shadow.querySelector('.connection-panel'),pristine);
    assert.equal(localStorage.getItem(mode),'read');
    assert.equal(second.shadow.querySelectorAll('.capability').length,7);
    const switching=click('调试');
    const dialog=second.shadow.querySelector('dialog');
    assert(dialog.open);
    assert.match(dialog.textContent,/确认并记住/);
    dialog.querySelector('.danger').click();
    assert(dialog.open);
    dialog.querySelector('.actions button').click();
    await switching;
    assert.equal(localStorage.getItem(mode),'read');
    await click('关闭调试桥');
    assert.equal(localStorage.getItem(on),null);
    assert.equal(localStorage.getItem(mode),'read');
    assert.equal((await second.status()).bridgeMode,'off');
    await second.close();
    const third=await launch(t,{[mode]:'full'});
    await third.go('设置');
    assert.equal((await third.status()).bridgeMode,'off');
    assert.deepEqual(third.requests,[]);
    assert.match(third.shadow.querySelector('.pane').textContent,/下次手动开启时使用「完整控制」/);
    const open=third.shadow.querySelector('button[aria-label="开启本机调试桥"]').onclick();
    const confirm=third.shadow.querySelector('dialog');
    assert.match(confirm.textContent,/以「完整控制」开启/);
    confirm.querySelector('.actions button').click();
    await open;
    assert.equal((await third.status()).bridgeMode,'off');
    assert.equal(localStorage.getItem(on),null);
});

test('助手通过正式入口收到相同的 21 项工具；收起面板仍能预览、拒绝和撤回目录请求',async t=>{
    const {tools,shadow,ctx,requests,status}=await launch(t);
    ctx.characters[0].name='<img alt="book">海港';
    ctx.characters[0].description='private full card';
    const call=(name,cancel=new AbortController())=>tools.get(name)({},{
        target:{kind:'session'},runId:'fixture-run',signal:cancel.signal,
    });
    assert.deepEqual((await call('tt_workspace')).session,{registered:21,failed:[]});
    assert(imported.has('/scripts/power-user.js'));
    shadow.querySelector('button[aria-label="收起工作台"]').click();
    assert(shadow.querySelector('.frame').hidden);
    const dialog=shadow.querySelector('dialog');
    const result=assert.rejects(call('tt_characters'),/取消/);
    await until(()=>dialog.open);
    assert.match(dialog.textContent,/应用内助手/);
    assert.match(dialog.textContent,/仅发送这一页/);
    assert.doesNotMatch(dialog.textContent,/private full card/);
    assert.equal(dialog.querySelector('img'),null);
    assert.equal(JSON.parse(dialog.querySelector('pre').textContent).items[0].name,ctx.characters[0].name);
    assert((await status()).bridgeBusy);
    await assert.rejects(call('tt_characters'),/正在确认/);
    dialog.querySelector('.danger').click();
    assert(dialog.open);
    dialog.querySelector('.actions button').click();
    await result;
    assert.equal(dialog.textContent,'');
    const cancel=new AbortController();
    const cancelled=assert.rejects(call('tt_characters',cancel),/取消/);
    await until(()=>dialog.open);
    cancel.abort();
    await cancelled;
    assert.equal(dialog.open,false);
    assert.equal((await status()).bridgeBusy,false);
    assert.deepEqual(requests,[]);
});

test('按楼校正面板从助手首页直接进入；分类、参考楼、结果对照和撤销均与助手工具联动',async t=>{
    const page=await launch(t),f=memoryFixture(t);
    const {ctx,shadow}=page;
    const api=window.__TAURITAVERN__.api;
    api.agent.sessions=f.sessions;
    api.llmConnections=f.api.llmConnections;
    const before='<think>不可显示内容</think><game>门外有雨。';
    const saved=[];
    Object.assign(ctx,f.ctx,{chat:[{mes:'<game>旧事。</game>'},{mes:'不动',is_user:true},{mes:before}],
        saveChat:async()=>saved.push(ctx.chat.map(m=>m.mes))});
    await shadow.querySelector('.quick[aria-label="按楼校正"]').onclick();
    const root=document.getElementById('yd-story-director');
    const field=name=>root.querySelector('[data-f="'+name+'"]');
    const input=(name,value)=>{
        const n=field(name);
        n.value=value;n.dispatchEvent(new Event('input',{bubbles:true}));
    };
    assert.equal(root.querySelector('[data-page=fix]').hidden,false);
    assert.equal(field('floors').value,'最新');
    assert.match(field('targets').textContent,/#2/);
    assert.equal(field('run').disabled,false);
    const groups=Array.from(field('modes').querySelectorAll('button'));
    assert.deepEqual(groups.map(b=>b.textContent),['修格式','纠错字','改对白','去套话','收紧节奏','按要求']);
    groups.at(-1).click();
    assert(field('run').disabled && field('refLabel').hidden);
    input('instruction','把台词改自然');
    assert.equal(field('run').disabled,false);
    groups[0].click();
    input('instruction','');
    input('reference','2');
    assert(field('run').disabled);
    input('reference','');
    input('floors','1');
    assert(field('run').disabled);
    assert.match(field('targets').textContent,/不是可校正/);
    input('floors','0-2');
    assert.match(field('targets').textContent,/#0、#2.*跳过 #1/);
    field('latest').click();
    field('run').click(); // Untrusted synthetic clicks cannot modify a chat.
    assert.equal(saved.length,0);
    await field('run').onclick({isTrusted:true}); // Exercise the handler in this isolated document.
    assert.equal(saved.length,1);
    assert.equal(saved[0][2],before+'</game>');
    assert.match(field('report').textContent,/已原位校正 #2.*0 次模型请求/);
    field('comparison').open=true;
    await until(()=>field('diff').querySelector('mark'));
    assert.match(field('diff').textContent,/门外有雨/);
    assert.doesNotMatch(field('diff').textContent,/不可显示内容/);
    assert.equal(field('diff').querySelector('game'),null);
    assert.equal(field('undo').hidden,false);
    await field('undo').onclick({isTrusted:true});
    assert.equal(saved[1][2],before);
    assert.equal(field('undo').hidden,true);
    assert.equal(f.calls.length,0);
    f.profile.tools.allow.push(toolId(FIX_TOOL));
    f.caller.messages.push({...message(1,f.meta.runId,'user','修第2楼的格式'),createdAt:new Date(Date.now()+10).toISOString()});
    await page.go('助手');
    const result=await page.tools.get(FIX_TOOL)({floors:2},f.meta);
    assert.equal(result.state,'saved');
    assert.equal(shadow.querySelector('dialog[open]'),null);
    assert.match(shadow.querySelector('.correction-note').textContent,/原位校正 #2/);
    await shadow.querySelector('.correction-note button[aria-label="查看校正"]').onclick();
    assert.equal(root.querySelector('[data-page=fix]').hidden,false);
    assert.equal(field('undo').hidden,false);
    input('instruction','不要带去别的聊天');
    ctx.chatId='another';
    ctx.chat=[{mes:'新回复'}];
    page.events.emit('CHAT_CHANGED');
    assert.equal(field('instruction').value,'');
    assert.equal(field('undo').hidden,true);
    assert.equal(field('diff').textContent,'');
    assert.equal(saved.length,3);
    assert.equal(f.calls.length,0);
});

test('只检查：不请求模型或保存。输入、切聊天、换版本会丢弃旧结果，权限与校正彼此独立',async t=>{
    const page=await launch(t),f=memoryFixture(t);
    const {ctx,shadow}=page;
    const api=window.__TAURITAVERN__.api;
    api.agent.sessions=f.sessions;
    const saved=[],serviceCalls=[];
    const before='<story>隐私正文。<% if (getvar("hiddenKey")) { %>内容<% } %>';
    Object.assign(ctx,f.ctx,{chat:[{mes:'另一楼'},{mes:'玩家',is_user:true},{mes:before}],
        saveChat:async()=>saved.push(true)});
    ctx.extensionSettings.tavern_helper={render:{enabled:true,depth:1,depth_ignore_hidden:false}};
    ctx.extensionSettings.character_allowed_regex=['test.png'];
    ctx.extensionSettings.preset_allowed_regex={openai:['synthetic']};
    ctx.getPresetManager=()=>({apiId:'openai',getSelectedPresetName:()=>'synthetic',getPresetList:()=>({preset_names:[]})});
    const mocks={TavernHelper:{getTavernRegexes:({type})=>{serviceCalls.push(type);return [];}},
        EjsTemplate:{getFeatures:()=>{serviceCalls.push('features');return {enabled:true,render_enabled:true,depth_limit:0};}}};
    for (const [name,source] of Object.entries(mocks)) {
        const old=Object.getOwnPropertyDescriptor(globalThis,name);
        Object.defineProperty(globalThis,name,{value:source,configurable:true});
        t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name]);
    }
    await shadow.querySelector('.quick[aria-label="按楼校正"]').onclick();
    const panel=document.getElementById('yd-story-director');
    const field=name=>panel.querySelector('[data-f="'+name+'"]');
    const check=()=>field('check').onclick({isTrusted:true});
    const input=(name,value)=>{
        field(name).value=value;
        field(name).dispatchEvent(new Event('input',{bubbles:true}));
    };
    const output=field('inspection');
    assert(output.hidden);
    assert.equal(field('run').disabled,false);
    assert.equal(field('check').disabled,false);
    await field('check').onclick({isTrusted:false});
    input('reference','2');
    assert.equal(field('run').disabled,true);
    assert.equal(field('check').disabled,false);
    assert.deepEqual(serviceCalls,[]);
    await check();
    assert.equal(output.hidden,false);
    assert.match(output.textContent,/#2.*排版标签.*酒馆助手.*正则.*提示词模板.*条件线索/);
    assert.doesNotMatch(output.textContent,/隐私正文|hiddenKey|另一楼|synthetic/);
    assert.equal(output.querySelector('story'),null);
    assert.equal(field('result').hidden,true);
    assert.deepEqual([...serviceCalls].sort(),['character','features','global','preset']);
    input('reference','');
    input('floors','1');
    assert(output.hidden && output.textContent==='');
    assert.equal(field('check').disabled,true);
    input('floors','0-2');await check();
    assert.equal(output.querySelectorAll('details').length,2);
    assert.match(output.textContent,/#0.*超出范围.*#2/);
    field('latest').click();
    assert.equal(output.hidden,true);
    const active=Promise.withResolvers(),pending=Promise.withResolvers();
    api.dev={frontendLogs:{list:()=>{active.resolve();return pending.promise;}}};
    const waiting=check();await active.promise;
    assert.equal(field('run').disabled,true);
    input('floors','0');
    pending.resolve([]);await waiting;
    assert.equal(output.hidden,true);
    assert.equal(field('check').disabled,false);
    assert.equal(serviceCalls.length,8); // Superseded before either plugin was consulted.
    f.profile.tools.allow.push(toolId(CHECK_TOOL));
    f.caller.messages.push({...message(1,f.meta.runId,'user','看看第2楼的格式'),createdAt:new Date(Date.now()+10).toISOString()});
    const result=await page.tools.get(CHECK_TOOL)({floors:2},f.meta);
    assert.equal(result.state,'checked');
    assert.match(result.results[0].template,/条件线索/);
    assert.doesNotMatch(JSON.stringify(result),/隐私正文|hiddenKey|另一楼/);
    assert.equal(shadow.querySelector('dialog[open]'),null);
    await check();
    assert.equal(output.hidden,false);
    ctx.chatId='another';ctx.chat=[{mes:'新聊天'}];page.events.emit('CHAT_CHANGED');
    assert.equal(output.hidden,true);
    assert.equal(output.textContent,'');
    assert.equal(field('floors').value,'最新');
    assert.equal(saved.length+f.calls.length+page.requests.length,0);
});

test('按楼校正面板可就地切换独立校正模型：不修改原生助手，静默校正发往指定目标',async t=>{
    const page=await launch(t),f=memoryFixture(t);
    const {ctx,shadow}=page;
    const api=window.__TAURITAVERN__.api;
    api.agent.sessions=f.sessions;
    api.llmConnections=f.api.llmConnections;
    const saved=[];
    Object.assign(ctx,f.ctx,{
        chat:[{mes:'<story>参考格式。</story>'},{mes:'玩家',is_user:true},{mes:'他推门而入。'}],
        saveChat:async()=>saved.push(ctx.chat.map(m=>m.mes)),
        ChatCompletionService:{async sendRequest(payload,extract,signal) {
            f.calls.push({payload,extract,signal});
            return {content:JSON.stringify({replies:[{floor:2,edits:[{before:'他推门而入。',after:'<story>他推门而入。</story>'}]}]})};
        }},
    });
    await shadow.querySelector('.quick[aria-label="按楼校正"]').onclick();
    const root=document.getElementById('yd-story-director');
    const field=name=>root.querySelector('[data-f="'+name+'"]');
    await until(()=>!field('modelBox').hidden && field('model').options.length>=3);
    assert.equal(field('model').value,'follow');
    field('model').value='1';
    field('model').dispatchEvent(new Event('change'));
    await until(()=>field('modelInfo').textContent.includes('目标乙'));
    assert.equal(f.profile.model.modelId,'model-A');
    await field('run').onclick({isTrusted:true});
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].payload.model,'model-B');
    assert.equal(f.calls[0].payload.secret_id,'reference-B');
    assert.equal(saved[0][2],'<story>他推门而入。</story>');
    assert.equal(f.saves.length,0);
    assert.doesNotMatch(root.innerHTML,/reference-|fixture\.invalid|model-target-/);
});
