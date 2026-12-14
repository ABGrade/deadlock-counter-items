"""Fetch ranked purchase histories and calibrate the cutoff on the preceding week."""
from pathlib import Path
import datetime as dt, json, gzip, time, requests, argparse, hashlib

api='https://api.deadlock-api.com/v1/'
def fetch(path,**params):
    for attempt in range(4):
        try:
            r=requests.get(api+path,params=params,timeout=60)
            r.raise_for_status()
            return r.json()
        except (requests.RequestException,ValueError):
            if attempt==3: raise
            time.sleep(5*(attempt+1))

def run():
    arg=argparse.ArgumentParser()
    arg.add_argument('--day',default='2026-12-12')
    arg.add_argument('--days',type=int,default=2)
    arg.add_argument('--top',type=float,default=5)
    arg.add_argument('--out',default='output/elite')
    arg.add_argument('--offset',type=int,choices=range(4),default=0)
    args=arg.parse_args()
    root=Path(args.out)
    root.mkdir(exist_ok=True,parents=True)
    start=int(dt.datetime.fromisoformat(args.day).replace(tzinfo=dt.timezone.utc).timestamp())
    if not 0<args.top<=100 or args.days<1: raise ValueError('Bad range')
    ranks=fetch('players/rank/distribution',min_unix_timestamp=start-7*86400,max_unix_timestamp=start-1)
    n=sum(x['players'] for x in ranks)
    count=0
    threshold=None
    for row in sorted(ranks,key=lambda x:-x['badge']):
        if count+row['players']>n*args.top/100: break
        threshold=row['badge']
        count+=row['players']
    if not threshold: raise ValueError('Top band too narrow for available badges')
    floor=max(11,threshold-10)
    meta=dict(day=args.day,days=args.days,top=args.top,threshold=threshold,eligible=count,total=n,floor=floor)
    print(meta,flush=True)
    if args.offset: meta["offset"]=args.offset
    key=hashlib.sha256(json.dumps(meta).encode()).hexdigest()[:10]
    paths=[]
    for i in range(args.days*6):
        t=start+i*14400+args.offset*3600
        if t+3600>time.time(): break
        file=root/f'{key}-{i:03}.json.gz'
        if not file.exists():
            data=fetch('matches/metadata',min_unix_timestamp=t,max_unix_timestamp=t+3599,
                game_mode='normal',match_mode='ranked',min_average_badge=floor,include_info='true',
                include_player_info='true',include_player_items='true',limit=130)
            games=[]
            for m in data:
                if m['not_scored'] or len(m['players'])!=12 or m['duration_s']<900:continue
                team=[]
                for p in m['players']:
                    rank=p.get('player_rank_initial_display_rank') if p.get('player_rank_initial_calibration_games')==0 else 0
                    events=sorted([i['game_time_s'],i['item_id'],i['sold_time_s']] for i in p.get('items',[])
                                  if 0<=i['game_time_s']<=m['duration_s'])
                    team.append([p['team'],p['hero_id'],rank or 0,events])
                if any(p[2]>=threshold for p in team):
                    games.append([m['match_id'],m['start_time'],team])
            with gzip.open(file.with_suffix('.tmp'),'wt') as out:json.dump(games,out)
            file.with_suffix('.tmp').replace(file)
            print(i,len(games),flush=True)
            time.sleep(2)
        paths.append(file.name)
        (root/'index.json').write_text(json.dumps(dict(**meta,files=paths)))
if __name__=='__main__':run()
