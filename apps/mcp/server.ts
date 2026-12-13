import { createInterface } from 'node:readline';
import { Worker } from 'node:worker_threads';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { readSettings } from '../../packages/data-manager/settings.ts';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { basename, join } from 'node:path';
import { validateRequest } from '../../packages/animation-engine/request.ts';
import { DEFAULTS, describePlan, planAnimation } from '../../packages/animation-engine/planner.ts';
import { searchCities } from '../../packages/geo-engine/city-search.ts';
import { THEME_SPECS } from '../../packages/theme-engine/registry.ts';
import { OUTPUT_DIR } from '../../packages/data-manager/paths.ts';
import { installNetworkGuard, setOffline } from '../../packages/data-manager/offline.ts';
import { errorPayload } from '../cli/exit-codes.ts';
import type { AnimationPlan, AnimationRequest } from '../../packages/animation-engine/types.ts';
import type { RenderProgress, RenderResult } from '../../packages/render-engine/render.ts';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const values = (...items: (string | number)[]) => ({ type: typeof items[0], enum: items });
const str = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength });
const textCity = { ...str(200), description: 'City in Arabic or English. Add country to disambiguate, or use latitude,longitude.' };
const bool = { type: 'boolean' };
const numeric = (minimum: number, maximum: number, type = 'number') => ({ type, minimum, maximum });
const route = { from: textCity, to: textCity,
  fromLabel: {...str(50),description:'Custom label for the starting pin, e.g. on an airport coordinate.'},
  toLabel: {...str(50),description:'Custom label for the arrival pin, e.g. on an airport coordinate.'}, via: { type: 'array', items: textCity, maxItems: 8 },
  theme: values('realistic', 'maps', 'vox'), duration: numeric(2, 60), aspectRatio: values('9:16', '16:9', '1:1', '4:5'),
  resolution: values('720p', '1080p', '1440p', '4k'), fps: values(24, 30, 60), language: values('ar', 'en', 'bilingual'),
  numerals: values('arab', 'latn'), routeType: values('flight', 'straight', 'waypoints', 'driving', 'walking'),
  quality: values('draft', 'standard', 'high', 'cinematic'), cameraStyle: values('auto', 'calm', 'dynamic', 'dramatic'),
  labels: values('all', 'endpoints', 'none'), showDistance: bool, soundDesign: bool, attribution: bool, terrain: bool, clouds: bool, motionBlur: numeric(0, 1),
  travelIcon: values('auto', 'plane', 'car', 'walker', 'none'), safeZone: values('social', 'tiktok', 'reels', 'shorts', 'youtube', 'none'),
  routeColor: str(7), branding: str(60), background: values('map', 'transparent'),
};
const render = { ...route, format: values('mp4','prores','webm','png-sequence','still'),
  stillFrame: numeric(0, 3600, 'integer'), concurrency: numeric(1, 16, 'integer'), encoder: values('auto','x264','nvenc') };
type Property = { enum?: (string | number)[]; type?: string; minLength?: number; maxLength?: number;
  minimum?: number; maximum?: number; maxItems?: number; items?: Property };
function tool(name: string, description: string, properties: Record<string, Property>, required: string[] = [], write = false) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: !write, destructiveHint: false, openWorldHint: false } };
}
const tools = [
  tool('map_capabilities','List local map themes, defaults, and installed data packs. All tools run offline.',{}),
  tool('map_search_cities','Find city names and coordinates in the offline gazetteer.',{query:textCity, limit:numeric(1,20,'integer')},['query']),
  tool('map_plan','Check a route and see distance, format, camera summary, and warnings. This does not render.',route,['from','to']),
  tool('map_render','Start an offline render; returns a job ID immediately. Poll map_job at a reasonable interval for the verified output and sidecar. Render one at a time.',render,['from','to'],true),
  tool('map_job','Get progress or the finished output path for a job started in this MCP session.',{jobId:str(100)},['jobId']),
  tool('map_cancel','Cancel a render in this MCP session. Does not touch exports from other clients.',{jobId:str(100)},['jobId'],true),
];
const own = (o: object,k: string) => Object.hasOwn(o,k);
const obj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
function valid(v: unknown, p: Property): boolean {
  if (p.enum) return p.enum.some(x=>x===v);
  if (p.type === 'string') return typeof v === 'string' && v.trim().length >= (p.minLength ?? 0) && v.length <= (p.maxLength ?? Infinity);
  if (p.type === 'boolean') return typeof v === 'boolean';
  if (p.type === 'array') return Array.isArray(v) && v.length <= (p.maxItems ?? Infinity) && v.every(x=>valid(x,p.items!));
  return typeof v === 'number' && Number.isFinite(v) && v >= (p.minimum ?? -Infinity) && v <= (p.maximum ?? Infinity) && (p.type !== 'integer' || Number.isInteger(v));
}
export function parseArgs(name: string, raw: unknown) {
  const def=tools.find(x=>x.name===name);
  if (!def) throw new RpcError(-32602,'Unknown tool');
  if (!obj(raw)) throw inputError('Arguments must be an object.');
  const {properties,required}=def.inputSchema;
  for(const k of required) if(!own(raw,k)) throw inputError('Missing '+k+'.');
  for(const [k,v] of Object.entries(raw)){
    if (!own(properties,k)) throw inputError('Unsupported field: '+k);
    if (!valid(v,properties[k])) throw inputError('Invalid value for '+k+'.');
  }
  return raw;
}
const inputError=(message:string)=>Object.assign(new Error(message),{code:'INVALID_ARGUMENT'});
export function request(args: Record<string, unknown>, forRender = false, saved=readSettings().defaults): AnimationRequest {
  const {fromLabel: _fromLabel,toLabel: _toLabel,...engineArgs}=args;
  // CLI uses shared saved defaults under explicit parameters. Output remains MCP-owned.
  const {output: _output,...defaults}=saved??{};
  const v=validateRequest({...defaults,...engineArgs});
  if(!v.ok) throw Object.assign(inputError(v.problems.join('; ')),{problems:v.problems});
  if(forRender && v.request.background==='transparent' && (v.request.format ?? 'mp4')==='mp4') throw inputError('Use WebM, ProRes, PNG sequence, or still for transparency.');
  return v.request;
}

type EndpointLabels = {fromLabel?:string;toLabel?:string};

/** Keep the route, camera, label anchors and planner ID intact. Preserve the
 * display overrides in createdFrom so the shared sidecar records them. */
export function nameEndpoints(plan:AnimationPlan, names:EndpointLabels): AnimationPlan {
  const fromLabel=names.fromLabel?.trim(), toLabel=names.toLabel?.trim();
  if(!fromLabel && !toLabel)return plan;
  const createdFrom: AnimationRequest & EndpointLabels = {
    ...plan.createdFrom, ...(fromLabel ? {fromLabel} : {}), ...(toLabel ? {toLabel} : {}),
  };
  const labels=plan.labels.map(label=>{
    const title=label.kind==='origin'?fromLabel:label.kind==='destination'?toLabel:undefined;
    if(!title)return label;
    return plan.language==='en' ? {...label,textEn:title} : {...label,textAr:title};
  });
  return {...plan,labels,createdFrom};
}
export function renderSettings(req:AnimationRequest){
  return {format:req.format??DEFAULTS.format,quality:req.quality??DEFAULTS.quality,
    encoder:req.encoder??'auto' as const,concurrency:req.concurrency,stillFrame:req.stillFrame};
}

type Job = { id:string; status:'planning'|'rendering'|'cancelling'|'done'|'failed'|'cancelled'; controller:AbortController;
  progress?:RenderProgress; result?:RenderResult; error?:ReturnType<typeof errorPayload> };
type JobContext = {
  signal:AbortSignal; markRendering:()=>void; onProgress:(p:RenderProgress)=>void;
};
const snapshot=({controller,...j}:Job)=>j;

/** A single active render per stdio process. Cancellation owns the slot until
 * the shared renderer has actually unwound. The request loop never waits. */
export function createRenderJobs() {
  const jobs=new Map<string,Job>();
  let active:Job|undefined;
  let current:Promise<void>|undefined;
  const get=(id:string)=>{
    const job=jobs.get(id);
    if(!job)throw Object.assign(new Error('Job not found in this session.'),{code:'JOB_NOT_FOUND'});
    return job;
  };
  const abort=(job:Job)=>{
    if(job===active){job.status='cancelling';job.controller.abort();}
    return snapshot(job);
  };
  return {
    start(allocate:()=>{id:string;run:(ctx:JobContext)=>Promise<RenderResult>}){
      if(active) throw Object.assign(new Error('A render is already active: '+active.id),{code:'BUSY'});
      const {id,run}=allocate();
      const job:Job={id,status:'planning',controller:new AbortController()};
      if(jobs.size>=32)jobs.delete(jobs.keys().next().value!);
      jobs.set(id,job);
      active=job;
      current=(async()=>{
        await yieldToLoop();
        const signal=job.controller.signal;
        try{
          signal.throwIfAborted();
          const value=await run({
            signal,
            markRendering:()=>{if(!signal.aborted)job.status='rendering';},
            onProgress:p=>{if(!signal.aborted)job.progress=p;},
          });
          signal.throwIfAborted();
          job.result=value;
          job.status='done';
        }catch(e){
          job.status=signal.aborted?'cancelled':'failed';
          if(!signal.aborted){
            job.error=errorPayload(e);
            const remote=e as {formattedCandidates?:string[]};
            if(remote?.formattedCandidates)job.error.candidates=remote.formattedCandidates;
          }
        }finally{active=undefined;}
      })();
      return snapshot(job);
    },
    status:(id:string)=>snapshot(get(id)),
    cancel:(id:string)=>abort(get(id)),
    stop(){if(active)abort(active);return current;},
  };
}

const jobs=createRenderJobs();
const outputBase=join(OUTPUT_DIR,'mcp');
const extensions = { mp4:'.mp4', prores:'.mov', webm:'.webm', still:'.png', 'png-sequence':'' } as const;
export async function renderMcpJob(req:AnimationRequest,directory:string,names:EndpointLabels,ctx:JobContext) {
  setOffline(true);
  installNetworkGuard();
  const plan=nameEndpoints(await planAnimation(req),names);
  ctx.signal.throwIfAborted();
  const options=renderSettings(req);
  const {renderPlan}=await import('../../packages/render-engine/render.ts');
  ctx.signal.throwIfAborted();
  ctx.markRendering();
  return renderPlan({plan,...options,output:join(directory,'map'+extensions[options.format]),
    signal:ctx.signal,onProgress:ctx.onProgress});
}

type WorkerMessage =
  | {type:'rendering'}
  | {type:'progress';value:RenderProgress}
  | {type:'done';value:RenderResult}
  | {type:'error';value:ReturnType<typeof errorPayload>};

/** Run CPU-heavy planning and lazy renderer initialization outside the RPC loop. */
function execute(req:AnimationRequest,directory:string,names:EndpointLabels,ctx:JobContext):Promise<RenderResult>{
  ctx.signal.throwIfAborted();
  const worker = new Worker(new URL('../../bin/map-animation-render-worker.mjs',import.meta.url), {
    workerData:{req,directory,names}, execArgv:[], stdout:true, stderr:true,
  });
  worker.stdout.pipe(process.stderr,{end:false});
  worker.stderr.pipe(process.stderr,{end:false});
  const cancel=()=>worker.postMessage('cancel');
  ctx.signal.addEventListener('abort',cancel,{once:true});
  return new Promise((resolve,reject)=>{
    let result:RenderResult|undefined;
    let failure:unknown;
    worker.on('message',(message:WorkerMessage)=>{
      if(message.type==='rendering')ctx.markRendering();
      if(message.type==='progress')ctx.onProgress(message.value);
      if(message.type==='done')result=message.value;
      if(message.type==='error'){
        const {candidates:formattedCandidates,...error}=message.value;
        failure=Object.assign(new Error(error.message),error,{formattedCandidates});
      }
    });
    worker.once('error',error=>{failure=error;});
    worker.once('exit',code=>{
      ctx.signal.removeEventListener('abort',cancel);
      if(code===0 && result && !failure)resolve(result);
      else reject(failure ?? new Error('Map render worker exited without a result ('+code+').'));
    });
  });
}
async function call(name:string,a:Record<string,unknown>):Promise<Record<string,unknown>>{
  switch(name){
    case 'map_capabilities': {
      const {packStatus}=await import('../../packages/data-manager/manifest.ts');
      return {offline:true,defaults:{...DEFAULTS,motionBlur:1,encoder:'auto'},outputDirectory:outputBase,themes:Object.values(THEME_SPECS).map(t=>({id:t.id,name:t.name,nameAr:t.nameAr,description:t.description})),
        packs:(await packStatus()).map(p=>({id:p.pack.id,installed:p.installed,problems:p.problems}))};
    }
    case 'map_search_cities': return { results:searchCities((a.query as string).trim(),(a.limit as number | undefined)??8).map(c=>({name:c.displayEn,nameAr:c.displayAr,country:c.countryEn,region:c.admin1,lat:c.lat,lon:c.lon})) };
    case 'map_plan': return {plan:describePlan(nameEndpoints(await planAnimation(request(a)),a as EndpointLabels))};

    case 'map_render': {
      const req=request(a,true);
      return jobs.start(()=>{
        mkdirSync(outputBase,{recursive:true});
        const dir=mkdtempSync(join(outputBase,'render-'));
        return {id:basename(dir),run:ctx=>execute(req,dir,a as EndpointLabels,ctx)};
      });
    }
    case 'map_job': return jobs.status(a.jobId as string);
    case 'map_cancel': return jobs.cancel(a.jobId as string);
    default: throw new RpcError(-32602,'Unknown tool');
  }
}
class RpcError extends Error { constructor(public code:number,message:string){super(message);} }
const send=(message:object)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
function result(value:Record<string,unknown>,isError=false){
  return { content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value,...(isError ? {isError:true}: {}) };
}
export function start() {
  setOffline(true);
  installNetworkGuard();
  const stdin=createInterface({input:process.stdin,crlfDelay:Infinity});
  let connected=false;
  let ended=false;
  async function receive(line:string) {
    if(ended || line.trim()==='') return;
    if(line.length>128000){send({id:null,error:{code:-32600,message:'Message too large'}});return;}
    let m:unknown;
    try{m=JSON.parse(line);}catch{send({id:null,error:{code:-32700,message:'Parse error'}});return;}
    if(!obj(m)||m.jsonrpc!=='2.0'||typeof m.method!=='string'){
      send({id:null,error:{code:-32600,message:'Invalid Request'}});return;
    }
    if(!own(m,'id')) return; // MCP notifications, including notifications/initialized, need no reply.
    const id=m.id;
    if(typeof id!=='string' && !(typeof id==='number'&&Number.isInteger(id))){
      send({id:null,error:{code:-32600,message:'Invalid request ID'}});return;
    }
    try{
      let response:object;
      if(m.method==='initialize'){
        if(connected) throw new RpcError(-32600,'Already initialized');
        if(!obj(m.params)||typeof m.params.protocolVersion!=='string') throw new RpcError(-32602,'Missing protocolVersion');
        connected=true;
        response={protocolVersion:versions.includes(m.params.protocolVersion)?m.params.protocolVersion:versions[0],
          capabilities:{tools:{listChanged:false}},serverInfo:{name:'map-animation',version:'1.0.0'},
          instructions:'Use map_search_cities to resolve ambiguity, map_plan to verify the route, and map_render + map_job to create and locate the final local file.'};
      }else if(m.method==='ping'){response={};}
      else if(!connected){throw new RpcError(-32002,'Initialize first');}
      else if(m.method==='tools/list'){response={tools};}
      else if(m.method==='tools/call'){
        if(!obj(m.params)||typeof m.params.name!=='string')throw new RpcError(-32602,'Missing tool name');
        try{response=result(await call(m.params.name,parseArgs(m.params.name,m.params.arguments??{})));}
        catch(e){if(e instanceof RpcError)throw e;response=result({error:errorPayload(e)},true);}
      }else throw new RpcError(-32601,'Method not found');
      if(!ended)send({id,result:response});
    }catch(e){if(!ended)send({id,error:{code:e instanceof RpcError?e.code:-32603,message:e instanceof RpcError?e.message:'Internal error'}});}
  }
  stdin.on('line',line=>void receive(line));
  const stop=()=>{
    if(ended)return;
    ended=true;
    stdin.close();
    process.stdin.pause();
    void jobs.stop()?.catch(()=>{});
  };
  stdin.once('close',stop);
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
}
