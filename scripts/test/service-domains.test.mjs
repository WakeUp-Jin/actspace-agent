import assert from "node:assert/strict";
import { after, test } from "node:test";
import { tmpdir } from "node:os";
import { readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { ServiceSettings } from "../../packages/settings/settings/dist/index.js";
import { HostMethodRegistry } from "../../packages/host/agent-host/dist/rpc.js";
import { createSubscriptionService } from "../../packages/im/subscription/dist/service.js";
import { registerSubscriptionMethods } from "../../packages/im/subscription/dist/host-methods.js";

test("published config, account reference, managed subscription and revision change once together", async t => {
  const root = await data(t);
  let beforePublish = async () => {};
  const settings = await ServiceSettings.open(root, async () => beforePublish());
  const registry = new HostMethodRegistry(undefined, settings);
  const service = createSubscriptionService({ dataRoot: root, secrets: settings.port("subscription"), space: {} });
  await service.open();
  const configSchema = { account: [{key:"appId",label:"ID",type:"text",required:true},{key:"secret",label:"Secret",type:"secret",required:true}],filter:[] };
  service.registerSource({definition:{kind:"fixture",configSchema,channel:{nameFrom:"appId"},displayName:"Demo",supportsReply:false},
    plugin:{kind:"fixture",configSchema,start:async()=>{},test:async()=>({ok:true})}});
  const unregister = registerSubscriptionMethods(registry, service);
  t.after(async () => { unregister(); await service.dispose(); await settings.dispose(); });
  const caller = {deviceId:"d",connectionId:"c",afterReply(){},onClose(){}};
  const revisions = [];
  settings.subscribe(({revision}) => revisions.push(revision));
  const run = registry.resolve("subscriptions.saveChannel");
  const save = (appId, id) => run({kind:"fixture",config:{appId},secret:"test-"+appId,spaceId:"spc_one",expectedRevision:settings.revision,...(id?{id}:{})},caller);
  const initial = await save("first");
  assert.equal(initial.ok,true);
  const id = initial.value.id, prior = settings.revision;
  const verify = async (revision, appId) => {
    const disk = await ServiceSettings.readOnly(root);
    try {
      const port = disk.port("subscription");
      assert.equal(disk.revision,revision);
      assert.equal((await port.readConfig("global")).accounts[0].config.appId,appId);
      assert.equal((await port.readConfig("spc_one")).subscriptions[0].account,id);
      assert.equal(await port.get("subscription:account:"+id),"test-"+appId);
    } finally { await disk.dispose(); }
  };
  await verify(prior,"first");
  assert.deepEqual(revisions,[prior]);
  assert.equal((await save("",id)).ok,false);
  let calls = 0;
  beforePublish = async () => { if (++calls === 2) { await verify(prior,"first"); throw Error("publication failed"); } };
  await assert.rejects(save("failed",id), /publication failed/);
  assert.deepEqual(revisions,[prior]);
  assert.equal((await service.listChannels())[0].config.appId,"first");
  await verify(prior,"first");
  calls = 0;
  beforePublish = async () => { if (++calls === 2) await verify(prior,"first"); };
  const [winner, stale] = await Promise.allSettled([save("next",id), save("late",id)]);
  assert.equal(winner.value.ok,true);
  assert.equal(stale.reason.kind,"CONFLICT",stale.reason.stack);
  assert.notEqual(settings.revision,prior);
  assert.deepEqual(revisions,[prior,settings.revision]);
  await verify(settings.revision,"next");
  assert.equal((await service.listChannels())[0].config.appId,"next");
  await service.setSpaceArchived("spc_one", true);
  revisions.length = 0;
  const removal = [];
  settings.subscribe(() => {
    const { domains } = JSON.parse(readFileSync(settings.path));
    removal.push([domains["subscription:global"].accounts[0].spaceId, domains["subscription:spc_one"]]);
  });
  calls = 0;
  beforePublish = async () => { if (++calls === 2) throw Error("publication failed"); };
  await assert.rejects(service.forgetSpace("spc_one"));
  await verify(settings.revision, "next");
  assert.equal((await service.listChannels())[0].spaceId, "spc_one");
  assert.deepEqual(revisions, []);
  await service.forgetSpace("spc_one");
  assert.deepEqual(removal, [[undefined, undefined]]);
  assert.deepEqual(revisions, [settings.revision]);
  assert.equal(await settings.port("subscription").get("subscription:account:"+id), "test-next");
});

import { bootstrapHost } from "../../packages/host/agent-host/dist/bootstrap.js";
import { createConnections } from "../../packages/connections/connections/dist/plugin.js";
import { registerRecoveryBundleMethod, registerBundleMethods } from "../../packages/harness-evolution/harness-control/dist/plugin-bundles.js";
import { HostClient } from "../../packages/client/client/dist/host/client.js";
import { formatConnectionCode } from "../../packages/util/shared/dist/host-protocol/index.js";
import { WebSocket } from "../../packages/connections/connections/node_modules/ws/wrapper.mjs";

async function data(t) {
  const root = await mkdtemp(join(tmpdir(), "b-domain-"));
  after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const config = dataRoot => ({ schemaVersion: 1, dataRoot, listen:{address:"127.0.0.1",port:0}, allowedOrigins:[],
  workspaces:[{id:"main",name:"Main",path:join(dataRoot,"workspace")}], providers:[] });
const runtime = () => ({
  application: {listSessions:async()=>[],subscribeSessionProjection:()=>()=>{}},
  beginDrain(){},waitForOwnedRuns:async()=>{},backgroundTask:async()=>false,activeSubagents:()=>0,
  recovery:()=>({blocked:"",instances:[{}]}),subscribeTasks:()=>()=>{},shutdown:async()=>{},
});
const caller = {deviceId:"fixture",connectionId:"connection",afterReply(){},onClose(){}};
import { HarnessEvolution } from "../../packages/harness-evolution/harness-engineer/dist/service.js";
import { registerEvolutionMethods } from "../../packages/harness-evolution/harness-engineer/dist/host-methods.js";
import { readEvolutionState, writeEvolutionState } from "../../packages/harness-evolution/harness-engineer/dist/state.js";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { HOST_METHODS } from "../../packages/util/shared/dist/host-protocol/index.js";

test("evolution publishes schedule, revision and event only after the final ownership check", async t => {
  const root = await data(t);
  let failAt = 0, checks = 0;
  const events = [];
  const open = async () => {
    const store = await ServiceSettings.open(root, async () => {
      if (++checks === failAt) throw Error("publication refused");
    });
    const registry = new HostMethodRegistry({publish: (_, event) => events.push(event.kind)}, store);
    const service = new HarnessEvolution({dataRoot:root, edits:async()=>({subscribe:()=>()=>{}})});
    const off = registerEvolutionMethods(registry, service);
    assert.deepEqual(Object.keys(registry.capabilities()).sort(),HOST_METHODS.filter(m=>m.startsWith("harnessEvolution.")).sort());
    await service.open();
    const close = async () => {off(); await service.dispose(); await store.dispose();};
    return {service, store, close, save: () => registry.resolve("harnessEvolution.setSettings")({
      expectedRevision:store.revision, schedule:{time:"03:21", enabled:true},
    },caller)};
  };
  const first = await open();
  const old = first.store.revision, state = await readEvolutionState(root);
  try {
    for (const fail of [1,2]) {
      checks=0; failAt=fail;
      await assert.rejects(first.save(),/publication refused/);
      assert.equal((await first.service.getSettings()).schedule.time,"03:00");
      assert.equal(first.store.revision, old);
      assert.deepEqual(await readEvolutionState(root),state);
      assert.deepEqual(events,[]);
    }
  } finally {await first.close();}
  failAt=0;
  const second = await open();
  try {
    assert.equal((await second.service.getSettings()).schedule.time,"03:00");
    assert.equal(second.store.revision,old);
    await second.save();
    assert.deepEqual(events,["harnessEvolutionChanged"]);
    assert.notEqual(second.store.revision,old);
    assert.equal(new Date((await readEvolutionState(root)).nextRunAt).getMinutes(),21);
  } finally {await second.close();}
  // Simulate interruption between committing the setting and refreshing the timer file.
  const stale = new Date(Date.now()+86400000);
  stale.setHours(3,0,0,0);
  await writeEvolutionState(root,{schemaVersion:1,nextRunAt:stale.toISOString()});
  const third = await open();
  try {
    assert.equal((await third.service.getSettings()).schedule.time,"03:21");
    assert.equal(third.store.revision,second.store.revision);
    assert.equal(new Date((await readEvolutionState(root)).nextRunAt).getMinutes(),21);
  } finally {await third.close();}
});

for (const mode of ["enable","disable","recover"]) test("bundle publication failure before "+mode+" leaves no edit",async t=>{
  const root = await data(t);
  let failAt = 0, checks = 0, applied = mode==="disable", calls = 0, decline = false;
  const store = await ServiceSettings.open(root,async()=>{if (++checks===failAt) throw Error("publication refused");});
  const registry = new HostMethodRegistry(undefined,store);
  const bundle = "weather-tool", enabled = mode!=="disable";
  if (mode==="recover") await store.setBundleDisabled(bundle,true);
  const old = store.revision, disabled = store.disabledBundles, published = [];
  store.subscribe(({revision})=>published.push(revision));
  const off = registerBundleMethods(registry,{
    disabledBundles:()=>store.disabledBundles, setBundleDisabled:store.setBundleDisabled.bind(store),
    setBundleEnabled:async(name,on)=>{
      assert.equal(name,bundle);
      if (decline) return {application:"load-failed",nextStep:""};
      calls++; applied=on; return {application:"applied",nextStep:""};
    },customDisabled:()=>false,customDisabledAtStart:false,
  });
  t.after(async()=>{off();await store.dispose();});
  const save=()=>registry.resolve("plugins.setBundleEnabled")({expectedRevision:old,bundle,enabled},caller);
  const unchanged=async()=>{
    assert.equal(calls,0);
    assert.equal(applied,!enabled);
    assert.equal(store.revision,old);
    assert.deepEqual(store.disabledBundles,disabled);
    assert.deepEqual(published,[]);
    const disk=await ServiceSettings.readOnly(root);
    try {assert.equal(disk.revision,old);assert.deepEqual(disk.disabledBundles,disabled);}
    finally {await disk.dispose();}
  };
  for (const fail of [1,2]) {
    checks=0;failAt=fail;
    await assert.rejects(save(),/publication refused/);
    await unchanged();
  }
  failAt=0;decline=true;
  assert.equal((await save()).application,"load-failed");
  await unchanged();
  decline=false;
  assert.equal((await save()).application,mode==="recover"?"restart-required":"applied");
  assert.equal(applied,enabled);
  assert.equal(calls,1);
  assert.deepEqual(published,[store.revision]);
  assert.notEqual(old,store.revision);
  assert.deepEqual(store.disabledBundles,[]);
  await assert.rejects(save(),{kind:"CONFLICT"});
  assert.equal(calls,1);
});
test("bundle I/O refusal prevents editing, a lost edit reply retains the target until recovery overrides it", async t=>{
  const root=await data(t), bundle="weather-tool";
  const store=await ServiceSettings.open(root,async()=>{});
  const old=store.revision, registry=new HostMethodRegistry(undefined,store);
  let edits=0;
  const off=registerBundleMethods(registry,{
    customDisabled:()=>false,customDisabledAtStart:false,
    setBundleEnabled:async()=>{edits++;throw Error("lost edit reply");},
  });
  t.after(async()=>{off();await store.dispose();});
  const save=()=>registry.resolve("plugins.setBundleEnabled")({expectedRevision:old,bundle,enabled:true},caller);
  await mkdir(store.path);
  await assert.rejects(save(),{code:"EISDIR"});
  assert.equal(edits,0);
  assert.equal(store.revision,old);
  await rm(store.path,{recursive:true});
  await assert.rejects(save(),{kind:"RECOVERY_BLOCKED"});
  assert.equal(edits,1);
  assert.notEqual(store.revision,old);
  const disk=await ServiceSettings.readOnly(root);
  try {
    assert.deepEqual(disk.pendingBundle,{bundle,enabled:true,expectedRevision:store.revision});
  } finally {await disk.dispose();}
  await store.setBundleDisabled(bundle,true);
  assert.equal(store.pendingBundle,undefined);
  assert.deepEqual(store.disabledBundles,[bundle]);
});

test("bundle recovery replays a durable target after interruption without another revision", async t=>{
  const root=await data(t), bundle="weather-tool", edits=[];
  let intent;
  const mount=store=>{
    const registry=new HostMethodRegistry(undefined,store);
    const off=registerBundleMethods(registry,{
      disabledBundles:()=>store.disabledBundles,setBundleDisabled:store.setBundleDisabled.bind(store),
      customDisabled:()=>false,customDisabledAtStart:false,
      setBundleEnabled:async (name,enabled)=>{
        intent ??= readFileSync(store.path);
        edits.push([name,enabled]);
        return {application:"applied",nextStep:""};
      },
    });
    return {registry,off};
  };
  const first=await ServiceSettings.open(root,async()=>{});
  await first.setBundleDisabled(bundle,true);
  const old=first.revision;
  const live=mount(first);
  try {
    await live.registry.resolve("plugins.setBundleEnabled")({expectedRevision:old,bundle,enabled:true},caller);
    assert.notEqual(first.revision,old);
    assert.deepEqual(JSON.parse(intent).disabledBundles,[]);
  } finally {live.off();await first.dispose();}
  await writeFile(first.path,intent);
  const second=await ServiceSettings.open(root,async()=>{});
  const recovery=mount(second);
  try {
    assert.deepEqual(second.pendingBundle,{bundle,enabled:true,expectedRevision:first.revision});
    recovery.registry.profileReady([]);
    await second.dispose();
    assert.deepEqual(edits,[[bundle,true],[bundle,true]]);
    const disk=await ServiceSettings.readOnly(root);
    try {
      assert.equal(disk.revision,first.revision);
      assert.deepEqual(disk.disabledBundles,[]);
      assert.equal(disk.pendingBundle,undefined);
    } finally {await disk.dispose();}
  } finally {recovery.off();await second.dispose();}
});

test("indexed Host hides ingested hand journals before grouping and searching across workspaces",async t=>{
  const { createSessionHeader }=await import("../../packages/session/session-journal/dist/index.js");
  const { JsonlQueryReader }=await import("../../packages/session/session-persistence-jsonl/dist/query-reader.js");
  const { UsageReadModelService }=await import("../../packages/stats/stats-read-model/dist/usage-read-model.js");
  const { createHostRpc }=await import("../../packages/host/agent-host/dist/rpc.js");
  const root=await data(t), reader=new JsonlQueryReader(), sources=[];
  const ids=["hand_"+"a".repeat(32),"s00","s01","s02"];
  const path=id=>join(root,id+".jsonl");
  for (const [i,sessionId] of ids.entries()) {
    const header=createSessionHeader({sessionId,cwd:["/hidden","/w","/v","/w"][i],
      createdAt:new Date(1766000000000-i*1000).toISOString(),lineage:null,
      createdWith:{profileId:"test",runtimeContractVersion:"v2",manifestDigest:"test",plugins:[],codecSetDigest:"test"}});
    const title={recordKind:"event",seq:0,type:"session/title-set",eventVersion:1,criticality:"required",time:header.createdAt,
      source:{ownerPluginId:"test"},provenance:{sourceEventSeqs:[],contributorIds:[],runtimeSelectionSeq:null},
      data:{title:"hello"},surface:null};
    await writeFile(path(sessionId),[header,title].map(row=>JSON.stringify(row)).join("\n")+"\n");
    sources.push(await reader.source(path(sessionId),sessionId));
  }
  const index=new UsageReadModelService({
    sessionQuerySources:async()=>({sources,failedSessionIds:[]}),
    readSessionEventBatch:(id,input)=>reader.read(path(id),id,input),
  },root);
  const rpc=createHostRpc({config:config(root),state:()=>"ready",contextHistory:index,
    application:{listSessions:async()=>ids.map(sessionId=>({sessionId}))}});
  t.after(async()=>{rpc.dispose();await index.dispose();await reader.close();});
  const browse=params=>rpc.dispatch("sessions.browse",params,caller);
  const list=await rpc.dispatch("sessions.list",{},caller);
  assert.deepEqual(list.map(row=>row.sessionId),ids.slice(1));
  const page=await browse({});
  assert.equal(page.failed,0);
  assert.deepEqual(page.groups.map(g=>g.workspaceRoot),["/v","/w"]);
  assert.deepEqual(page.items.map(row=>row.id),ids.slice(1));
  let after;
  for (const id of ids.slice(1)) {
    const match=await browse({search:"hello",limit:1,...(after?{after}:{})});
    assert.deepEqual(match.items.map(row=>row.id),[id]);
    after=match.nextCursor;
  }
  assert.equal(after,undefined);
});

test("local CLI profile publishes the full business method set with English learning enabled", {timeout:30000},async t=>{
  const {fork}=await import("node:child_process");
  const {once}=await import("node:events");
  const {randomUUID}=await import("node:crypto");
  const root=await realpath(await data(t)), home=join(root,"data");
  const store=await ServiceSettings.open(home,async()=>{});
  try {
    await store.commit(store.revision,["tools"],draft=>{draft.settings.tools.plugins={"english-learning":true};});
  } finally {await store.dispose();}
  const child=fork(process.env.ACTSPACE_HOST_TEST_CLI ?? "apps/cli/dist/cli.js",
    ["host","serve","--desktop","--mock","--config",join(home,"host.json")],{
      env:{...process.env,HOME:root,ACTSPACE_HOME:home,ACTSPACE_DESKTOP_DATA_DIR:join(root,"app")},
      stdio:["ignore","ignore","inherit","ipc"],
    });
  const exited=once(child,"exit");
  t.after(async()=>{
    if (child.exitCode===null && !child.signalCode) child.kill("SIGKILL");
    await exited;
  });
  const token=randomUUID(), listening=once(child,"message");
  child.send({kind:"start",token});
  const [ready]=await Promise.race([listening,exited.then(()=>{throw Error("CLI stopped before listening");})]);
  assert.equal(ready.state,"ready");
  assert.equal(ready.address,"127.0.0.1");
  const ws=new WebSocket(`ws://127.0.0.1:${ready.port}/rpc`);
  await once(ws,"open");
  const client=new HostClient(ws,5000,"5.7.3");
  try {
    await client.authenticate({localToken:token});
    const names=HOST_METHODS.filter(name=>name!=="auth.pair" && name!=="auth.resume");
    assert.deepEqual(Object.keys(client.hello.capabilities).sort(),names.sort());
    const {revision}=await client.call("recovery.status",{});
    await client.call("harnessEvolution.setSettings",{expectedRevision:revision,schedule:{enabled:false,time:"03:21"}});
    assert.equal((await client.call("harnessEvolution.getSettings",{})).schedule.time,"03:21");
    const disk=await ServiceSettings.readOnly(home);
    try {
      assert.notEqual(disk.revision,revision);
      assert.equal(disk.evolution.read().schedule.time,"03:21");
    } finally {await disk.dispose();}
  } finally {
    client.close();
    if (child.connected) child.disconnect();
  }
  assert.equal((await exited)[0],0);
});

const controlNames = ["host.hello","payloads.read","host.shutdown","host.restart","recovery.status","recovery.disable",
  "recovery.rollback","plugins.list","devices.pairCode","devices.list","devices.revoke",
  ...HOST_METHODS.filter(m=>/^(settings|providers)\./.test(m))];
const businessNames = HOST_METHODS.filter(name=>/^(sessions|tasks|files|approvals|artifacts|desk|uploads)\./.test(name))
  .concat("host.describe","host.observe","host.unobserve");

test("two downstream sockets keep separate routes across downstream and upstream loss", async t=>{
  let hub;
  const source=await bootstrapHost(config(await data(t)),{log(){},bootRuntime:async input=>{
    hub=input.observations;
    return runtime();
  }});
  let stopped=false;
  t.after(async()=>{if (!stopped) await source.stop();});
  const released=[];
  const release=hub.unobserve.bind(hub);
  hub.unobserve=(id,connection)=>{released.push(id);return release(id,connection);};
  const root=await data(t);
  const entry=await bootstrapHost(config(root),{log(){},bootRuntime:async({settings,registry,observations})=>{
    const links=createConnections(registry,{root,settings,epoch:observations.epoch,appVersion:"5.7.3"});
    await links.open();
    return {...runtime(),shutdown:()=>links.dispose()};
  }});
  t.after(()=>entry.stop());
  const login=async name=>{
    const ws=new WebSocket("ws://127.0.0.1:"+entry.port+"/rpc");
    t.after(()=>ws.close());
    await new Promise((resolve,reject)=>{ws.once("error",reject);ws.once("open",resolve);});
    const client=new HostClient(ws,3000,"5.7.3");
    await client.authenticate({code:(await entry.auth.createPairCode()).code,name});
    assert.deepEqual(Object.keys(client.hello.capabilities).sort(),[
      ...controlNames,...businessNames,"auth.pair","auth.resume",...HOST_METHODS.filter(m=>m.startsWith("hosts.")),
    ].sort());
    await client.call("host.observe",{});
    const events=[];
    client.subscribe(e=>{if(e.value.kind==="hostEvent") events.push(e.value.payload.event);});
    return {client,events};
  };
  const a=await login("a"), b=await login("b");
  const {revision}=await a.client.call("recovery.status",{});
  await a.client.call("hosts.addByCode",{expectedRevision:revision,requestId:"pair",
    code:formatConnectionCode({kind:"direct",host:"127.0.0.1",port:source.port,code:(await source.auth.createPairCode()).code})});
  const watch=({client})=>client.call("hosts.call",{hostId:source.hostId,method:"host.observe",params:{}});
  const [one,two]=await Promise.all([watch(a),watch(b)]);
  assert.notEqual(one.subscriptionId,two.subscriptionId);
  async function until(condition,label) {
    for(let n=0;n<150 && !condition();n++) await new Promise(resolve=>setTimeout(resolve,20));
    assert.ok(condition(),label);
  }
  hub.publish("host",{kind:"sessions-changed"});
  await until(()=>a.events.length===1 && b.events.length===1,"both views received a delta");
  assert.equal(a.events[0].subscriptionId,one.subscriptionId);
  a.client.close();
  await until(()=>released.length===1,"exactly one upstream release");
  hub.publish("host",{kind:"sessions-changed"});
  await until(()=>b.events.length===2,"surviving view received next delta");
  assert.equal(b.events[1].subscriptionId,two.subscriptionId);
  assert.equal(b.events[1].value.kind,"sessions-changed");
  await source.stop(); stopped=true;
  await until(()=>b.events.some(e=>e.value.kind==="resync-required"),"upstream loss signalled");
  const last=b.events.at(-1);
  assert.deepEqual(last.value,{kind:"resync-required",reason:"reconnected"});
  assert.equal(last.cursor,b.events.at(-2).cursor);
  assert.equal(last.sourceEpoch,source.epoch);
  assert.equal(last.epoch,entry.epoch);
  b.client.close();
});

test("pairing with a loopback Host publishes the connection and credential reference together", async t => {
  const root = await data(t);
  const host = await bootstrapHost(config(await data(t)),{log(){},bootRuntime:async()=>runtime()});
  let beforePublish = async()=>{};
  const settings = await ServiceSettings.open(root,()=>beforePublish());
  const registry = new HostMethodRegistry(undefined,settings);
  const service = createConnections(registry,{settings,root,epoch:"entry",appVersion:"5.7.3"});
  t.after(async()=>{await service.dispose();await settings.dispose();await host.stop();});
  await service.open();
  const revisions = [];
  settings.subscribe(({revision})=>revisions.push(revision));
  const pair = async()=>registry.resolve("hosts.addByCode")({
    expectedRevision:settings.revision,requestId:"code",
    code:formatConnectionCode({kind:"direct",host:"127.0.0.1",port:host.port,code:(await host.auth.createPairCode()).code}),
  },caller);
  const check = async active => {
    const disk = await ServiceSettings.readOnly(root);
    try {
      const port = disk.port("remote");
      assert.equal(Boolean(await port.get(host.hostId)), active);
      assert.equal((await port.readConfig("connections"))?.length ?? 0, Number(active));
    } finally {await disk.dispose();}
  };
  let step = 0;
  beforePublish = async()=>{if(++step===2){await check(false);throw Error("not committed");}};
  await assert.rejects(pair(), /not committed/);
  assert.equal(revisions.length,0);
  assert.deepEqual(service.remote.list(),[]);
  await check(false);
  beforePublish = ()=>check(false);
  const {id} = await pair();
  assert.equal(revisions.length,1);
  await check(true);
  await service.remote.reconnect(id);
  beforePublish = ()=>check(true);
  await registry.resolve("hosts.remove")({connectionId:id,expectedRevision:settings.revision},caller);
  assert.equal(revisions.length,2);
  await check(false);
});
test("blocked gateway serves only the offline bundle reader, live enable survives a fresh open",async t=>{
  const root = await data(t);
  const options = settings => ({
    customDisabled:()=>false,customDisabledAtStart:false,disabledBundles:()=>settings.disabledBundles,
    inspector:async()=>({inspect:async({query})=>({
      plugins:{groups:[{name:"example",enabled:true,plugins:[]}]},
      runtime:{level:"approved",lastFallback:null,pending:null},edits:{edits:[]},
    })[query]}),
  });
  const localToken = "x".repeat(48);
  for (const stage of ["blocked","enable","restart"]) {
    let clean = ()=>{};
    const host = await bootstrapHost(config(root),{log(){},launch:"desktop",localToken,
      registerRecovery:async(reg,settings)=>registerRecoveryBundleMethod(reg,options(settings)),
      bootRuntime: async ({registry,settings})=>{
        if(stage==="blocked") throw Error("fixture startup failure");
        clean=registerBundleMethods(registry,{...options(settings),
          setBundleDisabled:settings.setBundleDisabled.bind(settings),setBundleEnabled:async()=>({application:"applied",nextStep:""})});
        return {...runtime(),shutdown:async()=>clean()};
      },
    });
    const ws = new WebSocket("ws://127.0.0.1:"+host.port+"/rpc");
    try {
      await new Promise((resolve,reject)=>{ws.once("error",reject);ws.once("open",resolve);});
      const client = new HostClient(ws,2500,"5.7.3");
      await client.authenticate({localToken});
      assert.deepEqual(Object.keys(client.hello.capabilities).sort(),[
        ...controlNames,"auth.local","plugins.getBundles",...(stage==="blocked"?[]:[...businessNames,"plugins.setBundleEnabled"]),
      ].sort());
      assert.equal(client.supports("plugins.getBundles"),true);
      assert.equal(client.supports("plugins.setBundleEnabled"),stage!=="blocked");
      const status = await client.call("recovery.status",{});
      if(stage==="blocked") await client.call("recovery.disable",{bundle:"example",expectedRevision:status.revision});
      const view = await client.call("plugins.getBundles",{});
      assert.equal(view.hostRunning,stage!=="blocked");
      assert.equal(view.bundles[0].enabled,stage==="restart");
      if(stage==="enable") {
        const result = await client.call("plugins.setBundleEnabled",{bundle:"example",enabled:true,expectedRevision:status.revision});
        assert.equal(result.application,"restart-required");
      }
      client.close();
    } finally {ws.close();await host.stop();}
  }
});

import { ScheduleSource } from "../../packages/im/im-schedule/dist/service.js";

async function subscriptions(t, plugin) {
  const root = await data(t);
  let fail = false;
  let checks = 0;
  const settings = await ServiceSettings.open(root, async () => {
    if (fail && ++checks === 2) throw Error("publication failed");
  });
  const registry = new HostMethodRegistry(undefined, settings);
  const service = createSubscriptionService({ dataRoot: root, secrets: settings.port("subscription"), space: {} });
  await service.open();
  const { kind, configSchema } = plugin;
  service.registerSource({ definition: { kind, displayName: kind, configSchema, supportsReply: false }, plugin });
  const unregister = registerSubscriptionMethods(registry, service);
  t.after(async () => { unregister(); await service.dispose(); await settings.dispose(); });
  const create = async input => {
    const result = await registry.resolve("subscriptions.create")({
      spaceId: "spc_one", input: { name: kind, source: kind, ...input }, expectedRevision: settings.revision,
    }, caller);
    assert.equal(result.ok, true);
    return result.value.id;
  };
  return { root, service, settings, create, failNext: () => { fail = true; } };
}

test("Space removal never publishes subscriptions without keys, even across a failed commit", async t => {
  const { root, service, settings, create, failNext } = await subscriptions(t, {
    kind: "ordinary", configSchema: { account: [], filter: [{key:"secret", type:"secret", required:true}] },
    start: async () => {}, test: async () => ({ok:true}),
  });
  const id = await create({ secret: "synthetic" });
  await service.create("spc_one", { source: "ordinary", name: "second", secret: "second" });
  await service.setSpaceArchived("spc_one", true);
  const events = [];
  settings.subscribe(() => {
    const state = JSON.parse(readFileSync(settings.path));
    const values = JSON.parse(readFileSync(join(root, "secrets.json"))).providerCredentials;
    events.push([Boolean(state.domains["subscription:spc_one"]), Boolean(values[state.refs["subscription:subscription:"+id]])]);
  });
  const verify = async present => {
    const disk = await ServiceSettings.readOnly(root);
    try {
      const port = disk.port("subscription");
      assert.equal(Boolean(await port.readConfig("spc_one")), present);
      assert.equal(await port.get("subscription:subscription:"+id), present ? "synthetic" : undefined);
    } finally { await disk.dispose(); }
  };
  failNext();
  await assert.rejects(service.forgetSpace("spc_one"));
  await verify(true);
  assert.equal((await service.list("spc_one")).length, 2);
  assert.deepEqual(events, []);
  await service.forgetSpace("spc_one");
  await verify(false);
  assert.deepEqual(events, [[false, false]]);
});

test("idle schedule polls and cursor changes leave the settings revision usable", async t => {
  let host;
  const schedule = new ScheduleSource(() => 1000);
  schedule.start = async current => { host = current; };
  const { root, settings, create } = await subscriptions(t, schedule);
  await create({ filter: { mode: "interval", minutes: 60, timezone: "Asia/Shanghai", text: "tick" } });
  const expectedRevision = settings.revision;
  const changes = [];
  settings.subscribe(change => changes.push(change));
  await schedule.tick(host);
  const key = "schedule:" + host.configuration().subscriptions[0].id;
  const cursor = await host.state.get(key);
  assert.equal(cursor.next, 3601000);
  const path = join(root, "plugins", "subscription", "cursors.json");
  const first = statSync(path);
  assert.deepEqual(JSON.parse(readFileSync(path))[schedule.kind][key], cursor);
  assert.equal(JSON.parse(readFileSync(settings.path)).domains["subscription:global"]?.sourceState, undefined);
  await schedule.tick(host);
  assert.deepEqual(await host.state.get(key), cursor);
  await host.state.delete("absent");
  assert.equal(statSync(path).ino, first.ino);
  assert.deepEqual(changes, []);
  const save = () => settings.update({ expectedRevision, namespace: "skills", patch: { disabled: ["fixture"] } });
  assert.equal((await save()).ok, true);
  assert.equal((await save()).code, "revision_conflict");
});
