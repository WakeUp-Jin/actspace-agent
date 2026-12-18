import assert from "node:assert/strict";
import { test } from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { requestHostAdmin } from "../../packages/host/agent-host/dist/admin.js";
import { sessionFileLayout } from "../../packages/session/session-persistence-jsonl/dist/layout.js";
import { formatConnectionCode } from "../../packages/util/shared/dist/host-protocol/index.js";
import { endpoint, waitForPeer } from "./fixtures/peer-loop.mjs";

for (const interrupt of [false,true]) test(interrupt
  ? "visiting agent: terminate executor before and after approval COMMIT, replay grant before continuing"
  : "visiting agent: reuse a real session grant, clamp full-access and recover both original receipts", {timeout:interrupt ? 210000 : 90000}, async t => {
  const root = await mkdtemp(join(tmpdir(),"v2-approval-"));
  const dataRoot = join(root,"executor","data"), workspace = join(root,"executor","work");
  const env = {...process.env, HOME:join(root,"executor"), ACTSPACE_HOME:dataRoot, ACTSPACE_DESKTOP_DATA_DIR:join(root,"executor","desktop")};
  await Promise.all([dataRoot,workspace,env.ACTSPACE_DESKTOP_DATA_DIR].map(path => mkdir(path,{recursive:true})));
  const files = [join(root,"one.txt"), join(root,"two.txt")];
  await Promise.all(files.map((file,n)=>writeFile(file,"example "+n)));
  let count = 0;
  const provider = createServer(async (request,response)=>{
    for await (const _ of request) { /* consume */ }
    const nth = ++count;
    const step = interrupt ? Math.max(1, nth-1) : nth;
    const delta = step <= 3 ? {role:"assistant",tool_calls:[{index:0,id:"read-"+nth,type:"function",
      function:{name:"read_file",arguments:JSON.stringify({path:files[step===3?1:0]})}}]} : {role:"assistant",content:"completed"};
    response.writeHead(200,{"content-type":"text/event-stream"});
    for (const chunk of [{choices:[{index:0,delta,finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:step<=3?"tool_calls":"stop"}],
      usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}]) {
      response.write("data: "+JSON.stringify({id:"test",object:"chat.completion.chunk",created:1,model:"fixture",...chunk})+"\n\n");
    }
    response.end("data: [DONE]\n\n");
  });
  provider.listen(0,"127.0.0.1");
  await once(provider,"listening");
  const owner = await endpoint(join(root,"owner"));
  let child, exited;
  t.after(async ()=>{
    await owner.close();
    if (child?.exitCode===null && child.signalCode===null) child.kill("SIGKILL");
    await exited;
    provider.closeAllConnections();
    await new Promise(resolve=>provider.close(resolve));
    await rm(root,{recursive:true,force:true});
  });
  const config = join(dataRoot,"host.json"), cli = resolve("apps/cli/dist/cli.js");
  const configure = port => writeFile(config, JSON.stringify({schemaVersion:1,dataRoot,listen:{address:"127.0.0.1",port},
    allowedOrigins:[],workspaces:[{id:"main",name:"Test",path:workspace}]}));
  await configure(0);
  await promisify(execFile)(process.execPath,[cli,"model","add","--config",config,"--provider","fixture","--type","openai-completions",
    "--base-url","http://127.0.0.1:"+provider.address().port+"/v1","--model","fixture","--key","fixture-only"],{env});
  let stderr = "";
  const launch = async stop => {
    const args = stop ? ["--import",new URL("./fixtures/approval-crash.mjs", import.meta.url).href] : [];
    child = spawn(process.execPath,[...args,cli,"host","serve","--config",config],
      {env:{...env,TEST_APPROVAL_STOP:stop}, stdio:["ignore","pipe","pipe"]});
    exited = once(child,"exit");
    let stdout="";
    child.stdout.on("data",b=>{stdout+=b;});
    child.stderr.on("data",b=>{stderr+=b;});
    const start = () => stdout.split("\n").find(s=>s.startsWith('{"hostId"'));
    for (let n=0; n<2000 && child.exitCode===null && !start(); n++) await pause(30);
    assert.ok(start(),stderr);
    const info = JSON.parse(start());
    assert.equal(info.state,"ready",stderr);
    return info;
  };
  const {hostId,port} = await launch(interrupt ? "before" : undefined);
  await configure(port);
  const {code} = await requestHostAdmin(dataRoot,"pair");
  const {id:pairingId} = await owner.user("hosts.addByCode",{expectedRevision:owner.settings.revision,
    code:formatConnectionCode({kind:"direct",host:"127.0.0.1",port,code})});
  const {calls,remote} = owner.service;
  await waitForPeer(()=>owner.service.peers.online().some(p=>p.pairingId===pairingId),"approval link");
  const binding = {pairingId,hostId,ownerHostId:owner.hostId,spaceId:"spc_test",memberId:"member",agentId:"agt_main"};
  const callId = calls.submit({binding,target:calls.address(binding),callId:"approval",input:"Read examples",sender:"lead",permissionMode:"default"},[]);
  const receipt = () => calls.get(pairingId,callId).receipt;
  const ask = async before => {
    for(let n=0;n<500;n++) {
      await calls.flush();
      const current = receipt();
      if (current?.state==="done") break;
      if (current?.state==="approval" && current.approvalIds.some(id=>id!==before)) return current;
      await pause(20);
    }
    const events = receipt()?.sessionId && (await readFile(sessionFileLayout(dataRoot,receipt().sessionId).journalPath,"utf8"))
      .trim().split("\n").map(line=>JSON.parse(line)).map(e=>[e.type,e.data?.failure?.message]);
    assert.fail("Missing approval "+JSON.stringify({count,current:receipt(),events,stderr}));
  };
  let {sessionId,approvalIds:[requestId]} = await ask();
  const invoke = (method,params)=>remote.call(hostId,method,{sessionId,...params},undefined,true);
  const interruptAndRestart = async (answer,exitCode,next) => {
    await assert.rejects(invoke("approvals.decide",answer));
    assert.equal((await exited)[0],exitCode);
    await waitForPeer(()=>owner.service.peers.online().length===0,"disconnect");
    assert.equal((await launch(next)).hostId,hostId);
    await remote.reconnect(pairingId);
    await waitForPeer(()=>owner.service.peers.online().some(p=>p.pairingId===pairingId),"reconnect");
  };
  const obsolete = {requestId,kind:"full-access"};
  if (interrupt) {
    await interruptAndRestart(obsolete,83,"after");
    assert.equal(await calls.lookupPermission(binding,requestId),null);
    requestId = (await ask(requestId)).approvalIds[0];
    assert.notEqual(requestId,obsolete.requestId);
    await assert.rejects(invoke("approvals.decide",obsolete),/unavailable|settled/);
  }
  const [request] = await invoke("approvals.list",{});
  assert.equal(request.requestId,requestId);
  assert.equal(request.toolName,"read_file");
  const exact = request.grantSuggestions.find(g=>g.selector.kind==="exact");
  assert.ok(exact);
  const grant = {requestId,kind:"session",suggestionId:exact.suggestionId};
  if (interrupt) await interruptAndRestart(grant,84);
  const decision = await invoke("approvals.decide",grant);
  assert.equal(decision.decision,"session");
  assert.equal(decision.version,1);
  assert.equal(decision.callId,callId);
  const {approvalIds:[second]} = await ask(requestId);
  assert.equal(count,interrupt?4:3,"the second read should reuse the grant");
  const full = await invoke("approvals.decide",{requestId:second,kind:"full-access"});
  assert.equal(full.version,2);
  assert.equal(full.permissionMode,"default");
  await waitForPeer(async ()=>{ await calls.flush(); return receipt()?.state==="done" && calls.permission(binding)?.version===2; },"completed and synced");
  assert.equal(receipt().result.outcome,"completed");
  assert.equal(count,interrupt?5:4);
  assert.deepEqual(await invoke("approvals.decide",grant),decision);
  assert.deepEqual(await calls.lookupPermission(binding,requestId),decision);
  assert.deepEqual(await calls.lookupPermission(binding,second),full);
  assert.deepEqual(calls.permission(binding),full);
  await assert.rejects(readFile(sessionFileLayout(owner.root,sessionId).journalPath),{code:"ENOENT"});
  const journal = await readFile(sessionFileLayout(dataRoot,sessionId).journalPath,"utf8");
  const rows = journal.trim().split("\n").map(line=>JSON.parse(line));
  const decisions = rows.filter(e=>e.type==="permission/decided").map(e=>e.data);
  assert.deepEqual(decisions.map(d=>[d.requestId,d.kind]), [
    ...(interrupt ? [[obsolete.requestId,"deny"]] : []), [requestId,"session"], [second,"once"],
  ]);
  if (interrupt) assert.equal(decisions[0].code,"aborted");
  const grants = rows.filter(e=>e.type==="permission/grant-added").map(e=>e.data);
  assert.equal(grants.length,1);
  assert.equal(grants[0].sourceRequestId,requestId);
  assert.deepEqual(grants[0].selector,exact.selector);
  assert.equal(rows.filter(e=>e.type==="permission/asked").length,interrupt?3:2);
  assert.equal(rows.filter(e=>e.type==="tool/result" && e.data.status==="completed").length,interrupt?2:3);
});
