"""Summarize purchase timelines and paired shop simulations. Run from project root."""
from pathlib import Path
import csv, json, sys

root=Path(sys.argv[1] if len(sys.argv)>1 else 'output/elite')
def load(f): return json.loads(f.read_text('utf-8-sig'))
s=load(root/'summary.json')
rows=load(root/'decisions.json')
c=s['counts']
m=s['meta']
catalog=load(Path('data/catalog.json'))
cost={i['name']:i['cost'] for i in catalog['items']}
def clock(t):return f'{t//60:02}:{t%60:02}'
def pc(a,b):return f'{100*a/b:.1f}%'.replace('.',',') if b else '—'
def score(rs,limit=6400):
    def page(x,v):
        return x[v] if limit==6400 else next(b[v] for b in x['budgets'] if b['limit']==limit)
    n=len(rs)
    out=[str(n)]
    for v in ['Full','Lite']:
        for best in [True,False]:
            count=sum(x['chosen'] in (page(x,v)['best'] if best else sum(page(x,v).values(),[])) for x in rs)
            out.append(f'{count} ({pc(count,n)})')
    return ' | '.join(out)
with (root/'items.csv').open('w',newline='',encoding='utf-8-sig') as file:
    w=csv.writer(file,delimiter=';')
    w.writerow(['Герой','Игр','Предмет','Игр с покупкой','Покупок','Медиана в секундах','Выбыло','До 10 мин (контрпредметы Full)','10–20 мин','После 20 мин'])
    for name,h in sorted(s['byHero'].items()):
        for item,d in sorted(h['items'].items(),key=lambda x:-x[1]['n']):
            w.writerow([name,h['games'],item,d['appearances'],d['n'],d['medianSec'],d['laterRemoved'],
                        *(h['phases'].get(phase,{}).get(item,'') for phase in ('early','mid','late'))])
lines=['# Как совпадают покупки с рекомендациями магазина','',
 f"По [распределению рангов](https://api.deadlock-api.com/v1/players/rank/distribution) за неделю перед {m['day']} выбран личный ранг от {m['threshold']} на момент начала игры. В группу попали {m['eligible']} из {m['total']} игроков ({100*m['eligible']/m['total']:.2f}%). Группу на границе перцентиля целиком исключили.",'',
 f"Взято {len(m['files'])} часовых окон UTC с шагом четыре часа начиная с {m['day']} по [истории матчей](https://api.deadlock-api.com/v1/matches/metadata). До 130 матчей из окна, средний ранг лобби от {m['floor']}, длительность от 15 минут. Выборка смещена к сильным лобби. Игрок может встречаться несколько раз.",'',
 f"Всего {c['games']} матчей, {c['appearances']} участий игроков нужного ранга, {c['purchases']} покупок. У {c['removed']} предметов есть последующее выбытие, включая продажу или улучшение. Исключено {c['instant']} покупок с выбытием в ту же секунду.",'',
 f"Из {c['counter']} покупок предметов Full обе версии поддерживают {c['shared']} покупок (общих предметов — {s['common']}). После исключения неоднозначных одновременных покупок, повторов в инвентаре и состояний с лишними слотами осталось {c['eligible']} решений. Из них случайно отобраны {len(rows)} решений из {len(set(x['id'] for x in rows))} матчей. Обе версии получили одинаковый момент до покупки. Full видит закупы обеих команд, Lite — свой закуп и состав противника. Выбывающие в эту секунду компоненты учитываются. Смерти и кошелёк не восстановлены.",'',
 '## Вкладка «По составу»','',
 'В первых двух карточках измеряется совпадение с приоритетом. На всей странице — совпадение с любым из максимум десяти предложений. Это проверка сходства с покупками, без вывода о влиянии на победу.','','| Время и лимит | Решений | Full, первые две | Full, страница | Lite, первые две | Lite, страница |','|---|---:|---:|---:|---:|---:|']
for title,phase in [('Весь матч','all'),('До 10 мин','early'),('10–20 мин','mid'),('С 20 мин','late')]:
    xs=[x for x in rows if phase=='all' or x['phase']==phase]
    lines.append(f'| {title}, 6400 | {score(xs)} |')
early=[x for x in rows if x['phase']=='early' and cost[x['chosen']]<=1600]
for limit in [6400,3200,1600]:
    lines.append(f'| До 10 мин, покупки до 1600, лимит {limit} | {score(early,limit)} |')
lines+=['','Последние три строки сравнивают один и тот же набор недорогих покупок при переключении лимита. Это не оценка реального остатка душ.','']
audit=Path('output/match-audit.json')
if audit.exists():
    for game in load(audit):
        name=game['own']
        h=s['byHero'].get(name)
        if not h:continue
        purchases={i['name']:clock(d['at']) for d in game['decisions'] for i in d['bought']}
        lines += [f"## {name} · {h['games']} игр в выборке",'','Медиана рассчитана по времени покупок. Отсутствие предмета в одной игре не означает ошибку.','','| Предмет | Игр с покупкой | Доля | Медиана | Твоя покупка |','|---|---:|---:|---:|---:|']
        for item,d in sorted(h['items'].items(),key=lambda x:-x[1]['appearances']):
            if item not in purchases and d['appearances']<h['games']*.25:continue
            lines.append(f"| {item} | {d['appearances']} | {pc(d['appearances'],h['games'])} | {clock(d['medianSec'])} | {purchases.get(item,'—')} |")
        lines.append('')
(root/'report.md').write_text('\n'.join(lines)+'\n','utf8')
