import {profiles} from '../../profiles.mjs';

// One shared feature implementation for offline training and Panorama.
// Inputs are the visible state before purchase, never the end-of-match build.
export const featureNames = [
  'minute','cost','netCost','discount','slots','spend','weapon','spirit','vitality',
  'ownCategory','weaponItem','spiritItem','gunKit','meleeKit','closeKit',
  'heroRate','globalRate','meanMinute','timingError','lastAffinity','buildAffinity',
  'enemyGun','enemySpirit','enemyControl','enemyHealing','enemyMovement',
  'enemyWeaponSpend','enemySpiritSpend','enemyVitalitySpend','allyDuplicates','allySupport',
  'enemyAffinity','enemyCopies','previousCategory','costMinutes','allyWeaponSpend','allySpiritSpend',
];

function spend(items) {
  const sums = {weapon:0,spirit:0,vitality:0};
  for (const item of items) if (item && item.category in sums) sums[item.category]+=item.cost;
  return sums;
}

export function purchaseContext(own, enemies, allies, minute) {
  const gear=own.itemEntries;
  const sums=spend(gear);
  const total=sums.weapon+sums.spirit+sums.vitality;
  const enemyGear=enemies.flatMap(e=>e.itemEntries ?? []);
  const allyGear=allies.flatMap(e=>e.itemEntries ?? []);
  const tags=['gun','spirit','control','healing','mobility'].map(tag=>
    enemies.reduce((sum,e)=>sum+(profiles[e.hero]?.[3][tag]?.[0] ?? 0),0));
  const [distance,style]=profiles[own.hero];
  const support=allies.reduce((sum,e)=>sum+(profiles[e.hero]?.[3].healing?.[0] ?? 0),0);
  return {hero:own.hero,recentItem:own.recentItem,gear,minute,total,sums,tags,style,distance,enemies,
    allyGear,enemyGear,enemy:spend(enemyGear),ally:spend(allyGear),support};
}

export function purchaseFeatures(ctx,item,netCost,prior) {
  const {gear,hero,sums,style,distance,minute,total}=ctx;
  const p=prior[item.key];
  const heroRate=p.rates[hero] ?? p.rate;
  const timing=p.times[hero] ?? p.time;
  const affinity=gear.map(i=>p.with[i.key] ?? 1);
  const previous=gear.find(i=>i.key===ctx.recentItem);
  return [minute,item.cost,netCost,item.cost-netCost,gear.length,total,sums.weapon,sums.spirit,sums.vitality,
    sums[item.category],+(item.category==='weapon'),+(item.category==='spirit'),+style.includes('gun'),
    +style.includes('melee'),+(distance==='close'),heroRate,p.rate,timing,Math.abs(minute-timing),
    previous ? p.with[previous.key] ?? 1 : 1,
    affinity.reduce((s,n)=>s+n,0)/Math.max(1,gear.length),...ctx.tags,
    ctx.enemy.weapon,ctx.enemy.spirit,ctx.enemy.vitality,ctx.allyGear.filter(i=>i.key===item.key).length,
    ctx.support,Math.max(0,...ctx.enemies.map(e=>p.against[e.hero] ?? 1)),
    ctx.enemyGear.filter(i=>i.key===item.key).length,+(previous?.category===item.category),
    netCost/Math.max(400,total/Math.max(1,minute)),ctx.ally.weapon,ctx.ally.spirit];
}

// CatBoost symmetric trees use the lowest bit for the first split.
export function predictMargin(model,features) {
  let total=0;
  for (const [splits,leaves] of model.trees) {
    let index=0;
    for (let j=0;j<splits.length;j+=2) {
      if (Math.fround(features[splits[j]])>splits[j+1]) index |= 1 << (j/2);
    }
    total+=leaves[index];
  }
  return total*model.scale+model.bias;
}

export function predictPurchase(model,ctx,item,mode) {
  if (!model?.prior?.[item.key] || model.schema!==1) return undefined;
  const features=purchaseFeatures(ctx,item,mode.netCost,model.prior);
  const margin=predictMargin(model,features);
  // Margins come from sampled negatives, not calibrated win probabilities.
  const factor=Math.max(.68,Math.min(1.33,Math.exp(.18*(margin-model.center))));
  return {margin,factor};
}

// Four-minute intervals. Interpolate around their centres to avoid a sudden jump.
export function timingFit(data,own,minute,item) {
  const curve=data?.rates?.[own.hero]?.[item.key] ?? data?.rates?.['*']?.[item.key];
  const sequence=(data?.transitions?.[own.recentItem]?.[item.key] ?? 100)/100;
  if (!curve || !curve.length) return {timing:1,sequence};
  const x=Math.min(curve.length-1,Math.max(0,minute/4-.5));
  const k=Math.floor(x);
  const timing=(curve[k]+(x-k)*((curve[k+1]??curve[k])-curve[k]))/100;
  return {timing,sequence};
}

// A planning ceiling, not a claim that the item is currently affordable.
export function defaultBudget(own,minute) {
  const spent=own.itemEntries.reduce((sum,i)=>sum+i.cost,0);
  const wallet=own.souls??0;
  if(wallet>3200 || minute>=16 || spent>=14400)return 6400;
  if(wallet>1600 || minute>=8 || spent>=6400)return 3200;
  return 1600;
}

// Preserve the previous discount for items that save at least 15% of simulated lives.
export function fullAdjustment(prediction,survivalGain) {
  if (!prediction) return undefined;
  const f=prediction.factor;
  const factor=survivalGain>=15 && f<1 ? f : Math.max(.55,Math.min(1.65,f**1.8));
  return {...prediction,rawFactor:f,factor};
}
