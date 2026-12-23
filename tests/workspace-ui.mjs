// Exercise the actual catalogue -> review -> host control path. No real TT
// profile, persisted settings, third-party extension or provider is involved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createDiagnostics } from '../diagnostics.js';
import { registerTools, toolId, LEGACY_ID, VERSION } from '../catalog.js';
import { createUpdater } from '../updater.js';
import { settingsView } from '../settings.js';
import { connectionFixture } from './connection-fixture.mjs';
import { fixture as withMemory } from './memory-fixture.mjs';
import { attachedNotes,withNotes } from '../sessions-branch.js';
import { renderMessage } from '../transcript.js';

const fail=code=>error=>error.code===code;
function fixture(t) {
    const win=new Window({url:'https://tauri.localhost/'});
    const doc=win.document;
    const history=[],seen=[];
    const state={approve:()=>true,save:async()=>true,bound:false,ignoreChange:false};
    const settings={font_scale:1,chat_width:45,chat_display:0,reduced_motion:false,fast_ui_mode:false,noShadows:false,
        theme:'A',theme_fallback:'A',custom_css:'secret',unrelated:true};
    const ctx={powerUserSettings:settings,characters:[],chatMetadata:{world_info:'B, C'}};
    const world={world_names:['A','B, C','a'],selected_world_info:['A','a'],world_info:{globalSelect:['A','a']}};
    const host={saveSettings:()=>{history.push('save');return state.save();}};
    const power={applyGlobalTheme:name=>{
        history.push('theme:'+name);
        settings.theme_fallback=name;
        if(!state.bound) {
            settings.theme=name;
            el('themes').value=name;
        }
    }};
    doc.body.innerHTML='<select id="themes"><option>A</option><option>B</option></select>'+
        '<select id="world_info" multiple><option value="0" selected>A</option><option value="1">B, C</option><option value="2" selected>a</option></select>'+
        '<select id="chat_display"><option value="0">Flat</option><option value="1">Bubbles</option><option value="2">Document</option></select>'+
        '<input id="font_scale" type="range" min="0.5" max="1.5" step="0.01" value="1">'+
        '<input id="chat_width_slider" type="range" min="25" max="100" step="1" value="45">'+
        '<input id="fast_ui_mode" type="checkbox"><input id="reduced_motion" type="checkbox"><input id="noShadowsmode" type="checkbox">';
    const el=id=>doc.getElementById(id);
    let pending=false;
    el('world_info').addEventListener('change',()=>{
        history.push('world');
        if(state.ignoreChange) return;
        pending=true;
        world.selected_world_info=Array.from(el('world_info').options).filter(opt=>opt.selected).map(opt=>world.world_names[Number(opt.value)]);
    });
    world.flushPendingWorldInfoSettings=()=>{
        if(!pending) return false;
        pending=false;
        world.world_info.globalSelect=world.selected_world_info;
        return true;
    };
    for(const [id,key,event] of [['chat_display','chat_display','change'],['noShadowsmode','noShadows','change'],
        ['reduced_motion','reduced_motion','input'],['fast_ui_mode','fast_ui_mode','change']]) {
        el(id).addEventListener(event,()=>{
            history.push(id);
            if(!state.ignoreChange) settings[key]=id==='chat_display'?Number(el(id).value):el(id).checked;
        });
    }
    const jQuery=node=>({
        val(next){
            if(arguments.length===0) {
                const selected=Array.from(node.options).filter(o=>o.selected && !o.disabled).map(o=>o.value);
                return state.badMultiSelect && selected.includes('1')?[]:selected;
            }
            node.value=String(next);
            return this;
        },
        trigger(event,options){
            history.push(node.id);
            if(event==='input' && options?.forced && !state.ignoreChange)
                settings[node.id==='font_scale'?'font_scale':'chat_width']=Number(node.value);
        },
    });
    for(const [key,value] of Object.entries({document:doc,Event:win.Event,jQuery})) {
        const old=Object.getOwnPropertyDescriptor(globalThis,key);
        Object.defineProperty(globalThis,key,{value,configurable:true});
        t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key];});
    }
    const app=createDiagnostics({context:()=>ctx,host,busy:()=>false,getMode:()=>'full',loadWorld:async()=>world,
        loadPower:async()=>power,approve:p=>{seen.push(p);return state.approve(p);}});
    const run=(name,args={})=>app.execute(name,args,{source:'codex',beforeCommit:async()=>{}});
    const display=args=>app.execute('tt_set_display',args,{source:'agent',target:{kind:'session'}});
    t.after(async()=>{app.dispose();await win.happyDOM.close();});
    return {state,app,settings,ctx,el,world,history,seen,run,display};
}

test('书名含逗号、仅大小写不同仍可精确挂载；保留其他全局选择、聊天关联和所有条目',async t=>{
    const {ctx,world,history,seen,run}=fixture(t);
    const set=enabled=>run('tt_set_worldbook',{name:'B, C',enabled});
    assert.equal((await run('tt_workspace')).capabilities.setWorldbook,true);
    assert.equal((await set(true)).changed,true);
    assert.equal(seen.at(-1).write,true);
    assert.deepEqual(world.world_info.globalSelect,['A','B, C','a']);
    assert.equal((await set(true)).changed,false);
    assert.equal((await set(false)).changed,true);
    assert.deepEqual(world.world_info.globalSelect,['A','a']);
    assert.equal(ctx.chatMetadata.world_info,'B, C');
    assert.deepEqual(history,['world','save','world','save']);
    assert.deepEqual((await run('tt_worldbooks',{query:'B, C'})).items[0].sources,['chat']);
});

test('世界书确认期间发生外部修改、控件与宿主不同步、选项改名时停止，不抹掉用户选择',async t=>{
    const {state,el,world,history,run}=fixture(t);
    const apply=()=>run('tt_set_worldbook',{name:'B, C',enabled:true});
    state.approve=()=>{
        world.selected_world_info=['A'];
        el('world_info').options[2].selected=false;
        return true;
    };
    await assert.rejects(apply(),fail('stale'));
    assert.deepEqual(world.selected_world_info,['A']);
    el('world_info').options[0].selected=false;
    await assert.rejects(apply(),fail('locked'));
    el('world_info').options[0].selected=true;
    el('world_info').options[1].textContent='renamed';
    await assert.rejects(apply(),fail('locked'));
    assert.equal((await run('tt_workspace')).capabilities.setWorldbook,false);
    assert.deepEqual(history,[]);
});

test('宿主没有接收世界书更改时不能声称已保存，不自动重试',async t=>{
    const {state,history,run}=fixture(t);
    state.ignoreChange=true;
    await assert.rejects(run('tt_set_worldbook',{name:'A',enabled:false}),fail('unknown'));
    assert.deepEqual(history,['world']);
});

test('原生读取器漏掉已选项时，在触发世界书事件前恢复该选项，避免清空其他挂载',async t=>{
    const {state,el,world,history,run}=fixture(t);
    state.badMultiSelect=true;
    const request=()=>run('tt_set_worldbook',{name:'B, C',enabled:true});
    await assert.rejects(request(),fail('locked'));
    const options=el('world_info').options;
    assert.deepEqual(Array.from(options,o=>o.selected),[true,false,true]);
    assert.deepEqual(world.world_info.globalSelect,['A','a']);
    options[0].disabled=true;
    await assert.rejects(request(),fail('locked'));
    assert.deepEqual(history,[]);
});

test('按原生控件语义一次调整排版和三种减负选项，精确显示前后值并能按 previous 还原',async t=>{
    const {display,settings,seen,history,run}=fixture(t);
    const before=structuredClone(settings);
    const values={layout:'document',fontPercent:113,widthPercent:71,reducedMotion:true,noBlur:true,noShadows:true};
    const overview=await run('tt_workspace');
    assert.deepEqual(overview.adjustable.sort(),Object.keys(values).sort());
    const applied=await display(values);
    assert.equal(applied.changed,true);
    assert.equal(seen.length,1);
    assert.match(seen[0].detail,/100% → 113%/);
    assert.match(seen[0].detail,/背景模糊：开 → 关/);
    assert.doesNotMatch(JSON.stringify(seen),/secret/);
    assert.equal(settings.font_scale,1.13);
    assert.equal(settings.chat_width,71);
    assert.equal(settings.chat_display,2);
    assert.equal(settings.fast_ui_mode,true);
    assert.equal(settings.reduced_motion,true);
    assert.equal(settings.noShadows,true);
    assert.equal(history.filter(x=>x==='save').length,1);
    assert.equal((await display(values)).changed,false);
    assert.equal(history.filter(x=>x==='save').length,1);
    assert.equal((await display(applied.previous)).changed,true);
    assert.deepEqual(settings,before);
    assert.equal(history.filter(x=>x==='save').length,2);
});

test('原生宽度锁定、禁用、权限拒绝和确认期间变更均不会先应用部分设置',async t=>{
    const {el,state,history,display,settings,run}=fixture(t);
    el('chat_width_slider').disabled=true;
    assert(!(await run('tt_workspace')).adjustable.includes('widthPercent'));
    await assert.rejects(display({noBlur:true,widthPercent:90}),fail('locked'));
    assert.equal(settings.fast_ui_mode,false);
    state.approve=()=>false;
    await assert.rejects(display({layout:'bubbles'}),/取消/);
    state.approve=()=>{el('noShadowsmode').disabled=true;return true;};
    await assert.rejects(display({fontPercent:120,noShadows:true}),fail('stale'));
    state.approve=()=>{settings.font_scale=1.1;return true;};
    await assert.rejects(display({reducedMotion:true}),fail('stale'));
    assert.deepEqual(history,[]);
});

test('弹窗期间滑杆范围或样式选项改变时整组取消，不先打开其他开关',async t=>{
    const {el,state,history,display,settings}=fixture(t);
    state.approve=()=>{el('chat_width_slider').max='65';return true;};
    await assert.rejects(display({noBlur:true,widthPercent:74}),fail('stale'));
    state.approve=()=>{el('chat_display').options[1].disabled=true;return true;};
    await assert.rejects(display({noBlur:true,layout:'bubbles'}),fail('stale'));
    el('font_scale').step='0.1';
    await assert.rejects(display({noBlur:true,fontPercent:113}),fail('locked'));
    assert.deepEqual(history,[]);
    assert.equal(settings.fast_ui_mode,false);
});

test('主题区分全局默认与当前绑定；不覆盖角色主题，也不把未显示说成已经显示',async t=>{
    const {state,history,display,run,settings,seen}=fixture(t);
    state.bound=true;
    assert.deepEqual((await run('tt_themes',{filter:'current'})).items,[{name:'A',current:true,fallback:true}]);
    await assert.rejects(display({theme:'missing'}),fail('target'));
    assert.deepEqual(await display({theme:'B'}),{changed:true,theme:'B',effective:false});
    assert.equal(settings.theme,'A');
    assert.equal(settings.theme_fallback,'B');
    const fallback=await run('tt_themes',{filter:'fallback'});
    assert.deepEqual(fallback.items,[{name:'B',current:false,fallback:true}]);
    assert.deepEqual(fallback,JSON.parse(seen.at(-1).preview));
    assert.deepEqual(history,['theme:B','save']);
});

test('写后复核发现宿主忽略选项或保存失败时明确报告不确定，不继续覆盖设置',async t=>{
    const {state,history,display,settings}=fixture(t);
    state.save=async()=>false;
    await assert.rejects(display({fontPercent:122}),fail('unknown'));
    assert.equal(settings.font_scale,1.22);
    state.ignoreChange=true;
    await assert.rejects(display({layout:'document'}),fail('unknown'));
    assert.deepEqual(history,['font_scale','save','chat_display']);
});

test('设置首行可仅检查或一键更新；未提交的选择拦截拉取，切页保留更新回执而不抢刷新',async t=>{
    fixture(t);
    const f=connectionFixture(),calls=[],start=Promise.withResolvers(),done=Promise.withResolvers();
    const id=LEGACY_ID,extensions={extensionTypes:{[id]:'global'},
        findExtension:key=>id===key?{name:id,enabled:true}:null,
        getExtensionManifest:()=>({display_name:'砚台 · TT 工作台',css:'director/style.css',version:VERSION})};
    let node;
    const updater=createUpdater({extensions,id,tt:{getRequestHeaders:()=>({})},admin:async()=>true,
        ready:async()=>!node.pending(),flush:async()=>calls.push('flush'),reload:()=>calls.push('reload'),
        request:async(url,options)=>{
            assert.deepEqual(JSON.parse(options.body),{extensionName:id,global:true});
            const op=url.split('/').at(-1);
            calls.push(op);
            if(op==='version') return Response.json({isUpToDate:false,currentBranchName:'main',
                remoteUrl:'https://github.com/TassGREEN/TT-Story-Director',currentCommitHash:'1'.repeat(40)});
            start.resolve();
            await done.promise;
            return Response.json({isUpToDate:false,shortCommitHash:'fa76543'});
        }});
    f.api.agent.tools={register:async()=>{}};
    const services={api:f.api,connections:f.connections,updater,tools:registerTools(f.api,()=>{})};
    const open=async()=>{
        node=await settingsView(services,{});
        document.body.append(node);
        node.activate();
        return node.querySelector('.update-bar');
    };
    const bar=await open(),buttons=bar.querySelectorAll('button');
    assert.equal(node.firstElementChild,bar);
    assert.match(bar.textContent,new RegExp(VERSION));
    assert.deepEqual(calls,[]);
    assert.equal(buttons[1].textContent,'一键更新');
    await buttons[0].onclick();
    assert.equal(buttons[1].textContent,'拉取更新');
    assert.deepEqual(calls,['version']);
    const box=node.querySelector('.tool-option input'),target=node.querySelector('.connection-panel select');
    box.click();
    await buttons[1].onclick();
    assert.match(bar.textContent,/草稿/);
    assert(box.checked);
    box.click();
    target.value='1';
    target.dispatchEvent(new Event('change'));
    await buttons[1].onclick();
    assert.equal(target.value,'1');
    assert.deepEqual(calls,['version','version','version']);
    target.value='0';
    target.dispatchEvent(new Event('change'));
    assert(!node.pending());
    const op=buttons[1].onclick();
    await start.promise;
    assert(buttons[0].disabled && buttons[1].disabled);
    node.dispose();
    node.remove();
    const next=await open();
    assert(next.querySelector('.primary').disabled);
    done.resolve();
    await op;
    assert.equal(calls.at(-1),'update');
    assert.match(next.textContent,/fa76543/);
    assert(next.querySelector('[aria-label="检查更新"]').hidden);
    await next.querySelector('[aria-label="刷新页面"]').onclick();
    assert.deepEqual(calls.slice(3),['version','update','flush','reload']);
    assert.deepEqual(f.saves,[]);
    assert.deepEqual(f.calls,[]);
    node.dispose();
});

test('模型目标经单次确认后只改模型，不丢未保存的工具勾选；刷新和失败都不泄露连接配置',async t=>{
    fixture(t);
    const f=connectionFixture();
    f.targets[1].name='<img src=x> 目标乙';
    const seen=[],saved=[],toast=[];
    let confirm=false;
    const ui={saved:value=>saved.push(value),toast:text=>toast.push(text),modal:{ask:async prompt=>{
        seen.push(prompt.body.textContent);
        assert.equal(prompt.body.querySelector('img'),null);
        return confirm;
    }}};
    f.api.agent.tools={register:async()=>{}};
    const node=await settingsView({api:f.api,tools:registerTools(f.api,()=>{}),connections:f.connections},ui);
    document.body.append(node);
    const card=node.querySelector('.connection-panel');
    const tool=node.querySelector('.tool-option input');
    tool.click();
    assert.equal(tool.checked,true);
    const select=card.querySelector('select');
    const change=card.querySelector('button[aria-label="应用模型目标"]');
    const refresh=card.querySelector('button[aria-label="刷新目标"]');
    assert(change.disabled);
    select.value='1';
    select.dispatchEvent(new Event('change'));
    assert.equal(change.disabled,false);
    await change.onclick();
    assert.equal(f.saves.length,0);
    assert.match(seen[0],/目标乙/);
    confirm=true;
    await change.onclick();
    assert.equal(f.saves.length,1);
    assert.equal(saved[0].model.modelId,'model-B');
    assert.deepEqual(f.saves[0].tools.allow,['some-tool']);
    assert.equal(tool.checked,true);
    assert(change.disabled);
    assert.equal(card.querySelector('img'),null);
    assert.match(card.textContent,/助手当前使用：<img src=x> 目标乙/);
    f.targets[0].name='改过的名字';
    await refresh.onclick();
    assert.match(card.textContent,/改过的名字/);
    select.value='0';select.dispatchEvent(new Event('change'));
    f.targets[0].url='https://another.invalid';
    await change.onclick();
    assert.match(toast.at(-1),/变化/);
    assert.equal(f.saves.length,1);
    assert.equal(tool.checked,true);
    assert.doesNotMatch(JSON.stringify([card.innerHTML,seen,toast]),/reference-|\.invalid|model-target-|system text|some-tool/);
    assert.equal(f.calls.length,0);
});

test('首次使用未保存助手配置，保留内嵌 API 和原生助手入口但不替用户创建权限',async t=>{
    fixture(t);
    const f=connectionFixture();
    f.profile=null;
    const node=await settingsView({api:f.api,connections:f.connections},{});
    assert.match(node.textContent,/A 抽屉/);
    assert(node.querySelector('.connection-panel select').disabled);
    assert(node.querySelector('[aria-label="打开原生助手"]'));
    assert(node.querySelector('slot[name="tt-native-connections"]'));
    assert.equal(node.querySelector('.tool-option'),null);
    assert.deepEqual(f.saves,[]);
});

test('助手选择沿用原有授权，目录读取标记单独确认；只读快捷选择不选切换或写入工具',async t=>{
    const {app}=fixture(t);
    const profile={tools:{allow:[toolId('tt_status')],deny:[]}};
    const api={agent:{sessions:{profile:{load:async()=>({profile})}},tools:{register:async()=>{}}}};
    const node=await settingsView({api,tools:registerTools(api,app.execute)},{});
    document.body.append(node);
    assert.equal(node.querySelectorAll('input:checked').length,1);
    assert.match(node.textContent,/角色、预设与世界书/);
    assert.match(node.textContent,/外观、排版与性能/);
    const fix=Array.from(node.querySelectorAll('.tool-option')).find(label=>label.textContent.includes('按楼校正回复'));
    const inspect=Array.from(node.querySelectorAll('.tool-option')).find(label=>label.textContent.includes('按楼排查格式'));
    assert.match(inspect.textContent,/授权后直读/);
    assert.equal(inspect.querySelector('input').checked,false);
    assert.match(fix.textContent,/授权后直改/);
    assert.equal(fix.querySelector('input').checked,false);
    fix.querySelector('input').click();
    assert.equal(fix.querySelector('input').checked,true);
    node.querySelector('button[aria-label="选用只读工具"]').click();
    assert.equal(fix.querySelector('input').checked,false);
    const enabled=Array.from(node.querySelectorAll('.tool-option')).filter(label=>label.querySelector('input').checked);
    assert(enabled.some(label=>label.textContent.includes('角色书架') && label.textContent.includes('预览确认')));
    assert(!enabled.some(label=>label.textContent.includes('逐次确认')));
    assert(!enabled.some(label=>label.textContent.includes('授权后直读')));
    const memory=node.querySelectorAll('.memory-panel .tool-option input');
    assert.equal(memory.length,2);
    inspect.querySelector('input').click();
    memory[0].click();
    node.querySelector('button[aria-label="选用只读工具"]').click();
    assert(memory[0].checked && !memory[1].checked && inspect.querySelector('input').checked);
    assert.deepEqual(profile.tools.allow,[toolId('tt_status')]);
});

test('共享笔记编辑、撤销、按会话手动整理、分段开关与撤权；确认前不请求模型也不改配置',async t=>{
    fixture(t);
    const f=withMemory(t);
    const prompts=[],saved=[],toasts=[];
    let yes=false;
    const ui={currentSession:()=>f.other.session.id,modal:{ask:async prompt=>{
        prompts.push(prompt.title+' '+prompt.body.textContent);return yes;
    }},saved:value=>saved.push(value),toast:(message,bad)=>toasts.push({message,bad})};
    const services={api:f.api,tools:f.tools,sessionMemory:f.memory,connections:f.connections};
    const node=await settingsView(services,ui);
    document.body.append(node);
    t.after(()=>node.dispose());
    node.activate('memory');
    const panel=node.querySelector('.memory-panel');
    const notes=panel.querySelector('textarea');
    const auto=panel.querySelector('.memory-notes input');
    const button=label=>node.querySelector('button[aria-label="'+label+'"]');
    const input=value=>{notes.value=value;notes.dispatchEvent(new Event('input'));};
    await panel.refresh();
    assert(panel.open && panel.dataset.ttSensitive==='true');
    assert.equal(auto.checked,false);
    assert.equal(button('保存笔记').disabled,true);
    input('草稿');
    assert(services.notesDraft);
    button('撤销编辑').click();
    assert.equal(notes.value,'');
    input('固定偏好 <img src=x>');
    await button('保存笔记').onclick();
    assert(!services.notesDraft);
    assert.match(f.raw(),/固定偏好/);
    assert.equal(panel.querySelector('img'),null);
    auto.checked=true;
    await auto.onchange();
    assert(!auto.checked);
    assert.match(prompts.at(-1),/额外计费/);
    yes=true;
    auto.checked=true;
    await auto.onchange();
    assert(auto.checked);
    assert((await f.memory.editor('elsewhere')).auto);
    assert.equal(f.calls.length,0);
    f.turn(f.other);
    yes=false;
    await button('整理本会话').onclick();
    assert.equal(f.calls.length,0);
    yes=true;
    await button('整理本会话').onclick();
    assert.equal(f.calls.length,1);
    assert.equal(panel.querySelector('.stack-tight > pre').textContent,'fixture text');
    const preview=panel.querySelector('.sub-fold');
    preview.open=true;
    await preview.ontoggle();
    assert.match(preview.querySelector('pre').textContent,/固定偏好[\s\S]*fixture text/);
    assert(!preview.querySelector('img'));
    assert.equal(f.calls.length,1);
    const current=f.other.messages[0];
    current.message.parts[0].text=withNotes('真正的问题',await f.memory.firstTurn());
    const rendered=renderMessage(current,{});
    assert.equal(rendered.querySelector('.human .bubble').textContent,'真正的问题');
    assert.equal(rendered.querySelector('.memory-line .plain').textContent,attachedNotes(current));
    assert(!rendered.querySelector('img'));
    await button('删除本会话摘要').onclick();
    assert(!f.raw().includes('fixture text'));
    assert.match(f.raw(),/固定偏好/);
    const boxes=panel.querySelectorAll('.tool-option input');
    assert(boxes[0].checked && boxes[1].checked);
    boxes[0].click();
    await button('保存工具选择').onclick();
    await panel.refresh();
    assert.equal(saved.length,1);
    assert.match(prompts.at(-1),/不再逐次确认/);
    assert.equal(button('整理本会话').disabled,true);
    assert(!auto.checked);
    assert.equal(await f.memory.firstTurn(),'');
    assert.equal(f.calls.length,1);
    assert.deepEqual(toasts.filter(t=>t.bad),[]);
});

test('记事草稿在切页后恢复，外部修改不被覆盖；桥上报请求不会重建表单',async t=>{
    fixture(t);
    const f=withMemory(t);
    const services={api:f.api,tools:f.tools,sessionMemory:f.memory,connections:f.connections,
        bridgeState:{status:'waiting'},bridgeMode:'full',bridgeEnabled:true,receiving:true};
    async function view() {
        const node=await settingsView(services,{});
        document.body.append(node);
        node.activate('memory');
        await node.querySelector('.memory-panel').refresh();
        return node;
    }
    const first=await view();
    const textarea=first.querySelector('textarea');
    textarea.value='本机正在写';
    textarea.dispatchEvent(new Event('input'));
    const check=first.querySelector('.tool-option input');
    check.click();
    assert(!check.checked);
    services.bridgeState={status:'working',message:'正在执行'};
    first.onBridge();
    assert.equal(first.querySelector('.bridge-message').textContent,'正在执行');
    assert(first.querySelector('textarea')===textarea && first.querySelector('.tool-option input')===check && !check.checked);
    first.dispose();first.remove();
    await f.memory.saveNotes('','另一份固定笔记');
    const second=await view();
    t.after(()=>second.dispose());
    assert.equal(second.querySelector('textarea').value,'本机正在写');
    assert(second.querySelector('button[aria-label="保存笔记"]').disabled);
    second.querySelector('button[aria-label="撤销编辑"]').click();
    assert.equal(second.querySelector('textarea').value,'另一份固定笔记');
});

test('设置页各功能独立模型与共享笔记摘要模型双向同步；未配置助手时独立槽位仍可选',async t=>{
    fixture(t);
    const f=withMemory(t);
    const toasts=[];
    const ui={currentSession:()=>f.other.session.id,modal:{ask:async()=>true},
        saved:()=>{},toast:(message,bad)=>toasts.push({message,bad})};
    const services={api:f.api,tools:f.tools,sessionMemory:f.memory,connections:f.connections};
    const node=await settingsView(services,ui);
    document.body.append(node);
    t.after(()=>node.dispose());
    node.activate('api');
    const card=node.querySelector('.connection-panel');
    const planSelect=card.querySelector('select[data-scope="directorPlan"]');
    const writeSelect=card.querySelector('select[data-scope="directorWrite"]');
    const fixSelect=card.querySelector('select[data-scope="correction"]');
    const memSelect=card.querySelector('select[data-scope="memory"]');
    assert(planSelect && writeSelect && fixSelect && memSelect);

    // 在设置页单独修改导演编排，不改动原生助手配置
    planSelect.value='1';
    planSelect.dispatchEvent(new Event('change'));
    await new Promise(r=>setImmediate(r));
    await new Promise(r=>setImmediate(r));
    assert.equal(f.saves.length,0);
    assert.match(card.textContent,/已独立 1 项/);

    // 展开共享笔记，在就地「摘要模型」切到目标乙，设置页上方同步更新，整理本会话走 model-B
    node.activate('memory');
    const panel=node.querySelector('.memory-panel');
    await panel.refresh();
    const localMem=panel.querySelector('select[data-scope="memory"]');
    assert.equal(localMem.value,'follow');
    localMem.value='1';
    localMem.dispatchEvent(new Event('change'));
    await new Promise(r=>setImmediate(r));
    await new Promise(r=>setImmediate(r));
    assert.equal(memSelect.value,'1');
    f.turn(f.other);
    await node.querySelector('button[aria-label="整理本会话"]').onclick();
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].payload.model,'model-B');
    assert.doesNotMatch(node.innerHTML,/reference-|fixture\.invalid|model-target-/);
    assert.deepEqual(toasts.filter(x=>x.bad),[]);

    // 首次未配置原生助手时：助手下拉禁用，独立功能槽位仍可配置
    const f2=connectionFixture();
    f2.profile=null;
    const cold=await settingsView({api:f2.api,connections:f2.connections},{toast:()=>{}});
    t.after(()=>cold.dispose());
    assert(cold.querySelector('.connection-panel select').disabled);
    assert.equal(cold.querySelector('select[data-scope="directorPlan"]').disabled,false);
});
