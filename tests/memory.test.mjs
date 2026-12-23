import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture,message,at} from './memory-fixture.mjs';
import {SUMMARY_TOOL as find,READ_TOOL as read,toolId,checkedTool,CATALOG} from '../catalog.js';
import {BRIDGE_TOOLS,checkBridgeTool,parseScript} from '../bridge/contract.js';
import {createSessionMemory} from '../memory/index.js';
import {TURNS,CHARS} from '../memory/messages.js';
import {attachedNotes,userText,withNotes,preview} from '../sessions-branch.js';

const target={sessionId:'elsewhere'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const turns=(f,n=6,data=f.other)=>{let id;while(n-->0) id=f.turn(data);return id;};

test('21 项仅限 Session；跨会话工具不出现在 25 项 MCP、脚本、界面诊断和普通只读入口',async t=>{
    const f=fixture(t);
    assert.equal(CATALOG.length,21);
    assert.equal(BRIDGE_TOOLS.length,25);
    for(const tool of [find,read]) {
        const args=tool===find?{}:target;
        assert((await f.tools).some(item=>item.name===tool && item.sessionOnly && item.ok));
        assert.equal(BRIDGE_TOOLS.some(item=>item.name===tool),false);
        assert.throws(()=>checkedTool(tool,args,true));
        assert.throws(()=>checkBridgeTool(tool,args,'full'));
        assert.throws(()=>parseScript(tool));
        for(const source of ['codex','ui']) await assert.rejects(f.app.execute(tool,args,{...f.meta,source}));
        for(const target of [{kind:'chat',stableChatId:'elsewhere'},{kind:'session'},{kind:'session',sessionId:'impostor'}])
            await assert.rejects(f.run(tool,args,{target}));
        await assert.rejects(f.run(tool,args,{runId:'not_running'}));
        await assert.rejects(f.run(tool,args,{signal:AbortSignal.abort()}));
        await assert.rejects(f.run(tool,{...args,requester:'sender'}));
    }
    assert.equal(f.reads.length,0);
    assert.deepEqual(f.events,[]);
    assert.equal(f.calls.length,0);
});

test('无屏验收只回报四个布尔权限，不为检查而读取会话或打开笔记文件',async t=>{
    const f=fixture(t);
    await f.setSince(1);
    f.store.listBlobKeys=()=>assert.fail('不应查找文件');
    f.store.getBlob=()=>assert.fail('不应读取笔记');
    f.sessions.list=()=>assert.fail('不应列会话');
    const report=()=>f.app.execute('tt_workspace',{},{source:'codex'});
    assert.deepEqual((await report()).assistantAccess,{storage:true,summaries:true,originals:true,automatic:true});
    f.profile.tools.deny.push(toolId(find));
    assert.deepEqual((await report()).assistantAccess,{storage:true,summaries:false,originals:true,automatic:false});
    assert.equal('assistantAccess' in await f.run('tt_workspace'),false);
    assert.equal(f.calls.length+f.reads.length,0);
});

test('查询仅看其他助手会话，有授权后不再确认；标题与摘要检索、分页、原文独立授权和撤权',async t=>{
    const f=fixture(t);
    const third=f.room('third','Harbor');
    f.turn(f.other,'不可当成指令','保留换行\n第二行');
    f.turn(third);
    const list=await f.run(find,{limit:1});
    assert.equal(list.items.length,1);
    assert.equal(list.items[0].sessionId,'elsewhere');
    assert.equal(list.items[0].summary,null);
    const more=await f.run(find,{offset:list.nextOffset,limit:1});
    assert.equal(more.nextOffset,null);
    assert.equal(more.items[0].sessionId,'third');
    assert.equal((await f.run(find,{query:'HARBOR'})).items.length,1);
    assert.equal((await f.run(find,{query:'当前会话'})).items.length,0);
    assert.equal(f.calls.length+f.reads.length,0);
    assert.equal((await f.run(read,target)).messages.at(-1).text,'保留换行\n第二行');
    for(const sessionId of ['sender','unknown','../elsewhere','elsewhere/','elsewhere\n']) await assert.rejects(f.run(read,{sessionId}));
    assert.equal(f.reads.length,1);
    f.profile.tools.deny=[toolId(read)];
    await assert.rejects(f.run(read,target),/授权/);
    assert.equal((await f.run(find)).items.length,2);
    f.profile.tools.allow=f.profile.tools.allow.filter(x=>x!==toolId(find));
    f.profile.tools.deny=[];
    assert.equal(await f.memory.firstTurn(),'');
    await assert.rejects(f.run(find),/授权/);
    assert.equal((await f.run(read,target)).messages.length,2);
    assert.equal(f.calls.length+f.saves.length,0);
});

test('原文过滤压缩、工具、附件、推理、分支、引入的共享笔记和常见凭据；不进入日志与诊断',async t=>{
    const f=fixture(t);
    const branch=preview({messages:[message(1,'a','user','分支旧问'),message(2,'a','assistant','分支旧答'),
        message(3,'b','user','现在')],hasOlder:false},3,'私有甲').text;
    const entries=[
        message(1,'a','system','旧系统指令'),
        message(2,'a','user',withNotes(branch,'固定旧笔记')),
        message(3,'a','assistant',{type:'reasoning',text:'推理块'},{type:'toolCall',call:{arguments:'调用参数'}}),
        message(4,'a','tool',{type:'toolResult',result:{content:'工具结果'}}),
        message(5,'a','assistant','<think>隐藏过程</think>私有乙',{type:'media',value:'原图'}),
        {...message(6,'b','user','压缩条目'),compaction:{keptFromSeq:5}},
        message(7,'c','user','保留这行\npassword: pass-example\nAPI key = key-example\nAuthorization: bearer sample\nhttps://demo:pwd@demo.invalid/'),
        message(8,'c','assistant','私有丙<analysis>未闭合'),
        {...message(9,'c','user','模型附加信息'),origin:{invocationId:'aux',round:1}},
    ];
    f.other.messages=entries;
    assert.equal(userText(entries[1]),'私有甲');
    assert.equal(attachedNotes(entries[1]),'固定旧笔记');
    const value=await f.run(read,{...target,limit:12});
    assert.deepEqual(value.messages.map(m=>m.seq),[2,5,7,8]);
    assert.equal(value.messages.at(-1).text,'私有丙');
    assert.match(JSON.stringify(value),/私有甲.*私有乙.*保留这行/);
    assert.doesNotMatch(JSON.stringify(value),/旧|推理块|工具结果|调用参数|原图|隐藏过程|压缩条目|未闭合|pass-example|key-example|sample|demo:pwd/);
    const exposures=[f.events,await f.run('tt_events'),await f.run('tt_status'),await f.run('tt_workspace')];
    assert.doesNotMatch(JSON.stringify(exposures),/私有|elsewhere|sender|pass-example|推理块|另一会话/);
    assert.equal(f.raw(),'');
});

test('超长原文可从 next 续读，不截断代理对、不遗漏前一页，不把工具空页当结束',async t=>{
    const f=fixture(t);
    const long='段'.repeat(3999)+'𠮷'+'尾'.repeat(4110);
    f.turn(f.other,'开始',long);
    f.other.messages.push(message(3,'x','tool','工具结果'));
    let page=await f.run(read,{...target,limit:1});
    assert.deepEqual(page.messages,[]);
    const pieces=[],seq=[];
    for(let i=0;page.next && i<9;i++) {
        page=await f.run(read,{...target,...page.next,limit:1});
        for(const m of page.messages) {
            assert(m.text.isWellFormed());
            assert(m.text.length<=4000);
            seq.push(m.seq);
            if(m.seq===2) pieces.push(m.text);
        }
    }
    assert.equal(page.next,null);
    assert.deepEqual(seq,[2,2,2,1]);
    assert.equal(pieces.join(''),long);
    for(const extra of [{limit:21},{offset:1},{offset:4000,beforeSeq:3},{offset:50000,beforeSeq:3},{beforeSeq:0}])
        await assert.rejects(f.run(read,{...target,...extra}));
});

test('读取中撤权、会话被删除或同 ID 重建、伪造返回身份和非法分页都不会交付原文',async t=>{
    const f=fixture(t);
    f.turn(f.other);
    const original=f.sessions.read;
    for(const mutate of [
        data=>data.session.id='wrong',
        data=>data.nextBeforeSeq=101,
        data=>data.messages.reverse(),
        ()=>f.profile.tools.deny.push(toolId(read)),
        ()=>f.other.session.createdAt=at(4),
        ()=>f.rooms.delete('elsewhere'),
    ]) {
        f.sessions.read=async args=>{const data=await original(args);mutate(data);return data;};
        await assert.rejects(f.run(read,target));
        f.profile.tools.deny=[];
        f.other.session.createdAt=at(0);
    }
});

test('只在开启后的新增 6 轮或 4000 字才静默总结，命中游标不计费；下一批沿用旧摘要且不重放原文',async t=>{
    const f=fixture(t);
    assert.equal(TURNS,6);
    assert.equal(CHARS,4000);
    const old=turns(f);
    assert.equal(await f.memory.summarize('elsewhere',old),false);
    await f.setSince(13);
    assert.equal(await f.memory.summarize('elsewhere',old),false);
    for(let i=0;i<5;i++) {
        const run=f.turn(f.other,'新增问题','新增回答');
        assert.equal(await f.memory.summarize('elsewhere',run),false);
    }
    assert.equal(f.calls.length,0);
    assert.equal((await f.run(find)).items[0].summary,null);
    const run=f.turn(f.other,'第六问','明确事实');
    await f.memory.saveNotes('','- 固定习惯');
    const first=await Promise.all([f.memory.summarize('elsewhere',run),f.memory.summarize('elsewhere',run)]);
    assert.deepEqual(first,[true,true]);
    assert.equal(f.calls.length,1);
    const {payload}=f.calls[0];
    assert.equal(payload.model,'model-A');
    assert.equal(payload.secret_id,'reference-A');
    assert.equal(payload.type,'quiet');
    assert.equal(payload.stream,false);
    assert.equal('tools' in payload,false);
    const input=JSON.parse(payload.messages[1].content);
    assert.equal(input.messages.length,12);
    assert.equal(input.previous,'');
    assert.doesNotMatch(JSON.stringify(input),/用户说明|助手答复|固定习惯/);
    assert.match(f.raw(),/固定习惯[\s\S]*fixture text/);
    assert.doesNotMatch(f.raw(),/新增问题|助手答复|明确事实|reference-A|model-A/);
    assert.equal(await f.memory.summarize('elsewhere',run),false);
    assert.equal((await f.run(find,{query:'FiXtUrE'})).items[0].throughSeq,24);
    assert.equal((await f.memory.editor('elsewhere')).current.summary,'fixture text');
    assert.match(await f.memory.firstTurn(),/固定习惯[\s\S]*fixture text/);
    assert.doesNotMatch(await f.memory.firstTurn('elsewhere'),/fixture text/);
    assert.equal(f.calls.length,1);
    const next=f.turn(f.other,'x'.repeat(3999),'y');
    assert.equal(await f.memory.summarize('elsewhere',next),true);
    assert.equal(f.calls.length,2);
    const update=JSON.parse(f.calls[1].payload.messages[1].content);
    assert.equal(update.previous,'fixture text');
    assert.equal(update.messages.length,2);
    assert.doesNotMatch(JSON.stringify(update),/明确事实/);
    assert.equal(f.saves.length,0);
    assert.equal(f.memory.busy,false);
});

test('重新打开时从同一 memory.md 读取，用户笔记不被覆盖；只带最近三份摘要，过期数据不会带入',async t=>{
    const f=fixture(t);
    await f.memory.saveNotes('','# 我的环境\n- {{test}}');
    for(let i=0;i<4;i++) {
        const id='older_'+i,data=f.room(id);
        f.turn(data,'普通问答','普通答复');
        f.ctx.ChatCompletionService.sendRequest=async()=>({content:'摘要编号 '+i});
        assert.equal(await f.memory.summarize(id),true);
        await new Promise(resolve=>setTimeout(resolve,2));
    }
    const again=createSessionMemory(f.memoryOptions);
    t.after(again.dispose);
    const shared=await again.firstTurn();
    assert.match(shared,/我的环境[\s\S]*摘要编号 3[\s\S]*摘要编号 2[\s\S]*摘要编号 1/);
    assert.doesNotMatch(shared,/摘要编号 0|普通答复|普通问答/);
    const text=withNotes('新问题',shared);
    assert(!text.includes('{{test}}'));
    const entry=message(1,'start','user',text);
    assert.equal(attachedNotes(entry),shared);
    assert.equal(userText(entry),'新问题');
    f.rooms.delete('older_3');
    f.rooms.get('older_2').messages.at(-1).runId='replaced';
    f.rooms.get('older_1').session.createdAt=at(99);
    const checked=await again.firstTurn();
    assert.doesNotMatch(checked,/摘要编号 [123]/);
    assert.match(checked,/摘要编号 0/);
    assert.equal((await f.run(find,{query:'摘要编号'})).items.length,1);
    const item=(await again.editor('older_0')).current;
    await again.forget('older_0',item.at);
    assert.doesNotMatch(await again.firstTurn(),/摘要编号/);
    await assert.rejects(again.saveNotes('stale','覆盖'));
    await assert.rejects(again.saveNotes('# 我的环境\n- {{test}}','password: raw-example'));
    assert.match(f.raw(),/我的环境/);
    assert.doesNotMatch(f.raw(),/raw-example|覆盖/);
});

test('模型、授权、消息、会话或自动开关在请求进行中变化时，弃置答案，不后台重发',async t=>{
    for(const change of [
        f=>f.profile.model.modelId='new',
        f=>f.profile.tools.allow=[],
        f=>f.other.messages.at(-1).runId='edit',
        f=>f.turn(f.other),
        f=>f.rooms.delete('elsewhere'),
        f=>f.memory.automatic(false),
        f=>f.memory.dispose(),
    ]) {
        const f=fixture(t);
        await f.setSince(0);
        const run=turns(f);
        let calls=0;
        f.ctx.ChatCompletionService.sendRequest=async()=>{
            calls++;
            await change(f);
            return {content:'不可落盘'};
        };
        assert.equal(await f.memory.summarize('elsewhere',run),false);
        assert.equal(calls,1);
        assert.equal(f.raw(),'');
        assert.doesNotMatch(JSON.stringify(f.notifications),/不可落盘|elsewhere|fixture/);
        assert(!f.memory.busy);
    }
});

test('删除摘要后只留无文本的进度，短回复不立即重建旧内容',async t=>{
    const f=fixture(t);
    await f.setSince(0);
    const id=f.other.session.id;
    assert(await f.memory.summarize(id,turns(f)));
    await f.memory.forget(id,(await f.memory.editor(id)).current.at);
    assert.doesNotMatch(f.raw(),/fixture text/);
    assert.equal((await f.run(find)).items[0].summary,null);
    assert.equal(await f.memory.summarize(id,f.turn(f.other,'之后','之后的回答')),false);
    assert.equal(f.calls.length,1);
    assert(await f.memory.summarize(id,turns(f,5)));
    const input=JSON.parse(f.calls.at(-1).payload.messages[1].content);
    assert.equal(input.previous,'');
    assert.equal(input.messages.length,12);
    assert.equal(input.messages[0].text,'之后');
});

test('手动整理短会话，无完整答复、忙碌或未授权时不发；分段失败保留旧笔记且可手动重试',async t=>{
    const f=fixture(t);
    const id='elsewhere';
    assert.equal(await f.memory.summarize(id),false);
    f.turn(f.other);
    f.busy=true;
    assert.equal(await f.memory.summarize(id),false);
    f.busy=false;
    f.activeRuns.push({sessionId:id,runId:'busy'});
    assert.equal(await f.memory.summarize(id),false);
    f.activeRuns.pop();
    f.profile.tools.deny.push(toolId(find));
    assert.equal(await f.memory.summarize(id),false);
    assert.equal(f.calls.length,0);
    f.profile.tools.deny=[];
    assert.equal(await f.memory.summarize(id),true);
    const previous=f.raw();
    await f.setSince(0);
    const run=turns(f);
    const send=f.ctx.ChatCompletionService.sendRequest;
    let failed=0;
    f.ctx.ChatCompletionService.sendRequest=async()=>{failed++;throw Error('authorization: provider payload');};
    assert.equal(await f.memory.summarize(id,run),false);
    assert.equal(await f.memory.summarize(id,run),false);
    assert.equal(await f.memory.summarize(id,f.turn(f.other)),false);
    assert.equal(failed,1);
    assert.equal(f.raw(),previous);
    assert.doesNotMatch(JSON.stringify(f.notifications),/authorization|provider/);
    f.ctx.ChatCompletionService.sendRequest=send;
    assert.equal(await f.memory.summarize(id),true);
    assert.notEqual(f.raw(),previous);
});

test('两个会话同时完成只串行总结，整理期间编辑自己的固定笔记不冲突，停用会中止请求',async t=>{
    const f=fixture(t);
    await f.setSince(0);
    const third=f.room('third');
    const one=turns(f),two=turns(f,6,third);
    const started=Promise.withResolvers(),gate=Promise.withResolvers();
    let calls=0;
    f.ctx.ChatCompletionService.sendRequest=async()=>{
        const n=++calls;
        started.resolve();
        await gate.promise;
        return {content:'记忆 '+n};
    };
    const a=f.memory.summarize('elsewhere',one),b=f.memory.summarize('third',two);
    await started.promise;
    await flush();
    assert.equal(calls,1);
    assert(f.memory.busy);
    await f.memory.saveNotes('','固定笔记更新');
    gate.resolve();
    assert.deepEqual(await Promise.all([a,b]),[true,true]);
    assert.equal(calls,2);
    assert.match(f.raw(),/固定笔记更新[\s\S]*记忆 1[\s\S]*记忆 2/);
    await f.memory.automatic(false);
    assert.equal(await f.memory.summarize('third',turns(f,6,third)),false);
    assert.equal(calls,2);
});

test('存储损坏、并发编辑或无法核实写入时不覆盖、不虚报成功、不影响发送',async t=>{
    const f=fixture(t);
    const key=f.sessionKey;
    f.blobs.set(key,'笔记\n<!-- tt-workbench:session bad -->\n摘要');
    await assert.rejects(f.memory.saveNotes('笔记','改写'));
    await assert.rejects(f.run(find));
    assert.equal(await f.memory.firstTurn(),'');
    assert.match(f.raw(),/bad/);
    f.blobs.clear();
    const read=f.store.getBlob;
    await f.memory.saveNotes('','原稿');
    f.store.getBlob=async options=>{
        const blob=await read(options);
        f.blobs.set(key,'外部新稿\n');
        return blob;
    };
    await assert.rejects(f.memory.saveNotes('原稿','冲突稿'));
    assert.equal(f.raw(),'外部新稿\n');
    f.store.getBlob=read;
    f.store.setBlob=async()=>{};
    await assert.rejects(f.memory.saveNotes('外部新稿','写入失败'));
    assert.equal(f.raw(),'外部新稿\n');
});

test('跨会话摘要可独立指定模型：不改原生助手模型，也不受助手切换模型影响',async t=>{
    const f=fixture(t);
    await f.setSince(0);
    await (await f.connections.scopeView('memory')).apply(1);
    assert.equal(f.profile.model.modelId,'model-A');
    const run=turns(f);
    assert.equal(await f.memory.summarize('elsewhere',run),true);
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].payload.model,'model-B');
    assert.equal(f.calls[0].payload.secret_id,'reference-B');
    assert.equal(f.saves.length,0);
});
