'use strict';

const physics = require('../../shared/physics');
const { PHYS_CONST } = require('../../shared/constants');
const { getQuickJS } = require('quickjs-emscripten');

// These helpers run inside the guest. The two host calls take only numbers
// and operate on the worker's own immutable map geometry.
const helpers = [physics.normalizeAngle, physics.stepBullet, physics.resolveCircleRects, physics.pointHitsWall].map(String).join('\n');
async function engine() { return getQuickJS(); }

function sandbox(Q, revision, mapKey) {
  const map = physics.buildWallRects(mapKey), blocked = physics.buildCellGraph(mapKey);
  const rt = Q.newRuntime();
  rt.setMemoryLimit(8 * 1024 * 1024);
  rt.setMaxStackSize(384 * 1024);
  let deadline = performance.now() + 200, calls = 0;
  rt.setInterruptHandler(()=>performance.now() > deadline);
  const ctx = rt.newContext();
  function geometry(name, count, fn) {
    const handle=ctx.newFunction(name,(...args)=>{
      if (++calls>100 || performance.now()>deadline || args.length!==count) throw Error('地图查询超出预算');
      const values=args.map(h=>ctx.typeof(h)==='number' ? ctx.getNumber(h) : NaN);
      if (!values.every(Number.isFinite)) throw Error('地图查询参数必须为有限数值');
      return ctx.newString(JSON.stringify(fn(...values)));
    });
    ctx.setProp(ctx.global,name,handle);handle.dispose();
  }
  let step;
  function dispose() {
    if (step?.alive) step.dispose();
    ctx.dispose();rt.dispose();
  }
  try {
    geometry('__ray',5,(x,y,a,d,b)=>physics.traceRay(map.rects,x,y,a,Math.min(25,Math.max(0,d)),Math.min(4,Math.max(0,b))));
    geometry('__way',4,(x,y,tx,ty)=>physics.bfsNextCell(blocked,map.cells,x,y,tx,ty));
    const run = (src,file)=>ctx.unwrapResult(ctx.evalCode(src,file,{type:'global'}));
    run('const PHYS_CONST='+JSON.stringify(PHYS_CONST)+';\n'+helpers,'physics.js').dispose();
    run(revision.source,'ai.js').dispose();
    step=run(`((profile) => {
      if (typeof decide !== 'function') throw Error('需要定义 function decide(state, profile)');
      const parse = JSON.parse, stringify = JSON.stringify, finite = Number.isFinite;
      const traceRay = (x,y,a,d=15,b=2)=>parse(__ray(x,y,a,d,b));
      const nextWaypoint = (x,y,tx,ty)=>parse(__way(x,y,tx,ty));
      return raw => {
        const state=parse(raw);
        state.traceRay=traceRay; state.nextWaypoint=nextWaypoint;
        const command=decide(state,profile);
        if (!command || !finite(command.move) || !finite(command.turn) || typeof command.fire !== 'boolean')
          throw Error('decide 需要返回有限数值 move、turn 和布尔值 fire');
        return stringify([command.move,command.turn,command.fire]);
      };
    })((JSON.parse(${JSON.stringify(JSON.stringify(revision.params))})))`,'controller.js');
    return {
      dispose,
      decide(state) {
        const input=ctx.newString(JSON.stringify(state));
        try {
          calls=0;deadline=performance.now()+35;
          const result=ctx.unwrapResult(ctx.callFunction(step,ctx.undefined,input));
          const json=result.consume(h=>ctx.getString(h));
          if (json.length>128) throw Error('控制指令过长');
          const [move,turn,fire]=JSON.parse(json);
          if (!Number.isFinite(move)||!Number.isFinite(turn)||typeof fire!=='boolean') throw Error('控制指令无效');
          return {move:Math.max(-1,Math.min(1,move)),turn:Math.max(-1,Math.min(1,turn)),fire};
        } finally { input.dispose(); }
      }
    };
  } catch(error) { dispose(); throw error; }
}
function diagnostic(e) {
  const lines = String(e.stack || '').split('\n').filter(s=>/ai\.js:\d/.test(s)).slice(0,3);
  return [String(e.message || e).slice(0,300),...lines].join('\n').slice(0,650);
}
module.exports={engine,sandbox,diagnostic};
