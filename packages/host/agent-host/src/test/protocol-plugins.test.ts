import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { createCordisRoot } from "@actspace/cordis-adapter";
import { HOST_METHOD_SPECS, HostRequestError } from "@actspace/shared/host-protocol";
import { HostDesk } from "../desk.js";
import { HostRpc, HostMethodRegistry, createHostRpc, type HostRpcOptions } from "../rpc.js";
import { backgroundTasksPlugin } from "../plugins/backgroundTasks.js";
import { fixtureRpc } from "./rpc-fixture.js";

const caller = { connectionId: "c", deviceId: "d", onClose() {}, afterReply() {}, notify() {} };
function options(application: object, extra: object = {}) {
  return {
    config: { workspaces: [{id:"main",path:"/example"}], providers: [], defaultModel: "p/m" },
    state: () => "ready", observations: { publish: vi.fn() }, application, ...extra,
  } as unknown as HostRpcOptions;
}

it("publishes only explicitly mounted global plugins and validates both registrar entry points", async () => {
  const registry = new HostMethodRegistry();
  const input = options({}, { registry });
  const dispatcher = new HostRpc(input);
  expect(dispatcher.capabilities()).toEqual({});
  const remove = backgroundTasksPlugin.apply(input, registry);
  expect(dispatcher.capabilities()).toEqual({ "tasks.readBackgroundOutput": 1, "tasks.stopBackground": 1 });
  expect(() => createHostRpc(input)).toThrow("Duplicate");
  expect(Object.keys(dispatcher.capabilities())).toHaveLength(2);
  expect(() => registry.add("auth.local",1,vi.fn())).toThrow("Invalid");
  expect(() => registry.register({ method:"sessions.list", capability:"sessions.list", version:1,
    callers:["device"], policy:{...HOST_METHOD_SPECS["sessions.list"]}, parse:()=>({}),handle:async()=>[] })).toThrow("policy");
  await expect(registry.resolve("tasks.stopBackground")({}, {...caller,deviceId:""})).rejects.toMatchObject({kind:"UNAUTHENTICATED"});
  remove();
  expect(dispatcher.capabilities()).toEqual({});
  const rpc = createHostRpc(options({}, { registry, desk:{}, artifacts:{}, hand:{}, resolveArtifact:vi.fn() }));
  expect(Object.keys(rpc.capabilities())).toHaveLength(50);
  const core = [
    "host.describe", "host.observe", "host.unobserve", "approvals.list", "approvals.decide",
    ...["archiveMany","browse","create","describeContextPanel","fork","getPreview","interruptSubagent",
      "list","listContextEntries","listContextPaths","listSideChats","observe","openSideChat","output",
      "page","panel","readContextEntry","revokeGrant","setWorkspace","subagentRecordPath","tool","unobserve","update"].map(x => "sessions."+x),
    ...["command","lookup","readBackgroundOutput","stopBackground","submit"].map(x => "tasks."+x),
    ...["abort","begin","finish","status","write"].map(x => "uploads."+x),
  ];
  const extras = {
    hand:["hand.call","hand.cancel","hand.evaluate","hand.result","hand.tools"],
    artifacts:["artifacts.describe","artifacts.read","files.reference"],
    resolveArtifact:["artifacts.resolvePath"], desk:["desk.pending","desk.reply","files.place"],
  };
  expect(Object.keys(rpc.capabilities()).sort()).toEqual([...core,...Object.values(extras).flat()].sort());
  rpc.dispose();
  expect(dispatcher.capabilities()).toEqual({});
  for (const [key, names] of Object.entries(extras)) {
    const partial = createHostRpc(options({}, { [key]: vi.fn() }));
    expect(Object.keys(partial.capabilities()).sort()).toEqual([...core,...names].sort());
    partial.dispose();
  }
});

it("withdraws domain registrations when the Cordis profile goes away before the dispatcher", async () => {
  const root = await createCordisRoot();
  const registry = new HostMethodRegistry();
  await root.mount("host-application", ({context}) => registry.bindProfile(context!));
  const rpc = createHostRpc(options({}, {registry}));
  expect(rpc.capabilities()["sessions.listSideChats"]).toBe(1);
  await root.dispose();
  expect(rpc.capabilities()).toEqual({});
  // The old dispatcher's cleanup cannot remove registrations from a new profile.
  const stop = backgroundTasksPlugin.apply(options({}), registry);
  rpc.dispose();
  expect(registry.capabilities()["tasks.stopBackground"]).toBe(1);
  stop();
});

it("resolves capability in the target Cordis composition, holds its lease, and fails closed without one", async () => {
  const enabled = await createCordisRoot(), disabled = await createCordisRoot();
  const release = vi.fn(), stopBackgroundTask = vi.fn(async () => ({ok:true}));
  await enabled.mount("background", ({context}) => { context!.provide?.("tools.background-tasks", { registrations: [] }); });
  try {
    const rpc = createHostRpc(options({stopBackgroundTask}, { acquireSession: async (id: string) => {
      const root = id === "a" ? enabled : disabled;
      return { getService: (key: string) => root.getService(key), release };
    }}));
    const stop = (sessionId: string) => rpc.dispatch("tasks.stopBackground", {sessionId,taskId:"t"},caller);
    expect(await stop("a")).toEqual({ok:true});
    await expect(stop("b")).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
    expect(stopBackgroundTask).toHaveBeenCalledExactlyOnceWith("a","t");
    expect(release).toHaveBeenCalledTimes(2);
    await expect(createHostRpc(options({})).dispatch("sessions.page",{sessionId:"a"},caller)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
    rpc.dispose();
  } finally { await enabled.dispose(); await disabled.dispose(); }
});

it("requires workspace authority even for an exact configured path", async () => {
  const createMainSession = vi.fn(), reference = vi.fn(), take = vi.fn();
  const rpc = fixtureRpc(options({createMainSession,inspectSession:async()=>({workspaceRoot:"/example", space:{}})},
    {workspace:undefined,artifacts:{reference},desk:{},uploads:{take}}));
  await expect(rpc.dispatch("sessions.create",{workspaceId:"main"},caller)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
  await expect(rpc.dispatch("files.reference",{sessionId:"s",path:"doc"},caller)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
  await expect(rpc.dispatch("files.place",{sessionId:"s",uploadId:"u",name:"doc"},caller)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
  for (const action of [createMainSession, reference, take]) expect(action).not.toHaveBeenCalled();
});

it("never substitutes grouped title matches for unavailable full-text search", async () => {
  const rows = Array.from({length:12}, (_,i) => ({sessionId:"s"+i, workspaceRoot:"w",
    updatedAt:new Date(2026000000000-i).toISOString(),metadata:{title:"hello"}}));
  const rpc = createHostRpc(options({listSessions:async()=>rows}));
  const search = (limit:number) => rpc.dispatch("sessions.browse",{search:"hello",limit},caller);
  await expect(search(10)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
  rows.splice(3);
  rows[1]!.workspaceRoot = "v";
  await expect(search(1)).rejects.toMatchObject({kind:"MISSING_CAPABILITY"});
  rpc.dispose();
});

it("applies each named session and decision union, and bounds requested windows", async () => {
  const readSessionObservation = vi.fn(), decide = vi.fn(), getSessionPage = vi.fn(async () => ({items:["match"]}));
  const rpc = fixtureRpc(options({readSessionObservation}, { approvals:{decide},contextHistory:{getSessionPage} }));
  const filter = { search:"query",limit:3,pinned:false,after:"p" };
  expect(await rpc.dispatch("sessions.browse",filter,caller)).toEqual({items:["match"]});
  expect(getSessionPage).toHaveBeenCalledWith(filter);
  const session = {sessionId:"s"};
  await rpc.dispatch("sessions.page",{...session,afterSeq:-1,includeToolDetails:true,maxWindowBytes:900000,maxWindowEvents:7},caller);
  expect(readSessionObservation).toHaveBeenCalledWith({...session,afterSeq:-1,includeToolDetails:true,maxWindowBytes:262144,maxWindowEvents:7});
  await rpc.dispatch("sessions.page",{...session,beforeSeq:2,maxWindowEvents:500,maxWindowBytes:700},caller);
  expect(readSessionObservation).toHaveBeenLastCalledWith({...session,beforeSeq:2,maxWindowEvents:100,maxWindowBytes:700});
  for (const input of [{afterSeq:-2},{includeToolDetails:1},{maxWindowEvents:0},{maxWindowBytes:2.5}])
    await expect(rpc.dispatch("sessions.page",{...session,...input},caller)).rejects.toBeInstanceOf(HostRequestError);
  for (const patch of [{title:"x"},{permissionMode:"default"},{mode:["chat"]},{}])
    await expect(rpc.dispatch("sessions.update",{...session,patch:{...patch,expectedRevision:1}},caller)).rejects.toBeInstanceOf(HostRequestError);
  const approve = (input: object) => rpc.dispatch("approvals.decide",{...session,requestId:"r",...input},caller);
  for (const input of [{kind:"session"},{kind:"session",reason:"x",suggestionId:"a"},{kind:"deny",suggestionId:"a"},{kind:"once",reason:"x"}])
    await expect(approve(input)).rejects.toBeInstanceOf(HostRequestError);
  expect(decide).not.toHaveBeenCalled();
  await approve({kind:"session",suggestionId:"id"});
  expect(decide).toHaveBeenCalledExactlyOnceWith("s","r","session","id",undefined);
});

it("archives distinct sessions, changes workspaces, previews and opens and lists a parent's side chats", async () => {
  const updateSessionWorkspace = vi.fn(), updateSessionMetadata = vi.fn(async (id:string) => { if (id==="bad") throw Error(); });
  const rpc = fixtureRpc(options({
    inspectSession:async()=>({sessionId:"s",workspaceRoot:"/old"}), updateSessionMetadata, updateSessionWorkspace,
    readSessionProjectionValue:async()=>undefined, openSideChat:async(parent:string,id:string)=>({
      snapshot:{sessionId:id},inheritedTurnCount:parent==="s"?3:0,runningTurnExcluded:true}),
    readSessionProjection:async({sessionId}:{sessionId:string})=>({sessionId}),
    listSessions:async()=>["b","a","c","d"].map(sessionId=>({sessionId,createdAt:sessionId,metadata:{archived:sessionId==="c"},
      lineage:{origin:"side-chat",parentSessionId:sessionId==="d"?"other":"s"}})),
  }));
  const session = {sessionId:"s"}, parent = {parentSessionId:"s"};
  expect(await rpc.dispatch("sessions.archiveMany",{sessionIds:["s","bad","s"]},caller)).toEqual({ok:false,archivedSessionIds:["s"],failedSessionIds:["bad"]});
  expect(updateSessionMetadata).toHaveBeenCalledTimes(2);
  expect(await rpc.dispatch("sessions.setWorkspace",{...session,workspaceId:"main"},caller)).toEqual({ok:true});
  expect(updateSessionWorkspace).toHaveBeenCalledWith("s","/example");
  expect(await rpc.dispatch("sessions.getPreview",session,caller)).toEqual({...session,workspaceRoot:"/old",contextSnapshot:null});
  expect(await rpc.dispatch("sessions.openSideChat",parent,caller)).toMatchObject({session:{sessionId:expect.any(String)},inheritedTurnCount:3,runningTurnExcluded:true});
  expect(await rpc.dispatch("sessions.listSideChats",parent,caller)).toMatchObject([{id:"a",sideChatParentId:"s"},{id:"b"}]);
});

it.each([false,true])("hides hand sessions from side chats and panel reads (hand mounted: %s)", async mounted => {
  const sessionId = `hand_${"bcda".repeat(8)}`, similar = `${sessionId}x`;
  const inspectSession = vi.fn(async()=>({}));
  const rpc = fixtureRpc(options({
    inspectSession, listBackgroundTasks:()=>[],
    listSessions:async()=>[sessionId,similar].map(id=>({sessionId:id,metadata:{},createdAt:"today",
      lineage:{origin:"side-chat",parentSessionId:"s"}})),
  },mounted ? {hand:{isHandSession:(id:string)=>id===sessionId}} : {}));
  expect(await rpc.dispatch("sessions.listSideChats",{parentSessionId:"s"},caller)).toMatchObject([{id:similar}]);
  await expect(rpc.dispatch("sessions.panel",{sessionId,panel:"background-tasks"},caller)).rejects.toMatchObject({kind:"NOT_FOUND"});
  await expect(rpc.dispatch("sessions.subagentRecordPath",{sessionId,agentId:"a"},caller)).rejects.toMatchObject({kind:"NOT_FOUND"});
  expect(inspectSession).not.toHaveBeenCalled();
  expect(await rpc.dispatch("sessions.panel",{sessionId:similar,panel:"background-tasks"},caller)).toMatchObject({sessionId:similar});
});

it("looks up subagent records in the session tree and delegates interruptions and background jobs", async () => {
  const root = await mkdtemp(join(tmpdir(),"subagent-record-")), transcriptPath = join(root,"record");
  try {
    await writeFile(transcriptPath, "record");
    const rpc = fixtureRpc(options({
      inspectSession:async()=>({}), inspectSessionEventsAfter:async(_id:string,after:number)=>({lastSeq:1,events:after?[]:[
        {type:"subagent/spawned",data:{agentId:"a",callId:"c",kind:"local",description:"",createdAt:"today",transcriptPath}},
      ]}), interruptSubagent:async(s:string,a:string)=>({ok:true,message:s+a}),
      readBackgroundTaskOutput:async(s:string,t:string)=>s+t, stopBackgroundTask:async(_:string,t:string)=>({ok:t==="t"}),
    }));
    const sub = {sessionId:"s",agentId:"a"}, job = {sessionId:"s",taskId:"t"};
    expect(await rpc.dispatch("sessions.interruptSubagent",sub,caller)).toEqual({ok:true,message:"sa"});
    expect(await rpc.dispatch("sessions.subagentRecordPath",sub,caller)).toEqual({path:transcriptPath});
    await expect(rpc.dispatch("sessions.subagentRecordPath",{...sub,agentId:"b"},caller)).rejects.toMatchObject({kind:"NOT_FOUND"});
    expect(await rpc.dispatch("tasks.readBackgroundOutput",job,caller)).toBe("st");
    expect(await rpc.dispatch("tasks.stopBackground",job,caller)).toEqual({ok:true});
  } finally { await rm(root,{recursive:true,force:true}); }
});

it("binds all four context reads to versioned entries and checks UTF-8 byte offsets", async () => {
  const entry = { key:"system",bucket:"systemPrompt",title:"system",estimatedTokens:2,fullTextAvailable:true };
  const releaseContext = vi.fn();
  const projection = {identity:{logicalAgentScopeId:"main:s"},contextRevision:2,throughJournalSeq:3,instanceGeneration:"g",
    manifest:{entries:[entry]},status:{cycle:0,plugins:{"actspace.context.owners":["actspace.context-disclosure"]},paths:[
      {id:"doc",path:"README",owners:["ctx"],visibility:"active",readsInCycle:0,addedCycle:0},
    ]}};
  const rpc = fixtureRpc(options({
    readContextProjection:async()=>projection,sessionQuerySource:async()=>null,
    readSessionProjectionValue:async(_id:string,key:string)=>key==="contextEstimate"?{throughJournalSeq:3,entries:[entry],summaries:[],totalEstimatedTokens:2,buckets:{systemPrompt:2}}:undefined,
    readContextEntryText:async()=>"一二",
  }, {contextHistory:{releaseContext}}));
  const sessionId = "s";
  const view = await rpc.dispatch("sessions.describeContextPanel",{sessionId},caller) as {currentVersion:string;entriesPage:{revision:string}};
  const page = {sessionId,revision:view.entriesPage.revision};
  expect(await rpc.dispatch("sessions.listContextPaths",{sessionId,revision:view.currentVersion,visibility:"active"},caller)).toMatchObject({paths:[{id:"doc",path:"README"}],total:1});
  expect(await rpc.dispatch("sessions.listContextEntries",{...page,bucket:"systemPrompt"},caller)).toMatchObject({entries:[entry]});
  expect(await rpc.dispatch("sessions.readContextEntry",{...page,key:"system",offset:3},caller)).toMatchObject({text:"二"});
  await expect(rpc.dispatch("sessions.readContextEntry",{...page,key:"system",offset:1},caller)).rejects.toThrow("offset");
  projection.contextRevision++;
  await expect(rpc.dispatch("sessions.listContextPaths",{sessionId,revision:view.currentVersion,visibility:"active"},caller)).rejects.toThrow("stale");
  await expect(rpc.dispatch("sessions.listContextEntries",page,caller)).rejects.toThrow("stale");
  await rpc.dispatch("sessions.describeContextPanel",{sessionId,release:true,consumerId:"consumer"},caller);
  expect(releaseContext).toHaveBeenCalledWith("s","consumer");
});

it("does not scan old tasks on lookup, resubmission and continuation routing", async () => {
  let reads = 0;
  const rows: { taskId:string; submissionId:string; content:unknown; continuationOf?:string }[] =
    Array.from({length:20000},(_,i)=>({taskId:String(i),submissionId:String(i),content:"hello"}));
  const tasks = new Proxy(rows,{
    get(target,key) { if (/^\d+$/.test(String(key))) reads++; return Reflect.get(target,key); },
  });
  const snapshot = {sessionId:"s",revision:1,tasks,runs:[{state:"running",taskId:"19999"}]};
  const online = vi.fn(() => true);
  const desk = new HostDesk({online,publish(){}});
  const track = () => desk.track(snapshot as unknown as import("@actspace/shared/runtime-v2").TaskSnapshot);
  const rpc = fixtureRpc(options({taskCommand:async()=>({snapshot}),submitTask:async()=>({accepted:true})}));
  const lookup = {sessionId:"s",submissionId:"19999"};
  await rpc.dispatch("tasks.lookup",lookup,caller); track();
  reads = 0;
  for (let i=0;i<10;i++) {
    expect(await rpc.dispatch("tasks.lookup",lookup,caller)).toMatchObject({task:{taskId:"19999"}});
    expect(await rpc.dispatch("tasks.submit",{...lookup,content:"hello"},caller)).toMatchObject({accepted:true});
    track();
  }
  expect(reads).toBeLessThan(100);
  reads = 0;
  for (const id of ["a","b"]) {
    tasks.push({taskId:id,submissionId:id,content:{spaceReturn:{spaceId:"sp",deviceId:"device-"+id,context:{system:id}}}});
    if (id==="a") snapshot.runs.push({state:"running",taskId:id});
    snapshot.revision++; track();
    expect(desk.route("s")?.taskId).toBe("a");
  }
  tasks.push({taskId:"continue",submissionId:"wake",continuationOf:"a",content:"wake"});
  for (const taskId of ["continue","b"]) {
    snapshot.runs.push({state:"running",taskId});
    snapshot.revision++; track();
    const id = taskId==="continue" ? "a" : "b";
    expect(desk.turnContext("s")).toEqual({system:id});
    expect(desk.online("s")).toBe(true);
    expect(online).toHaveBeenLastCalledWith("device-"+id);
  }
  expect(reads).toBeLessThan(30);
  tasks.length = 0; snapshot.revision++;
  expect(await rpc.dispatch("tasks.lookup",lookup,caller)).toMatchObject({task:null});
});
