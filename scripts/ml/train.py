"""Train offline, export only the symmetric trees and aggregate priors to Panorama."""
import json
from pathlib import Path
import numpy as np
from catboost import CatBoostClassifier, CatBoostRanker
import sys

root = Path('output/rank')
kind = sys.argv[1] if len(sys.argv)>1 else 'ranking'
if kind not in ('ranking','binary'): raise ValueError(kind)
stats = json.loads((root/'stats.json').read_text('utf8'))
def dataset(name):
    return np.fromfile(root/(name+'.f32'), dtype='<f4').reshape(stats[name]['rows'], 2+len(stats['features']))

train = dataset('train')
params = dict(iterations=120, depth=5, learning_rate=.16, l2_leaf_reg=3,
                           random_seed=117, allow_writing_files=False, verbose=False, thread_count=6)
if kind == 'ranking':
    model=CatBoostRanker(loss_function='QuerySoftMax',**params)
    model.fit(train[:,2:],train[:,1],group_id=train[:,0].astype('int32'))
else:
    model=CatBoostClassifier(**params)
    model.fit(train[:,2:],train[:,1])
stats['objective']=kind
model.save_model(str(root/(kind+'-native.json')), format='json')
native = json.loads((root/(kind+'-native.json')).read_text('utf8'))
scale, (bias,) = native['scale_and_bias']
trees = []
for tree in native['oblivious_trees']:
    splits = []
    for split in tree['splits']:
        assert split['split_type']=='FloatFeature'
        splits.extend([split['float_feature_index'],split['border']])
    trees.append([splits,[round(x,9) for x in tree['leaf_values']]])
def margin(x):
    return model.predict(x[:,2:],thread_count=6,**({} if kind=='ranking' else {'prediction_type':'RawFormulaVal'}))

center = float(np.quantile(margin(train), .80))
del train
test = dataset('test')
scores = margin(test)
starts = np.r_[0,np.flatnonzero(np.diff(test[:,0]))+1,len(test)]
def evaluate(values):
    ranks = []
    for a,b in zip(starts[:-1],starts[1:]):
        order = np.argsort(-values[a:b],kind='stable')
        ranks.append(1+np.argmax(test[a:b,1][order]))
    ranks = np.array(ranks)
    return {f'top{k}':round(float(np.mean(ranks<=k)),5) for k in (1,3,5)}
stats['hero'] = evaluate(test[:,2+stats['features'].index('heroRate')])
stats['boost'] = evaluate(scores)
print(stats, center, np.quantile(scores,[.1,.5,.9,.98]))
if stats['boost']['top3']<=stats['hero']['top3']:
    raise ValueError('No improvement over hero prior')
samples = [[test[i,2:].tolist(),float(scores[i])] for i in np.linspace(0,len(test)-1,12,dtype=int)]
artifact = dict(schema=1,client=stats['client'],stats=stats,scale=scale,bias=bias,center=center,
                prior=json.loads((root/'prior.json').read_text('utf8')),trees=trees,parity=samples)
(root/(kind+'.json')).write_text(json.dumps(artifact,allow_nan=False,separators=(',',':')),encoding='utf8')
