#!/usr/bin/env node
"use strict";

// Multi-timeframe LCR validation: 1h setup confirmation, 5m execution.
// Read-only public Binance Spot data. No order placement.

const fs = require("node:fs");
const path = require("node:path");
const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
const LTF_INTERVAL = "5m";
const HTF_INTERVALS = ["4h", "1h"];
const LTF_LIMIT = 20000;
const HTF_WARMUP_HOURS = 48;
const PAGE_LIMIT = 1000;
const FEE_BPS_PER_SIDE = 5;
const SLIPPAGE_BPS_PER_SIDE = 2;
const ENTRY_WAIT_SCENARIOS = [10, 24];
const OUT = path.resolve(process.cwd(), "reports", "lcr-mtf-5m-report.json");

function loadEngine() {
  const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
  const start = html.indexOf("function buildLcrSnapshot(");
  const end = html.indexOf("function runLcrBacktest()", start);
  if (start < 0 || end <= start) throw new Error("Production LCR snapshot function not found");
  return new Function(html.slice(start, end) + "; return {buildLcrSnapshot,summarizeLcrTrades};")();
}

async function fetchCandles(symbol, interval, limit) {
  const endpoint = "https://data-api.binance.vision/api/v3/klines";
  const now = Date.now();
  const intervalMs = interval === "4h" ? 14400000 : interval === "1h" ? 3600000 : 300000;
  let rows = [];
  let cursor = now - limit * intervalMs;
  while (rows.length < limit) {
    const pageLimit = Math.min(PAGE_LIMIT, limit - rows.length);
    const url = new URL(endpoint);
    url.search = new URLSearchParams({symbol, interval, limit:String(pageLimit), startTime:String(cursor)});
    let response;
    for (let attempt=1; attempt<=3; attempt++) {
      try {
        response = await fetch(url);
        if (response.ok) break;
        if (attempt===3) throw new Error("Binance HTTP "+response.status);
      } catch (e) {
        if (attempt===3) throw e;
        await new Promise(resolve=>setTimeout(resolve,attempt*1000));
      }
    }
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error("Unexpected kline response");
    if (!page.length) break;
    rows = rows.concat(page);
    const lastOpen = Number(page[page.length-1][0]);
    if (!Number.isFinite(lastOpen) || lastOpen < cursor) throw new Error("Invalid pagination cursor");
    cursor = lastOpen + intervalMs;
    if (page.length < pageLimit) break;
  }
  rows = rows.slice(-limit).filter(r=>Number(r[6])<now).map(r=>({
    t:Number(r[0]),o:Number(r[1]),h:Number(r[2]),l:Number(r[3]),c:Number(r[4]),volume:Number(r[5]),closed:true
  }));
  const seen=new Set();let duplicates=0,invalidOhlc=0,gaps=0;
  for(let i=0;i<rows.length;i++){
    const c=rows[i];
    if(seen.has(c.t))duplicates++;
    seen.add(c.t);
    if(![c.o,c.h,c.l,c.c,c.volume].every(Number.isFinite)||c.h<Math.max(c.o,c.c,c.l)||c.l>Math.min(c.o,c.c,c.h))invalidOhlc++;
    if(i&&c.t-rows[i-1].t!==intervalMs)gaps++;
  }
  return {candles:rows,quality:{closedCandles:rows.length,duplicates,invalidOhlc,gaps,from:rows[0]?.t??null,to:rows.at(-1)?.t??null}};
}

function planFromSnapshot(a,snap){
  const entry=(snap.zone.lo+snap.zone.hi)/2;
  const sweep=a[snap.sw.i];
  if(!sweep)return null;
  const buffer=Math.max(snap.atr*.1,Math.abs(entry)*.0001);
  const stop=snap.dir==="bull"?Math.min(snap.zone.lo,sweep.l)-buffer:Math.max(snap.zone.hi,sweep.h)+buffer;
  if((snap.dir==="bull"&&stop>=entry)||(snap.dir==="bear"&&stop<=entry))return null;
  const candidates=(snap.dir==="bull"?snap.highs.filter(p=>p.p>entry):snap.lows.filter(p=>p.p<entry)).map(p=>p.p);
  const pool=snap.dir==="bull"?(snap.eqh&&snap.eqh.level>entry?snap.eqh.level:null):(snap.eql&&snap.eql.level<entry?snap.eql.level:null);
  if(pool!==null)candidates.push(pool);
  const target=snap.dir==="bull"?(candidates.length?Math.min(...candidates):null):(candidates.length?Math.max(...candidates):null);
  if(!Number.isFinite(target))return null;
  const risk=Math.abs(entry-stop),reward=Math.abs(target-entry),rr=reward/risk;
  if(!Number.isFinite(rr)||rr<3)return null;
  return {dir:snap.dir,entry,stop,target,rr,sw:snap.sw,eventIndex:snap.eventIndex,zone:snap.zone,atr:snap.atr,eventKind:snap.eventKind};
}

function simulateMtf(engine,htf,ltf,fromLtf,toLtf,htfIntervalMs,entryWaitBars){
  const trades=[],unfilledDetails=[];let unfilled=0,blockedSignals=0,blockedUntil=fromLtf-1,detectedSetups=0,validPlans=0,rejectedPlans=0;
  const startTime=ltf[fromLtf]?.t??Infinity,endTime=ltf[Math.min(toLtf,ltf.length)-1]?.t??-Infinity;
  const seenSetups=new Set();
  for(let i=30;i<htf.length;i++){
    const signalTime=htf[i].t+htfIntervalMs;
    if(signalTime<startTime||signalTime>endTime)continue;
    const snap=engine.buildLcrSnapshot(htf.slice(0,i+1));
    if(!snap||i<=snap.eventIndex)continue;
    const key=[snap.dir,snap.sw.i,snap.eventIndex,snap.zone.lo,snap.zone.hi].join("|");
    if(seenSetups.has(key))continue;
    seenSetups.add(key);detectedSetups++;
    const plan=planFromSnapshot(htf.slice(0,i+1),snap);
    if(!plan){rejectedPlans++;continue}
    validPlans++;
    let signalIndex=ltf.findIndex((c,j)=>j>=fromLtf&&j<toLtf&&c.t>=signalTime);
    if(signalIndex<0)continue;
    if(signalIndex<=blockedUntil){blockedSignals++;continue}
    const waitEnd=Math.min(toLtf-1,signalIndex+entryWaitBars);
    let fill=-1;
    for(let j=signalIndex;j<=waitEnd;j++){
      const b=ltf[j],touch=b.l<=plan.entry&&b.h>=plan.entry;
      const gappedThroughStop=plan.dir==="bull"?b.o<=plan.stop:b.o>=plan.stop;
      if(touch&&!gappedThroughStop){fill=j;break}
    }
    if(fill<0){unfilled++;unfilledDetails.push({direction:plan.dir==="bull"?"LONG":"SHORT",signalTime:new Date(signalTime).toISOString(),entry:plan.entry,stop:plan.stop,target:plan.target,plannedRR:plan.rr,reason:"Limit entry not touched within "+entryWaitBars+" subsequent 5m candles"});continue}
    let exitIndex=toLtf-1,exitPrice=ltf[exitIndex].c,grossR=null,outcome="باز · پایان بازه";
    for(let j=fill;j<toLtf;j++){
      const b=ltf[j],hitStop=plan.dir==="bull"?b.l<=plan.stop:b.h>=plan.stop;
      const hitTarget=plan.dir==="bull"?b.h>=plan.target:b.l<=plan.target;
      if(hitStop){exitIndex=j;exitPrice=plan.stop;grossR=-1;outcome=hitTarget?"ضرر · برخورد هم‌زمان؛ حد ضرر مقدم":"ضرر";break}
      if(hitTarget){exitIndex=j;exitPrice=plan.target;grossR=plan.rr;outcome="سود";break}
    }
    const risk=Math.abs(plan.entry-plan.stop),costRate=(FEE_BPS_PER_SIDE+SLIPPAGE_BPS_PER_SIDE)/10000;
    const costR=grossR===null?null:((Math.abs(plan.entry)+Math.abs(exitPrice))*costRate)/risk;
    const netR=grossR===null?null:grossR-costR;
    trades.push({
      direction:plan.dir==="bull"?"LONG":"SHORT",
      signalTime:new Date(signalTime).toISOString(),
      entryTime:new Date(ltf[fill].t).toISOString(),
      exitTime:new Date(ltf[exitIndex].t).toISOString(),
      entry:plan.entry,stop:plan.stop,target:plan.target,plannedRR:plan.rr,
      grossR,netR,outcome,barsToFill:fill-signalIndex,holdBars:exitIndex-fill,
      htfEvent:plan.eventKind,htfZone:plan.zone.name
    });
    blockedUntil=exitIndex;
  }
  const summary=engine.summarizeLcrTrades(trades.map(t=>({...t,dir:t.direction==="LONG"?"bull":"bear",signalTime:Date.parse(t.signalTime),entryTime:Date.parse(t.entryTime),exitTime:Date.parse(t.exitTime)})));
  return {trades,unfilled,unfilledDetails,blockedSignals,detectedSetups,validPlans,rejectedPlans,stats:{
    closed:summary.closed.length,openAtEnd:trades.filter(t=>t.netR===null).length,
    winRatePct:summary.winRate,profitFactor:Number.isFinite(summary.pf)?summary.pf:(summary.pf===Infinity?"Infinity":null),
    netR:Number(summary.net.toFixed(4)),expectancyR:summary.expectancy===null?null:Number(summary.expectancy.toFixed(4)),
    maxDrawdownPct:Number(summary.maxDDPct.toFixed(4)),maxLosingStreak:summary.maxStreak
  }};
}

async function main(){
  const engine=loadEngine();
  const report={generatedAt:new Date().toISOString(),source:"Binance Spot public klines API",setupTimeframes:HTF_INTERVALS,executionTimeframe:LTF_INTERVAL,
    requested5mCandles:LTF_LIMIT,entryWaitScenarios:ENTRY_WAIT_SCENARIOS,
    assumptions:{feeBpsPerSide:FEE_BPS_PER_SIDE,slippageBpsPerSide:SLIPPAGE_BPS_PER_SIDE,entry:"50% of fresh HTF OB/FVG zone, evaluated on subsequent 5m candles",minimumRR:3,stopFirstOnSameCandle:true,noParameterOptimization:true,noLiveOrders:true},
    results:[]};
  for(const symbol of SYMBOLS){
    try{
      const ltfResult=await fetchCandles(symbol,LTF_INTERVAL,LTF_LIMIT);
      const ltf=ltfResult.candles;
      if(ltf.length<500)throw new Error("Insufficient 5m data");
      const split=Math.floor(ltf.length*.7);
      for(const htfInterval of HTF_INTERVALS){
        const htfMs=htfInterval==="4h"?4*3600000:3600000;
        const htfBarsPerLtf=Math.round(htfMs/300000);
        const warmupBars=Math.ceil(HTF_WARMUP_HOURS*3600000/htfMs);
        const htfLimit=Math.ceil(ltf.length/htfBarsPerLtf)+warmupBars;
        const htfResult=await fetchCandles(symbol,htfInterval,htfLimit);
        const minHtfTime=ltf[0].t-HTF_WARMUP_HOURS*3600000;
        const htf=htfResult.candles.filter(c=>c.t>=minHtfTime&&c.t+htfMs<=ltf.at(-1).t+300000);
        const scenarios=[];
        for(const waitBars of ENTRY_WAIT_SCENARIOS){
          const full=simulateMtf(engine,htf,ltf,0,ltf.length,htfMs,waitBars);
          const ins=simulateMtf(engine,htf,ltf,0,split,htfMs,waitBars);
          const oos=simulateMtf(engine,htf,ltf,split,ltf.length,htfMs,waitBars);
          scenarios.push({entryWaitBars:waitBars,full:full.stats,inSample:ins.stats,outOfSample:oos.stats,
            detectedSetups:full.detectedSetups,validPlans:full.validPlans,rejectedPlans:full.rejectedPlans,
            unfilledOrders:full.unfilled,unfilledDetails:full.unfilledDetails,
            signalsBlockedByOpenTrade:full.blockedSignals,trades:full.trades,
            validationGate:full.stats.closed>=30&&oos.stats.closed>=10?"SAMPLE_READY_FOR_REVIEW":"INSUFFICIENT_TRADE_SAMPLE"});
          console.log(symbol+" "+htfInterval+"→5m ("+waitBars+" bars): "+full.stats.closed+" closed · "+full.unfilled+" unfilled · "+full.validPlans+" valid plans");
        }
        report.results.push({symbol,setupTimeframe:htfInterval,executionTimeframe:LTF_INTERVAL,status:"completed",
          period:{from:new Date(ltf[0].t).toISOString(),to:new Date(ltf.at(-1).t).toISOString()},
          fiveMinuteQuality:ltfResult.quality,htfQuality:htfResult.quality,htfCandles:htf.length,scenarios});
      }
    }catch(e){report.results.push({symbol,status:"error",error:String(e.message||e)});console.error(symbol+": "+String(e.message||e))}
  }
  fs.mkdirSync(path.dirname(OUT),{recursive:true});
  fs.writeFileSync(OUT,JSON.stringify(report,null,2)+"\n");
  console.log("Report written to "+OUT);
  if(report.results.some(r=>r.status==="error"))process.exitCode=1;
}
main().catch(e=>{console.error(e);process.exitCode=1});
