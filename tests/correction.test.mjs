import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {setImmediate as tick} from 'node:timers/promises';
import {createCorrections} from '../correction/index.js';
import {createDiagnostics} from '../diagnostics.js';
import {withNotes} from '../sessions-branch.js';
import {FIX_TOOL as fix,CHECK_TOOL as inspect,checkedTool,registerTools,toolId} from '../catalog.js';
import {BRIDGE_TOOLS,checkBridgeTool,parseScript} from '../bridge/contract.js';
import {connectionFixture} from './connection-fixture.mjs';

const story=mes=>({mes,is_user:false,is_system:false});
const user=mes=>({mes,is_user:true});
const reply=(floor,before,after)=>JSON.stringify({replies:[{floor,edits:[{before,after}]}]});
function fixture(t,opts={}) {
    const f=connectionFixture();
    const bus=new EventEmitter();
    const chat=[story('<content>正常参考句子。</content>'),user('第一个玩家句子'),
        {...story('<game>雨声。'),swipes:['其他版本','<game>雨声。'],swipe_id:1,
            swipe_info:[{extra:{token_count:77}},{extra:{native:'native2',model:'fake'}}],
            extra:{reasoning:'隐藏推理',native:'native',provider_replay:'private',reasoning_signature:'private',
                token_count:12,display_text:'stale',image:'cover'},variables:[{slot:'one'},{slot:'two'}]},
        user('第二个玩家句子'),story('开了门。<status>私人状态</status>')];
    const saves=[],updates=[],records=[],notices=[],callbacks=new Map();
    const host={rerenderChatMessage:id=>updates.push(['rerender',id]),
        finalizeMessageContent:async(id,event)=>updates.push([event,id])};
    const ctx=Object.assign(f.ctx,{chat,characterId:0,characters:[{avatar:'role.png'}],chatId:'room1',chatMetadata:{},
        eventSource:bus,eventTypes:Object.fromEntries(['CHAT_CHANGED','CHAT_LOADED','MESSAGE_UPDATED','MESSAGE_RECEIVED','PRESET_CHANGED','SETTINGS_UPDATED',
            'MESSAGE_SENT','MESSAGE_EDITED','MESSAGE_SWIPED','MESSAGE_DELETED','GENERATION_STARTED'].map(k=>[k,k])),
        saveChat:async()=>{saves.push(structuredClone(chat));}});
    const originals=structuredClone(chat);
    const controller=new AbortController(),sessionId='test_session';
    const meta={target:{kind:'session',sessionId},signal:controller.signal,runId:'run1'};
    let active,entry,index=0;
    function ask(text,extra={}) {
        meta.runId='run_'+(++index);
        const createdAt=new Date(Date.now()+20).toISOString();
        active={runId:meta.runId,sessionId,createdAt};
        entry={runId:meta.runId,createdAt,message:{role:'user',parts:[{type:'text',text}]},...extra};
    }
    ask('帮忙修复第 2 楼的格式');
    const {api,profile}=f;
    profile.tools.allow.push(toolId(fix));
    api.agent.tools={register:(tool,call)=>callbacks.set(tool.name,call)};
    api.agent.sessions.read=async()=>({session:{id:sessionId},activeRun:active,messages:[entry]});
    const corrections=createCorrections({...f.options,connections:f.connections,host,
        notify:(...args)=>notices.push(args),record:(...args)=>records.push(args),...opts});
    const diagnostics=createDiagnostics({...f.options,host,extensions:{},corrections,getMode:()=>'full',
        approve:()=>assert.fail('must not prompt'),loadPower:async()=>null,loadWorld:async()=>null});
    const tools=registerTools(api,diagnostics.execute);
    const run=(args,extra={})=>callbacks.get(fix)(args,{...meta,...extra});
    function answer(result) {
        ctx.ChatCompletionService.sendRequest=async(payload,extract,signal)=>{
            f.calls.push({payload,extract,signal});
            return {content:typeof result==='function'?await result(signal):result};
        };
    }
    answer(reply(4,'开了门。','<content>开了门。</content>'));
    t.after(()=>{corrections.dispose();diagnostics.dispose();});
    return {...f,chat,bus,originals,host,saves,updates,notices,records,callbacks,controller,meta,ask,answer,tools,diagnostics,
        run,corrections,off:()=>active=null,change:fn=>{fn(f);}};
}
const activeJob=async f=>{
    for(let n=0;n<30 && !f.calls.length;n++) await tick();
    assert.equal(f.calls.length,1);
};

test('仅 Session 直改权限，助手工具参数拒绝未知字段；MCP、普通 UI 和写作 Agent 没有写入路径',async t=>{
    const f=fixture(t);
    const entry=(await f.tools).find(item=>item.name===fix);
    assert(entry.sessionOnly && entry.write && !entry.confirm && entry.ok);
    assert.equal(BRIDGE_TOOLS.length,25);
    assert.equal(BRIDGE_TOOLS.some(t=>t.name===fix),false);
    for(const args of [{},{floors:-1},{floors:[2]},{floors:'latest',mode:'all'},{action:'auto',floors:'2'},
        {action:'undo',floors:2},{action:'stop',instruction:'快速'},{floors:'latest',target:'other'},
        {floors:2,reference:-1},{floors:'1'.repeat(110)},{floors:2,instruction:'x'.repeat(501)}])
        await assert.rejects(f.run(args));
    assert.throws(()=>checkedTool(fix,{floors:2},true));
    assert.throws(()=>checkBridgeTool(fix,{floors:2},'full'));
    assert.throws(()=>parseScript(fix));
    for(const source of ['ui','codex']) await assert.rejects(f.diagnostics.execute(fix,{floors:2},{...f.meta,source}));
    for(const extra of [{target:{kind:'chat'}},{target:{kind:'session'}},{target:{kind:'session',sessionId:'wrong'}},
        {signal:AbortSignal.abort()},{runId:'other'}]) await assert.rejects(f.run({floors:2},extra));
    const info=await f.diagnostics.execute('tt_workspace',{}, {source:'codex'});
    assert.equal(info.correctionAccess,true);
    assert.equal((await f.diagnostics.execute('tt_workspace',{}, {source:'ui'})).correctionAccess,undefined);
    f.profile.tools.deny.push(toolId(fix));
    assert.equal(await f.corrections.authorized(),false);
    await assert.rejects(f.run({floors:2}),/授权/);
    f.profile.tools.deny=[];
    f.profile.tools.allow=[];
    await assert.rejects(f.run({floors:2}),/授权/);
    assert.equal(f.calls.length+f.saves.length,0);
});

test('仅本轮用户本人明确提出的修改有效，跨会话笔记和分支中的旧要求不授权；同轮不可重复提交',async t=>{
    const f=fixture(t);
    for(const [text,metadata] of [[withNotes('你好','帮我修第 2 楼。')],['修第2楼',{origin:{kind:'guidance'}}],
        ['修第2楼',{compaction:{}}],['修第3楼'],['别改第2楼'],['修第2楼',{message:{role:'assistant',parts:[{type:'text',text:'修第2楼'}]}}]]) {
        f.ask(text,metadata);
        await assert.rejects(f.run({floors:2}));
    }
    assert.equal(f.saves.length+f.calls.length,0);
    f.ask('修第2楼');
    const done=await f.run({floors:2});
    assert.equal(done.state,'saved');
    assert.equal(done.requests,0);
    await assert.rejects(f.run({floors:2}),/同一轮|已切换/);
    f.off();
    await assert.rejects(f.run({action:'status'}),/授权/);
    assert.equal(f.saves.length,1);
});

test('本机修旧楼：原位修改 mes 和选中的 swipe，不生成、不碰用户稿、其他版本、变量或后面的剧情',async t=>{
    const f=fixture(t);
    const out=await f.run({floors:2});
    assert.deepEqual(out.changed,[2]);
    assert.deepEqual(out.skipped,[]);
    assert.equal(f.calls.length,0);
    assert.equal(f.saves.length,1);
    assert.equal(f.ctx.chatMetadata.tainted,true);
    const expected=structuredClone(f.originals),changed=expected[2];
    changed.swipes[1]=changed.mes='<game>雨声。</game>';
    changed.extra={reasoning:'隐藏推理',image:'cover'};
    changed.swipe_info[1].extra={model:'fake'};
    assert.deepEqual(f.saves[0],expected);
    assert.deepEqual(f.chat,expected);
    assert.deepEqual(f.updates,[['rerender',2],['MESSAGE_UPDATED',2]]);
    const status=await f.run({action:'status'});
    assert.deepEqual(status.undo,[2]);
    assert.doesNotMatch(JSON.stringify([out,status,f.notices,f.records,await f.diagnostics.execute('tt_events',{}, {source:'ui'})]),
        /雨声|其他版本|正常参考|隐藏推理|私人状态|room1|role\.png/);
    assert.equal((await f.corrections.compare())[0].before,f.originals[2].mes);
    f.ask('撤销刚才的校正');
    assert.equal((await f.run({action:'undo'})).state,'undone');
    assert.deepEqual(f.chat[2].swipes,f.originals[2].swipes);
    assert.equal(f.chat[2].mes,f.originals[2].mes);
    assert.equal(f.saves.length,2);
    assert.equal(f.calls.length,0);
    assert.deepEqual(f.corrections.view().undo,[]);
});

test('一次静默请求校正一个区间，只发必要的目标正文和排版骨架；合并保存，支持整批撤销',async t=>{
    const f=fixture(t);
    f.ask('帮我修第2到4楼的格式');
    const out=await f.run({floors:'2-4'});
    assert.deepEqual(out.changed,[2,4]);
    assert.deepEqual(out.skipped,[3]);
    assert.equal(out.requests,1);
    assert.equal(f.saves.length,1);
    assert.equal(f.calls.length,1);
    const {payload}=f.calls[0];
    assert.equal(payload.type,'quiet');
    assert.equal(payload.model,'model-A');
    assert.equal(payload.secret_id,'reference-A');
    assert.match(payload.messages[1].content,/<content>…<\/content>/);
    assert.doesNotMatch(JSON.stringify(payload.messages),/玩家句子|正常参考|雨声|隐藏推理|私人状态|system text|reference-A/);
    assert.equal(f.chat[4].mes,'<content>开了门。</content><status>私人状态</status>');
    assert.doesNotMatch(JSON.stringify(await f.corrections.compare()),/私人状态/);
    f.ask('只撤销第 2 楼的修改');
    await assert.rejects(f.run({action:'undo'}));
    assert.equal(f.saves.length,1);
    f.ask('撤销上次校正');
    assert.equal((await f.run({action:'undo'})).state,'undone');
    assert.deepEqual(f.chat.map(m=>m.mes),f.originals.map(m=>m.mes));
    assert.equal(f.calls.length,1);
});

test('漏掉指定楼层或误用段号时不发请求；同一单聊只可按逆序撤销最近五批',async t=>{
    const f=fixture(t);
    for(const [text,floors] of [['修第2、4楼',2],['修第4楼的第二段',2],['修第2楼的第四段',4]]) {
        f.ask(text);
        await assert.rejects(f.run({floors}),/楼号/);
    }
    assert.equal(f.calls.length+f.saves.length,0);
    const versions=['开了门。','推开门。','推开木门。','推开了木门。','推开了旧木门。','推开那扇旧木门。','推开了那扇旧木门。'];
    for(let i=1;i<versions.length;i++) {
        f.ask('把第4楼的对白改自然些');
        f.answer(reply(4,versions[i-1],versions[i]));
        assert.equal((await f.run({floors:4,mode:'dialogue'})).state,'saved');
    }
    f.ask('撤销第二楼的校正');
    await assert.rejects(f.run({action:'undo'}),/楼号/);
    for(let i=5;i>0;i--) {
        f.ask('撤销上次校正');
        assert.equal((await f.run({action:'undo'})).state,'undone');
        assert.equal(f.chat[4].mes,versions[i]+'<status>私人状态</status>');
    }
    f.ask('撤销上次校正');
    await assert.rejects(f.run({action:'undo'}),/没有可撤销/);
    assert.equal(f.saves.length,11);
    assert.equal(f.calls.length,6);
});

test('格式改字、缺楼、模型异常和空补丁不能误写；局部确定的修复也等整批通过',async t=>{
    const f=fixture(t);
    for(const bad of ['{"replies":[]}',reply(4,'开了门。','她走了。'),reply(0,'开了门。','错楼'),
        '<error>报错</error>',()=>{throw Error('https://private.invalid/password');}]) {
        f.ask('修第2、4楼');
        f.answer(bad);
        await assert.rejects(f.run({floors:'2,4'}),e=>!e.message.includes('private'));
        assert.deepEqual(f.chat,f.originals);
        assert.equal(f.saves.length,0);
    }
    assert.equal(f.calls.length,5);
    f.ask('修最新回复');
    f.answer('{"replies":[{"floor":4,"edits":[]}]}');
    assert.equal((await f.run({floors:'latest'})).state,'unchanged');
    assert.equal(f.saves.length,0);
});

test('用户指定的分类可改正文；普通请求不能被升级为重写，不能动保护块',async t=>{
    const f=fixture(t);
    f.answer(reply(4,'开了门。','我去开门。'));
    const args={floors:4,mode:'dialogue'};
    f.ask('第4楼修下格式');
    await assert.rejects(f.run(args));
    assert.equal(f.calls.length,0);
    f.ask('帮忙改改第4楼的台词');
    assert.equal((await f.run(args)).state,'saved');
    assert.equal(f.chat[4].mes,'我去开门。<status>私人状态</status>');
    assert.equal(f.calls.length,1);
});

test('冷存的老楼使用宿主补齐其他版本，未加载或当前版本冲突时拒绝覆盖',async t=>{
    const f=fixture(t),m=f.chat[2];
    m.tt_swipe_cold={sourceId:'test'};
    m.swipes[0]=null;
    await assert.rejects(f.run({floors:2}),/不一致/);
    f.host.hydrateChatMessageSwipes=async id=>{
        assert.equal(id,2);
        m.swipes[0]='补齐的旧稿';
        delete m.tt_swipe_cold;
        return true;
    };
    f.ask('校正第2楼');
    await f.run({floors:2});
    assert.deepEqual(m.swipes,['补齐的旧稿','<game>雨声。</game>']);
    m.swipes[1]='冲突的版本';
    f.ask('校正第2楼');
    await assert.rejects(f.run({floors:2}),/不一致/);
    assert.equal(f.saves.length,1);
});

test('模型等待过程中切聊天、换楼、改原文、重摇、撤权、切模型或开始生成，整批均不落地',async t=>{
    for(const mutate of [
        f=>{f.ctx.chatId='另一间';},f=>{f.ctx.characters[0].avatar='other.png';},
        f=>{f.ctx.chat=structuredClone(f.chat);},f=>{f.chat[4]={...f.chat[4]};},
        f=>{f.chat[4].mes='别人先改了';},f=>{f.chat.push(user('新的消息'));},
        f=>{f.chat[2].swipe_id=0;},f=>{f.chat[2].swipes[1]='另一个版本';},
        f=>{f.bus.emit('MESSAGE_EDITED',2);},f=>{f.bus.emit('CHAT_CHANGED');},
        f=>{f.bus.emit('GENERATION_STARTED');},f=>{f.host.isChatSaving=true;},
        f=>{f.profile.tools.allow=[];},f=>{f.profile.model.modelId='other';},
        f=>{f.controller.abort();},f=>{f.corrections.dispose();},f=>{f.off();},
    ]) {
        const f=fixture(t);
        f.ask('修第2和第4楼');
        f.answer(()=>{
            mutate(f);
            return reply(4,'开了门。','“开了门。”');
        });
        await assert.rejects(f.run({floors:'2,4'}),undefined,String(mutate));
        assert.equal(f.saves.length,0,String(mutate));
        assert.equal(f.chat[2].mes,f.originals[2].mes);
    }
});

test('发生在发问和执行之间的聊天变化也会阻止修改，不跨聊天继续原来的一批',async t=>{
    const f=fixture(t);
    f.api.agent.sessions.read=async()=>({session:{id:f.meta.target.sessionId},
        activeRun:{...f.meta.target,runId:f.meta.runId,createdAt:'2001-01-01T00:00:00.000Z'},
        messages:[{runId:f.meta.runId,message:{role:'user',parts:[{type:'text',text:'修第2楼'}]}}]});
    f.bus.emit('CHAT_CHANGED');
    await assert.rejects(f.run({floors:2}),/切换/);
    assert.equal(f.saves.length+f.calls.length,0);
});

test('保存异常回滚本机文字、显示缓存与元数据，不自动重试、不恢复已被别人改过的字段',async t=>{
    const f=fixture(t);
    let attempts=0;
    f.ctx.saveChat=async()=>{attempts++;throw Error('Backend: private path');};
    await assert.rejects(f.run({floors:2}),/未确认/);
    assert.equal(attempts,1);
    assert.deepEqual(f.chat,f.originals);
    assert.deepEqual(f.ctx.chatMetadata,{});
    assert.deepEqual(f.corrections.view().undo,[]);
    f.ask('修第2楼');
    f.ctx.saveChat=async()=>{attempts++;f.chat[2].mes='并发修改';return false;};
    await assert.rejects(f.run({floors:2}),/未确认/);
    assert.equal(attempts,2);
    assert.equal(f.chat[2].mes,'并发修改');
});

test('主聊天任务、版本切换和群聊时拒绝；撤销不能覆盖用户后续编辑',async t=>{
    const f=fixture(t);
    f.ctx.groupId='group';
    await assert.rejects(f.run({floors:2}),/群聊/);
    f.ctx.groupId=null;
    f.ctx.swipe={state:()=> 'swiping'};
    await assert.rejects(f.run({floors:2}),/编辑/);
    delete f.ctx.swipe;
    f.change(state=>state.busy=true);
    await assert.rejects(f.run({floors:2}),/编辑/);
    f.change(state=>state.busy=false);
    await f.run({floors:2});
    f.chat[2].mes='我的新版本';
    assert.deepEqual(f.corrections.view().undo,[]);
    f.ask('撤销刚才的校正');
    await assert.rejects(f.run({action:'undo'}),/撤销/);
    assert.equal(f.chat[2].mes,'我的新版本');
    f.bus.emit('CHAT_LOADED');
    assert.equal(f.corrections.view().state,'idle');
    assert.equal(f.saves.length,1);
});

test('长请求可在 TT 工具超时前交给面板，查状态不重发，取消和权限撤回仍然有效',async t=>{
    for(const mode of ['stop','revoke','complete']) {
        const f=fixture(t,{waitMs:15});
        let release;
        f.ask('帮我修最新一条回复');
        f.answer(()=>new Promise(resolve=>{release=()=>resolve(reply(4,'开了门。','“开了门。”'));}));
        const accepted=await f.run({floors:'latest'});
        assert.equal(accepted.accepted,true);
        assert.equal(accepted.state,'running');
        assert.equal((await f.run({action:'status'})).stoppable,true);
        await assert.rejects(f.run({floors:2}),/运行/);
        if(mode==='stop') {
            f.ask('停止校正');
            assert.equal((await f.run({action:'stop'})).stopped,true);
        } else if(mode==='revoke') f.profile.tools.allow=[];
        f.off();
        release();
        await tick();
        assert.equal(f.corrections.busy,false);
        assert.equal(f.calls.length,1);
        assert.equal(f.saves.length,mode==='complete'?1:0);
        assert.equal(f.corrections.view().state,mode==='complete'?'saved':mode==='stop'?'cancelled':'failed');
    }
});

test('面板校正无需授权助手，使用同一忙锁和停止信号；打开和收到新消息不会自动请求模型',async t=>{
    const f=fixture(t);
    f.profile.tools.allow=[];
    f.bus.emit('MESSAGE_RECEIVED',4);
    assert.equal(f.calls.length,0);
    let release;
    f.answer(()=>new Promise(resolve=>{release=resolve;}));
    const work=f.corrections.run({floors:'latest'});
    await activeJob(f);
    assert.equal(f.corrections.busy,true);
    assert.equal(f.corrections.stop(),true);
    assert.equal((await work).state,'cancelled');
    assert.equal(f.corrections.busy,false);
    release(reply(4,'开了门。','“开了门。”'));
    await tick();
    assert.equal(f.saves.length,0);
    const saved=await f.corrections.run({floors:2});
    assert.equal(saved.state,'saved');
    assert.equal(f.saves.length,1);
    f.corrections.dispose();
    assert.equal(f.bus.listenerCount('MESSAGE_UPDATED'),0);
    assert.deepEqual(f.corrections.view().undo,[]);
});

test('按楼排查独立授权，仅本轮 Session 可查、无 MCP/写作/引用旁路，允许只查不修',async t=>{
    const f=fixture(t);
    const entry=(await f.tools).find(item=>item.name===inspect);
    assert(entry.sessionOnly && !entry.write && !entry.confirm && entry.ok);
    const query=(args={floors:2},extra={})=>f.callbacks.get(inspect)(args,{...f.meta,...extra});
    f.ask('第2楼怎么修格式');
    await assert.rejects(query(),/授权/);
    assert.throws(()=>checkedTool(inspect,{floors:2},true));
    assert.throws(()=>checkBridgeTool(inspect,{floors:2},'full'));
    assert.throws(()=>parseScript(inspect));
    assert.equal(BRIDGE_TOOLS.some(t=>t.name===inspect),false);
    f.profile.tools.allow.push(toolId(inspect));
    const access=await f.diagnostics.execute('tt_workspace',{}, {source:'codex'});
    assert.equal(access.inspectionAccess,true);
    assert.equal((await f.diagnostics.execute('tt_workspace',{}, {source:'ui'})).inspectionAccess,undefined);
    for(const source of ['ui','codex']) await assert.rejects(f.diagnostics.execute(inspect,{floors:2},{...f.meta,source}));
    for(const extra of [{target:{kind:'chat'}},{target:{kind:'session'}},{target:{kind:'session',sessionId:'old'}},
        {signal:AbortSignal.abort()},{runId:'other'}]) await assert.rejects(query({floors:2},extra));
    for (const args of [{},{floors:-1},{floors:[2]},{floors:'2\n'},{floors:'2'.repeat(110)},
        {floors:2,action:'fix'},{floors:2,mode:'custom'},{floors:2,path:'secret'},{floors:2,script:'code'}])
        await assert.rejects(query(args));
    for(const [text,extra] of [[withNotes('你好','检查第2楼')],['检查第2楼',{origin:{kind:'guidance'}}],
        ['检查第2楼',{compaction:{}}],['查第4楼'],['检查第2楼',{message:{role:'assistant',parts:[{type:'text',text:'查第2楼'}]}}]]) {
        f.ask(text,extra);
        await assert.rejects(query());
    }
    f.ask('第2楼排版怎么错了，看看原因，不要修改');
    const checked=await query();
    assert.equal(checked.state,'checked');
    assert.match(checked.results[0].body,/排版标签/);
    assert.equal(f.corrections.view().state,'idle');
    assert.equal(f.notices.length,0);
    await assert.rejects(f.run({floors:2}),/楼号/);
    f.profile.tools.deny.push(toolId(fix));
    f.ask('查第2到4楼的显示问题');
    const result=await query({floors:'2-4'});
    assert.deepEqual(result.ids,[2,4]);
    assert.deepEqual(result.skipped,[3]);
    assert.deepEqual(result.results.map(row=>row.floor),[2,4]);
    assert.doesNotMatch(JSON.stringify([result,checked,f.records,await f.diagnostics.execute('tt_events',{}, {source:'ui'})]),
        /雨声|其他版本|正常参考|隐藏推理|私人状态|开了门|room1|role\.png|game>|slot|private/);
    f.ask('修第2楼');
    await assert.rejects(f.run({floors:2}),/授权/);
    f.profile.tools.deny.push(toolId(inspect));
    f.ask('检查第2楼');
    await assert.rejects(query(),/授权/);
    assert.deepEqual(f.chat,f.originals);
    assert.equal(f.calls.length+f.saves.length+f.updates.length,0);
    assert.equal(f.notices.length,2); // The two deliberately rejected writes, never the reads.
    assert(f.notices.every(([,bad])=>bad));
});

test('只查当前版本：不加载冷备选、不依赖保存、不自动读日志，不会挤掉旧撤销记录',async t=>{
    const f=fixture(t);
    const check=f.callbacks.get(inspect);
    f.profile.tools.allow.push(toolId(inspect));
    let writes=0,read=0;
    const sideEffect=()=>{writes++;throw Error('unexpected');};
    const blocked={flushDebouncedChatSave:sideEffect,hydrateChatMessageSwipes:sideEffect,rerenderChatMessage:sideEffect,
        finalizeMessageContent:sideEffect};
    const host={...f.host},saveChat=f.ctx.saveChat;
    Object.assign(f.host,blocked);
    f.ctx.saveChat=undefined;
    f.chat[2].tt_swipe_cold=true;f.chat[2].swipes[1]=null;
    f.api.dev={frontendLogs:{list:()=>{read++;return [
        {level:'error',target:'3p:ST-Prompt-Template',message:'SyntaxError: secret at https://private.invalid'},
    ];}},backendLogs:{tail:sideEffect}};
    f.ask('检查第2楼状态栏');
    assert.equal((await check({floors:2},f.meta)).warnings,undefined);
    assert.equal(read,0);
    f.profile.tools.allow.push(toolId('tt_logs'));
    const info=await check({floors:2},f.meta);
    assert.match(info.warnings,/提示词模板 SyntaxError/);
    assert.doesNotMatch(JSON.stringify(info),/secret|private|雨声|slot/);
    assert.equal(read,1);
    assert.equal(writes,0);
    assert.equal(f.chat[2].tt_swipe_cold,true);
    assert.equal(f.chat[2].swipes[1],null);
    assert.equal(f.calls.length+f.saves.length,0);
    delete f.host.flushDebouncedChatSave;
    Object.assign(f.host,host);
    f.ctx.saveChat=saveChat;
    f.chat[2]=structuredClone(f.originals[2]);
    f.ask('修第2楼');
    await f.run({floors:2});
    const before=f.corrections.view();
    assert.deepEqual(before.undo,[2]);
    const checked=await f.corrections.inspect(2);
    assert.match(checked.results[0].body,/未见明显错配/);
    assert.deepEqual(f.corrections.view(),before);
    assert.equal(f.saves.length,1);
});

test('检查期间切聊天、换版本、编辑、撤权或取消即丢弃结果；不返回旧线索，不重试',async t=>{
    for(const action of [f=>{f.ctx.chatId='other';},f=>{f.chat[2].swipe_id=0;},f=>{f.chat[2].mes='新的文本';},
        f=>{f.profile.tools.deny.push(toolId(inspect));},f=>f.controller.abort(),f=>f.bus.emit('CHAT_CHANGED'),
        f=>f.bus.emit('PRESET_CHANGED'),f=>f.off(),f=>{f.bus.emit('MESSAGE_SWIPED');},f=>f.corrections.dispose()]) {
        const f=fixture(t);
        f.profile.tools.allow.push(toolId(inspect),toolId('tt_logs'));
        let calls=0;
        f.api.dev={frontendLogs:{list:()=>{calls++;action(f);return [];}}};
        f.ask('只查第2楼的格式');
        await assert.rejects(f.callbacks.get(inspect)({floors:2},f.meta),undefined,String(action));
        assert.equal(calls,1);
        assert.equal(f.calls.length+f.saves.length+f.updates.length,0);
    }
});

test('按楼排查遇到群聊、生成、非角色楼或已隐藏回复直接停止，不退回末楼',async t=>{
    const f=fixture(t);
    const check=()=>f.corrections.inspect(2);
    f.ctx.groupId='group';await assert.rejects(check(),/单聊/);
    f.ctx.groupId=null;f.change(state=>state.busy=true);await assert.rejects(check(),/生成/);
    f.change(state=>state.busy=false);f.chat[2].is_hidden=true;await assert.rejects(check(),/#2/);
    await assert.rejects(f.corrections.inspect(1),/#1/);
    await assert.rejects(f.corrections.inspect(9),/超出/);
    assert.equal(f.calls.length+f.saves.length,0);
});

test('按楼校正可独立配置模型：不改助手配置，等待回复中途切换校正模型则放弃写入',async t=>{
    const f=fixture(t);
    await (await f.connections.scopeView('correction')).apply(1);
    assert.equal(f.profile.model.modelId,'model-A');
    f.ask('修第4楼的格式');
    const out=await f.run({floors:4});
    assert.equal(out.state,'saved');
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].payload.model,'model-B');
    assert.equal(f.calls[0].payload.secret_id,'reference-B');

    // 等待校正模型返回期间切换校正模型，不能落盘
    const f2=fixture(t);
    await (await f2.connections.scopeView('correction')).apply(1);
    f2.ask('修第4楼的格式');
    f2.answer(async()=>{
        await (await f2.connections.scopeView('correction')).apply('follow');
        return reply(4,'开了门。','<content>开了门。</content>');
    });
    await assert.rejects(f2.run({floors:4}),/连接已变化/);
    assert.equal(f2.saves.length,0);
    assert.equal(f2.chat[4].mes,f2.originals[4].mes);
});
