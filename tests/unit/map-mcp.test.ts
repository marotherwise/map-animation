import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createRenderJobs, nameEndpoints, parseArgs, renderSettings, request } from '../../apps/mcp/server.ts';
import { DEFAULTS, describePlan, planAnimation } from '../../packages/animation-engine/planner.ts';
import type { RenderResult } from '../../packages/render-engine/render.ts';

const route={from:'Jeddah',to:'Istanbul',theme:'realistic'};
const fixture:RenderResult={output:'fixture.mp4',format:'mp4',encoder:null,frames:360,renderSec:1,
  fpsAverage:360,probe:null,gpu:null,dataRequests:0,missingTiles:0,sidecar:null};

describe('Map Animation MCP render parity',()=>{
  it('matches the actual offline CLI plan and shared website defaults',async()=>{
    const fromMcp=request(parseArgs('map_render',route),true,{});
    const plan=await planAnimation(fromMcp);
    const cli=JSON.parse(execFileSync(process.execPath,['bin/map-animation.mjs','plan','Jeddah','Istanbul','--theme','realistic','--offline','--json'],{
      encoding:'utf8',env:{...process.env,MAP_ANIMATION_USERDATA:join(tmpdir(),'map-mcp-test-'+randomUUID())},
    }));
    expect(describePlan(plan)).toEqual(cli.plan);
    expect([plan.width,plan.height,plan.fps,plan.durationInFrames]).toEqual([1080,1920,DEFAULTS.fps,360]);
    expect(renderSettings(fromMcp)).toMatchObject({format:'mp4',encoder:'auto',quality:'high'});
    const explicit=await planAnimation({...fromMcp,motionBlur:1});
    expect(explicit.effects.motionBlur).toEqual(plan.effects.motionBlur);
  },15000);
  it('applies saved defaults below caller overrides, and passes approved render knobs through',()=>{
    const a=parseArgs('map_render',{...route,format:'still',stillFrame:42,concurrency:3,encoder:'x264'});
    const req=request(a,true,{fps:30,quality:'draft',concurrency:8,output:'outside.mp4'});
    expect(req).toMatchObject({fps:30});
    expect(req.output).toBeUndefined();
    expect(renderSettings(req)).toEqual({format:'still',quality:'draft',encoder:'x264',concurrency:3,stillFrame:42});
    for(const extra of [{output:'outside.mp4'},{concurrency:17},{fps:'60'},{extra:true}]) {
      expect(()=>parseArgs('map_render',{...route,...extra})).toThrow();
    }
  });
  it('changes only endpoint label text and records the override without changing the plan ID',async()=>{
    const original=await planAnimation(request(route,false,{}));
    const before=structuredClone(original);
    const named=nameEndpoints(original,{fromLabel:'Airport A',toLabel:'Airport B'});
    expect(original).toEqual(before);
    expect(named.id).toBe(original.id);
    expect(named.createdFrom).toMatchObject({fromLabel:'Airport A',toLabel:'Airport B'});
    for(const key of ['camera','phases','effects','route','places','style'] as const)expect(named[key]).toBe(original[key]);
    expect(named.labels.find(l=>l.kind==='destination')).toEqual({...original.labels.find(l=>l.kind==='destination'),textAr:'Airport B'});
  });
});
describe('Map Animation MCP render jobs',()=>{
  it('reports progress, rejects a second job, and keeps the slot until AbortSignal cleanup completes',async()=>{
    const jobs=createRenderJobs();
    let release:()=>void=()=>{};
    const finish=new Promise<void>(r=>{release=r;});
    let signal:AbortSignal|undefined;
    const first=jobs.start(()=>({id:'first',async run(ctx){signal=ctx.signal;ctx.markRendering();ctx.onProgress({stage:'rendering',framesRendered:5,totalFrames:360,fps:12,etaSec:30});await finish;return fixture;}}));
    expect(first.status).toBe('planning');
    await tick();
    expect(jobs.status('first')).toMatchObject({status:'rendering',progress:{framesRendered:5}});
    expect(()=>jobs.start(()=>({id:'other',run:async()=>fixture}))).toThrow(/already active/);
    expect(jobs.cancel('first').status).toBe('cancelling');
    expect(signal?.aborted).toBe(true);
    expect(()=>jobs.start(()=>({id:'other',run:async()=>fixture}))).toThrow(/already active/);
    release();await tick();
    expect(jobs.status('first')).toMatchObject({status:'cancelled'});
    expect(jobs.status('first').result).toBeUndefined();
    jobs.start(()=>({id:'other',run:async()=>fixture}));
    await tick();
    expect(jobs.status('other')).toMatchObject({status:'done',result:fixture});
  });
});
