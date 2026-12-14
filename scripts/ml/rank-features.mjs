import {featureNames,purchaseFeatures as classic,predictMargin} from '../../prototype/live-counter/predict.mjs';

export const rankFeatures = [...featureNames,'timeLift','spendLift','transitionLift',
  'peakAffinity','lowAffinity','weaponShare','spiritShare','kitShare','priceToSpend','recentCost',
  'enemyGunShare','enemySpiritShare','heroLift','previousPriceRatio'];

export function purchaseFeatures(ctx,item,netCost,prior) {
  const base=classic(ctx,item,netCost,prior);
  const {gear,hero,sums,minute,total}=ctx;
  const p=prior[item.key];
  const heroRate=p.rates[hero]??p.rate;
  const affinity=gear.map(i=>p.with[i.key]??1);
  const previous=gear.find(i=>i.key===ctx.recentItem);
  if (!p.byTime) return base;
  const enemyTotal=Math.max(1,ctx.enemy.weapon+ctx.enemy.spirit+ctx.enemy.vitality);
  return base.concat([p.byTime[Math.min(12,Math.floor(minute/4))],
    p.bySpend[Math.min(12,Math.floor(total/3200))],p.after[ctx.recentItem]??1,
    Math.max(1,...affinity),Math.min(1,...affinity),sums.weapon/Math.max(1,total),
    sums.spirit/Math.max(1,total),sums[item.category]/Math.max(1,total),netCost/Math.max(total,800),
    previous?.cost??0,ctx.enemy.weapon/enemyTotal,ctx.enemy.spirit/enemyTotal,
    heroRate/Math.max(.00001,p.rate),previous?netCost/previous.cost:0]);
}

export function testFactor(model,ctx,item,mode){
  const features=purchaseFeatures(ctx,item,mode.netCost,model.prior);
  const margin=predictMargin(model,features);
  return Math.max(.68,Math.min(1.33,Math.exp(.18*(margin-model.center))));
}
