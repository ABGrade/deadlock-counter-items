import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {parseArgs} from 'node:util';
import {analyzeMatch} from '../model.mjs';

const jsonFile = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const catalog = jsonFile('../../../data/catalog.json');
const metadata = {
  items: Object.fromEntries(catalog.items.map(item => [item.key, item.id])),
  heroes: Object.fromEntries(catalog.heroes.map(hero => [hero.name, {id: hero.id, nameRu: hero.nameRu}])),
};
const cheatDeath = {
  minute: 24, own: {hero: 'Mina', souls: 6400, freeSlots: 1},
  enemies: [{hero: 'Haze'}],
  candidates: ['Cheat Death', 'Bullet Resilience', 'Spirit Resilience', 'Unstoppable'],
};
const channel = {
  minute: 24, own: {hero: 'Drifter', health: 750, maxHealth: 1200, souls: 6400, freeSlots: 1},
  enemies: [{slot: 'seven', hero: 'Seven'}],
  candidates: ['Knockdown', 'Spirit Resilience', 'Spirit Shielding'],
  scenarios: [{id: 'storm-cloud', probability: .9, importance: .95, duration: 6,
    events: Array.from({length: 7}, (_, index) => ({
      kind: 'attack', source: 'seven', channel: 'spirit', damage: 130,
      time: 1 + index * .6, ability: 'Storm Cloud', channeling: true, distance: 15,
      sequenceId: 'storm-cloud', cueLead: index === 0 ? .65 : undefined,
    })),
  }],
};
const againstInfernus = {
  minute:24, own:{hero:'Mina'}, enemies:[{hero:'Infernus', slot:'infernus'}],
  candidates:['Spirit Shielding', 'Weapon Shielding', 'Bullet Resilience', 'Spirit Resilience', 'Metal Skin', 'Dispel Magic'],
};
const againstVictor = {
  minute:23, scenarioCount:28, own:{hero:'Haze'},
  enemies:[{hero:'Victor', maxHealth:3000, items:['Extra Health','Fortitude']}],
  candidates:['Siphon Bullets', 'Healbane', 'Decay', 'Spirit Resilience'],
};
const buildupVictor = {
  minute:23, scenarioCount:32, own:{hero:'Haze',items:['Rapid Rounds']},
  enemies:[{hero:'Victor',slot:'target',maxHealth:2400}],
  candidates:['Toxic Bullets','Inhibitor','Healbane','Decay'],
};
const presets = {
  weapon: {title: 'Wraith · пулевой закуп', note: 'Сравни защиту от пуль и Spirit при оружейных предметах Wraith.',
    input: jsonFile('../examples/weapon.json')},
  spirit: {title: 'Wraith · Spirit-закуп', note: 'Тот же матчап с другими предметами Wraith.',
    input: jsonFile('../examples/spirit.json')},
  counterspell: {title: 'Контрчары · четыре окна реакции', note: 'Сравни наблюдаемый сигнал и пользу парирования для четырёх способностей.',
    input: jsonFile('../examples/counterspell.json')},
  minaEscape: {title: 'Обман смерти · Мина против Хейз',
    note: 'Хейз угрожает оружейным фокусом. Sanguine Retreat помогает Мине использовать защитное окно для отхода.',
    input: cheatDeath},
  minaChased: {title: 'Обман смерти · Дрифтер и Динамо прикрывают Хейз',
    note: 'Дрифтер может догнать после рывка. Динамо может задержать отход долгим контролем.',
    input: {...cheatDeath, enemies:[...cheatDeath.enemies, {hero:'Drifter'}, {hero:'Dynamo'}]}},
  minaHex: {title: 'Обман смерти · Хейз купила Slowing Hex',
    note: 'Видимый закуп добавляет риск, что Хейз сорвёт рывок после срабатывания защиты.',
    input: {...cheatDeath, enemies:[{hero:'Haze', items:['Slowing Hex']}]}},
  sevenEscape: {title: 'Обман смерти · Seven против той же Хейз',
    note: 'Сравни с Миной против той же Хейз. Seven труднее разорвать контакт за защитное окно.',
    input: {...cheatDeath, own:{...cheatDeath.own, hero:'Seven'}}},
  channel: {title: 'Нокдаун · канал Seven', note: 'В ближней драке канал Seven остаётся без союзного ответа.',
    input: channel},
  coveredChannel: {title: 'Нокдаун · союзник может прервать', note: 'К тому же эпизоду добавлено доступное союзное прерывание.',
    input: {...channel, encounter: {allyResponses: [
      {kind: 'interrupt', slot: 'seven', availability: 1, duration: 6, distance: 15, range: 25},
    ]}}},
  noRecaps: {title:'Инфернус · подбор по составу', note:'Мина против Инфернуса, пока без сводок урона перед смертью.',
    input:againstInfernus},
  spiritDeaths: {title:'Инфернус · пять смертей преимущественно от Spirit',
    note:'Сравни с подбором по составу. В сводках преобладает Spirit, а источник каждого типа урона не известен.',
    input:{...againstInfernus, deaths:Array.from({length:5}, (_, index) => ({
      id:index + 1, ageSeconds:index * 30, total:1000, damage:{spirit:930, weapon:70}, sources:[],
    }))}},
  siphonGun: {title:'Вытягивающие пули · Хейз против Виктора',
    note:'Виктор с большим запасом здоровья. Серии попаданий позволяют Хейз чаще использовать кражу максимального HP.',
    input:againstVictor},
  siphonSpirit: {title:'Вытягивающие пули · Серый Коготь против Виктора',
    note:'Противник и его закуп те же. Spirit-герой реже поддерживает пулевой контакт, а на дальнем расстоянии кража слабее.',
    input:{...againstVictor, own:{hero:'Grey Talon'}}},
  buildupHold: {title:'Накопление · Хейз против Виктора',
    note:'Хейз может дольше вести огонь по Виктору. В разборе видны доли срабатываний и время от первого попадания.',
    input:buildupVictor},
  buildupEscape: {title:'Накопление · Хейз против Мины',
    note:'У Мины тот же запас HP в этом сравнении, но благодаря Sanguine Retreat она чаще рвёт контакт.',
    input:{...buildupVictor,enemies:[{...buildupVictor.enemies[0],hero:'Mina'}]}},
  buildupLowGun: {title:'Накопление · Серый Коготь против Виктора',
    note:'Серый Коготь реже поддерживает поток выстрелов. Кратких окон обычно не хватает для полного накопления.',
    input:{...buildupVictor,own:{hero:'Grey Talon'}}},
  spiritBurn: {title:'Спиритический ожог · Виктор под фокусом',
    note:'Заданный эпизод. Серия Spirit-попаданий запускает предмет до трёх попыток Виктора восстановить HP.',
    input:{minute:25,own:{hero:'Seven'},enemies:[{hero:'Victor',slot:'victor',health:2100,maxHealth:3400}],
      candidates:['Spirit Burn','Healbane','Decay'],scenarios:[{id:'healing-under-focus',duration:8,events:[
        ...[0,1].map(time=>({time,kind:'output',source:'own',targetSource:'victor',channel:'spirit',damage:280})),
        ...[2,3,5].map(time=>({time,kind:'heal',source:'victor',target:'enemy',amount:450})),
      ]}]}},
  fullTeam: {title: 'Командный бой · шесть врагов', note: 'Прогноз смешивает профили, видимый закуп и сводки недавнего входящего урона.',
    input: {
      minute: 24, own: {hero: 'Victor', health: 1400, maxHealth: 2200, souls: 4800, freeSlots: 2},
      enemies: [
        {slot: 'haze', hero: 'Haze', items: ['Glass Cannon', 'Lucky Shot'], inventory: 'partial', ageSeconds: 20},
        {slot: 'seven', hero: 'Seven', items: ['Boundless Spirit'], inventory: 'partial', ageSeconds: 40},
        {slot: 'infernus', hero: 'Infernus'}, {slot: 'bebop', hero: 'Bebop'},
        {slot: 'dynamo', hero: 'Dynamo'}, {slot: 'danny', hero: 'Deadman Danny'},
      ],
      observations: [
        {id: 'recent-seven', slot: 'seven', ageSeconds: 15, damage: {spirit: 640}},
        {id: 'recent-haze', slot: 'haze', ageSeconds: 35, damage: {bullet: 510, spirit: 110}},
      ],
    }},
};
const setup = JSON.stringify({presets, metadata});
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
]);

function send(response, status, type, body) {
  response.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'});
  response.end(body);
}

function json(response, status, data) {
  send(response, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

let previous;
async function evaluate(request, response) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    return json(response, 415, {error: 'Ожидается application/json'});
  }
  const buffers = [];
  let size = 0;
  for await (const buffer of request) {
    size += buffer.length;
    if (size <= 1_048_576) buffers.push(buffer);
  }
  if (size > 1_048_576) return json(response, 413, {error: 'Снимок больше 1 МБ'});
  const raw = Buffer.concat(buffers).toString('utf8');
  let result, elapsedMs;
  try {
    const input = JSON.parse(raw);
    if (previous?.raw === raw) return json(response, 200, {...previous.data, elapsedMs: 0, cached: true});
    const start = performance.now();
    result = analyzeMatch(input, {review:true});
    elapsedMs = performance.now() - start;
  } catch (error) {
    return json(response, 400, {error: error.message});
  }
  const data = {result, elapsedMs, cached: false};
  previous = {raw, data};
  return json(response, 200, data);
}

const {values} = parseArgs({options: {open: {type: 'boolean'}, port: {type: 'string'}}});
const port = Number(values.port ?? '8766');
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Некорректный номер порта');

const server = createServer(async (request, response) => {
  try {
    const path = request.url?.split('?')[0];
    if (request.method === 'POST' && path === '/evaluate') return await evaluate(request, response);
    if (request.method !== 'GET') return json(response, 405, {error: 'Метод не поддерживается'});
    if (path === '/setup') return send(response, 200, 'application/json; charset=utf-8', setup);
    const asset = assets.get(path);
    if (asset) {
      const [file, type] = asset;
      return send(response, 200, type, await readFile(new URL(file, import.meta.url)));
    }
    const image = path?.match(/^\/(items|heroes)\/(\d+)\.webp$/);
    if (image) {
      const folder = image[1] === 'items' ? 'item-icons' : 'portraits';
      return send(response, 200, 'image/webp', await readFile(new URL(`../../../data/${folder}/${image[2]}.webp`, import.meta.url)));
    }
    return json(response, 404, {error: 'Файл не найден'});
  } catch (error) {
    if (error.code === 'ENOENT') return json(response, 404, {error: 'Файл не найден'});
    if (!response.headersSent) json(response, 500, {error: 'Ошибка тестового сервера'});
    console.error(error);
  }
});

server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Не удалось определить адрес тестового сервера');
  const url = `http://127.0.0.1:${address.port}`;
  console.log(url);
  if (values.open && process.platform === 'win32') {
    execFile('cmd.exe', ['/d', '/c', 'start', '', url], error => {
      if (error) console.error(`Открой ${url} в браузере.`);
    });
  }
});
