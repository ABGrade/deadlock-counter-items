"""Download only public matches. Persist anonymous timelines without player IDs."""
import datetime as dt
import gzip
import json
import time
from pathlib import Path
import requests

ROOT = Path(__file__).resolve().parents[2]
STORE = ROOT / 'output' / 'training'
URL = 'https://api.deadlock-api.com/v1/matches/metadata'
VALID = {i['id'] for i in json.loads((ROOT/'data/catalog.json').read_text('utf8'))['items'] if i['tier']<=4}

def download(day,hour):
    file=STORE/f'{day}-{hour:02}.json.gz'
    if file.exists():
        return
    start=int(dt.datetime.fromisoformat(day).replace(hour=hour,tzinfo=dt.timezone.utc).timestamp())
    params=dict(game_mode='normal', match_mode='ranked',min_average_badge=91,
                include_info='true',include_player_info='false',include_player_items='true',
                min_unix_timestamp=start,max_unix_timestamp=start+4*3600-1,limit=200)
    for attempt in range(4):
        try:
            r=requests.get(URL,params=params,timeout=80)
            r.raise_for_status()
            rows=r.json()
            break
        except (requests.RequestException,ValueError) as e:
            print(e,flush=True)
            if attempt==3: raise
            time.sleep(10*(attempt+1))
    matches=[]
    for m in rows:
        if m['not_scored'] or m['duration_s']<900 or m['average_badge']<91 or len(m['players'])!=12: continue
        players=[]
        for p in m['players']:
            events=[[i['game_time_s'],i['item_id'],i['sold_time_s']] for i in p['items']
                    if i['item_id'] in VALID and 0<=i['game_time_s']<=m['duration_s']]
            players.append([p['team'],p['hero_id'],sorted(events)])
        if all(len(x[2])>=3 for x in players):
            matches.append([m['match_id'],m['start_time'],players])
    if not matches: raise ValueError('No valid games in '+str(file))
    with gzip.open(file,'wt',encoding='utf8') as out: json.dump(matches,out,separators=(',',':'))
    print(file.name,len(matches),flush=True)
    time.sleep(2.2)

if __name__=='__main__':
    STORE.mkdir(exist_ok=True,parents=True)
    for day in range(5,13):
        for hour in ([0,6,12] if day==12 else [0,8,16]):
            download(f'2026-12-{day:02}',hour)
